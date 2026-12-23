import type { Job, PgBoss } from 'pg-boss'
import type { BaseExtensao } from '@heild/processos'
import type { Base } from '../ambiente.ts'
import { LIMITES_CONECTOR } from '../armazenamento/contrato.ts'
import { FILAS_ARQUIVOS as F, type JobDocumento, type JobEmail, type JobPacote, type JobRaiz, type JobRecalcular } from '../filas.ts'
import { DIA, em, sistema } from './comum.ts'
import { buscarOrigem, conferir, gravarOrigem, ler, recalcular, type JobBuscar } from './documentos.ts'
import { enviarEmail } from './email.ts'
import { varrer } from './indice.ts'
import { montarPacote } from './pacote.ts'

/** Apaga as cópias vencidas: primeiro a referência no banco, depois o objeto. */
export async function limpar(b: Base, agora = new Date()): Promise<number> {
  let n = 0
  for (;;) {
    // A função devolve ids de todos os escritórios; cada linha é tratada na transação do dono dela.
    const vencidas = await b.sql`select * from heild_interno.copias_vencidas(${agora.toISOString()}, 200)`
    let tirou = 0
    for (const v of vencidas) {
      const r = await em(b, v.escritorio_id, async (tx) => {
        const quando = agora.toISOString()
        if (v.tipo === 'processamento') return tx`update documento_arquivo set chave_processamento = null, processamento_expira_em = null where id = ${v.id} and chave_processamento = ${v.chave} and processamento_expira_em < ${quando} and (gravacao in ('nao_pedida', 'gravado') or estado = 'recusado') returning id`
        if (v.tipo === 'entrega') return tx`update documento_arquivo set chave_entrega = null, entrega_expira_em = null where id = ${v.id} and chave_entrega = ${v.chave} and entrega_expira_em < ${quando} returning id`
        if (v.tipo === 'envio') return tx`update envio_arquivo set chave = '' where id = ${v.id} and chave = ${v.chave} and documento_id is null returning id`
        return tx`update pacote_documentos set chave = null, estado = 'falhou', erro = 'vencido' where id = ${v.id} and chave = ${v.chave} and expira_em < ${quando} returning id`
      })
      if (!r.length) continue
      await b.objetos.apagar(v.chave)
      tirou++
    }
    n += tirou
    if (!tirou) return n
  }
}

/**
 * Arquivo recebido que não chega à pasta do escritório há mais de um dia: avisa quem configura o
 * armazenamento, uma vez por dia. A cópia daqui não vence enquanto for a única.
 */
export async function avisarGravacoesParadas(b: Base, agora = new Date()): Promise<number> {
  const paradas = await b.sql`select * from heild_interno.gravacoes_paradas(${new Date(agora.getTime() - DIA).toISOString()})`
  let n = 0
  for (const p of paradas) {
    n += await em(b, p.escritorio_id, async (tx) => {
      const adms = (await tx`select id from usuario where papel = 'administrador' and situacao = 'ativo' order by id`).map((u) => String(u.id))
      if (!adms.length) return 0
      const total = Number(p.arquivos)
      const r = await tx`insert into notificacao ${tx({
        escritorio_id: p.escritorio_id, id: `nt-arq-${agora.toISOString().slice(0, 10)}`, destinatario_tipo: 'usuario', destinatario_ids: adms, categoria: 'documento', prioridade: 'alta',
        titulo: 'Arquivos esperando o armazenamento do escritório', corpo: `${total} ${total === 1 ? 'arquivo recebido ainda não foi gravado' : 'arquivos recebidos ainda não foram gravados'} na pasta do escritório. Confira a conexão em Configurações, Armazenamento.`,
        publicada_por_tipo: 'sistema', lida_por: [], quando: new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).format(agora),
      })} on conflict (escritorio_id, id) do nothing returning id`
      if (r.length) await b.eventos.gravar(tx, sistema(p.escritorio_id), { nome: 'armazenamento.gravacao_parada', ferramenta: 'armazenamento.obter', nivel: 'executar', resultado: 'erro', texto: `${total} arquivos esperam o armazenamento do escritório há mais de um dia`, resultado_ref: String(r[0]!.id), argumentos_resumo: { arquivos: total } })
      return r.length
    })
  }
  return n
}

/** O relógio: cópias vencidas e as raízes que passaram do intervalo da varredura. */
export async function relogio(b: Base, agora = new Date()) {
  await limpar(b, agora)
  await avisarGravacoesParadas(b, agora)
  const raizes = await b.sql`select * from heild_interno.raizes_para_varrer(${new Date(agora.getTime() - LIMITES_CONECTOR.varredura_ms).toISOString()})`
  for (const r of raizes) await b.boss.send(F.varrer, { escritorio_id: r.escritorio_id, raiz_id: r.id }, { singletonKey: `${r.escritorio_id}:${r.id}` })
  return raizes.length
}

/** Registra as filas da E2 num pg-boss já aberto, sem criar processo. Pode rodar de novo: a fila que existe só é ajustada. */
export async function registrarFilasDeArquivos(boss: Pick<PgBoss, 'getQueue' | 'createQueue' | 'updateQueue'>) {
  const retry = { retryDelay: 5, retryBackoff: true, notify: true }
  // `short` com chave: no máximo um pedido em espera por documento (ou raiz); outro pode entrar quando ele começa.
  const filas: [string, Record<string, unknown>][] = [
    [F.conferir, { expireInSeconds: 300, retryLimit: 5, ...retry }],
    [F.ler, { expireInSeconds: 600, retryLimit: 3, ...retry }],
    [F.gravarOrigem, { expireInSeconds: 300, retryLimit: 6, ...retry }],
    [F.buscarOrigem, { expireInSeconds: 120, retryLimit: 1, ...retry }],
    [F.recalcular, { expireInSeconds: 900, retryLimit: 3, ...retry }],
    [F.pacote, { expireInSeconds: 900, retryLimit: 2, ...retry }],
    [F.varrer, { expireInSeconds: 3600, retryLimit: 1, ...retry }],
    [F.relogio, { expireInSeconds: 600, retryLimit: 1 }],
    [F.email, { expireInSeconds: 120, retryLimit: 6, ...retry }],
  ]
  for (const [nome, opcoes] of filas) {
    if (await boss.getQueue(nome)) await boss.updateQueue(nome, opcoes)
    else await boss.createQueue(nome, { ...opcoes, ...(nome === F.email || nome === F.pacote || nome === F.recalcular ? {} : { policy: 'short' }) } as never)
  }
}

export const criarFilas = (b: BaseExtensao) => registrarFilasDeArquivos(b.boss)

export async function iniciarWorkers(b: Base, intervalo?: number, o: { relogio?: boolean } = {}) {
  const ouvir = async <T extends object>(fila: string, fn: (j: T) => Promise<unknown>, simultaneos = 2) => {
    await b.boss.work<T>(fila, { pollingIntervalSeconds: intervalo ?? 2, localConcurrency: simultaneos }, async (jobs: Job<T>[]) => {
      for (const j of jobs) await fn(j.data)
    })
  }
  await ouvir<JobDocumento>(F.conferir, (j) => conferir(b, j), 4)
  // O OCR ocupa um núcleo inteiro por documento: poucos ao mesmo tempo.
  await ouvir<JobDocumento>(F.ler, (j) => ler(b, j), Number(process.env.HEILD_LEITURAS_SIMULTANEAS ?? 2))
  await ouvir<JobDocumento>(F.gravarOrigem, (j) => gravarOrigem(b, j), 4)
  await ouvir<JobBuscar>(F.buscarOrigem, (j) => buscarOrigem(b, j), 4)
  await ouvir<JobRecalcular>(F.recalcular, (j) => recalcular(b, j), 1)
  await ouvir<JobPacote>(F.pacote, (j) => montarPacote(b, j), 1)
  await ouvir<JobRaiz>(F.varrer, (j) => varrer(b, j), 2)
  await ouvir<JobEmail>(F.email, (j) => enviarEmail(b, j), 2)
  if (o.relogio !== false) {
    await ouvir<object>(F.relogio, () => relogio(b), 1)
    await b.boss.schedule(F.relogio, '*/5 * * * *')
  }
}

import type { Job, PgBoss } from 'pg-boss'
import type { BaseExtensao } from '@heild/processos'
import type { Base } from '../ambiente.ts'
import { LIMITES_CONECTOR } from '../armazenamento/contrato.ts'
import { FILAS_ARQUIVOS as F, type JobDocumento, type JobEmail, type JobPacote, type JobRaiz, type JobRecalcular } from '../filas.ts'
import { exigirChaveDoEscritorio } from '../objetos/contrato.ts'
import { avisarSemCopia, DIA, em, HORA, notificar, pedir, sistema } from './comum.ts'
import { buscarOrigem, conferir, gravarOrigem, ler, recalcular, sendoAtualizado, type JobBuscar } from './documentos.ts'
import { enviarEmail } from './email.ts'
import { varrer } from './indice.ts'
import { montarPacote } from './pacote.ts'

/**
 * Apaga as cópias vencidas. Com a linha travada: confere, apaga o objeto e só então esquece a chave. Se
 * o armazenamento falhar no meio, a chave continua anotada e a volta seguinte tenta de novo (apagar o
 * que já saiu não é erro). Uma cópia que não sai não segura as outras.
 */
export async function limpar(b: Base, agora = new Date()): Promise<number> {
  let n = 0
  for (;;) {
    // A função devolve ids de todos os escritórios; cada linha é tratada na transação do dono dela.
    const vencidas = await b.sql`select * from heild_interno.copias_vencidas(${agora.toISOString()}, 200)`
    let tirou = 0
    for (const v of vencidas) {
      tirou += await em(b, v.escritorio_id, async (tx) => {
        const quando = agora.toISOString()
        const vale =
          v.tipo === 'processamento' ? tx`select id from documento_arquivo where id = ${v.id} and chave_processamento = ${v.chave} and processamento_expira_em < ${quando} and (gravacao in ('nao_pedida', 'gravado') or estado = 'recusado') for update`
          : v.tipo === 'entrega' ? tx`select id from documento_arquivo where id = ${v.id} and chave_entrega = ${v.chave} and entrega_expira_em < ${quando} for update`
          : v.tipo === 'envio' ? tx`select id from envio_arquivo where id = ${v.id} and chave = ${v.chave} and documento_id is null for update`
          : tx`select id from pacote_documentos where id = ${v.id} and chave = ${v.chave} and expira_em < ${quando} for update`
        if (!(await vale).length) return 0
        exigirChaveDoEscritorio(v.chave, v.escritorio_id)
        await b.objetos.apagar(v.chave)
        if (v.tipo === 'processamento') await tx`update documento_arquivo set chave_processamento = null, processamento_expira_em = null where id = ${v.id}`
        else if (v.tipo === 'entrega') await tx`update documento_arquivo set chave_entrega = null, entrega_expira_em = null where id = ${v.id}`
        else if (v.tipo === 'envio') await tx`update envio_arquivo set chave = '' where id = ${v.id}`
        else await tx`update pacote_documentos set chave = null, estado = 'falhou', erro = 'vencido' where id = ${v.id}`
        if (v.tipo === 'processamento' || v.tipo === 'entrega') {
          const [x] = await tx`select d.*, a.id_externo, a.chave_entrega, a.entrega_expira_em, a.chave_processamento, a.processamento_expira_em, a.busca_erro, a.gravacao from documento d join documento_arquivo a on a.id = d.id where d.id = ${v.id} and d.visivel_ao_cliente and d.cliente_id is not null and d.extras ? 'versao_nova'`
          if (x && sendoAtualizado(x, x)) await avisarSemCopia(tx, x)
        }
        return 1
      }).catch((e: unknown) => {
        console.error(JSON.stringify({ nivel: 'erro', tarefa: 'limpar_copias', tipo: v.tipo, id: v.id, erro: e instanceof Error ? e.name : 'desconhecido' }))
        return 0
      })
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
      const total = Number(p.arquivos)
      const id = `nt-arq-${agora.toISOString().slice(0, 10)}`
      const nova = await notificar(tx, {
        id, papeis: ['administrador'], quando: agora,
        titulo: 'Arquivos esperando o armazenamento do escritório', corpo: `${total} ${total === 1 ? 'arquivo recebido ainda não foi gravado' : 'arquivos recebidos ainda não foram gravados'} na pasta do escritório. Confira a conexão em Configurações, Armazenamento.`,
      })
      if (nova) await b.eventos.gravar(tx, sistema(p.escritorio_id), { nome: 'armazenamento.gravacao_parada', ferramenta: 'armazenamento.obter', nivel: 'executar', resultado: 'erro', texto: `${total} arquivos esperam o armazenamento do escritório há mais de um dia`, resultado_ref: id, argumentos_resumo: { arquivos: total } })
      return nova ? 1 : 0
    })
  }
  return n
}

/** Pede de novo a leitura parada há meia hora, também a que falhou só porque o leitor estava fora do ar. Quem já está na fila não entra duas vezes. */
export async function retomarLeituras(b: Base, agora = new Date()): Promise<number> {
  const paradas = await b.sql`select * from heild_interno.leituras_paradas(${new Date(agora.getTime() - 30 * 60_000).toISOString()}, 500)`
  for (const p of paradas) {
    await em(b, p.escritorio_id, async (tx) => {
      // A marca de hora põe o documento no fim da lista da próxima volta.
      await tx`update documento_arquivo set atualizado_em = now(), leitura_estado = 'pendente', leitura_adiada = case when leitura_estado = 'falhou' then 0 else leitura_adiada end
        where id = ${p.id} and (leitura_estado = 'pendente' or (leitura_estado = 'falhou' and leitura @> '{"indisponivel": true}'))`
      await pedir(b, tx, F.ler, { escritorio_id: p.escritorio_id, documento_id: p.id }, { singleton: p.id })
    })
  }
  return paradas.length
}

/** Quanto um arquivo espera o leitor antes de a gestão saber. */
export const ESPERA_LEITURA_MS = 10 * 60_000
/**
 * Enquanto o leitor não lê, o documento fica escondido do cliente: parado, ele precisa avisar. O que alguém
 * enviou conta depois de dez minutos; o que veio da pasta do escritório, só se nada foi lido nesse tempo, porque
 * a primeira varredura traz milhares. Um aviso a cada três horas enquanto durar.
 */
export async function avisarLeiturasParadas(b: Base, agora = new Date()): Promise<number> {
  const paradas = await b.sql`select * from heild_interno.leituras_esperando(${new Date(agora.getTime() - ESPERA_LEITURA_MS).toISOString()})`
  let n = 0
  for (const p of paradas) {
    n += await em(b, p.escritorio_id, async (tx) => {
      const total = Number(p.arquivos)
      const [ja] = await tx`select 1 from notificacao where id like 'nt-leitura-%' and criado_em > ${new Date(agora.getTime() - 3 * HORA).toISOString()} limit 1`
      if (ja) return 0
      const id = `nt-leitura-${agora.toISOString().slice(0, 16).replace(/\D/g, '')}`
      const nova = await notificar(tx, {
        id, papeis: ['administrador', 'gestor'], quando: agora,
        titulo: 'A leitura de documentos está parada', corpo: `${total} ${total === 1 ? 'documento espera' : 'documentos esperam'} a leitura há mais de dez minutos. Até ela terminar, o cliente não vê ${total === 1 ? 'esse documento' : 'esses documentos'}, e nenhum sai por link ou envio.`,
      })
      if (nova) await b.eventos.gravar(tx, sistema(p.escritorio_id), { nome: 'documento.leitura_parada', ferramenta: 'documento.listar', nivel: 'executar', resultado: 'erro', texto: `${total} documentos esperam a leitura há mais de dez minutos`, resultado_ref: id, argumentos_resumo: { arquivos: total } })
      return nova ? 1 : 0
    })
  }
  return n
}

/** O relógio: cópias vencidas e as raízes que passaram do intervalo da varredura. */
export async function relogio(b: Base, agora = new Date()) {
  await limpar(b, agora)
  await avisarGravacoesParadas(b, agora)
  await avisarLeiturasParadas(b, agora)
  await retomarLeituras(b, agora)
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
  // O OCR ocupa um núcleo inteiro por documento. O padrão é o do serviço de leitura (servico.py): um por vez.
  await ouvir<JobDocumento>(F.ler, (j) => ler(b, j), Number(process.env.HEILD_LEITURAS_SIMULTANEAS ?? 1))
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

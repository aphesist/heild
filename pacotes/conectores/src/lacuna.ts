import type { Tx } from '@heild/processos'
import { emDia } from '@heild/cofre'
import { acharCapacidade, comEscritorio, contexto, ctxSistema, ESPERAS_SEGUNDOS, escolherCredencial, exigirEnsaiado, FILAS_CONECTORES, lerCliente, mais, traduzirErro, type Dependencias } from './base.ts'
import { ErroConector, RESPOSTAS_DE_NEGOCIO, type DefinicaoConector, type ItemBruto } from './contrato.ts'
import { chaveDe, guardarItens, type AlvoCaptura } from './captura.ts'
import { consumirRitmo } from './limites.ts'

/**
 * Lacunas: o que passou pela fila do órgão sem chegar aqui (uma página nossa que se perdeu no
 * caminho, ou outro sistema na mesma fila). Busca número por número, do mais novo para o mais velho,
 * porque o órgão guarda por prazo. Tem fila e limite próprios: a captura do dia não espera por ela.
 */

/** Tantos números seguidos sem nada: o resto já saiu do prazo de guarda do órgão. */
export const VAZIOS_PARA_ENCERRAR = 50
/** Quantos por rodada, para soltar o worker. O limite do órgão é por hora. */
const POR_RODADA = 20

export async function abrirLacuna(d: Dependencias, tx: Tx, l: AlvoCaptura & { cliente_id: string | null; def: DefinicaoConector; de: number; ate: number; motivo: 'pagina_perdida' | 'outro_sistema' }) {
  if (l.ate < l.de) return
  await tx`
    insert into conexao_lacuna (escritorio_id, criado_em, conexao_id, capacidade, alvo, cliente_id, de, ate, proximo, motivo, proxima_em, em_dia_ate)
    values (${l.escritorio_id}, ${d.agora()}, ${l.conexao_id}, ${l.capacidade}, ${l.alvo}, ${l.cliente_id}, ${l.de}, ${l.ate}, ${l.ate}, ${l.motivo}, greatest(${d.agora()}::timestamptz, (select bloqueado_ate from conexao_cursor where conexao_id = ${l.conexao_id} and capacidade = ${l.capacidade} and alvo = ${l.alvo})),
      (select ultimo_sucesso_em from conexao_cursor where conexao_id = ${l.conexao_id} and capacidade = ${l.capacidade} and alvo = ${l.alvo}))`
  await d.eventos.gravar(tx, ctxSistema(l.escritorio_id, 'Conectores'), {
    nome: 'conector.lacuna.abrir', ferramenta: 'conector.lacuna.abrir', nivel: 'executar', resultado: 'ok', cliente_id: l.cliente_id, resultado_ref: l.conexao_id,
    texto: `${l.def.nome}: os números ${l.de} a ${l.ate} passaram sem ser lidos e estão sendo buscados um a um`, argumentos_resumo: { conector: l.def.id, capacidade: l.capacidade, de: l.de, ate: l.ate, motivo: l.motivo },
  })
}

export interface ResultadoLacuna {
  situacao: 'aberta' | 'fechada' | 'expirada' | 'fora_da_vez'
  consultados: number
  achados: number
  proxima_em: Date | null
  codigo?: string
}

export async function preencherLacuna(d: Dependencias, j: { escritorio_id: string; lacuna_id: string }): Promise<ResultadoLacuna> {
  const r = { consultados: 0, achados: 0 }
  const fora = { ...r, situacao: 'fora_da_vez' as const, proxima_em: null }
  const execucao_id = crypto.randomUUID()
  const posse = await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
    const agora = d.agora()
    const [l] = await tx`select * from conexao_lacuna where id = ${j.lacuna_id} and situacao = 'aberta' for update skip locked`
    if (!l || emDia(l.em_execucao_ate, agora)) return null
    const [k] = await tx`select situacao, bloqueado_ate from conexao_cursor where conexao_id = ${l.conexao_id} and capacidade = ${l.capacidade} and alvo = ${l.alvo}`
    const [conexao] = await tx`select * from conexao where id = ${l.conexao_id}`
    if (!k || k.situacao === 'pausado' || !conexao || (conexao.situacao !== 'ativa' && conexao.situacao !== 'erro_fornecedor')) return null
    // O bloqueio do órgão é do CNPJ inteiro: consultar antes da hora recomeça a contagem dele. Só o
    // bloqueio conta aqui; a hora entre duas distribuições (`nao_antes_de`) não vale para a busca por número.
    if (emDia(k.bloqueado_ate, agora)) {
      await tx`update conexao_lacuna set proxima_em = ${k.bloqueado_ate} where id = ${l.id}`
      return { bloqueada: new Date(k.bloqueado_ate as string) }
    }
    const { def, cap } = acharCapacidade(d, conexao.conector_id, l.capacidade)
    if (cap.tipo !== 'captura' || !cap.preencher) return null
    await tx`update conexao_lacuna set execucao_id = ${execucao_id}, em_execucao_ate = ${mais(agora, 180)} where id = ${l.id}`
    return { l, conexao, def, cap, preencher: cap.preencher, a: { escritorio_id: j.escritorio_id, conexao_id: l.conexao_id, capacidade: l.capacidade, alvo: l.alvo } as AlvoCaptura }
  })
  if (!posse) return fora
  if ('bloqueada' in posse) return { ...fora, proxima_em: posse.bloqueada!, codigo: 'LIMITE_EXTERNO' }
  const { l, conexao, def, cap, preencher, a } = posse
  const minha = (tx: Tx) => tx`id = ${l.id} and execucao_id = ${execucao_id}`

  /** Solta a lacuna: volta depois, ou termina. */
  const soltar = async (o: { situacao: 'aberta' | 'fechada' | 'expirada'; em: Date | null; tentativas: number; erro?: ErroConector }): Promise<ResultadoLacuna> => {
    await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
      const [f] = await tx`
        update conexao_lacuna set situacao = ${o.situacao}, execucao_id = null, em_execucao_ate = null, proxima_em = coalesce(${o.em}, proxima_em), tentativas = ${o.tentativas}, ultima_falha_codigo = ${o.erro?.codigo ?? null}, ultima_falha_texto = ${o.erro?.message ?? null},
          terminada_em = ${o.situacao === 'aberta' ? null : d.agora()} where ${minha(tx)} returning *`
      if (!f) return
      // O bloqueio do órgão é do CNPJ inteiro: a captura do dia também espera, em vez de zerar a contagem dele.
      if (o.erro?.codigo === 'LIMITE_EXTERNO' && o.erro.codigo_externo !== 'RITMO') await tx`update conexao_cursor set nao_antes_de = greatest(nao_antes_de, ${o.em}), bloqueado_ate = greatest(bloqueado_ate, ${o.em}), proxima_em = greatest(proxima_em, ${o.em}) where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`
      if (o.situacao === 'aberta') return
      const fim = o.situacao === 'fechada' ? 'todos os números foram conferidos' : `os números abaixo de ${Number(f.proximo) + 1} já saíram do prazo de guarda do órgão`
      await d.eventos.gravar(tx, ctxSistema(j.escritorio_id, 'Conectores'), {
        nome: 'conector.lacuna.fechar', ferramenta: 'conector.lacuna.fechar', nivel: 'executar', resultado: 'ok', cliente_id: f.cliente_id, resultado_ref: a.conexao_id,
        texto: `${def.nome}: a busca dos números ${f.de} a ${f.ate} terminou com ${f.achados} documento${f.achados === 1 ? '' : 's'}; ${fim}`, argumentos_resumo: { conector: def.id, capacidade: a.capacidade, de: Number(f.de), ate: Number(f.ate), achados: f.achados, situacao: o.situacao },
      })
    })
    return { ...r, situacao: o.situacao, proxima_em: o.em, ...(o.erro ? { codigo: o.erro.codigo } : {}) }
  }

  try {
    exigirEnsaiado(d, def)
    for (;;) {
      const passo = await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
        const [atual] = await tx`select de, proximo, vazios_seguidos from conexao_lacuna where ${minha(tx)} for update`
        if (!atual) return { fim: 'fora_da_vez' as const }
        if (atual.vazios_seguidos >= VAZIOS_PARA_ENCERRAR) return { fim: 'expirada' as const }
        // A captura do dia pode ter levado o bloqueio do órgão (656) no meio desta rodada: ele é do CNPJ
        // inteiro, e mais uma consulta recomeçaria a contagem. Pausada por alguém, também para.
        const [k] = await tx`select situacao, bloqueado_ate from conexao_cursor where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`
        if (!k || k.situacao === 'pausado') return { fim: 'pausa' as const }
        if (emDia(k.bloqueado_ate, d.agora())) return { fim: 'bloqueada' as const, ate: new Date(k.bloqueado_ate as string) }
        // O que já chegou por outro caminho não gasta consulta.
        const [n] = await tx`
          select g.n from generate_series(${atual.proximo}::bigint, greatest(${atual.proximo}::bigint - 1000, ${atual.de}::bigint), -1) g(n)
          where not exists (select 1 from conexao_item i where i.conexao_id = ${a.conexao_id} and i.capacidade = ${a.capacidade} and i.alvo = ${a.alvo} and i.id_externo = g.n::text) limit 1`
        if (!n) {
          const abaixo = Number(atual.proximo) - 1001
          await tx`update conexao_lacuna set proximo = ${abaixo} where ${minha(tx)}`
          return abaixo < Number(atual.de) ? { fim: 'fechada' as const } : { pular: true as const }
        }
        if (r.consultados >= POR_RODADA) return { fim: 'pausa' as const }
        const cliente = await lerCliente(tx, l.cliente_id)
        const credencial = await escolherCredencial(d, tx, def, cap, conexao, cliente?.id ?? null)
        await consumirRitmo(d, tx, def, { ...cap, nome: `${cap.nome}:lacuna`, ritmo: [{ escopo: 'cliente', maximo: preencher.maximo_por_hora, janela_segundos: 3600 }] }, conexao, cliente)
        await tx`update conexao_lacuna set em_execucao_ate = ${mais(d.agora(), 180)} where ${minha(tx)}`
        return { numero: Number(n.n), cliente, credencial }
      })
      if ('pular' in passo) continue
      if (passo.fim) {
        if (passo.fim === 'fora_da_vez') return { ...r, situacao: 'fora_da_vez', proxima_em: null }
        if (passo.fim === 'bloqueada') return { ...(await soltar({ situacao: 'aberta', em: passo.ate, tentativas: 0 })), codigo: 'LIMITE_EXTERNO' }
        return await soltar(passo.fim === 'pausa' ? { situacao: 'aberta', em: mais(d.agora(), 60), tentativas: 0 } : { situacao: passo.fim, em: null, tentativas: 0 })
      }
      let item: ItemBruto | null
      try {
        item = await preencher.buscar(passo.numero, contexto(d, { def, cap, conexao, execucao_id, cliente: passo.cliente, credencial: passo.credencial, tempo_ms: cap.tempo_ms ?? 60_000 }))
      } catch (e) {
        if (!RESPOSTAS_DE_NEGOCIO.has(traduzirErro(e).codigo)) throw e
        item = null
      }
      r.consultados++
      const continua = await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
        const [meu] = await tx`update conexao_lacuna set proximo = ${passo.numero - 1}, achados = achados + ${item ? 1 : 0}, vazios_seguidos = ${item ? tx`0` : tx`vazios_seguidos + 1`}, tentativas = 0 where ${minha(tx)} returning de, proximo`
        if (!meu) return 'fora_da_vez' as const
        if (item) {
          const g = await guardarItens(d, tx, a, l.cliente_id, [item])
          r.achados += g.novos
          await d.enfileirar(tx, FILAS_CONECTORES.processar, { ...a }, { singleton: chaveDe(a) })
        }
        return Number(meu.proximo) < Number(meu.de) ? ('acabou' as const) : ('sim' as const)
      })
      if (continua === 'fora_da_vez') return { ...r, situacao: 'fora_da_vez', proxima_em: null }
      if (continua === 'acabou') return await soltar({ situacao: 'fechada', em: null, tentativas: 0 })
    }
  } catch (e) {
    const erro = traduzirErro(e)
    d.registrar({ conector: def.id, capacidade: cap.nome, etapa: 'lacuna', codigo: erro.codigo, externo: erro.codigo_externo })
    const tentativas = Number(l.tentativas) + (erro.codigo === 'LIMITE_EXTERNO' ? 0 : 1)
    // Nunca desiste calada: esgotadas as esperas, tenta uma vez por dia e segue aparecendo como pendente.
    const em = erro.codigo === 'LIMITE_EXTERNO' ? (erro.tentar_de_novo_em ?? mais(d.agora(), 3600)) : mais(d.agora(), (erro.codigo === 'INDISPONIVEL' ? ESPERAS_SEGUNDOS[tentativas - 1] : undefined) ?? 24 * 3600)
    return soltar({ situacao: 'aberta', em, tentativas, erro })
  }
}

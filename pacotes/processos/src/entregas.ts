import type { Tx } from './banco.ts'
import { ErroPermissao, ErroRegra, nomeDoAtor, type ContextoExec } from './contexto.ts'
import { autorizarFerramenta, metadadosDoCatalogo, type Ferramenta } from './dominio.ts'
import type { PortaEventos } from './eventos.ts'

/**
 * A entrega com a autoria a confirmar. O órgão tem o envio, e a Heild não sabe de qual pedido ele é: a obrigação
 * está entregue, não volta à fila e ninguém manda de novo. Falta dizer de quem foi, e quem diz é uma pessoa que
 * pode anexar recibo naquela obrigação. A palavra dela fica gravada como dela (`atestada_por`).
 */
export interface CandidatoDaEntrega {
  execucao_id: string
  cartao_id: string | null
  hash_arquivo: string | null
}

/** Quem confirma é quem pode anexar o recibo à mão: é a mesma responsabilidade. */
export const CONFIRMA_AUTORIA: Ferramenta = { ...metadadosDoCatalogo('obrigacao.anexar_recibo')!, nome: 'obrigacao.confirmar_autoria' }

/** Guarda a entrega sem autor, uma vez por obrigação e período, e fecha as tarefas dos pedidos dela. */
export async function entregueSemAutor(
  tx: Tx,
  e: { escritorio_id: string; cliente_id: string; setor: string; obrigacao: string; periodo: string; recibo: string; hash_do_orgao: string | null; candidatos: CandidatoDaEntrega[]; execucao_id: string },
): Promise<{ id: string; nova: boolean }> {
  const [nova] = await tx`
    insert into entrega_a_confirmar (escritorio_id, cliente_id, setor, obrigacao, periodo, recibo, hash_do_orgao, candidatos)
    values (${e.escritorio_id}, ${e.cliente_id}, ${e.setor}, ${e.obrigacao}, ${e.periodo}, ${e.recibo}, ${e.hash_do_orgao}, ${tx.json(e.candidatos as never)})
    on conflict (escritorio_id, cliente_id, obrigacao, periodo) do nothing returning id`
  const id = (nova ?? (await tx`select id from entrega_a_confirmar where cliente_id = ${e.cliente_id} and obrigacao = ${e.obrigacao} and periodo = ${e.periodo}`)[0])!.id as string
  await concluirTarefas(tx, [e.execucao_id, ...e.candidatos.map((c) => c.execucao_id)], { recibo_numero: e.recibo, autoria_a_confirmar: id })
  return { id, nova: Boolean(nova) }
}

/** A obrigação dos pedidos destas execuções está entregue. */
export async function concluirTarefas(tx: Tx, execucoes: string[], extras: Record<string, unknown> = {}) {
  await tx`
    update tarefa t set status = 'concluida', status_desde = now(), concluida_em = now(), concluida_por_tipo = 'integrante', concluida_por_id = e.id, extras = coalesce(t.extras, '{}') || ${tx.json(extras as never)}
    from execucao e where e.id = any(${execucoes}) and t.escritorio_id = e.escritorio_id and t.id = e.tarefa_id and t.status not in ('concluida', 'cancelada')`
}

/** O órgão diz qual arquivo tem, e o deste candidato é outro: ele não fez esta entrega. */
const desmentido = (hash_do_orgao: string | null, c: CandidatoDaEntrega) => hash_do_orgao !== null && c.hash_arquivo !== null && c.hash_arquivo !== hash_do_orgao

const alvoDe = (p: Record<string, unknown>) => ({ setor_id: p.setor as string, cliente_id: p.cliente_id as string })

/** As que esperam alguém dizer de quem são, com o que ajuda a dizer: quem pediu, quem aprovou, quando e qual arquivo. */
export async function autoriasAConfirmar(tx: Tx, ctx: ContextoExec, f: { cliente_id?: string }) {
  const linhas = await tx`
    select a.*, c.nome as cliente from entrega_a_confirmar a join cliente c on c.escritorio_id = a.escritorio_id and c.id = a.cliente_id
    where a.confirmada_em is null and (${f.cliente_id ?? null}::text is null or a.cliente_id = ${f.cliente_id ?? null}) order by a.criado_em limit 200`
  const minhas = linhas.filter((l) => autorizarFerramenta(ctx, CONFIRMA_AUTORIA, alvoDe(l), 'ler').permitido)
  const execucoes = minhas.flatMap((l) => (l.candidatos as CandidatoDaEntrega[]).map((c) => c.execucao_id))
  const pedidos = await tx`
    select e.id, e.criado_em, p.nome as pediu, a.nome as aprovou, c.id as cartao_id, c.decidido_em, c.aprovacao_a_conferir from execucao e
    left join usuario p on p.escritorio_id = e.escritorio_id and p.id = e.solicitante_id
    left join cartao_aprovacao c on c.escritorio_id = e.escritorio_id and c.execucao_id = e.id and c.tipo = 'aprovacao' and c.decidido_por is not null
    left join usuario a on a.escritorio_id = c.escritorio_id and a.id = c.decidido_por
    where e.id = any(${execucoes})`
  return minhas.map((l) => ({
    entrega_id: l.id as string, cliente_id: l.cliente_id as string, cliente: l.cliente as string, obrigacao: l.obrigacao as string, periodo: l.periodo as string, recibo: l.recibo as string, hash_do_orgao: l.hash_do_orgao as string | null,
    candidatos: (l.candidatos as CandidatoDaEntrega[]).map((c) => {
      const p = pedidos.find((x) => x.id === c.execucao_id && x.cartao_id === c.cartao_id) ?? pedidos.find((x) => x.id === c.execucao_id)
      return { execucao_id: c.execucao_id, hash_arquivo: c.hash_arquivo, desmentido: desmentido(l.hash_do_orgao as string | null, c), pediu: (p?.pediu as string) ?? null, aprovou: (p?.aprovou as string) ?? null, aprovado_em: (p?.decidido_em as Date) ?? null, aprovacao_a_conferir: (p?.aprovacao_a_conferir as string) ?? null }
    }),
  }))
}

/** As que ficaram com o único pedido que podia ter feito, sem o órgão dizer qual arquivo tem: pode ter sido por fora. */
export async function entregasSemProva(tx: Tx, ctx: ContextoExec, f: { cliente_id?: string }) {
  const linhas = await tx`
    select o.*, c.nome as cliente, e.setor from entrega_obrigacao o
    join cliente c on c.escritorio_id = o.escritorio_id and c.id = o.cliente_id
    join execucao e on e.escritorio_id = o.escritorio_id and e.id = o.execucao_id
    where o.autoria_sem_prova and (${f.cliente_id ?? null}::text is null or o.cliente_id = ${f.cliente_id ?? null}) order by o.criado_em desc limit 200`
  return linhas
    .filter((l) => autorizarFerramenta(ctx, CONFIRMA_AUTORIA, alvoDe(l), 'ler').permitido)
    .map((l) => ({ entrega_id: l.id as string, cliente_id: l.cliente_id as string, cliente: l.cliente as string, obrigacao: l.obrigacao as string, periodo: l.periodo as string, recibo: l.recibo as string, hash_arquivo: l.hash_arquivo as string, execucao_id: l.execucao_id as string, aprovacao_a_conferir: l.aprovacao_a_conferir as string | null }))
}

/** Uma pessoa diz de quem foi a entrega: um dos pedidos candidatos, ou ninguém da Heild (`por_fora`). */
export async function confirmarAutoria(tx: Tx, eventos: Pick<PortaEventos, 'gravar'>, ctx: ContextoExec, d: { entrega_id: string; execucao_id?: string; por_fora?: true; observacao?: string }) {
  if (ctx.ator.tipo !== 'pessoa') throw new ErroRegra('SO_PESSOA', 'Só uma pessoa diz de quem foi a entrega.')
  if (Boolean(d.execucao_id) === Boolean(d.por_fora)) throw new ErroRegra('ENTRADA_INVALIDA', 'Diga de qual pedido foi a entrega, ou que foi feita por fora.', 'execucao_id')
  const [p] = await tx`select * from entrega_a_confirmar where id = ${d.entrega_id} for update`
  if (!p) throw new ErroRegra('ENTREGA_INEXISTENTE', 'Entrega não encontrada.', 'entrega_id')
  const dec = autorizarFerramenta(ctx, CONFIRMA_AUTORIA, alvoDe(p))
  if (!dec.permitido) throw new ErroPermissao(CONFIRMA_AUTORIA.nome, dec.motivo)
  if (p.confirmada_em) throw new ErroRegra('JA_CONFIRMADA', 'Alguém já disse de quem foi esta entrega.', 'entrega_id')
  const de = (p.candidatos as CandidatoDaEntrega[]).find((c) => c.execucao_id === d.execucao_id)
  if (d.execucao_id && !de) throw new ErroRegra('NAO_E_CANDIDATO', 'Este pedido não é um dos que podem ter feito a entrega.', 'execucao_id')
  if (de && desmentido(p.hash_do_orgao as string | null, de)) throw new ErroRegra('ARQUIVO_NAO_CONFERE', 'O arquivo que o órgão tem não é o deste pedido: ele não fez esta entrega. Se nenhum outro pedido confere, diga que foi feita por fora.', 'execucao_id')
  const quem = ctx.ator.perfil.usuario_id
  // Quem aprovou só vale como aprovação se o cartão diz isso; a palavra de quem atesta fica à parte.
  const [cartao] = de?.cartao_id ? await tx`select decidido_por, aprovacao_a_conferir from cartao_aprovacao where id = ${de.cartao_id} and status in ('aprovado', 'editado_e_aprovado')` : []
  await tx`
    insert into entrega_obrigacao (escritorio_id, cliente_id, obrigacao, periodo, recibo, hash_arquivo, execucao_id, cartao_id, aprovado_por, aprovacao_a_conferir, atestada_por)
    values (${ctx.escritorio_id}, ${p.cliente_id}, ${p.obrigacao}, ${p.periodo}, ${p.recibo}, ${de?.hash_arquivo ?? p.hash_do_orgao}, ${de?.execucao_id ?? null}, ${de?.cartao_id ?? null}, ${cartao?.decidido_por ?? null}, ${cartao?.aprovacao_a_conferir ?? null}, ${quem})
    on conflict (escritorio_id, cliente_id, obrigacao, periodo) do nothing`
  await tx`update entrega_a_confirmar set confirmada_em = now(), confirmada_por = ${quem}, execucao_id = ${de?.execucao_id ?? null}, observacao = ${d.observacao ?? null} where id = ${p.id}`
  await eventos.gravar(tx, ctx, {
    nome: CONFIRMA_AUTORIA.nome, ferramenta: CONFIRMA_AUTORIA.nome, nivel: 'executar', resultado: 'ok', cliente_id: p.cliente_id, setor: p.setor, resultado_ref: p.id, ...(de ? { execucao_id: de.execucao_id, aprovacao_id: de.cartao_id } : {}),
    texto: `${nomeDoAtor(ctx.ator)} confirmou que a ${p.obrigacao as string} ${p.periodo as string} (recibo ${p.recibo as string}) ${de ? 'foi a de um pedido da Heild' : 'foi feita por fora'}`,
    argumentos_resumo: { execucao_id: de?.execucao_id ?? null, por_fora: !de, observacao: d.observacao ?? null },
  })
  return { entrega_id: p.id as string, execucao_id: de?.execucao_id ?? null, por_fora: !de }
}

import { alvoDoCartao, comBanco, registrarEvento, type Contexto, type Registro } from '@heild/dominio'
import { cancelarCartao } from '@heild/processos'
import { paraJson, type Tx } from '../banco/pg.ts'
import { BancoServidor } from './banco-servidor.ts'
import { gravarEventos } from './cadeia.ts'
import { naDecisaoDoCartao } from './cartao.ts'

/**
 * Os cartões que o sistema pediu (a régua) e que perderam o motivo ou o prazo, pela porta única da fundação
 * (`cancelarCartao`, `naDecisaoDoCartao`). Só os do sistema e ainda pendentes: o pedido de uma pessoa ou de
 * um integrante só muda pela decisão.
 */
const SISTEMA: Contexto = { ator: { tipo: 'sistema', nome: 'Financeiro' }, origem: 'job' }

/** O evento na cadeia, na transação do fato, com o setor, o cliente e a ferramenta do cartão. */
async function registrar(tx: Tx, escritorio_id: string, aprovacao_id: string, e: Omit<Parameters<typeof registrarEvento>[2], 'id'>) {
  const bs = new BancoServidor(escritorio_id)
  comBanco(bs, () => bs.transacao((t) => registrarEvento(t, SISTEMA, e)))
  const [g] = await gravarEventos(tx, escritorio_id, bs.escritas.map((x) => x.linha!) as Registro[], { sessao_auth_id: null, idempotencia_chave: null, aprovacao_id })
  return String(g!.id)
}

const pendentes = (tx: Tx, escritorio_id: string, ids: string[]) =>
  tx`select * from cartao_aprovacao where escritorio_id = ${escritorio_id} and id = any(${ids}) and status = 'pendente' and pedido_por_tipo = 'sistema' order by id for update`

/** Cancela os que perderam o motivo (a cobrança foi paga, virou acordo, a régua andou). Devolve os cartões como ficaram. */
export async function cancelarCartoesDoSistema(tx: Tx, escritorio_id: string, cartao_ids: string[], motivo: string): Promise<Record<string, unknown>[]> {
  if (!cartao_ids.length) return []
  const ids = (await pendentes(tx, escritorio_id, cartao_ids)).map((c) => c.id as string)
  for (const cartao_id of ids) {
    await cancelarCartao(tx as never, { gravar: (_tx, _ctx, e) => registrar(tx, escritorio_id, cartao_id, { nome: e.nome, ferramenta: e.ferramenta, texto: e.texto, cliente_id: e.cliente_id ?? null, setor_id: e.setor ?? null, resultado_ref: e.resultado_ref ?? null }) }, { ...SISTEMA, escritorio_id } as never, { cartao_id, motivo })
  }
  return ids.length ? (await tx`select * from cartao_aprovacao where escritorio_id = ${escritorio_id} and id = any(${ids}) order by id`).map((l) => paraJson(l)) : []
}

/** Os que passaram do prazo, em `agora`, sem decisão ficam `expirado`. Devolve, destes ids, todos os que expiraram. */
export async function vencerCartoesDoSistema(tx: Tx, escritorio_id: string, cartao_ids: string[], agora: Date): Promise<string[]> {
  if (!cartao_ids.length) return []
  const vencidos = (await pendentes(tx, escritorio_id, cartao_ids)).filter((c) => c.expira_em && new Date(c.expira_em as string) < agora)
  if (vencidos.length) {
    await naDecisaoDoCartao(tx as never, () => tx`update cartao_aprovacao set status = 'expirado' where escritorio_id = ${escritorio_id} and id = any(${vencidos.map((c) => c.id as string)})`)
    for (const c of vencidos) {
      const alvo = alvoDoCartao(c)
      await registrar(tx, escritorio_id, c.id as string, { nome: 'aprovacao.expirar', ferramenta: c.ferramenta as string, texto: 'O prazo de um cartão da régua passou sem decisão.', cliente_id: alvo.cliente_id, setor_id: alvo.setor_id, resultado_ref: c.id as string })
    }
  }
  return (await tx`select id from cartao_aprovacao where escritorio_id = ${escritorio_id} and id = any(${cartao_ids}) and status = 'expirado'`).map((c) => c.id as string)
}

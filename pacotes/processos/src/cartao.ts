import { alvoDoCartao } from '@heild/dominio'
import type { Tx } from './banco.ts'
import { ErroPermissao, ErroRegra, nomeDoAtor, type ContextoExec } from './contexto.ts'
import type { PortaEventos } from './eventos.ts'

/**
 * O estado do cartão de aprovação só muda numa escrita marcada (`heild.cartao = 'decisao'`): o gatilho
 * `cartao_so_pela_decisao` recusa todo o resto. Quem decide, expira ou cancela em SQL próprio passa por
 * aqui. A marca volta ao que era assim que a escrita termina, também quando ela falha.
 */
export async function naDecisaoDoCartao<T>(tx: Tx, escrever: () => Promise<T>): Promise<T> {
  const [antes] = await tx`select coalesce(current_setting('heild.cartao', true), '') as marca`
  await tx`select set_config('heild.cartao', 'decisao', true)`
  const voltar = () => tx`select set_config('heild.cartao', ${String(antes!.marca)}, true)`
  let r: T
  try {
    r = await escrever()
  } catch (e) {
    // Se o erro foi do banco, a transação já não aceita comando e a marca some com ela.
    await voltar().catch(() => {})
    throw e
  }
  await voltar()
  return r
}

/**
 * Cancela um cartão pendente quando o fato que o originou deixou de existir (a cobrança foi paga, o
 * contrato encerrou). Só o sistema ou quem pediu, com motivo, na transação do fato. O cartão fica:
 * vira `cancelado`, com o motivo no comentário e um evento. O de execução não se cancela por aqui, porque
 * a execução ficaria esperando: quem a encerra é o motor.
 */
export async function cancelarCartao(tx: Tx, eventos: Pick<PortaEventos, 'gravar'>, ctx: ContextoExec, p: { cartao_id: string; motivo: string }): Promise<{ evento_id: string }> {
  const motivo = p.motivo.trim()
  if (!motivo) throw new ErroRegra('MOTIVO_OBRIGATORIO', 'Cancelar um cartão exige o motivo.')
  const [c] = await tx`select * from cartao_aprovacao where id = ${p.cartao_id} for update`
  if (!c) throw new ErroRegra('CARTAO_INEXISTENTE', 'Cartão não encontrado.')
  const a = ctx.ator
  const pediu =
    a.tipo === 'sistema' ||
    (a.tipo === 'integrante' && c.pedido_por_tipo === 'integrante' && c.pedido_por_id === a.id) ||
    (a.tipo === 'pessoa' && c.pedido_por_tipo === 'usuario' && c.pedido_por_id === a.perfil.usuario_id)
  if (!pediu) throw new ErroPermissao('aprovacao.cancelar', 'Só o sistema ou quem pediu cancela um cartão. Quem decide recusa.')
  if (c.status !== 'pendente') throw new ErroRegra('CARTAO_DECIDIDO', `Este cartão já está ${String(c.status).replaceAll('_', ' ')}.`)
  if (c.execucao_id) throw new ErroRegra('CARTAO_DE_EXECUCAO', 'Este cartão é de uma execução: encerre a execução.')
  await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'cancelado', comentario = ${motivo} where id = ${c.id}`)
  const alvo = alvoDoCartao(c)
  const evento_id = await eventos.gravar(tx, ctx, {
    // A ferramenta é a do cartão: quem lê o evento é quem lê o assunto dele.
    nome: 'aprovacao.cancelar', ferramenta: c.ferramenta, nivel: 'executar', resultado: 'ok',
    texto: `${nomeDoAtor(a)} cancelou o cartão "${c.resumo_humano}": ${motivo}`,
    cliente_id: alvo.cliente_id, setor: alvo.setor_id, aprovacao_id: c.id, resultado_ref: c.id,
  })
  return { evento_id }
}

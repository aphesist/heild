import { paraJson, type Tx } from '../banco/pg.ts'

/**
 * Cancela cartões que o sistema pediu e que perderam o motivo (a cobrança foi paga, virou acordo, a
 * régua andou). Só os do sistema e ainda pendentes: o pedido de uma pessoa ou de um integrante só
 * muda pela decisão. É o único lugar, fora da decisão, que muda o estado de um cartão do executor.
 */
export async function cancelarCartoesDoSistema(tx: Tx, escritorio_id: string, cartao_ids: string[], motivo: string): Promise<Record<string, unknown>[]> {
  if (!cartao_ids.length) return []
  const linhas = await tx`update cartao_aprovacao set status = 'cancelado', comentario = ${motivo}
    where escritorio_id = ${escritorio_id} and id = any(${cartao_ids}) and status = 'pendente' and pedido_por_tipo = 'sistema' returning *`
  return linhas.map((l) => paraJson(l))
}

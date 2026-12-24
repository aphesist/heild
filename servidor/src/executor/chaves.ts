import { z } from 'zod'
import { gravarNoEscritorio, type Sql, type Tx } from '../banco/pg.ts'
import type { Sessao } from '../auth/sessao.ts'
import { ErroApi } from './erro.ts'

/** O cabeçalho `Idempotency-Key`: uma chave por comando, dita por quem pede. */
export const ChaveIdempotencia = z.string().min(8).max(200).regex(/^[A-Za-z0-9_.:-]+$/)

export const EntradaEncerrarPedido = z.strictObject({ chave: ChaveIdempotencia })

/** Ocupa a chave na transação do pedido. `false`: ela já era de outro pedido, que terminou (o insert espera por ele). */
export async function ocuparChave(tx: Tx, s: Sessao, chave: string, ferramenta: string, hash: string): Promise<boolean> {
  const novo = await tx`insert into idempotencia (escritorio_id, chave, ferramenta, hash_argumentos, usuario_id)
    values (${s.claims.escritorio_id}, ${chave}, ${ferramenta}, ${hash}, ${s.claims.sub}) on conflict do nothing returning chave`.catch((e: { code?: string }) => {
    // A primeira tentativa ainda não terminou, e pode gravar: quem repete não pode ler uma recusa.
    if (e.code === '55P03') throw new ErroApi('PEDIDO_EM_ANDAMENTO')
    throw e
  })
  return novo.length > 0
}

/**
 * A resposta de um pedido se perdeu, e quem pediu não quer repeti-lo: ele gravou? Se não gravou, a chave fica
 * encerrada na mesma transação, e o pedido que ainda estivesse a caminho é recusado (`CHAVE_REUSADA`). Assim o "não
 * gravou" continua verdade depois. Só responde pela chave de quem pergunta.
 */
export async function encerrarPedido(sql: Sql, s: Sessao, chave: string): Promise<{ gravado: boolean }> {
  const { escritorio_id, sub } = s.claims
  return gravarNoEscritorio(sql, { sub, escritorio_id }, async (tx) => {
    if (await ocuparChave(tx, s, chave, 'pedidos.encerrar', 'encerrado')) return { gravado: false }
    const [antes] = await tx`select usuario_id, status_http from idempotencia where escritorio_id = ${escritorio_id} and chave = ${chave}`
    if (!antes || antes.usuario_id !== sub) throw new ErroApi('NAO_ENCONTRADO', { campo: 'chave', mensagem: 'Não encontrei este pedido.' })
    return { gravado: Number(antes.status_http) === 200 }
  })
}

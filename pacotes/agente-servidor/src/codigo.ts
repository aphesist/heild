import { createHmac } from 'node:crypto'

/**
 * Código de instalação de uso único (1 h). O código é DERIVADO do id da linha com o segredo do
 * servidor: o banco guarda só o HMAC do código, nunca o código, e a resposta idempotente da
 * ferramenta guarda só o id (o mesmo pedido repetido recebe o mesmo código).
 */
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const VALIDADE_CODIGO_MS = 60 * 60_000

const hmac = (segredo: string, texto: string) => createHmac('sha256', segredo).update(texto).digest()

/** 8 caracteres sem os que se confundem, `K7QH-2M9X` (40 bits; com limite por endereço e 1 h de vida). */
export function codigoDe(segredo: string, escritorioId: string, codigoId: string): string {
  const b = hmac(segredo, `codigo:${escritorioId}:${codigoId}`)
  const c = [...b.subarray(0, 8)].map((x) => ALFABETO[x % 32]).join('')
  return `${c.slice(0, 4)}-${c.slice(4)}`
}

export const normalizarCodigo = (codigo: string) => codigo.toUpperCase().replace(/[^A-Z0-9]/g, '')
export const hashDoCodigo = (segredo: string, codigo: string) => hmac(segredo, `hash:${normalizarCodigo(codigo)}`).toString('hex')

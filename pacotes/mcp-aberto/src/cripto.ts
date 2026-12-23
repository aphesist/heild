import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { jwtVerify, SignJWT } from 'jose'

/** Segredos do MCP aberto: aleatórios de 256 bits, guardados só como hash. */

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex')
export const novoSegredo = (prefixo: string) => `${prefixo}${randomBytes(32).toString('base64url')}`

/** Prefixos: um varredor de segredos reconhece, e o tipo errado é recusado antes do banco. */
export const PREFIXO = { acesso: 'hmcp_a_', renovacao: 'hmcp_r_', codigo: 'hmcp_c_', segredo: 'hmcp_s_', cliente: 'hmcp-app-' } as const
export const formato = (tipo: keyof typeof PREFIXO, v: unknown): v is string => typeof v === 'string' && v.startsWith(PREFIXO[tipo]) && /^[A-Za-z0-9_-]{43}$/.test(v.slice(PREFIXO[tipo].length))

export function iguais(a: string, b: string): boolean {
  const x = Buffer.from(sha256(a))
  const y = Buffer.from(sha256(b))
  return timingSafeEqual(x, y)
}

/** PKCE S256 (RFC 7636): verificador de 43 a 128 caracteres. */
export const desafioValido = (d: unknown): d is string => typeof d === 'string' && /^[A-Za-z0-9_-]{43}$/.test(d)
export function pkceConfere(verificador: unknown, desafio: string): boolean {
  if (typeof verificador !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verificador)) return false
  return iguais(createHash('sha256').update(verificador).digest('base64url'), desafio)
}

/**
 * O pedido de autorização viaja assinado no formulário (nada vai ao banco antes do login). Está
 * amarrado ao navegador que o abriu pelo cookie: é a defesa de CSRF do login e do consentimento.
 */
export interface PedidoAssinado {
  client_id: string
  retorno: string
  estado: string | null
  escopo: string
  desafio: string
  /** Hash do cookie do navegador. */
  navegador: string
  /** Só depois do login. */
  pessoa?: { escritorio_id: string; usuario_id: string; aal: 'aal1' | 'aal2'; auth_id: string | null }
}

const chave = (segredo: string) => createHmac('sha256', segredo).update('heild-mcp-consentimento-v1').digest()
const TIPO = 'heild-consentimento'

export const assinarPedido = (segredo: string, emissor: string, p: PedidoAssinado): Promise<string> =>
  new SignJWT({ p }).setProtectedHeader({ alg: 'HS256', typ: TIPO }).setIssuer(emissor).setAudience(TIPO).setIssuedAt().setExpirationTime('10m').sign(chave(segredo))

export async function abrirPedido(segredo: string, emissor: string, texto: unknown, cookie: string | undefined): Promise<PedidoAssinado | null> {
  if (typeof texto !== 'string' || !cookie) return null
  try {
    const { payload } = await jwtVerify(texto, chave(segredo), { issuer: emissor, audience: TIPO, typ: TIPO, algorithms: ['HS256'] })
    const p = payload.p as PedidoAssinado
    return iguais(p.navegador, sha256(cookie)) ? p : null
  } catch {
    return null
  }
}

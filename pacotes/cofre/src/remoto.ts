import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { ErroCofre, ServicoAutorizado, type CodigoCofre, type PedidoUso, type ResultadoUso, type UsoCofre, type UsoDoCofre } from './contrato.ts'

/**
 * O fio entre o worker e o processo do cofre (STACK 9: serviço à parte, rede privada). Só `usar`
 * passa por aqui. O token de serviço diz que é o worker; quem autoriza o uso é o próprio cofre, pela
 * política do conector e pelo termo da credencial.
 */
const b64 = z.base64()
const AutenticacaoFio = z.discriminatedUnion('forma', [
  z.object({ forma: z.literal('mtls') }).strict(),
  z.object({ forma: z.literal('bearer'), campo: z.string().max(40).optional() }).strict(),
  z.object({ forma: z.literal('cabecalho'), nome: z.string().max(60), campo: z.string().max(40).optional(), prefixo: z.string().max(40).optional() }).strict(),
  z.object({ forma: z.literal('basic'), usuario: z.string().max(40).optional(), senha: z.string().max(40).optional() }).strict(),
  z.object({ forma: z.literal('parametro'), onde: z.enum(['query', 'formulario']), nome: z.string().max(60), campo: z.string().max(40).optional() }).strict(),
  z.object({ forma: z.literal('oauth2_cliente'), url_token: z.url(), escopo: z.string().max(500).optional() }).strict(),
  z.object({ forma: z.literal('oauth2_renovacao'), url_token: z.url() }).strict(),
])
export const PedidoUsoFio = z
  .object({
    escritorio_id: z.string().min(1).max(80),
    credencial_id: z.string().min(1).max(80),
    conector: z.string().max(40),
    capacidade: z.string().max(80),
    servico: ServicoAutorizado,
    cliente_id: z.string().max(80).nullable(),
    uso: z.discriminatedUnion('tipo', [
      z.object({
        tipo: z.literal('https'),
        pedido: z.object({ metodo: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']), url: z.string().max(4000), cabecalhos: z.record(z.string(), z.string()).optional(), corpo_b64: b64.optional(), tempo_ms: z.number().int().positive().max(120_000).optional(), max_bytes: z.number().int().positive().max(50 * 1024 * 1024).optional() }).strict(),
        autenticacao: z.array(AutenticacaoFio).max(4),
      }).strict(),
      z.object({ tipo: z.literal('assinar_xml'), xml: z.string().max(5_000_000), id: z.string().max(121), algoritmo: z.enum(['rsa-sha1', 'rsa-sha256']).optional() }).strict(),
      z.object({ tipo: z.literal('verificar_hmac'), algoritmo: z.enum(['sha256', 'sha512']), mensagem_b64: b64, assinatura: z.string().max(200), codificacao: z.enum(['hex', 'base64']), campo: z.string().max(40).optional() }).strict(),
    ]),
  })
  .strict()

/** Do lado do cofre: desfaz o fio, usa e devolve. */
export async function atenderUso(cofre: UsoDoCofre, corpo: unknown): Promise<{ status: number; corpo: unknown }> {
  const v = PedidoUsoFio.safeParse(corpo)
  if (!v.success) return { status: 400, corpo: { codigo: 'CREDENCIAL_INCOMPATIVEL', mensagem: 'Pedido ao cofre fora do formato.' } }
  const { uso, ...resto } = v.data
  const real: UsoCofre =
    uso.tipo === 'https'
      ? { tipo: 'https', autenticacao: uso.autenticacao, pedido: { metodo: uso.pedido.metodo, url: uso.pedido.url, cabecalhos: uso.pedido.cabecalhos, tempo_ms: uso.pedido.tempo_ms, max_bytes: uso.pedido.max_bytes, ...(uso.pedido.corpo_b64 !== undefined ? { corpo: Buffer.from(uso.pedido.corpo_b64, 'base64') } : {}) } }
      : uso.tipo === 'assinar_xml'
        ? uso
        : { tipo: 'verificar_hmac', algoritmo: uso.algoritmo, mensagem: Buffer.from(uso.mensagem_b64, 'base64'), assinatura: uso.assinatura, codificacao: uso.codificacao, campo: uso.campo }
  try {
    const r = await cofre.usar({ ...resto, uso: real })
    if ('corpo' in r) return { status: 200, corpo: { status: r.status, cabecalhos: r.cabecalhos, corpo_b64: Buffer.from(r.corpo).toString('base64') } }
    return { status: 200, corpo: r }
  } catch (e) {
    const erro = e instanceof ErroCofre ? e : new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não conseguiu usar a credencial.')
    return { status: 422, corpo: { codigo: erro.codigo, mensagem: erro.message } }
  }
}

export function tokenDeServicoConfere(autorizacao: string | undefined, esperado: string): boolean {
  const veio = Buffer.from(autorizacao?.startsWith('Bearer ') ? autorizacao.slice(7) : '')
  const certo = Buffer.from(esperado)
  return certo.length >= 32 && veio.length === certo.length && timingSafeEqual(veio, certo)
}

/** O cofre visto pelo worker. */
export class CofreRemoto implements UsoDoCofre {
  private readonly url: string
  private readonly token: string
  constructor(o: { url: string; token: string }) {
    if (o.token.length < 32) throw new Error('O token de serviço do cofre precisa de pelo menos 32 caracteres.')
    this.url = o.url.replace(/\/$/, '')
    this.token = o.token
  }
  async usar<U extends UsoCofre>(p: PedidoUso<U>): Promise<ResultadoUso<U>> {
    const u: UsoCofre = p.uso
    const uso =
      u.tipo === 'https'
        ? { ...u, pedido: { ...u.pedido, corpo: undefined, ...(u.pedido.corpo !== undefined ? { corpo_b64: Buffer.from(u.pedido.corpo as string).toString('base64') } : {}) } }
        : u.tipo === 'verificar_hmac'
          ? { ...u, mensagem: undefined, mensagem_b64: Buffer.from(u.mensagem).toString('base64') }
          : u
    const tempo = (u.tipo === 'https' ? (u.pedido.tempo_ms ?? 30_000) : 10_000) + 10_000
    let r: Response
    let corpo: any
    try {
      r = await fetch(`${this.url}/interno/v1/usar`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` }, body: JSON.stringify({ ...p, uso }), signal: AbortSignal.timeout(tempo), redirect: 'error' })
      corpo = await r.json()
    } catch {
      throw new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não respondeu.')
    }
    if (r.status !== 200) throw new ErroCofre((typeof corpo?.codigo === 'string' ? corpo.codigo : 'COFRE_INDISPONIVEL') as CodigoCofre, typeof corpo?.mensagem === 'string' ? corpo.mensagem : 'O cofre não respondeu.')
    if (u.tipo === 'https') return { status: corpo.status, cabecalhos: corpo.cabecalhos, corpo: new Uint8Array(Buffer.from(corpo.corpo_b64, 'base64')) } as ResultadoUso<U>
    return corpo as ResultadoUso<U>
  }
}

/** Processo sem cofre configurado: toda tentativa de uso falha com frase clara, e nada mais quebra. */
export const cofreAusente: UsoDoCofre = {
  usar: () => Promise.reject(new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não está configurado neste ambiente.')),
}

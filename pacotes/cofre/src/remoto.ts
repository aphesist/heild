import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { Cofre } from './cofre.ts'
import { CHAMADORES, ErroCofre, NomeEventoNfe, type Chamador, type CodigoCofre, type Confirmacao, type PedidoUso, type ResultadoUso, type UsoCofre, type UsoDoCofre } from './contrato.ts'

/**
 * O fio entre quem usa e o processo do cofre (STACK 9: serviço à parte, rede privada). Só `usar` e
 * `confirmar` passam por aqui. Cada processo tem o próprio token, que diz quem ele é e o que pode pedir; o resto
 * (serviço, endereço, autenticação, cartão) o cofre decide pela política e pelo banco.
 */
const b64 = z.base64()
const TETO_DA_RESPOSTA = 20 * 1024 * 1024
export const PedidoUsoFio = z
  .object({
    escritorio_id: z.string().min(1).max(80),
    credencial_id: z.string().min(1).max(80),
    conector: z.string().max(40),
    capacidade: z.string().max(80),
    conexao_id: z.string().min(1).max(80),
    cliente_id: z.string().max(80).nullable(),
    cartao_id: z.string().max(80).nullish(),
    entrada: z.record(z.string().max(80), z.unknown()).nullish(),
    uso: z.discriminatedUnion('tipo', [
      z.object({
        tipo: z.literal('https'),
        pedido: z.object({ metodo: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']), url: z.string().max(4000), cabecalhos: z.record(z.string(), z.string()).optional(), corpo_b64: b64.optional(), tempo_ms: z.number().int().positive().max(120_000).optional(), max_bytes: z.number().int().positive().max(TETO_DA_RESPOSTA).optional() }).strict(),
      }).strict(),
      z.object({ tipo: z.literal('assinar_evento_nfe'), evento: z.object({ nome: NomeEventoNfe, chave: z.string().max(44), justificativa: z.string().max(255).nullable() }).strict() }).strict(),
      z.object({ tipo: z.literal('verificar_hmac'), mensagem_b64: b64, assinatura: z.string().max(200) }).strict(),
    ]),
  })
  .strict()

const ConfirmacaoFio = z.object({ escritorio_id: z.string().min(1).max(80), credencial_id: z.string().min(1).max(80), conector: z.string().max(40), capacidade: z.string().max(80), cartao_id: z.string().max(80).nullish() }).strict()
const recusa = (e: unknown, frase: string) => {
  const erro = e instanceof ErroCofre ? e : new ErroCofre('COFRE_INDISPONIVEL', frase)
  return { status: 422, corpo: { codigo: erro.codigo, mensagem: erro.message } }
}
const FORA_DO_FORMATO = { status: 400, corpo: { codigo: 'CREDENCIAL_INCOMPATIVEL', mensagem: 'Pedido ao cofre fora do formato.' } }

export async function atenderConfirmacao(cofre: Pick<Cofre, 'confirmar'>, corpo: unknown, quem: Chamador): Promise<{ status: number; corpo: unknown }> {
  const v = ConfirmacaoFio.safeParse(corpo)
  if (!v.success) return FORA_DO_FORMATO
  try {
    await cofre.confirmar(v.data, quem)
    return { status: 200, corpo: { ok: true } }
  } catch (e) {
    return recusa(e, 'O cofre não anotou a confirmação.')
  }
}

/** Do lado do cofre: desfaz o fio, usa e devolve. */
export async function atenderUso(cofre: Pick<Cofre, 'usar'>, corpo: unknown, quem: Chamador): Promise<{ status: number; corpo: unknown }> {
  const v = PedidoUsoFio.safeParse(corpo)
  if (!v.success) return FORA_DO_FORMATO
  const { uso, ...resto } = v.data
  const real: UsoCofre =
    uso.tipo === 'https'
      ? { tipo: 'https', pedido: { metodo: uso.pedido.metodo, url: uso.pedido.url, cabecalhos: uso.pedido.cabecalhos, tempo_ms: uso.pedido.tempo_ms, max_bytes: uso.pedido.max_bytes, ...(uso.pedido.corpo_b64 !== undefined ? { corpo: Buffer.from(uso.pedido.corpo_b64, 'base64') } : {}) } }
      : uso.tipo === 'assinar_evento_nfe'
        ? uso
        : { tipo: 'verificar_hmac', mensagem: Buffer.from(uso.mensagem_b64, 'base64'), assinatura: uso.assinatura }
  try {
    const r = await cofre.usar({ ...resto, uso: real }, quem)
    if ('corpo' in r) return { status: 200, corpo: { status: r.status, cabecalhos: r.cabecalhos, corpo_b64: Buffer.from(r.corpo).toString('base64') } }
    return { status: 200, corpo: r }
  } catch (e) {
    return recusa(e, 'O cofre não conseguiu usar a credencial.')
  }
}

const confere = (veio: Buffer, esperado: string) => {
  const certo = Buffer.from(esperado)
  return certo.length >= 32 && veio.length === certo.length && timingSafeEqual(veio, certo)
}

/** De quem é este token. Compara com todos, sem parar no primeiro que casa. */
export function chamadorDoToken(autorizacao: string | undefined, tokens: Partial<Record<Chamador['nome'], string>>): Chamador | null {
  const veio = Buffer.from(autorizacao?.startsWith('Bearer ') ? autorizacao.slice(7) : '')
  let quem: Chamador | null = null
  for (const [nome, token] of Object.entries(tokens)) if (token && confere(veio, token)) quem = CHAMADORES[nome as Chamador['nome']]
  return quem
}

/** Os tokens da porta interna: compridos, e um diferente para cada processo. */
export function conferirTokens(tokens: Partial<Record<Chamador['nome'], string>>) {
  const usados = Object.values(tokens).filter(Boolean)
  if (!usados.length || usados.some((t) => t.length < 32)) throw new Error('Os tokens de serviço do cofre (HEILD_COFRE_TOKEN_WORKER e HEILD_COFRE_TOKEN_API) precisam de pelo menos 32 caracteres.')
  if (new Set(usados).size !== usados.length) throw new Error('O worker e a API precisam de tokens diferentes no cofre: cada um pode pedir coisas diferentes.')
}

/** O cofre visto por quem usa (worker ou API). */
export class CofreRemoto implements UsoDoCofre {
  private readonly url: string
  readonly #token: string
  constructor(o: { url: string; token: string }) {
    if (o.token.length < 32) throw new Error('O token de serviço do cofre precisa de pelo menos 32 caracteres.')
    this.url = o.url.replace(/\/$/, '')
    this.#token = o.token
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
    const corpo = await this.#pedir('usar', { ...p, uso }, tempo)
    if (u.tipo === 'https') return { status: corpo.status, cabecalhos: corpo.cabecalhos, corpo: new Uint8Array(Buffer.from(corpo.corpo_b64, 'base64')) } as ResultadoUso<U>
    return corpo as ResultadoUso<U>
  }

  async confirmar(p: Confirmacao): Promise<void> {
    await this.#pedir('confirmar', p, 10_000)
  }

  async #pedir(oque: 'usar' | 'confirmar', dados: object, tempo: number): Promise<any> {
    let r: Response
    let corpo: any
    try {
      r = await fetch(`${this.url}/interno/v1/${oque}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.#token}` }, body: JSON.stringify(dados), signal: AbortSignal.timeout(tempo), redirect: 'error' })
      corpo = await r.json()
    } catch {
      throw new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não respondeu.')
    }
    if (r.status !== 200) throw new ErroCofre((typeof corpo?.codigo === 'string' ? corpo.codigo : 'COFRE_INDISPONIVEL') as CodigoCofre, typeof corpo?.mensagem === 'string' ? corpo.mensagem : 'O cofre não respondeu.')
    return corpo
  }
}

/** Processo sem cofre, ou com ele mal configurado: só quem precisa do cofre falha, com o que fazer. Nada mais quebra. */
export const semCofre = (motivo: string): UsoDoCofre => ({ usar: () => Promise.reject(new ErroCofre('COFRE_INDISPONIVEL', motivo)), confirmar: () => Promise.reject(new ErroCofre('COFRE_INDISPONIVEL', motivo)) })
export const cofreAusente = semCofre('O cofre não está configurado neste ambiente: defina HEILD_COFRE_URL e HEILD_COFRE_TOKEN neste processo.')

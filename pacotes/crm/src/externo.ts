import { createHmac, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { z } from 'zod'

/**
 * A porta para fora, na MESMA forma do contrato dos conectores da BE-E4A
 * (`pacotes/conectores/src/contrato.ts` e `pacotes/cofre/src/contrato.ts`): `x.http` com
 * `autenticacao` declarada, `ItemBruto`, `verificar`/`extrair` do webhook e `ErroConector`. Quando a
 * estrutura entrar, os adaptadores viram `definirConector({...})` e este arquivo sai; até lá, o
 * segredo vem do ambiente (`segredosDoAmbiente`) e o adaptador nunca o vê.
 */
export type CodigoConector = 'INDISPONIVEL' | 'CREDENCIAL' | 'LIMITE_EXTERNO' | 'ESQUEMA_EXTERNO' | 'RECUSADO' | 'CONEXAO_INATIVA' | 'ENTRADA_INVALIDA'

export class ErroConector extends Error {
  readonly codigo: CodigoConector
  readonly tentar_de_novo_em: Date | null
  readonly codigo_externo: string | null
  constructor(codigo: CodigoConector, mensagem: string, o: { tentar_de_novo_em?: Date | null; codigo_externo?: string | null } = {}) {
    super(mensagem)
    this.name = 'ErroConector'
    this.codigo = codigo
    this.tentar_de_novo_em = o.tentar_de_novo_em ?? null
    this.codigo_externo = o.codigo_externo ?? null
  }
}
/** O pedido saiu e a resposta não voltou: não se sabe se o efeito aconteceu. Nunca se repete às cegas. */
export class ErroEmDuvida extends ErroConector {
  constructor(mensagem: string) {
    super('INDISPONIVEL', mensagem)
    this.name = 'ErroEmDuvida'
  }
}

/**
 * O passo final do envio. Erro 5xx não diz se a mensagem saiu: o fornecedor pode ter mandado e caído ao
 * responder. Só o código que garante a recusa, lido antes daqui, volta para a fila; o resto é dúvida.
 */
export function duvidaNoEnvio(r: RespostaHttps) {
  if (r.status >= 500) throw new ErroEmDuvida(`O fornecedor respondeu ${r.status} ao envio: não dá para saber se a mensagem saiu.`)
}
/** Falha antes do passo final nunca é dúvida: nada saiu, e pode tentar de novo. */
export async function antesDeEnviar<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ErroEmDuvida || (e instanceof ErroConector && e.codigo === 'ESQUEMA_EXTERNO')) throw new ErroConector('INDISPONIVEL', e.message, { codigo_externo: e.codigo_externo })
    throw e
  }
}

export type Autenticacao = { forma: 'bearer'; campo?: string } | { forma: 'cabecalho'; nome: string; campo?: string; prefixo?: string } | { forma: 'oauth2_renovacao'; url_token: string }

export interface PedidoHttps {
  metodo: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  url: string
  cabecalhos?: Record<string, string>
  corpo?: string | Uint8Array
  tempo_ms?: number
  max_bytes?: number
}
export interface RespostaHttps {
  status: number
  cabecalhos: Record<string, string>
  corpo: Uint8Array
}

export interface ContextoCanal {
  readonly escritorio_id: string
  readonly conexao_id: string
  readonly configuracao: Record<string, unknown>
  agora(): Date
  http(p: PedidoHttps & { autenticacao?: Autenticacao[] }): Promise<RespostaHttps>
}

export interface ItemBruto {
  id_externo: string
  tipo: string
  conteudo: string
  metadados?: Record<string, unknown>
}
export interface PedidoWebhook {
  cabecalhos: Record<string, string>
  corpo: Uint8Array
  recebido_em: Date
}
export type ConferirHmac = (o: { algoritmo: 'sha256' | 'sha512'; mensagem: Uint8Array; assinatura: string; codificacao: 'hex' | 'base64'; campo?: string }) => Promise<boolean>

/* ---------- Segredos ---------- */

/** Quem guarda o segredo de canal. Hoje, o ambiente; com a BE-E4A, o cofre (`credencial_id`). */
export interface PortaSegredos {
  obter(dono: string, campo: string): Promise<string | null>
}
/** `HEILD_SEGREDO_<DONO>_<CAMPO>`: WHATSAPP_WEB_API_KEY, WHATSAPP_CLOUD_APP_SECRET, CANAL_<ID>_TOKEN... */
export const segredosDoAmbiente = (env: Record<string, string | undefined> = process.env): PortaSegredos => ({
  obter: async (dono, campo) => env[`HEILD_SEGREDO_${`${dono}_${campo}`.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`] || null,
})

export async function conferirHmac(segredos: PortaSegredos, dono: string, o: Parameters<ConferirHmac>[0]): Promise<boolean> {
  const chave = await segredos.obter(dono, o.campo ?? 'hmac')
  if (!chave) return false
  const certo = createHmac(o.algoritmo, chave).update(o.mensagem).digest()
  const veio = Buffer.from(o.assinatura, o.codificacao)
  return veio.length === certo.length && timingSafeEqual(veio, certo)
}

/* ---------- HTTP ---------- */

export type Buscar = (url: string, init: RequestInit) => Promise<Response>

interface OpcoesHttp {
  hosts: string[]
  segredos: PortaSegredos
  /** Donos do segredo, na ordem: o do canal e, se o conector permitir, o da plataforma. */
  donos: string[]
  buscar?: Buscar
  /**
   * Exceção declarada ao HTTPS: os `host:porta` da rede privada com que este conector pode falar http
   * (`HEILD_HOSTS_INTERNOS`). Só o `wa-gateway` usa. Fora da lista, em endereço público ou sem credencial
   * no pedido, é recusado.
   */
  hosts_internos?: string[]
  /** Os endereços IP de um nome. Sem isto, o DNS do sistema. */
  resolver?: (nome: string) => Promise<string[]>
}

const privados = new BlockList()
for (const [rede, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8]] as const) privados.addSubnet(rede, bits, 'ipv4')
privados.addSubnet('fc00::', 7, 'ipv6')
privados.addAddress('::1', 'ipv6')
export const ipPrivado = (ip: string) => {
  const v = isIP(ip)
  return v !== 0 && privados.check(ip, v === 6 ? 'ipv6' : 'ipv4')
}
export const hostsInternosDoAmbiente = (env: Record<string, string | undefined> = process.env) => (env.HEILD_HOSTS_INTERNOS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)

const TokenOAuth = z.looseObject({ access_token: z.string().min(1), expires_in: z.number().positive() })
const tokens = new Map<string, { token: string; ate: number }>()

/** O executor HTTP do ambiente: lista fechada de hosts, sem seguir redirecionamento, com tetos. */
export function criarHttp(o: OpcoesHttp): ContextoCanal['http'] {
  const resolver = o.resolver ?? (async (nome: string) => (await lookup(nome, { all: true })).map((x) => x.address))
  /** http só na exceção declarada: host na lista, todos os endereços dele privados e a chave no pedido. */
  const conferirInterno = async (url: URL, com_chave: boolean) => {
    if (url.protocol !== 'http:' || !o.hosts_internos?.length) throw new ErroConector('RECUSADO', 'Só HTTPS.')
    if (!o.hosts_internos.includes(url.host)) throw new ErroConector('RECUSADO', `Só HTTPS: ${url.host} não está em HEILD_HOSTS_INTERNOS.`)
    if (!com_chave) throw new ErroConector('CREDENCIAL', 'Pedido à rede interna sem a chave da API.')
    const nome = url.hostname.replace(/^\[|\]$/g, '')
    const ips = isIP(nome) ? [nome] : await resolver(nome).catch(() => [])
    if (!ips.length) throw new ErroConector('INDISPONIVEL', `${url.host} não respondeu (nome não encontrado).`)
    if (!ips.every(ipPrivado)) throw new ErroConector('RECUSADO', `Só HTTPS: ${url.host} não é da rede privada.`)
  }
  const buscar = o.buscar ?? ((u, i) => fetch(u, i))
  const segredo = async (campo: string) => {
    for (const d of o.donos) {
      const v = await o.segredos.obter(d, campo)
      if (v) return v
    }
    throw new ErroConector('CREDENCIAL', `Falta a credencial do canal (${campo}).`)
  }
  const pedir = async (p: PedidoHttps, cabecalhos: Record<string, string>): Promise<RespostaHttps> => {
    const url = new URL(p.url)
    if (!o.hosts.includes(url.host)) throw new ErroConector('RECUSADO', `Host fora da lista do conector: ${url.host}.`)
    if (url.protocol !== 'https:') await conferirInterno(url, Object.keys(cabecalhos).length > 0)
    let r: Response
    try {
      r = await buscar(p.url, { method: p.metodo, headers: { ...p.cabecalhos, ...cabecalhos }, body: p.corpo as BodyInit | undefined, redirect: 'manual', signal: AbortSignal.timeout(Math.min(p.tempo_ms ?? 30_000, 120_000)) })
    } catch (e) {
      const causa = (e as { cause?: { code?: string } }).cause?.code ?? (e as { name?: string }).name ?? ''
      // Recusou a conexão ou não achou o host: o pedido não saiu. O resto (tempo, corte) fica em dúvida.
      if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH/.test(causa)) throw new ErroConector('INDISPONIVEL', `${url.host} não respondeu (${causa}).`)
      throw new ErroEmDuvida(`${url.host} não respondeu a tempo.`)
    }
    if (r.status >= 300 && r.status < 400) throw new ErroConector('RECUSADO', `${url.host} tentou redirecionar.`)
    const teto = p.max_bytes ?? 10 * 1024 * 1024
    const partes: Uint8Array[] = []
    let total = 0
    try {
      for await (const parte of (r.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
        total += parte.length
        if (total > teto) throw new ErroConector('RECUSADO', `Resposta de ${url.host} passou de ${teto} bytes.`)
        partes.push(parte)
      }
    } catch (e) {
      throw e instanceof ErroConector ? e : new ErroEmDuvida(`${url.host} cortou a resposta.`)
    }
    const vieram: Record<string, string> = {}
    r.headers.forEach((v, k) => (vieram[k] = v))
    return { status: r.status, cabecalhos: vieram, corpo: Buffer.concat(partes) }
  }
  const renovar = async (url_token: string) => {
    const refresh = await segredo('refresh_token')
    const chave = `${o.donos[0]}|${url_token}|${createHmac('sha256', 'cache').update(refresh).digest('hex')}`
    const ja = tokens.get(chave)
    if (ja && ja.ate > Date.now()) return ja.token
    const corpo = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: await segredo('client_id'), client_secret: await segredo('client_secret') }).toString()
    const r = await antesDeEnviar(() => pedir({ metodo: 'POST', url: url_token, corpo }, { 'content-type': 'application/x-www-form-urlencoded' }))
    if (r.status === 400 || r.status === 401) throw new ErroConector('CREDENCIAL', 'A autorização da caixa venceu ou foi revogada.')
    const t = await antesDeEnviar(async () => lerJson(r, TokenOAuth))
    tokens.set(chave, { token: t.access_token, ate: Date.now() + (t.expires_in - 60) * 1000 })
    return t.access_token
  }
  return async ({ autenticacao = [], ...p }) => {
    const cab: Record<string, string> = {}
    for (const a of autenticacao) {
      if (a.forma === 'bearer') cab.authorization = `Bearer ${await segredo(a.campo ?? 'token')}`
      else if (a.forma === 'cabecalho') cab[a.nome.toLowerCase()] = `${a.prefixo ?? ''}${await segredo(a.campo ?? 'token')}`
      else cab.authorization = `Bearer ${await renovar(a.url_token)}`
    }
    return pedir(p, cab)
  }
}

export function corpoJson(r: RespostaHttps): unknown {
  try {
    return JSON.parse(Buffer.from(r.corpo).toString('utf8'))
  } catch {
    return null
  }
}

/** Resposta de fora é dado: passa por esquema antes de entrar. Status de erro vira `ErroConector`. */
export function lerJson<S extends z.ZodType>(r: RespostaHttps, esquema: S): z.output<S> {
  if (r.status === 401) throw new ErroConector('CREDENCIAL', 'Credencial recusada pelo fornecedor.', { codigo_externo: '401' })
  if (r.status === 429) throw new ErroConector('LIMITE_EXTERNO', 'O fornecedor pediu para esperar.', { codigo_externo: '429', tentar_de_novo_em: esperaDe(r) })
  if (r.status >= 500) throw new ErroConector('INDISPONIVEL', `O fornecedor respondeu ${r.status}.`, { codigo_externo: String(r.status) })
  if (r.status >= 400) throw new ErroConector('RECUSADO', `O fornecedor recusou (${r.status}).`, { codigo_externo: String(r.status) })
  const v = esquema.safeParse(corpoJson(r))
  if (!v.success) throw new ErroConector('ESQUEMA_EXTERNO', `Resposta fora do formato: ${v.error.issues.slice(0, 3).map((i) => i.path.join('.') || '(raiz)').join(', ')}.`)
  return v.data
}

export function esperaDe(r: RespostaHttps, padrao_s = 60): Date {
  const s = Number(r.cabecalhos['retry-after'])
  return new Date(Date.now() + (Number.isFinite(s) && s > 0 ? Math.min(s, 86_400) : padrao_s) * 1000)
}

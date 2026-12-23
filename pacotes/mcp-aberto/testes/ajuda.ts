import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { criarApp } from '../../../servidor/src/app.ts'
import { sqlAdmin } from '../../../servidor/src/banco/pg.ts'
import type { Buscador, Configuracao } from '../src/index.ts'

/** Só para montar e conferir o estado: o caminho do pedido nunca usa o superusuário. */
export const banco = () => sqlAdmin()

export const EMISSOR = 'http://localhost:8787'
export const RECURSO = `${EMISSOR}/mcp/aberto`
export const CLAUDE = 'https://claude.ai/oauth/claude-code-client-metadata'
export const CLAUDE_WEB = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
export const RETORNO = 'https://claude.ai/api/mcp/auth_callback'

/** Os documentos dos aplicativos, sem rede. `pedidos` conta as buscas. */
export const documentos: Record<string, unknown> = {
  [CLAUDE_WEB]: { client_id: CLAUDE_WEB, client_name: 'Claude', redirect_uris: [RETORNO], token_endpoint_auth_method: 'none' },
  [CLAUDE]: { client_id: CLAUDE, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' },
  'https://chatgpt.com/oauth/client.json': { client_id: 'https://chatgpt.com/oauth/client.json', client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] },
}
export const buscas: string[] = []
export const buscar: Buscador = async (url) => {
  buscas.push(url)
  if (!documentos[url]) throw new Error('404')
  return { corpo: documentos[url], validade: 300 }
}

export const api = (configuracao: Partial<Configuracao> = {}, logs = process.env.VERLOG === '1'): FastifyInstance => criarApp({ logs, relogios: false, mcpAberto: { buscar, configuracao: { entradasPorMinuto: 10_000, porEnderecoMinuto: 1_000_000, porConexaoMinuto: 10_000, porEscritorioMinuto: 10_000, ...configuracao } } })

let ip = 0
/** Um endereço por fluxo: os limites por endereço têm teste próprio e não atrapalham os outros. */
export const outroIp = () => `10.9.${Math.floor(++ip / 250)}.${ip % 250}`

export async function sessao(app: FastifyInstance, usuario_id: string, escritorio_id = 'esc-andrade'): Promise<string> {
  const r = await app.inject({ method: 'POST', url: '/v1/auth/demonstracao', payload: { escritorio_id, usuario_id }, remoteAddress: outroIp() })
  if (r.statusCode !== 200) throw new Error(r.body)
  return r.json().token
}
export const adm = (esc: string) => (esc === 'esc-andrade' ? 'u1' : 'h-u1')

export async function chamarApi(app: FastifyInstance, token: string, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
  const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'idempotency-key': `teste-${randomBytes(8).toString('hex')}` }, ...(payload ? { payload } : {}) })
  return { status: r.statusCode, corpo: r.json() }
}

export async function ligar(app: FastifyInstance, esc = 'esc-andrade', fornecedores = ['anthropic', 'openai', 'microsoft', 'local']) {
  const r = await chamarApi(app, await sessao(app, adm(esc), esc), 'POST', '/v1/mcp-aberto/ligar', { fornecedores, aceite: true })
  if (r.status !== 200) throw new Error(JSON.stringify(r.corpo))
  for (const [nome, de, conector] of CONECTORES) if (fornecedores.includes(de)) await liberar(app, nome, conector, esc)
}

export const CHATGPT = 'https://chatgpt.com/oauth/client.json'
export const RETORNO_CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect'
export const COPILOT = 'https://global.consent.azure-apim.net/redirect/cr123-heild-5f1a'
/** Os conectores que o Administrador dos testes liberou. */
const CONECTORES: [string, string, { retorno: string } | { client_id: string }][] = [
  ['Claude', 'anthropic', { retorno: RETORNO }],
  ['Claude Code', 'anthropic', { client_id: CLAUDE }],
  ['ChatGPT', 'openai', { retorno: RETORNO_CHATGPT }],
  ['Copilot do Fiscal', 'microsoft', { retorno: COPILOT }],
  ['Aplicativo local', 'local', { retorno: 'http://127.0.0.1:9000/cb' }],
]
/** Libera um conector (o que já está liberado fica como está). */
export async function liberar(app: FastifyInstance, nome: string, conector: { retorno: string } | { client_id: string }, esc = 'esc-andrade'): Promise<string> {
  const valor = 'retorno' in conector ? conector.retorno : conector.client_id
  const [ja] = await banco()`select id from mcp_conector where escritorio_id = ${esc} and valor = ${valor} and removido_em is null`
  if (ja) return String(ja.id)
  const r = await chamarApi(app, await sessao(app, adm(esc), esc), 'POST', '/v1/mcp-aberto/conectores/cadastrar', { nome, ...conector })
  if (r.status !== 200) throw new Error(JSON.stringify(r.corpo))
  return r.corpo.dados.conector_id
}

export const parPkce = () => {
  const verificador = randomBytes(32).toString('base64url')
  return { verificador, desafio: createHash('sha256').update(verificador).digest('base64url') }
}
export const formulario = (d: Record<string, string | string[]>) => {
  const u = new URLSearchParams()
  for (const [k, v] of Object.entries(d)) for (const x of [v].flat()) u.append(k, x)
  return u.toString()
}
export const postar = (app: FastifyInstance, url: string, d: Record<string, string | string[]>, headers: Record<string, string> = {}, remoteAddress = outroIp()) =>
  app.inject({ method: 'POST', url, payload: formulario(d), headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, remoteAddress })

export const pedidoDaTela = (html: string) => {
  const m = /name="pedido" value="([^"]+)"/.exec(html)
  if (!m) throw new Error(`tela sem pedido: ${html.replace(/<style>[\s\S]*<\/style>/, '').slice(0, 1500)}`)
  return m[1]
}
export const cookieDe = (r: { headers: Record<string, unknown> }) => String([r.headers['set-cookie']].flat()[0]).split(';')[0]

export interface Fluxo {
  usuario?: string
  esc?: string
  client_id?: string
  retorno?: string
  scope?: string
  state?: string
  desafio?: string
  setores?: string[]
  propor?: boolean
  parametros?: Record<string, string>
}

export const consulta = (o: Fluxo) =>
  `/oauth/autorizar?${formulario({ response_type: 'code', client_id: o.client_id ?? CLAUDE_WEB, redirect_uri: o.retorno ?? RETORNO, code_challenge: o.desafio ?? parPkce().desafio, code_challenge_method: 'S256', resource: RECURSO, state: o.state ?? 'estado-1', ...(o.scope !== undefined ? { scope: o.scope } : {}), ...o.parametros })}`

/** Vai até a tela de consentimento, já com a pessoa dentro. */
export async function ateConsentimento(app: FastifyInstance, o: Fluxo = {}) {
  const remoteAddress = outroIp()
  const inicio = await app.inject({ method: 'GET', url: consulta(o), remoteAddress })
  const cookie = cookieDe(inicio)
  const tela = await postar(app, '/oauth/autorizar/entrar', { pedido: pedidoDaTela(inicio.body), escritorio_id: o.esc ?? 'esc-andrade', usuario_id: o.usuario ?? 'u1' }, { cookie, origin: EMISSOR }, remoteAddress)
  return { inicio, tela, cookie, remoteAddress }
}

export const setoresDaTela = (html: string) => [...html.matchAll(/name="setor" value="([^"]+)"/g)].map((m) => m[1])

/** O fluxo inteiro até o código. */
export async function ateCodigo(app: FastifyInstance, o: Fluxo = {}) {
  const pkce = parPkce()
  const { tela, cookie, remoteAddress } = await ateConsentimento(app, { ...o, desafio: pkce.desafio })
  const r = await postar(app, '/oauth/autorizar/decidir', { pedido: pedidoDaTela(tela.body), setor: o.setores ?? setoresDaTela(tela.body), ...((o.propor ?? true) ? { propor: '1' } : {}), decisao: 'autorizar' }, { cookie, origin: EMISSOR }, remoteAddress)
  if (r.statusCode !== 303) throw new Error(`consentimento falhou (${r.statusCode}): ${r.body.slice(-900)}`)
  const volta = new URL(String(r.headers.location))
  return { volta, codigo: volta.searchParams.get('code')!, verificador: pkce.verificador }
}

export const trocar = (app: FastifyInstance, d: Record<string, string>) => postar(app, '/oauth/token', { grant_type: 'authorization_code', client_id: CLAUDE_WEB, redirect_uri: RETORNO, resource: RECURSO, ...d })
export const renovarToken = (app: FastifyInstance, refresh_token: string, d: Record<string, string> = {}) => postar(app, '/oauth/token', { grant_type: 'refresh_token', client_id: CLAUDE_WEB, resource: RECURSO, refresh_token, ...d })

export interface Conexao {
  acesso: string
  renovacao: string
  escopo: string
  id: string
}
export async function conectar(app: FastifyInstance, o: Fluxo = {}): Promise<Conexao> {
  const { codigo, verificador } = await ateCodigo(app, o)
  const r = await trocar(app, { code: codigo, code_verifier: verificador, ...(o.client_id ? { client_id: o.client_id } : {}), ...(o.retorno ? { redirect_uri: o.retorno } : {}) })
  if (r.statusCode !== 200) throw new Error(`token falhou: ${r.body}`)
  const t = r.json()
  const [c] = await banco()`select conexao_id from mcp_token where token_hash = ${createHash('sha256').update(t.access_token).digest('hex')}`
  return { acesso: t.access_token, renovacao: t.refresh_token, escopo: t.scope, id: String(c.conexao_id) }
}

let numero = 0
/** Um pedido JSON-RPC cru, no formato de 28/07/2026. */
export async function rpc(app: FastifyInstance, acesso: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const r = await app.inject({
    method: 'POST',
    url: '/mcp/aberto',
    headers: {
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
      ...(acesso ? { authorization: `Bearer ${acesso}` } : {}),
      ...headers,
    },
    payload: {
      jsonrpc: '2.0',
      id: ++numero,
      method,
      params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'teste', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} } },
    },
  })
  return r
}

export async function chamar(app: FastifyInstance, acesso: string, name: string, args: Record<string, unknown> = {}) {
  const r = await rpc(app, acesso, 'tools/call', { name, arguments: args })
  if (r.statusCode !== 200) throw new Error(`${name}: ${r.statusCode} ${r.body}`)
  const res = r.json().result
  if (!res) throw new Error(`${name}: ${r.body}`)
  return { erro: !!res.isError, texto: res.content[0].text as string, corpo: JSON.parse(res.content[0].text) as Record<string, any> }
}
export const nomes = async (app: FastifyInstance, acesso: string): Promise<string[]> => (await rpc(app, acesso, 'tools/list')).json().result.tools.map((t: { name: string }) => t.name)

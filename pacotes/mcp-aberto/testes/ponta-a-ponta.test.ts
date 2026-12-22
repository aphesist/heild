import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Client, StreamableHTTPClientTransport, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/client'
import type { FastifyInstance } from 'fastify'
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { esquecerTokens } from '../../../servidor/src/auth/sessao.ts'
import { config } from '../../../servidor/src/config.ts'
import { api, banco, CLAUDE, EMISSOR, formulario, ligar, pedidoDaTela, setoresDaTela } from './ajuda.ts'

/**
 * O caminho inteiro com o cliente oficial do MCP, por HTTP de verdade: descobre, autoriza, entra
 * com senha e segundo fator (Supabase falso, com o contrato do verdadeiro), consente, lista, lê,
 * propõe e renova. No fim, nada foi executado e o cartão existe.
 */
let app: FastifyInstance
let supabase: Server
let chave: CryptoKey
let base = ''
let supabaseUrl = ''
const vistos: string[] = []
const antes = { url: config.supabaseUrl, jwks: config.supabaseJwksUrl, demo: config.demonstracao }

const CONTAS: Record<string, { usuario_id: string; fator: boolean }> = { 'gestor@exemplo.com': { usuario_id: 'u2', fator: true }, 'semfator@exemplo.com': { usuario_id: 'u8', fator: false }, 'ana@exemplo.com': { usuario_id: 'u3', fator: false } }

const jwt = (usuario_id: string, aal: string) =>
  new SignJWT({ role: 'authenticated', aal, session_id: randomUUID(), app_metadata: { escritorio_id: 'esc-andrade', tipo: 'equipe', usuario_id } })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setSubject(randomUUID())
    .setIssuer(`${supabaseUrl}/auth/v1`)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(chave)

beforeAll(async () => {
  const semear = api()
  await ligar(semear)
  await semear.close()

  const par = await generateKeyPair('ES256')
  chave = par.privateKey
  const publica = { ...(await exportJWK(par.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' }
  const donos = new Map<string, string>()
  supabase = createServer(async (req, res) => {
    let corpo = ''
    for await (const b of req) corpo += b
    vistos.push(`${req.method} ${req.url}`)
    const d = corpo ? JSON.parse(corpo) : {}
    const dizer = (s: number, x: unknown) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(x))
    if (req.url === '/auth/v1/.well-known/jwks.json') return dizer(200, { keys: [publica] })
    if (req.headers.apikey !== 'chave-publicavel') return dizer(401, {})
    if (req.url === '/auth/v1/token?grant_type=password') {
      const conta = CONTAS[d.email]
      if (!conta || d.password !== 'senha certa') return dizer(400, { error_code: 'invalid_credentials' })
      const t = await jwt(conta.usuario_id, 'aal1')
      donos.set(t, conta.usuario_id)
      return dizer(200, { access_token: t, refresh_token: 'r', user: { factors: conta.fator ? [{ id: 'fator-1', status: 'verified', factor_type: 'totp' }] : [] } })
    }
    const dono = donos.get(String(req.headers.authorization).slice(7))
    if (req.url === '/auth/v1/factors/fator-1/challenge' && dono) return dizer(200, { id: 'desafio-1' })
    if (req.url === '/auth/v1/factors/fator-1/verify' && dono) return d.code === '123456' && d.challenge_id === 'desafio-1' ? dizer(200, { access_token: await jwt(dono, 'aal2') }) : dizer(422, {})
    if (req.url === '/auth/v1/logout?scope=local') return res.writeHead(204).end()
    return dizer(404, {})
  })
  await new Promise<void>((ok) => supabase.listen(0, '127.0.0.1', ok))
  supabaseUrl = `http://127.0.0.1:${(supabase.address() as { port: number }).port}`
  Object.assign(config, { supabaseUrl, supabaseJwksUrl: null, demonstracao: false })
  esquecerTokens()

  const porta = await new Promise<number>((ok) => {
    const s = createServer().listen(0, 'localhost', () => {
      const p = (s.address() as { port: number }).port
      s.close(() => ok(p))
    })
  })
  base = `http://localhost:${porta}`
  // O desenho exige https fora da demonstração; aqui a configuração é passada à mão, com o login de verdade.
  Object.assign(process.env, { HEILD_MCP_URL_PUBLICA: 'https://api.exemplo.com.br', HEILD_MCP_SEGREDO: 'segredo-de-teste-com-mais-de-trinta-e-dois' })
  app = api({ emissor: base, recurso: `${base}/mcp/aberto`, supabaseChavePublica: 'chave-publicavel' })
  await app.listen({ port: porta, host: 'localhost' })
})
afterAll(async () => {
  delete process.env.HEILD_MCP_URL_PUBLICA
  delete process.env.HEILD_MCP_SEGREDO
  Object.assign(config, { supabaseUrl: antes.url, supabaseJwksUrl: antes.jwks, demonstracao: antes.demo })
  await app.close()
  await new Promise((ok) => supabase.close(ok))
})

/** O assistente: guarda o que o SDK pede para guardar. */
function assistente() {
  const guardado: Record<string, any> = {}
  const provedor: OAuthClientProvider & { guardado: typeof guardado } = {
    guardado,
    redirectUrl: 'http://localhost:3118/callback',
    clientMetadataUrl: CLAUDE,
    clientMetadata: { client_name: 'Claude Code', redirect_uris: ['http://localhost:3118/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    state: () => (guardado.state = randomUUID()),
    clientInformation: () => guardado.cliente,
    saveClientInformation: (c) => void (guardado.cliente = c),
    tokens: () => guardado.tokens,
    saveTokens: (t) => void (guardado.tokens = t),
    redirectToAuthorization: (u) => void (guardado.url = u),
    saveCodeVerifier: (v) => void (guardado.verificador = v),
    codeVerifier: () => guardado.verificador,
  }
  return provedor
}

/** A pessoa no navegador: abre a tela, entra e decide. */
async function navegador(url: URL) {
  const inicio = await fetch(url, { redirect: 'manual' })
  const cookie = inicio.headers.get('set-cookie')!.split(';')[0]
  let html = await inicio.text()
  expect(html).toContain('Código do autenticador')
  const enviar = (caminho: string, d: Record<string, string | string[]>) =>
    fetch(`${base}${caminho}`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: formulario({ pedido: pedidoDaTela(html), ...d }) })
  return {
    async entrar(email: string, senha: string, codigo = '') {
      const r = await enviar('/oauth/autorizar/entrar', { email, senha, codigo })
      html = await r.text()
      return { status: r.status, html }
    },
    async autorizar() {
      const r = await enviar('/oauth/autorizar/decidir', { setor: setoresDaTela(html), propor: '1', decisao: 'autorizar' })
      expect(r.status).toBe(303)
      return new URL(r.headers.get('location')!)
    },
  }
}

it('o cliente oficial descobre, autoriza, lê e propõe; nada é executado', async () => {
  expect(base).not.toBe(EMISSOR)
  const provedor = assistente()
  const endereco = new URL(`${base}/mcp/aberto`)
  const primeiro = new StreamableHTTPClientTransport(endereco, { authProvider: provedor })
  await expect(new Client({ name: 'teste', version: '1.0.0' }).connect(primeiro)).rejects.toThrow(UnauthorizedError)

  // O SDK achou tudo sozinho: aplicativo por documento, recurso, PKCE e escopo.
  const u: URL = provedor.guardado.url
  expect(u.origin + u.pathname).toBe(`${base}/oauth/autorizar`)
  expect(Object.fromEntries(u.searchParams)).toMatchObject({ client_id: CLAUDE, resource: endereco.href, code_challenge_method: 'S256' })

  const pessoa = await navegador(u)
  expect((await pessoa.entrar('gestor@exemplo.com', 'senha errada')).html).toContain('E-mail ou senha não conferem')
  expect((await pessoa.entrar('gestor@exemplo.com', 'senha certa')).html).toContain('Falta o código do autenticador')
  expect((await pessoa.entrar('gestor@exemplo.com', 'senha certa', '000000')).html).toContain('não confere')
  const dentro = await pessoa.entrar('gestor@exemplo.com', 'senha certa', '123456')
  expect(dentro.status).toBe(200)
  expect(dentro.html).toContain('Ligar o Claude Code à Heild?')
  expect(dentro.html).not.toContain('senha certa')
  expect(vistos.filter((x) => x.includes('/logout')).length).toBeGreaterThanOrEqual(3)
  const volta = await pessoa.autorizar()
  expect(volta.searchParams.get('state')).toBe(provedor.guardado.state)
  await primeiro.finishAuth(volta.searchParams)
  expect(provedor.guardado.tokens.scope.split(' ')).toEqual(expect.arrayContaining(['leitura:geral', 'leitura:contabil', 'leitura:fiscal', 'propor']))

  const foto = async () => JSON.stringify(await banco()`select * from tarefa where escritorio_id = 'esc-andrade' order by id`)
  const estadoAntes = await foto()
  const cliente = new Client({ name: 'teste', version: '1.0.0' })
  await cliente.connect(new StreamableHTTPClientTransport(endereco, { authProvider: provedor }))
  expect(cliente.getServerVersion()?.name).toBe('heild')
  expect(cliente.getInstructions()).toContain('nada é executado por aqui')

  const { tools } = await cliente.listTools()
  expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['tarefa_listar', 'propor_tarefa_iniciar']))
  for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(!t.name.startsWith('propor_'))

  const lista = JSON.parse(((await cliente.callTool({ name: 'tarefa_listar', arguments: { status: ['a_fazer'], setor_id: 'fiscal' } })).content as { text: string }[])[0].text)
  expect(lista.proveniencia.natureza).toBe('dado_nao_confiavel')
  const proposta = await cliente.callTool({ name: 'propor_tarefa_iniciar', arguments: { tarefa_id: lista.dados[0].id } })
  const p = JSON.parse((proposta.content as { text: string }[])[0].text)
  expect(p).toMatchObject({ resultado: 'aguardando_aprovacao', executado: false })

  expect(await foto()).toBe(estadoAntes)
  const [cartao] = await banco()`select status, pedido_por_id, extras from cartao_aprovacao where id = ${p.cartao_id}`
  expect(cartao).toMatchObject({ status: 'pendente', pedido_por_id: 'u2' })
  expect(cartao.extras.mcp_aberto.aplicativo).toBe('Claude Code')

  // O token de acesso venceu: o SDK renova sozinho e segue.
  await banco()`update mcp_token set expira_em = now() - interval '1 second' where tipo = 'acesso'`
  const velho = provedor.guardado.tokens.access_token
  expect((await cliente.listTools()).tools.length).toBe(tools.length)
  expect(provedor.guardado.tokens.access_token).not.toBe(velho)
  await cliente.close()
})

it('cliente da especificação de 2025 (initialize) também funciona', async () => {
  const provedor = assistente()
  const endereco = new URL(`${base}/mcp/aberto`)
  const t = new StreamableHTTPClientTransport(endereco, { authProvider: provedor })
  await expect(new Client({ name: 'antigo', version: '1.0.0' }).connect(t)).rejects.toThrow(UnauthorizedError)
  const pessoa = await navegador(provedor.guardado.url)
  // Pessoa sem segundo fator e com papel que não exige: entra com a senha.
  expect((await pessoa.entrar('ana@exemplo.com', 'senha certa')).status).toBe(200)
  await t.finishAuth((await pessoa.autorizar()).searchParams)
  const mandar = (corpo: unknown, versao?: string) =>
    fetch(endereco, { method: 'POST', headers: { authorization: `Bearer ${provedor.guardado.tokens.access_token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...(versao ? { 'mcp-protocol-version': versao } : {}) }, body: JSON.stringify(corpo) })
  const inicio = await (await mandar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'antigo', version: '1' } } })).text()
  expect(inicio).toContain('"protocolVersion":"2025-06-18"')
  expect((await mandar({ jsonrpc: '2.0', method: 'notifications/initialized' }, '2025-06-18')).status).toBe(202)
  const lista = await (await mandar({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, '2025-06-18')).text()
  expect(lista).toContain('tarefa_listar')
})

it('Gestor sem segundo fator não autoriza assistente', async () => {
  const provedor = assistente()
  await expect(new Client({ name: 'x', version: '1.0.0' }).connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/aberto`), { authProvider: provedor }))).rejects.toThrow(UnauthorizedError)
  const pessoa = await navegador(provedor.guardado.url)
  const r = await pessoa.entrar('semfator@exemplo.com', 'senha certa')
  expect(r.status).toBe(403)
  expect(r.html).toContain('precisam da verificação em duas etapas')
})

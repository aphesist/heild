import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { tokenDe } from '@heild/arquivos'
import { authAdminMemoria, definirAuthAdmin } from '../src/auth/contas.ts'
import { esquecerTokens } from '../src/auth/sessao.ts'
import { config } from '../src/config.ts'
import { banco } from './ajuda.ts'
import { entrar, ferramenta, montarMundo, type Mundo } from './e2-ajuda.ts'

/** O convite do app com a demonstração desligada: login no Supabase Auth (falso, em memória) e o gancho de token em SQL. */
let m: Mundo
let app: Mundo['app']
const auth = authAdminMemoria()
const antes = { url: config.supabaseUrl, jwks: config.supabaseJwksUrl, demo: config.demonstracao }
let servidor: Server
let privada: CryptoKey
let adm: string

/** O token que o Supabase daria: as claims passam pelo gancho de verdade. */
async function entrarNoSupabase(auth_id: string) {
  const [g] = await banco()`select heild_interno.gancho_token(${banco().json({ user_id: auth_id, claims: { role: 'authenticated', aal: 'aal1', app_metadata: { escritorio_id: 'forjado', login_id: 'forjado' } } })}) as r`
  esquecerTokens()
  const { app_metadata, role, aal } = g!.r.claims
  const jwt = await new SignJWT({ role, aal, session_id: randomUUID(), app_metadata })
    .setProtectedHeader({ alg: 'ES256', kid: 'k' }).setSubject(auth_id).setIssuer(`${config.supabaseUrl}/auth/v1`).setAudience('authenticated').setIssuedAt().setExpirationTime('10m').sign(privada)
  return { jwt, app_metadata }
}
const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload })
const sessao = (t: string) => app.inject({ method: 'GET', url: '/v1/sessao', headers: { authorization: `Bearer ${t}` } })
async function convidar(cliente_id: string, email: string) {
  const r = await ferramenta(app, adm, 'conta_cliente.convidar', { cliente_id, nome: 'Lia Fictícia', email, papel: 'socio' })
  expect(r.status).toBe(200)
  const [c] = await banco()`select id from convite_cliente where escritorio_id = 'esc-andrade' and login_id = ${r.corpo.dados.login_id} order by criado_em desc, id desc limit 1`
  return { login_id: r.corpo.dados.login_id as string, token: c ? tokenDe('convite', 'esc-andrade', String(c.id)) : '' }
}

beforeAll(async () => {
  m = await montarMundo()
  app = m.app
  definirAuthAdmin(auth)
  adm = await entrar(app, { escritorio_id: 'esc-andrade' })
  const par = await generateKeyPair('ES256')
  privada = par.privateKey
  const publica: JWK = { ...(await exportJWK(par.publicKey)), kid: 'k', alg: 'ES256', use: 'sig' }
  servidor = createServer((_req, res) => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [publica] })))
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok))
  config.supabaseUrl = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`
  config.supabaseJwksUrl = null
})
afterAll(async () => {
  definirAuthAdmin(undefined)
  Object.assign(config, { supabaseUrl: antes.url, supabaseJwksUrl: antes.jwks, demonstracao: antes.demo })
  await m.parar()
  await new Promise((ok) => servidor.close(ok))
})

describe('app do cliente em produção', () => {
  it('aceitar cria o login, não devolve token e a sessão sai do gancho; trocar de empresa pede renovação; revogar corta', async () => {
    const c = await convidar('c1', 'lia@exemplo.test')
    config.demonstracao = false
    const r = await post('/v1/app-cliente/convite/aceitar', { token: c.token, senha: 'senha-de-teste-1' })
    expect(r.statusCode).toBe(200)
    expect(r.json().dados).toEqual({ email: 'lia@exemplo.test', cliente_id: 'c1', empresas: 1 })
    const [conta] = await banco()`select * from conta_auth where login_id = ${c.login_id}`
    expect(conta).toMatchObject({ tipo: 'cliente', cliente_id: 'c1', usuario_id: null })
    const a = await entrarNoSupabase(String(conta!.auth_id))
    // O gancho apaga o que veio forjado e põe o que está no banco.
    expect(a.app_metadata).toMatchObject({ escritorio_id: 'esc-andrade', tipo: 'cliente', cliente_id: 'c1', login_id: c.login_id })
    expect((await sessao(a.jwt)).json().ator).toMatchObject({ tipo: 'pessoa_cliente', cliente_id: 'c1', login_id: c.login_id })
    // Segunda empresa: quem já tem login não recebe convite de senha, ganha a conta.
    config.demonstracao = true
    await convidar('c2', 'lia@exemplo.test')
    config.demonstracao = false
    const t = await ferramenta(app, a.jwt, 'sessao.trocar_empresa', { cliente_id: 'c2' })
    expect(t.corpo.dados).toMatchObject({ cliente_id: 'c2', renovar_sessao: true })
    expect(t.corpo.dados.token).toBeUndefined()
    const b = await entrarNoSupabase(String(conta!.auth_id))
    expect((await sessao(b.jwt)).json().ator.cliente_id).toBe('c2')
    config.demonstracao = true
    await ferramenta(app, adm, 'conta_cliente.revogar', { login_id: c.login_id, cliente_id: 'c2', motivo: 'Saiu da sociedade' })
    config.demonstracao = false
    expect((await sessao(b.jwt)).json().codigo).toBe('CONTA_INATIVA')
    expect((await sessao(a.jwt)).statusCode).toBe(200)
  })

  it('sem login no token, a pessoa do cliente não entra; dois aceites ao mesmo tempo, um só vale', async () => {
    config.demonstracao = true
    const semLogin = await entrar(app, { escritorio_id: 'esc-andrade', cliente_id: 'c1' })
    const c = await convidar('c3', 'par@exemplo.test')
    config.demonstracao = false
    expect((await sessao(semLogin)).statusCode).toBeGreaterThanOrEqual(401)
    const rs = await Promise.all([1, 2, 3, 4].map((i) => post('/v1/app-cliente/convite/aceitar', { token: c.token, senha: `senha-de-teste-${i}` })))
    expect(rs.map((x) => x.statusCode).filter((s) => s === 200)).toHaveLength(1)
    // A senha que vale é a de quem levou o convite, não a de quem chegou por último.
    const [k] = await banco()`select auth_id from conta_auth where login_id = ${c.login_id}`
    expect(auth.senhas.get(String(k!.auth_id))).toBe(`senha-de-teste-${rs.findIndex((x) => x.statusCode === 200) + 1}`)
    expect(rs.every((x) => x.statusCode < 500), JSON.stringify(rs.map((x) => x.body))).toBe(true)
    expect(await banco()`select 1 from conta_auth where login_id = ${c.login_id}`).toHaveLength(1)
  })

  it('o Supabase falhou no meio: o convite volta a valer e o login criado é retomado', async () => {
    config.demonstracao = true
    const c = await convidar('c3', 'meio@exemplo.test')
    config.demonstracao = false
    const aceitar = () => post('/v1/app-cliente/convite/aceitar', { token: c.token, senha: 'senha-de-teste-1' })
    const definir = auth.definirSenha
    auth.definirSenha = async () => { throw new Error('fora do ar') }
    expect((await aceitar()).statusCode).toBe(500)
    auth.definirSenha = definir
    // O login nasceu e a ligação não gravou: sobra um login com a nossa marca e sem conta.
    await banco()`delete from conta_auth where login_id = ${c.login_id}`
    expect((await aceitar()).statusCode).toBe(200)
    expect(await banco()`select 1 from conta_auth where login_id = ${c.login_id}`).toHaveLength(1)
    expect((await aceitar()).json().codigo).toBe('CODIGO_INVALIDO')
  })

  it('e-mail com login de outro escritório: a resposta não conta', async () => {
    await auth.criar('alheio@exemplo.test')
    config.demonstracao = true
    const c = await convidar('c3', 'alheio@exemplo.test')
    config.demonstracao = false
    const r = await post('/v1/app-cliente/convite/aceitar', { token: c.token, senha: 'senha-de-teste-1' })
    expect(r.statusCode).toBe(422)
    expect(r.body).not.toMatch(/já tem|login|existe|outro/i)
    expect([...auth.senhas.values()]).not.toContain('senha-de-teste-9')
    expect(await banco()`select 1 from conta_auth where login_id = ${c.login_id}`).toHaveLength(0)
  })

  it('acesso de antes do app, sem login: convidada e ligada à mão, a pessoa aceita com o login que já tinha', async () => {
    const auth_id = await auth.criar('antiga@exemplo.test')
    await banco()`insert into conta_auth (auth_id, escritorio_id, tipo, cliente_id) values (${auth_id}, 'esc-andrade', 'cliente', 'c3')`
    expect((await sessao((await entrarNoSupabase(auth_id)).jwt)).statusCode).toBeGreaterThanOrEqual(401)
    config.demonstracao = true
    const c = await convidar('c3', 'antiga@exemplo.test')
    config.demonstracao = false
    const aceitar = () => post('/v1/app-cliente/convite/aceitar', { token: c.token, senha: 'senha-de-teste-1' })
    // Sem a ligação, o convite não passa por cima de um login que ele não criou.
    expect((await aceitar()).statusCode).toBe(422)
    // O passo do roteiro (docs/backend/entregas/BE-E2.md, "Acesso de antes do app").
    const ligadas = await banco()`update conta_auth a set login_id = l.id from login_cliente l
      where a.auth_id = ${auth_id} and a.tipo = 'cliente' and a.login_id is null and l.escritorio_id = a.escritorio_id and l.email = 'antiga@exemplo.test' returning a.auth_id`
    expect(ligadas).toHaveLength(1)
    // Ligada e sem aceitar, ainda não entra.
    expect((await sessao((await entrarNoSupabase(auth_id)).jwt)).statusCode).toBeGreaterThanOrEqual(401)
    expect((await aceitar()).statusCode).toBe(200)
    expect(auth.senhas.get(auth_id)).toBe('senha-de-teste-1')
    expect((await sessao((await entrarNoSupabase(auth_id)).jwt)).json().ator).toMatchObject({ tipo: 'pessoa_cliente', cliente_id: 'c3', login_id: c.login_id })
  })

  it('senha fraca e token torto não passam da porta', async () => {
    expect((await post('/v1/app-cliente/convite/aceitar', { token: 'x'.repeat(43), senha: 'senha-de-teste-1' })).json().codigo).toBe('CODIGO_INVALIDO')
    expect((await post('/v1/app-cliente/convite/aceitar', { token: 'x'.repeat(43), senha: '123' })).statusCode).toBe(400)
    expect((await post('/v1/app-cliente/convite/ver', { token: "' or 1=1 --aaaaaaaaaaaa" })).statusCode).toBe(401)
  })
})

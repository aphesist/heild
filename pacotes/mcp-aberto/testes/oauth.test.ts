import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, ateCodigo, ateConsentimento, banco, buscas, CLAUDE, CLAUDE_WEB, conectar, COPILOT, consulta, EMISSOR, ligar, nomes, outroIp, RECURSO, renovarToken, RETORNO, rpc, setoresDaTela, trocar } from './ajuda.ts'

const app = api()
beforeAll(async () => {
  await ligar(app)
})
afterAll(() => app.close())

describe('descoberta', () => {
  it('401 aponta os metadados do recurso, e eles apontam o servidor de autorização', async () => {
    const r = await rpc(app, null, 'tools/list')
    expect(r.statusCode).toBe(401)
    const desafio = String(r.headers['www-authenticate'])
    expect(desafio).toContain(`resource_metadata="${EMISSOR}/.well-known/oauth-protected-resource/mcp/aberto"`)
    expect(desafio).toContain('scope="leitura propor"')
    for (const u of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp/aberto']) {
      expect((await app.inject(u)).json()).toMatchObject({ resource: RECURSO, authorization_servers: [EMISSOR], scopes_supported: ['leitura', 'propor'], bearer_methods_supported: ['header'] })
    }
  })

  it('metadados do servidor de autorização trazem o que Claude e ChatGPT exigem', async () => {
    const m = (await app.inject('/.well-known/oauth-authorization-server')).json()
    expect(m).toMatchObject({ issuer: EMISSOR, code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true, response_types_supported: ['code'] })
    expect(m.token_endpoint_auth_methods_supported).toContain('none')
    expect(m.scopes_supported).toContain('offline_access')
    for (const e of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) expect(m[e].startsWith(`${EMISSOR}/oauth/`)).toBe(true)
    // A Heild não é um provedor OpenID: não finge ser.
    expect((await app.inject('/.well-known/openid-configuration')).statusCode).toBe(404)
  })
})

describe('autorização', () => {
  it('a tela diz quem é o assistente, para onde volta e o que ele poderá fazer, sem script', async () => {
    const { inicio, tela } = await ateConsentimento(app, { usuario: 'u2' })
    expect(inicio.statusCode).toBe(200)
    expect(tela.statusCode).toBe(200)
    for (const t of ['Ligar o Claude à Heild?', 'Anthropic', RETORNO, 'João', 'nada acontece até você aprovar lá', '90 dias']) expect(tela.body).toContain(t)
    expect(tela.body).not.toMatch(/<script|onclick|javascript:/i)
    expect(setoresDaTela(tela.body)).toEqual(expect.arrayContaining(['geral', 'contabil', 'fiscal']))
    expect(setoresDaTela(tela.body)).not.toContain('dp')
    expect(tela.headers['cache-control']).toBe('no-store')
  })

  it('do código ao token: leitura e proposta nos setores marcados, com `iss` e `state` na volta', async () => {
    const { volta, codigo, verificador } = await ateCodigo(app, { usuario: 'u2', setores: ['fiscal'], state: 'abc 123' })
    expect(volta.origin + volta.pathname).toBe(RETORNO)
    expect(volta.searchParams.get('iss')).toBe(EMISSOR)
    expect(volta.searchParams.get('state')).toBe('abc 123')
    const t = await trocar(app, { code: codigo, code_verifier: verificador })
    expect(t.statusCode).toBe(200)
    expect(t.headers['cache-control']).toBe('no-store')
    expect(t.json()).toMatchObject({ token_type: 'Bearer', expires_in: 900, scope: 'leitura:fiscal propor' })
    expect((await rpc(app, t.json().access_token, 'tools/list')).statusCode).toBe(200)
  })

  it('o escopo pedido limita a tela, e só leitura não oferece proposta', async () => {
    const { tela } = await ateConsentimento(app, { usuario: 'u2', scope: 'leitura:fiscal leitura:dp' })
    expect(setoresDaTela(tela.body)).toEqual(['fiscal'])
    expect(tela.body).not.toContain('Poderá propor')
    const c = await conectar(app, { usuario: 'u2', scope: 'leitura:fiscal' })
    expect(c.escopo).toBe('leitura:fiscal')
    expect((await nomes(app, c.acesso)).some((n) => n.startsWith('propor_'))).toBe(false)
  })

  it('aplicativo instalado (Claude Code): localhost com qualquer porta, e a tela avisa', async () => {
    const retorno = 'http://localhost:3118/callback'
    const { tela } = await ateConsentimento(app, { client_id: CLAUDE, retorno })
    expect(tela.body).toContain('Este aplicativo roda no seu computador')
    expect((await conectar(app, { client_id: CLAUDE, retorno })).acesso).toMatch(/^hmcp_a_/)
  })

  it('o documento do aplicativo fica em cache', async () => {
    await app.inject({ url: consulta({}), remoteAddress: outroIp() })
    const antes = buscas.filter((u) => u === CLAUDE_WEB).length
    await app.inject({ url: consulta({}), remoteAddress: outroIp() })
    expect(buscas.filter((u) => u === CLAUDE_WEB).length).toBe(antes)
  })

  it('recusar volta com access_denied e não cria nada', async () => {
    const { tela, cookie, remoteAddress } = await ateConsentimento(app)
    const { postar, pedidoDaTela } = await import('./ajuda.ts')
    const r = await postar(app, '/oauth/autorizar/decidir', { pedido: pedidoDaTela(tela.body), decisao: 'recusar' }, { cookie, origin: EMISSOR }, remoteAddress)
    const u = new URL(String(r.headers.location))
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ error: 'access_denied', iss: EMISSOR, state: 'estado-1' })
  })
})

describe('registro dinâmico', () => {
  const registrar = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/oauth/registrar', payload, remoteAddress: outroIp() })

  it('Copilot Studio: registra com segredo, e o segredo é conferido', async () => {
    const r = await registrar({ redirect_uris: [COPILOT], client_name: 'Copilot Studio', token_endpoint_auth_method: 'client_secret_post' })
    expect(r.statusCode).toBe(201)
    const { client_id, client_secret } = r.json()
    const a = await ateCodigo(app, { client_id, retorno: COPILOT })
    expect((await trocar(app, { client_id, redirect_uri: COPILOT, code: a.codigo, code_verifier: a.verificador, client_secret: 'hmcp_s_errado' })).json().error).toBe('invalid_client')
    expect((await trocar(app, { client_id, redirect_uri: COPILOT, code: a.codigo, code_verifier: a.verificador, client_secret })).statusCode).toBe(200)
    const [guardado] = await banco()`select segredo_hash from mcp_cliente where client_id = ${client_id}`
    expect(guardado.segredo_hash).not.toContain(client_secret)
  })

  it('também com o segredo no cabeçalho Basic', async () => {
    const { client_id, client_secret } = (await registrar({ redirect_uris: [COPILOT] })).json()
    const a = await ateCodigo(app, { client_id, retorno: COPILOT })
    const { postar } = await import('./ajuda.ts')
    const r = await postar(app, '/oauth/token', { grant_type: 'authorization_code', redirect_uri: COPILOT, code: a.codigo, code_verifier: a.verificador }, { authorization: `Basic ${Buffer.from(`${client_id}:${client_secret}`).toString('base64')}` })
    expect(r.statusCode).toBe(200)
  })

  it('o nome declarado não vale: quem prova o fornecedor é o endereço de retorno', async () => {
    const r = await registrar({ redirect_uris: [COPILOT], client_name: 'Claude', token_endpoint_auth_method: 'none' })
    expect(r.json().client_name).toBe('Copilot Studio')
    const { tela } = await ateConsentimento(app, { client_id: r.json().client_id, retorno: COPILOT })
    expect(tela.body).toContain('Copilot Studio')
    expect(tela.body).not.toContain('Claude')
    expect((await banco()`select fornecedor from mcp_cliente where client_id = ${r.json().client_id}`)[0].fornecedor).toBe('microsoft')
    expect((await registrar({ redirect_uris: ['https://malvado.com/cb'], client_name: 'Claude', token_endpoint_auth_method: 'none' })).json().error).toBe('invalid_redirect_uri')
  })

  it('retorno fora da lista não registra', async () => {
    for (const u of ['https://malvado.com/cb', 'https://claude.ai.malvado.com/api/mcp/auth_callback', 'https://claude.ai/api/mcp/auth_callback?x=1', 'https://claude.ai/outra', 'http://claude.ai/api/mcp/auth_callback', 'https://global.consent.azure-apim.net/redirect/a/../../x', 'javascript:alert(1)']) {
      expect((await registrar({ redirect_uris: [u], token_endpoint_auth_method: 'none' })).json().error, u).toBe('invalid_redirect_uri')
    }
    expect((await registrar({ redirect_uris: [COPILOT, RETORNO] })).json().error).toBe('invalid_redirect_uri')
  })

  it('registro sem uso há mais de 30 dias sai: conta do último uso, e o que tem conexão fica', async () => {
    const novo = async () => (await registrar({ redirect_uris: [COPILOT], token_endpoint_auth_method: 'none' })).json().client_id as string
    const [solto, velho, recente, usado] = [await novo(), await novo(), await novo(), await novo()]
    await conectar(app, { client_id: usado, retorno: COPILOT })
    // Autorizou e não trocou o código: usado hoje, sem conexão.
    await ateCodigo(app, { client_id: recente, retorno: COPILOT })
    const todos = [solto, velho, recente, usado]
    await banco()`update mcp_cliente set criado_em = now() - interval '60 days' where client_id = any(${todos})`
    await banco()`update mcp_cliente set ultimo_uso_em = now() - interval '31 days' where client_id in (${velho}, ${usado})`
    await novo()
    const ficaram = (await banco()`select client_id from mcp_cliente where client_id = any(${todos})`).map((x) => x.client_id)
    expect(ficaram.sort()).toEqual([recente, usado].sort())
  })
})

describe('renovação', () => {
  it('troca os dois tokens, mantém o escopo e não estica os 90 dias', async () => {
    const c = await conectar(app, { usuario: 'u2', setores: ['fiscal'] })
    const r = await renovarToken(app, c.renovacao)
    expect(r.statusCode).toBe(200)
    expect(r.json().scope).toBe('leitura:fiscal propor')
    expect(r.json().refresh_token).not.toBe(c.renovacao)
    const prazos = await banco()`select t.expira_em = x.expira_em as igual from mcp_token t join mcp_conexao x on x.id = t.conexao_id where x.id = ${c.id} and t.tipo = 'renovacao'`
    expect(prazos.map((p) => p.igual)).toEqual([true, true])
  })

  it('pedir mais escopo na renovação não passa', async () => {
    const c = await conectar(app, { usuario: 'u2', setores: ['fiscal'], propor: false })
    expect((await renovarToken(app, c.renovacao, { scope: 'leitura:fiscal leitura:contabil' })).json().error).toBe('invalid_scope')
    expect((await renovarToken(app, c.renovacao, { scope: 'leitura:fiscal offline_access' })).statusCode).toBe(200)
  })

  it('conexão vencida não renova', async () => {
    const c = await conectar(app)
    await banco()`update mcp_conexao set expira_em = now() - interval '1 second' where id = ${c.id}`
    expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
    expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
  })
})

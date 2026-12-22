import { SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { config } from '../../../servidor/src/config.ts'
import { api, ateCodigo, ateConsentimento, banco, chamar, chamarApi, CLAUDE, CLAUDE_WEB, conectar, consulta, cookieDe, documentos, EMISSOR, ligar, outroIp, parPkce, pedidoDaTela, postar, RECURSO, renovarToken, RETORNO, rpc, sessao, setoresDaTela, trocar } from './ajuda.ts'

/** Cada defesa do desenho, provada pelo ataque. */
const app = api()
beforeAll(async () => {
  await ligar(app)
})
afterAll(() => app.close())

const abrir = (o: Parameters<typeof consulta>[0]) => app.inject({ url: consulta(o), remoteAddress: outroIp() })
const situacao = async (id: string) => (await banco()`select revogado_motivo from mcp_conexao where id = ${id}`)[0].revogado_motivo

describe('redirecionamento aberto', () => {
  it('retorno que não é o registrado, letra por letra, fica na tela e nunca redireciona', async () => {
    for (const retorno of [
      'https://malvado.com/cb',
      `${RETORNO}/`,
      `${RETORNO}?x=1`,
      `${RETORNO}#x`,
      `${RETORNO}/../../../x`,
      'https://claude.ai/api/mcp/AUTH_CALLBACK',
      'https://CLAUDE.ai/api/mcp/auth_callback',
      'https://claude.ai:443/api/mcp/auth_callback',
      'https://claude.ai@malvado.com/api/mcp/auth_callback',
      'https://claude.ai.malvado.com/api/mcp/auth_callback',
      'http://claude.ai/api/mcp/auth_callback',
      'http://localhost:9/callback',
      '',
    ]) {
      const r = await abrir({ retorno })
      expect(r.statusCode, retorno).toBe(400)
      expect(r.headers.location, retorno).toBeUndefined()
      expect(r.body).not.toContain('malvado')
    }
  })

  it('em localhost só a porta varia', async () => {
    expect((await abrir({ client_id: CLAUDE, retorno: 'http://localhost:51234/callback' })).statusCode).toBe(200)
    for (const retorno of ['http://localhost:51234/outra', 'http://localhost:51234/callback?x=1', 'https://localhost:51234/callback', 'http://localhost.malvado.com:51234/callback', 'http://[::1]:51234/callback']) expect((await abrir({ client_id: CLAUDE, retorno })).statusCode, retorno).toBe(400)
  })

  it('retorno repetido na query é recusado (dois leitores, dois destinos)', async () => {
    const r = await app.inject({ url: `${consulta({})}&redirect_uri=https%3A%2F%2Fmalvado.com`, remoteAddress: outroIp() })
    expect(r.statusCode).toBe(400)
    expect(r.headers.location).toBeUndefined()
  })
})

describe('troca de servidor e de aplicativo (mix-up)', () => {
  it('toda resposta de autorização leva o `iss`, também no erro', async () => {
    for (const [parametros, erro] of [
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: 'curto' }, 'invalid_request'],
      [{ resource: 'https://outra.api/mcp' }, 'invalid_target'],
      [{ scope: 'administrar tudo' }, 'invalid_scope'],
    ] as const) {
      const r = await abrir({ parametros })
      expect(r.statusCode).toBe(303)
      const u = new URL(String(r.headers.location))
      expect(u.origin + u.pathname).toBe(RETORNO)
      expect(Object.fromEntries(u.searchParams)).toMatchObject({ error: erro, iss: EMISSOR, state: 'estado-1' })
    }
  })

  it('código de um aplicativo não vale para outro', async () => {
    const { codigo, verificador } = await ateCodigo(app)
    expect((await trocar(app, { code: codigo, code_verifier: verificador, client_id: 'https://chatgpt.com/oauth/client.json' })).json().error).toBe('invalid_grant')
    expect((await trocar(app, { code: codigo, code_verifier: verificador })).statusCode).toBe(200)
  })

  it('token de renovação de um aplicativo não vale para outro, nem o revoga', async () => {
    const c = await conectar(app)
    expect((await renovarToken(app, c.renovacao, { client_id: CLAUDE })).json().error).toBe('invalid_grant')
    await postar(app, '/oauth/revogar', { token: c.renovacao, client_id: CLAUDE })
    expect((await renovarToken(app, c.renovacao)).statusCode).toBe(200)
  })

  it('aplicativo fora da lista não chega à tela', async () => {
    for (const client_id of ['https://malvado.com/client.json', 'https://claude.ai.malvado.com/c.json', 'https://claude.ai:8443/c.json', 'http://claude.ai/c.json', 'https://claude.ai/', 'https://claude.ai/c.json?x=1', 'heild', '']) {
      const r = await abrir({ client_id })
      expect(r.statusCode, client_id).toBe(400)
      expect(r.headers.location).toBeUndefined()
    }
  })

  it('documento que diz ser de outro endereço, ou com retorno de terceiro, é recusado', async () => {
    documentos['https://claude.ai/oauth/a.json'] = { client_id: CLAUDE_WEB, client_name: 'Claude', redirect_uris: [RETORNO] }
    documentos['https://claude.ai/oauth/b.json'] = { client_id: 'https://claude.ai/oauth/b.json', client_name: 'Claude', redirect_uris: [RETORNO, 'https://malvado.com/cb'] }
    for (const x of ['a', 'b']) expect((await abrir({ client_id: `https://claude.ai/oauth/${x}.json` })).statusCode).toBe(400)
  })

  it('nome do aplicativo vai escapado e sem caractere invisível', async () => {
    const id = 'https://claude.ai/oauth/nome.json'
    documentos[id] = { client_id: id, client_name: 'Claude <img src=x onerror=alert(1)>\u202e\u200b', redirect_uris: [RETORNO] }
    const { tela } = await ateConsentimento(app, { client_id: id })
    expect(tela.body).toContain('Claude &lt;img src=x onerror=alert(1)&gt;')
    expect(tela.body).not.toMatch(/<img src=x|\u202e|\u200b/)
  })
})

describe('código de autorização', () => {
  it('usado duas vezes: a segunda falha e derruba a conexão da primeira', async () => {
    const { codigo, verificador } = await ateCodigo(app)
    const primeira = await trocar(app, { code: codigo, code_verifier: verificador })
    const { access_token, refresh_token } = primeira.json()
    expect((await rpc(app, access_token, 'tools/list')).statusCode).toBe(200)
    expect((await trocar(app, { code: codigo, code_verifier: verificador })).json().error).toBe('invalid_grant')
    expect((await rpc(app, access_token, 'tools/list')).statusCode).toBe(401)
    expect((await renovarToken(app, refresh_token)).json().error).toBe('invalid_grant')
  })

  it('duas trocas ao mesmo tempo: no máximo uma passa, e nenhuma conexão sobra viva', async () => {
    const { codigo, verificador } = await ateCodigo(app)
    const r = await Promise.all([1, 2, 3].map(() => trocar(app, { code: codigo, code_verifier: verificador })))
    const certas = r.filter((x) => x.statusCode === 200)
    expect(certas).toHaveLength(1)
    expect((await rpc(app, certas[0].json().access_token, 'tools/list')).statusCode).toBe(401)
  })

  it('PKCE errado consome o código: não dá para adivinhar', async () => {
    const { codigo, verificador } = await ateCodigo(app)
    expect((await trocar(app, { code: codigo, code_verifier: parPkce().verificador })).json().error).toBe('invalid_grant')
    expect((await trocar(app, { code: codigo, code_verifier: verificador })).json().error).toBe('invalid_grant')
  })

  it('sem PKCE, com outro retorno, com outro recurso ou vencido não troca', async () => {
    for (const d of [{ code_verifier: '' }, { redirect_uri: `${RETORNO}/` }, { resource: 'https://outra.api/mcp' }] as Record<string, string>[]) {
      const { codigo, verificador } = await ateCodigo(app)
      const r = await trocar(app, { code: codigo, code_verifier: verificador, ...d })
      expect(r.statusCode).toBe(400)
      expect(['invalid_grant', 'invalid_target']).toContain(r.json().error)
    }
    const { codigo, verificador } = await ateCodigo(app)
    await banco()`update mcp_codigo set expira_em = now() - interval '1 second' where usado_em is null`
    expect((await trocar(app, { code: codigo, code_verifier: verificador })).json().error).toBe('invalid_grant')
  })
})

describe('renovação reusada', () => {
  it('o token velho de volta é vazamento: derruba a conexão inteira', async () => {
    const c = await conectar(app)
    const nova = (await renovarToken(app, c.renovacao)).json()
    expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
    expect((await renovarToken(app, nova.refresh_token)).json().error).toBe('invalid_grant')
    expect((await rpc(app, nova.access_token, 'tools/list')).statusCode).toBe(401)
    expect(await situacao(c.id)).toBe('renovacao_reusada')
    const [e] = await banco()`select texto, origem, hash is not null as na_cadeia from evento where resultado_ref = ${c.id} and nome = 'mcp.conexao.revogar'`
    expect(e).toMatchObject({ origem: 'api_externa', na_cadeia: true })
  })
})

describe('token de outro recurso', () => {
  it('o login da Heild não abre o MCP, e o token do MCP não abre a API', async () => {
    const login = await sessao(app, 'u1')
    expect((await rpc(app, login, 'tools/list')).statusCode).toBe(401)
    const c = await conectar(app)
    for (const [m, u] of [['GET', '/v1/sessao'], ['GET', '/v1/sincronizar?classes=1'], ['GET', '/v1/mcp-aberto/conexoes'], ['POST', '/v1/ferramentas/tarefa.listar'], ['POST', '/v1/operacoes']] as const) expect((await chamarApi(app, c.acesso, m, u, m === 'POST' ? {} : undefined)).status, u).toBe(401)
  })

  it('conexão gravada para outro recurso não passa, nem na chamada nem na renovação', async () => {
    const c = await conectar(app)
    await banco()`update mcp_conexao set recurso = 'https://outra.api/mcp' where id = ${c.id}`
    expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
  })

  it('renovação no lugar do acesso, token na query ou inventado: 401', async () => {
    const c = await conectar(app)
    expect((await rpc(app, c.renovacao, 'tools/list')).statusCode).toBe(401)
    expect((await rpc(app, `hmcp_a_${'A'.repeat(43)}`, 'tools/list')).statusCode).toBe(401)
    const r = await app.inject({ method: 'POST', url: `/mcp/aberto?access_token=${c.acesso}`, payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
    expect(r.statusCode).toBe(401)
  })
})

describe('CSRF e roubo de clique no consentimento', () => {
  const decidir = (pedido: string, headers: Record<string, string>) => postar(app, '/oauth/autorizar/decidir', { pedido, setor: ['geral'], decisao: 'autorizar' }, headers)

  it('formulário de outro site, sem o cookie, ou com o cookie de outro navegador: não decide', async () => {
    const { tela, cookie } = await ateConsentimento(app)
    const outro = await ateConsentimento(app)
    const pedido = pedidoDaTela(tela.body)
    for (const h of [{ cookie, origin: 'https://malvado.com' }, { cookie, origin: 'null' }, { cookie, 'sec-fetch-site': 'cross-site' }, { origin: EMISSOR }, { cookie: outro.cookie, origin: EMISSOR }, { cookie: `${cookie}; ${outro.cookie}`, origin: EMISSOR }] as Record<string, string>[]) {
      const r = await decidir(pedido, h)
      expect(r.statusCode, JSON.stringify(h)).toBe(403)
      expect(r.headers.location).toBeUndefined()
    }
    expect((await decidir(pedido, { cookie, origin: EMISSOR })).statusCode).toBe(303)
  })

  it('não dá para decidir sem entrar, nem com pedido adulterado ou de outro segredo', async () => {
    const inicio = await abrir({})
    const cookie = cookieDe(inicio)
    expect((await decidir(pedidoDaTela(inicio.body), { cookie, origin: EMISSOR })).statusCode).toBe(403)
    const { tela, cookie: c2 } = await ateConsentimento(app)
    const p = pedidoDaTela(tela.body)
    const [h, corpo, s] = p.split('.')
    const dados = JSON.parse(Buffer.from(corpo, 'base64url').toString())
    dados.pessoa = { ...dados.pessoa, usuario_id: 'u2' }
    const adulterado = `${h}.${Buffer.from(JSON.stringify(dados)).toString('base64url')}.${s}`
    const falso = await new SignJWT(dados).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode('outro segredo com mais de trinta e dois'))
    for (const x of [adulterado, falso, `${Buffer.from('{"alg":"none"}').toString('base64url')}.${corpo}.`]) expect((await decidir(x, { cookie: c2, origin: EMISSOR })).statusCode).toBe(403)
  })

  it('a tela não entra em moldura, não roda script e só envia para a Heild e o retorno', async () => {
    const { inicio, tela } = await ateConsentimento(app)
    const csp = String(tela.headers['content-security-policy'])
    for (const t of ["default-src 'none'", "frame-ancestors 'none'", "form-action 'self' https://claude.ai;", "base-uri 'none'"]) expect(csp).toContain(t)
    expect(csp).not.toContain('unsafe')
    expect(tela.headers['x-frame-options']).toBe('DENY')
    expect(String(inicio.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/)
  })

  it('setor que a tela não ofereceu, mandado à mão, não entra', async () => {
    const { volta, codigo, verificador } = await ateCodigo(app, { usuario: 'u3', setores: ['dp', 'fiscal', 'contabil', 'leitura:fiscal'] })
    expect(volta.searchParams.get('error')).toBeNull()
    expect((await trocar(app, { code: codigo, code_verifier: verificador })).json().scope).toBe('leitura:dp propor')
  })
})

describe('força bruta', () => {
  it('login na tela tem teto por conta e por endereço', async () => {
    const curto = api({ entradasPorMinuto: 3 })
    const inicio = await curto.inject({ url: consulta({}), remoteAddress: outroIp() })
    const cookie = cookieDe(inicio)
    const tentar = (usuario_id: string, ip?: string) => postar(curto, '/oauth/autorizar/entrar', { pedido: pedidoDaTela(inicio.body), escritorio_id: 'esc-andrade', usuario_id }, { cookie, origin: EMISSOR }, ip)
    const r = []
    for (let i = 0; i < 5; i++) r.push((await tentar('u-inexistente')).statusCode)
    expect(r).toEqual([401, 401, 401, 429, 429])
    const ip = outroIp()
    const porIp = []
    for (let i = 0; i < 31; i++) porIp.push((await tentar(`u-x${i}`, ip)).statusCode)
    expect(porIp.at(-1)).toBe(429)
    await curto.close()
  })
})

describe('entre escritórios e entre setores', () => {
  it('a conexão de um escritório não vê nem propõe nada do outro', async () => {
    await ligar(app, 'esc-horizonte')
    const a = await conectar(app, { usuario: 'u1' })
    const h = await conectar(app, { usuario: 'h-u1', esc: 'esc-horizonte' })
    const deA = new Set((await banco()`select id from tarefa where escritorio_id = 'esc-andrade'`).map((x) => x.id))
    const deH = (await banco()`select id from tarefa where escritorio_id = 'esc-horizonte'`).map((x) => String(x.id)).filter((x) => !deA.has(x))
    expect(deH.length).toBeGreaterThan(0)
    let cursor: string | undefined
    do {
      const { corpo } = await chamar(app, a.acesso, 'tarefa_listar', cursor ? { cursor } : {})
      for (const t of corpo.dados) expect(deA.has(t.id)).toBe(true)
      cursor = corpo.pagina.cursor ?? undefined
    } while (cursor)
    expect((await chamar(app, a.acesso, 'tarefa_obter', { tarefa_id: deH[0] })).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect((await chamar(app, a.acesso, 'propor_tarefa_cancelar', { tarefa_id: deH[0], motivo: 'Teste de vazamento' })).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect((await chamar(app, h.acesso, 'tarefa_obter', { tarefa_id: deH[0] })).erro).toBe(false)
  })

  it('o setor desmarcado não aparece em lista, total, busca por id, evento nem proposta', async () => {
    const c = await conectar(app, { usuario: 'u2', setores: ['fiscal'] })
    const [alheia] = await banco()`select id, titulo from tarefa where escritorio_id = 'esc-andrade' and setor_id = 'contabil' and status = 'a_fazer' limit 1`
    const lista = await chamar(app, c.acesso, 'tarefa_listar')
    const [{ n }] = await banco()`select count(*)::int n from tarefa where escritorio_id = 'esc-andrade' and setor_id = 'fiscal'`
    expect(lista.corpo.pagina.total).toBeLessThanOrEqual(n)
    expect(lista.corpo.pagina.total).toBeGreaterThan(0)
    for (const t of lista.corpo.dados) expect(t.setor_id).toBe('fiscal')
    expect((await chamar(app, c.acesso, 'tarefa_listar', { setor_id: 'contabil' })).corpo.dados).toEqual([])
    // A mesma resposta para o que existe e não pode, e para o que não existe.
    const existe = await chamar(app, c.acesso, 'tarefa_obter', { tarefa_id: alheia.id })
    const inventada = await chamar(app, c.acesso, 'tarefa_obter', { tarefa_id: 'tar-que-nao-existe' })
    expect(existe.texto).toBe(inventada.texto)
    const p1 = await chamar(app, c.acesso, 'propor_tarefa_iniciar', { tarefa_id: alheia.id })
    const p2 = await chamar(app, c.acesso, 'propor_tarefa_iniciar', { tarefa_id: 'tar-que-nao-existe' })
    expect(p1.erro).toBe(true)
    expect(p1.texto).toBe(p2.texto)
    for (const e of (await chamar(app, c.acesso, 'evento_listar', { so_linha_do_tempo: false })).corpo.dados) expect(e.setor_id).toBe('fiscal')
    // Sem `geral`, o cadastro de clientes nem aparece como ferramenta.
    expect((await chamar(app, c.acesso, 'cliente_listar')).corpo.codigo).toBe('FERRAMENTA_DESCONHECIDA')
  })

  it('criar em setor desmarcado, ou mover para ele, também não', async () => {
    const c = await conectar(app, { usuario: 'u2', setores: ['fiscal'] })
    const [modelo] = await banco()`select atividade_id from tarefa where escritorio_id = 'esc-andrade' and setor_id = 'contabil' limit 1`
    const r = await chamar(app, c.acesso, 'propor_tarefa_criar', { setor_id: 'contabil', atividade_id: modelo.atividade_id, titulo: 'Fora do setor' })
    expect(r.corpo.codigo).toBe('NAO_ENCONTRADO')
    expect(await banco()`select 1 from cartao_aprovacao where extras -> 'mcp_aberto' ->> 'conexao_id' = ${c.id}`).toHaveLength(0)
  })

  it('perder o setor na Heild vale na chamada seguinte, mesmo com o escopo dado', async () => {
    const c = await conectar(app, { usuario: 'u7' })
    expect((await chamar(app, c.acesso, 'tarefa_listar', { setor_id: 'fiscal' })).corpo.dados.length).toBeGreaterThan(0)
    const vinculos = await banco()`delete from vinculo_setor where escritorio_id = 'esc-andrade' and usuario_id = 'u7' and setor_id = 'fiscal' returning *`
    try {
      expect((await chamar(app, c.acesso, 'tarefa_listar', { setor_id: 'fiscal' })).corpo.dados).toEqual([])
    } finally {
      for (const v of vinculos) await banco()`insert into vinculo_setor ${banco()(v)}`
    }
  })

  it('conta desligada perde o MCP na hora', async () => {
    const c = await conectar(app, { usuario: 'u4' })
    await banco()`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u4'`
    try {
      expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
      expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
    } finally {
      await banco()`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u4'`
    }
  })
})

describe('segredo e dado em log, erro e banco', () => {
  it('no banco só há hash de código, token e segredo', async () => {
    const c = await conectar(app)
    for (const t of ['mcp_token', 'mcp_codigo', 'mcp_conexao', 'mcp_cliente', 'mcp_chamada', 'evento']) {
      const [{ n }] = await banco().unsafe(`select count(*)::int n from ${t} x where x::text like '%${c.acesso}%' or x::text like '%${c.renovacao}%' or x::text ~ 'hmcp_[arcs]_'`)
      expect(n, t).toBe(0)
    }
  })

  it('o log do servidor não leva token, código, state nem corpo', async () => {
    const escrito: string[] = []
    const antes = config.logs
    config.logs = 'info'
    const espia = vi.spyOn(process.stdout, 'write').mockImplementation((x) => (escrito.push(String(x)), true))
    const comLog = api({}, true)
    try {
      const { codigo, verificador } = await ateCodigo(comLog, { state: 'estado-secreto' })
      const t = (await trocar(comLog, { code: codigo, code_verifier: verificador })).json()
      await chamar(comLog, t.access_token, 'tarefa_listar')
      await rpc(comLog, t.refresh_token, 'tools/list')
      await new Promise((ok) => setTimeout(ok, 100))
      const tudo = escrito.join('')
      expect(tudo).toContain('/oauth/autorizar')
      for (const s of [codigo, verificador, t.access_token, t.refresh_token, 'estado-secreto']) expect(tudo).not.toContain(s)
    } finally {
      espia.mockRestore()
      config.logs = antes
      await comLog.close()
    }
  })

  it('erro interno vai para fora sem detalhe', async () => {
    const c = await conectar(app)
    await banco()`alter table tarefa rename to tarefa_fora`
    const calado = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const [n, a] of [['tarefa_listar', {}], ['propor_tarefa_iniciar', { tarefa_id: 't1' }]] as const) {
        const r = await chamar(app, c.acesso, n, a)
        expect(r.corpo).toEqual({ resultado: 'erro', codigo: 'ERRO_INTERNO', mensagem: 'Erro interno da Heild. Tente de novo em alguns minutos.' })
      }
    } finally {
      calado.mockRestore()
      await banco()`alter table tarefa_fora rename to tarefa`
    }
  })
})

describe('o transporte', () => {
  it('origem de página, método de fora do MCP aberto e lote são recusados', async () => {
    const c = await conectar(app)
    expect((await rpc(app, c.acesso, 'tools/list', {}, { origin: 'https://malvado.com' })).statusCode).toBe(403)
    for (const m of ['subscriptions/listen', 'resources/list', 'completion/complete', 'logging/setLevel']) expect((await rpc(app, c.acesso, m)).statusCode, m).toBe(404)
    const lote = await app.inject({ method: 'POST', url: '/mcp/aberto', headers: { authorization: `Bearer ${c.acesso}` }, payload: [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }] as never })
    expect(lote.statusCode).toBe(400)
    for (const method of ['GET', 'DELETE'] as const) expect((await app.inject({ method, url: '/mcp/aberto', headers: { authorization: `Bearer ${c.acesso}` } })).statusCode).toBe(405)
  })

  it('escopo que falta: 403 dizendo qual', async () => {
    const c = await conectar(app, { propor: false })
    const r = await rpc(app, c.acesso, 'tools/call', { name: 'propor_tarefa_iniciar', arguments: { tarefa_id: 't1' } })
    expect(r.statusCode).toBe(403)
    expect(r.headers['www-authenticate']).toContain('error="insufficient_scope"')
    expect(r.headers['www-authenticate']).toContain('scope="propor"')
  })

  it('os papéis do navegador não enxergam as tabelas do MCP, e a RLS separa os escritórios', async () => {
    const tabelas = ['mcp_escritorio', 'mcp_cliente', 'mcp_conexao', 'mcp_codigo', 'mcp_token', 'mcp_chamada']
    for (const t of tabelas) {
      const [r] = await banco()`select relrowsecurity and relforcerowsecurity as forcada, has_table_privilege('authenticated', ${'public.' + t}, 'select') or has_table_privilege('anon', ${'public.' + t}, 'select') as aberta from pg_class where relname = ${t}`
      expect(r, t).toEqual({ forcada: true, aberta: false })
    }
    await conectar(app)
    const vistos = await banco().begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: 'h-u1', escritorio_id: 'esc-horizonte' })}, true)`
      await tx`set local role api_executor`
      return tx`select distinct escritorio_id from mcp_conexao`
    })
    expect(vistos.every((x) => x.escritorio_id === 'esc-horizonte')).toBe(true)
  })

  it('a trilha é só de inserção para a API', async () => {
    await expect(
      banco().begin(async (tx) => {
        await tx`set local role api_executor`
        await tx`update mcp_chamada set resultado = 'ok'`
      }),
    ).rejects.toThrow(/permission denied/)
  })
})

it('tela nenhuma oferece setor que a pessoa não tem', async () => {
  const { tela } = await ateConsentimento(app, { usuario: 'u3' })
  expect(setoresDaTela(tela.body)).toEqual(['geral', 'dp'])
  expect(RECURSO.endsWith('/mcp/aberto')).toBe(true)
})

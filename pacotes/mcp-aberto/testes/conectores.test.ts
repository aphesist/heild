import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, ateCodigo, ateConsentimento, banco, chamarApi, CLAUDE, conectar, COPILOT, EMISSOR, liberar, ligar, outroIp, pedidoDaTela, postar, RECURSO, renovarToken, RETORNO, rpc, sessao, trocar } from './ajuda.ts'

/** O fornecedor aceito não basta: só autoriza o conector que o Administrador liberou. */
const app = api()
const DE_FORA = 'https://global.consent.azure-apim.net/redirect/cr999-de-outra-empresa'
beforeAll(async () => {
  await ligar(app)
  await ligar(app, 'esc-horizonte')
})
afterAll(() => app.close())

const como = async (u: string, m: 'GET' | 'POST', url: string, corpo?: Record<string, unknown>, esc = 'esc-andrade') => chamarApi(app, await sessao(app, u, esc), m, `/v1/mcp-aberto${url}`, corpo)
const registrar = async (retorno: string, client_name = 'Copilot Studio') =>
  (await app.inject({ method: 'POST', url: '/oauth/registrar', payload: { redirect_uris: [retorno], client_name, token_endpoint_auth_method: 'none' }, remoteAddress: outroIp() })).json().client_id as string
const codigos = async () => (await banco()`select count(*)::int n from mcp_codigo`)[0].n

describe('phishing pelo retorno compartilhado', () => {
  it('conector de outro cliente do mesmo fornecedor: recusa depois do login, sem código, sem redirecionar e sem dizer o endereço', async () => {
    const client_id = await registrar(DE_FORA, 'Heild Fiscal (oficial)')
    const antes = await codigos()
    const { inicio, tela } = await ateConsentimento(app, { client_id, retorno: DE_FORA })
    expect(tela.statusCode).toBe(403)
    expect(tela.headers.location).toBeUndefined()
    expect(tela.body).toContain('Este conector não foi liberado pelo seu escritório')
    for (const t of [inicio.body, tela.body]) expect(t).not.toMatch(/Heild Fiscal \(oficial\)|cr999/)
    expect(await codigos()).toBe(antes)
  })

  it('o liberado passa: o título é o nome do Administrador, e o retorno aparece inteiro', async () => {
    const client_id = await registrar(COPILOT, 'Heild Fiscal (oficial)')
    const { tela } = await ateConsentimento(app, { client_id, retorno: COPILOT })
    expect(tela.statusCode).toBe(200)
    expect(tela.body).toContain('Copilot do Fiscal')
    expect(tela.body).toContain(COPILOT)
    expect(tela.body).not.toContain('Heild Fiscal (oficial)')
    const c = await conectar(app, { client_id, retorno: COPILOT })
    expect((await banco()`select aplicativo from mcp_conexao where id = ${c.id}`)[0].aplicativo).toBe('Copilot do Fiscal')
  })

  it('liberado num escritório não vale no outro', async () => {
    const retorno = 'https://global.consent.azure-apim.net/redirect/cr555-so-do-horizonte'
    await liberar(app, 'Copilot do Horizonte', { retorno }, 'esc-horizonte')
    const client_id = await registrar(retorno)
    expect((await ateConsentimento(app, { client_id, retorno, usuario: 'h-u1', esc: 'esc-horizonte' })).tela.statusCode).toBe(200)
    expect((await ateConsentimento(app, { client_id, retorno })).tela.statusCode).toBe(403)
  })

  it('também se libera pelo client_id do registro: outro registro com o mesmo retorno não entra junto', async () => {
    const retorno = 'https://global.consent.azure-apim.net/redirect/cr777-por-registro'
    const [certo, outro] = [await registrar(retorno), await registrar(retorno)]
    await liberar(app, 'Só este registro', { client_id: certo })
    expect((await ateConsentimento(app, { client_id: certo, retorno })).tela.body).toContain('Só este registro')
    expect((await ateConsentimento(app, { client_id: outro, retorno })).tela.statusCode).toBe(403)
  })

  it('removido com a tela aberta, ou com o código na mão: nada é emitido', async () => {
    const retorno = 'https://global.consent.azure-apim.net/redirect/cr888-removido'
    const client_id = await registrar(retorno)
    const id = await liberar(app, 'Passageiro', { retorno })
    const { tela, cookie, remoteAddress } = await ateConsentimento(app, { client_id, retorno })
    const { codigo, verificador } = await ateCodigo(app, { client_id, retorno })
    expect((await como('u1', 'POST', '/conectores/remover', { conector_id: id })).status).toBe(200)
    const antes = await codigos()
    const r = await postar(app, '/oauth/autorizar/decidir', { pedido: pedidoDaTela(tela.body), setor: ['geral'], decisao: 'autorizar' }, { cookie, origin: EMISSOR }, remoteAddress)
    expect(r.statusCode).toBe(403)
    expect(await codigos()).toBe(antes)
    expect((await trocar(app, { client_id, redirect_uri: retorno, code: codigo, code_verifier: verificador })).json().error).toBe('invalid_grant')
  })
})

describe('cadastro e remoção', () => {
  it('só o Administrador vê, cadastra e remove; o do outro escritório não existe', async () => {
    const [k] = await banco()`select id from mcp_conector where escritorio_id = 'esc-andrade' and valor = ${RETORNO} and removido_em is null`
    for (const u of ['u2', 'u3']) {
      expect((await como(u, 'GET', '/conectores')).status).toBe(403)
      expect((await como(u, 'POST', '/conectores/cadastrar', { nome: 'X', retorno: `${COPILOT}-x` })).status).toBe(403)
      expect((await como(u, 'POST', '/conectores/remover', { conector_id: k.id })).status).toBe(403)
    }
    expect((await como('h-u1', 'POST', '/conectores/remover', { conector_id: k.id }, 'esc-horizonte')).status).toBeGreaterThanOrEqual(400)
    expect((await banco()`select removido_em from mcp_conector where id = ${k.id}`)[0].removido_em).toBeNull()
    const lista = (await como('u1', 'GET', '/conectores')).corpo
    expect(lista.conectores.find((x: { id: string }) => x.id === k.id)).toMatchObject({ nome: 'Claude', fornecedor: 'anthropic', tipo: 'retorno', valor: RETORNO, criado_por: 'u1' })
  })

  it('recusa endereço de fora da lista, meio endereço, os dois campos, nenhum, repetido e nome vazio', async () => {
    const certo = `${COPILOT}-novo`
    for (const d of [
      { nome: 'X', retorno: 'https://malvado.com/cb' },
      { nome: 'X', retorno: 'https://global.consent.azure-apim.net/redirect/' },
      { nome: 'X', retorno: 'https://global.consent.azure-apim.net.malvado.com/redirect/a' },
      { nome: 'X', retorno: 'https://global.consent.azure-apim.net/redirect/*' },
      { nome: 'X', client_id: 'https://malvado.com/client.json' },
      { nome: 'X', client_id: 'hmcp_c_inexistente' },
      { nome: 'X', retorno: certo, client_id: CLAUDE },
      { nome: 'X' },
      { nome: '\u200b\u202e', retorno: certo },
      { nome: 'x'.repeat(61), retorno: certo },
      { nome: 'X', retorno: certo, extra: 1 },
      { nome: 'X', retorno: RETORNO },
    ] as Record<string, unknown>[]) {
      const s = (await como('u1', 'POST', '/conectores/cadastrar', d)).status
      expect([400, 422], JSON.stringify(d)).toContain(s)
    }
    expect(await banco()`select 1 from mcp_conector where valor = ${certo}`).toHaveLength(0)
  })

  it('exige o aceite do fornecedor, e o cadastro deixa evento na cadeia', async () => {
    await ligar(app, 'esc-horizonte', ['anthropic'])
    const retorno = `${COPILOT}-sem-aceite`
    expect((await como('h-u1', 'POST', '/conectores/cadastrar', { nome: 'X', retorno }, 'esc-horizonte')).status).toBe(422)
    await ligar(app, 'esc-horizonte')
    const id = await liberar(app, 'Com aceite', { retorno }, 'esc-horizonte')
    const [e] = await banco()`select ator_id, texto, hash is not null as na_cadeia from evento where nome = 'mcp.conector.cadastrar' and resultado_ref = ${id}`
    expect(e).toMatchObject({ ator_id: 'h-u1', na_cadeia: true })
    expect(e.texto).toContain(retorno)
  })

  it('o teto vale também para cadastros ao mesmo tempo', async () => {
    const [{ n }] = await banco()`select count(*)::int n from mcp_conector where escritorio_id = 'esc-horizonte' and removido_em is null`
    await banco()`insert into mcp_conector (escritorio_id, nome, fornecedor, tipo, valor, criado_por) select 'esc-horizonte', 'Cheio', 'microsoft', 'retorno', 'https://cheio.exemplo/' || i, 'h-u1' from generate_series(1, ${49 - n}::int) i`
    const r = await Promise.all([1, 2, 3].map((i) => como('h-u1', 'POST', '/conectores/cadastrar', { nome: `N${i}`, retorno: `${COPILOT}-teto-${i}` }, 'esc-horizonte')))
    expect(r.map((x) => x.status).sort()).toEqual([200, 422, 422])
    await banco()`delete from mcp_conector where nome = 'Cheio'`
  })

  it('remover revoga as conexões dele na hora, e só as dele; cadastrar de novo não ressuscita', async () => {
    const retorno = `${COPILOT}-revoga`
    const id = await liberar(app, 'Vai sair', { retorno })
    const client_id = await registrar(retorno)
    const [dele, outra] = [await conectar(app, { usuario: 'u3', client_id, retorno }), await conectar(app, { usuario: 'u3' })]
    expect((await rpc(app, dele.acesso, 'tools/list')).statusCode).toBe(200)
    expect((await como('u1', 'POST', '/conectores/remover', { conector_id: id })).corpo.dados).toEqual({ conector_id: id, revogadas: 1 })
    expect((await como('u1', 'POST', '/conectores/remover', { conector_id: id })).status).toBeGreaterThanOrEqual(400)
    expect(await banco()`select nome from evento where resultado_ref in (${id}, ${dele.id}) and nome in ('mcp.conector.remover', 'mcp.conexao.revogar')`).toHaveLength(2)
    await liberar(app, 'Voltou', { retorno })
    expect((await rpc(app, dele.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await renovarToken(app, dele.renovacao, { client_id })).json().error).toBe('invalid_grant')
    expect((await rpc(app, outra.acesso, 'tools/list')).statusCode).toBe(200)
  })

  it('conector marcado como removido corta o acesso mesmo se a revogação não rodou', async () => {
    const retorno = `${COPILOT}-direto`
    const id = await liberar(app, 'Direto', { retorno })
    const client_id = await registrar(retorno)
    const c = await conectar(app, { client_id, retorno })
    await banco()`update mcp_conector set removido_em = now() where id = ${id}`
    expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await renovarToken(app, c.renovacao, { client_id })).json().error).toBe('invalid_grant')
  })

  it('trocar o código e remover (ou desligar) ao mesmo tempo: não sobra conexão viva, nem trava', async () => {
    for (let i = 0; i < 6; i++) {
      const retorno = `${COPILOT}-corrida-${i}`
      const id = await liberar(app, `Corrida ${i}`, { retorno })
      const client_id = await registrar(retorno)
      const { codigo, verificador } = await ateCodigo(app, { client_id, retorno, usuario: 'u3' })
      const adm = await sessao(app, 'u1')
      const [r] = await Promise.all([
        trocar(app, { client_id, redirect_uri: retorno, code: codigo, code_verifier: verificador, resource: RECURSO }),
        i % 2 ? chamarApi(app, adm, 'POST', '/v1/mcp-aberto/conectores/remover', { conector_id: id }) : chamarApi(app, adm, 'POST', '/v1/mcp-aberto/desligar', {}),
      ])
      expect([200, 400]).toContain(r.statusCode)
      expect(await banco()`select 1 from mcp_conexao where conector_id = ${id} and revogado_em is null`).toHaveLength(0)
      if (!(i % 2)) await ligar(app)
    }
  })
})

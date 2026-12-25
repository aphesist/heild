import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { tokenDe } from '@heild/arquivos'
import { prazoDoPedido } from '@heild/processos'
import { authAdminMemoria, definirAuthAdmin } from '../src/auth/contas.ts'
import { abrirSessao, esquecerTokens } from '../src/auth/sessao.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { executar, type Pedido } from '../src/executor/executor.ts'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, entrar, ferramenta, lerLote, montarMundo, type Mundo } from './e2-ajuda.ts'

/** O convite do app com a demonstração desligada: login no Supabase Auth (falso, em memória) e o gancho de token em SQL. */
let m: Mundo
let app: Mundo['app']
const auth = authAdminMemoria()
const antes = { url: config.supabaseUrl, jwks: config.supabaseJwksUrl, demo: config.demonstracao }
let servidor: Server
let privada: CryptoKey
let adm: string

/** O token que o Supabase daria: as claims passam pelo gancho de verdade. */
async function entrarNoSupabase(auth_id: string, nivel = 'aal1') {
  const [g] = await banco()`select heild_interno.gancho_token(${banco().json({ user_id: auth_id, claims: { role: 'authenticated', aal: nivel, app_metadata: { escritorio_id: 'forjado', login_id: 'forjado' } } })}) as r`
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

  it('o tempo do pedido acabou no meio: o convite volta a valer, e o mesmo link termina', async () => {
    config.demonstracao = true
    const c = await convidar('c3', 'demorou@exemplo.test')
    config.demonstracao = false
    const aceitar = () => post('/v1/app-cliente/convite/aceitar', { token: c.token, senha: 'senha-de-teste-1' })
    const definir = auth.definirSenha
    auth.definirSenha = async (id, senha) => {
      await definir(id, senha)
      prazoDoPedido()!.ate = 0
    }
    const r = await aceitar()
    auth.definirSenha = definir
    expect(r.statusCode).toBe(503)
    expect(r.json()).toMatchObject({ codigo: 'SERVICO_INDISPONIVEL', mensagem: 'O acesso não terminou de ser criado: tente de novo com o mesmo link.' })
    expect((await aceitar()).statusCode).toBe(200)
  })

  it('e-mail com login de outro escritório: a resposta não conta', async () => {
    await auth.criar('alheio@exemplo.test', randomUUID())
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
    const auth_id = await auth.criar('antiga@exemplo.test', randomUUID())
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

  it('o BPO que decide ou move dinheiro está desligado: nenhuma porta passa, para ninguém, e nada muda', async () => {
    const ESC = 'esc-andrade'
    config.demonstracao = true
    // Preparado com a demonstração ligada, como se já estivesse no banco: lote no cliente, conta liberada, alçada proposta e um cartão de integrante à espera.
    const op = (t: string, operacao_: string, ...argumentos: unknown[]) => operacao(app, t, { tipo: 'operacao', operacao: operacao_, argumentos })
    const nova = (id: string) => banco()`insert into bpo_conta (escritorio_id, id, criado_em, atualizado_em, cliente_id, tipo, contraparte, categoria, valor, vencimento, origem, etapa, digitado_por_nome, conferencias, lancar_no_erp)
      select escritorio_id, ${id}, now(), now(), cliente_id, tipo, 'Fornecedor', categoria, 100, vencimento, origem, 'conferida', digitado_por_nome, conferencias, lancar_no_erp from bpo_conta where escritorio_id = ${ESC} and id = 'mc1'`
    for (const id of ['bp-1', 'bp-2', 'bp-3', 'bp-4', 'bp-5', 'bp-r']) await nova(id)
    await banco()`update bpo_conta set etapa = 'capturada', conferencias = '[]', digitado_por_id = 'u-outra' where escritorio_id = ${ESC} and id = any(${['bp-4', 'bp-5']})`
    await banco()`update bpo_conta set etapa = 'aberta', tipo = 'receber', conferencias = '[]' where escritorio_id = ${ESC} and id = 'bp-r'`
    const [transacao] = await banco()`select id from bpo_transacao where escritorio_id = ${ESC} and cliente_id = 'c8' and situacao = 'pendente' order by id limit 1`
    const [fornecedor] = await banco()`select id from bpo_fornecedor where escritorio_id = ${ESC} and cliente_id = 'c8' order by id limit 1`
    const captura = { cliente_id: 'c8', contraparte: 'Papelaria', categoria: 'Materiais', valor: 50, vencimento: '2027-01-10', origem: 'lançada à mão' }
    const socio = await convidarEAceitar(m, adm, { cliente_id: 'c8', nome: 'Rogério Almeida', email: 'rogerio.prod@exemplo.test', papel: 'socio', servico: 'bpo_financeiro' })
    const montar = async (id: string) => {
      const r = await op(adm, 'bpo.lotes.montarEEnviar', 'c8', [id], { saldo: 1000, modo: 'M1', expiraEm: new Date(Date.now() + 86_400_000).toISOString(), podeAprovar: ['Rogério Almeida'] })
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      return r.corpo.linhas.bpo_lote[0].id as string
    }
    const [aberto, aprovado] = [await montar('bp-1'), await montar('bp-2')]
    expect((await ferramenta(app, socio.token, 'pagamento_lote.aprovar', await lerLote(m, socio.token, aprovado))).status).toBe(200)
    const proposta = await op(adm, 'bpo.alcadas.propor', 'c8', { faixa1: 1, faixa2: 2, janela: 'x', pessoas: {} })
    const alcada = proposta.corpo.linhas.bpo_alcada.find((y: { situacao: string }) => y.situacao === 'proposta').id as string
    const alterar = { tipo: 'operacao', operacao: 'bpo.alcadas.atualizar', argumentos: [alcada, { faixa2: 9 }] }
    expect((await operacao(app, adm, alterar, { integrante: 'i-atendimento' })).status).toBe(202)
    const [cartao] = await banco()`select id from cartao_aprovacao where escritorio_id = ${ESC} and ferramenta = 'alcada.alterar' and status = 'pendente'`
    const visto = await lerLote(m, socio.token, aberto)

    config.demonstracao = false
    const [u] = await banco()`select id from usuario where escritorio_id = ${ESC} and papel = 'administrador' order by id limit 1`
    const daEquipe = randomUUID()
    await banco()`insert into conta_auth (auth_id, escritorio_id, tipo, usuario_id) values (${daEquipe}, ${ESC}, 'equipe', ${u!.id})`
    const gestor = (await entrarNoSupabase(daEquipe, 'aal2')).jwt
    // A pessoa do cliente entra com o login que o aceite criou.
    const doSocio = String((await banco()`select auth_id from conta_auth where escritorio_id = ${ESC} and login_id = ${socio.login_id}`)[0]!.auth_id)
    const cliente = (await entrarNoSupabase(doSocio)).jwt
    expect((await sessao(gestor)).json().ator).toMatchObject({ tipo: 'pessoa', usuario_id: u!.id })
    expect((await sessao(cliente)).json().ator).toMatchObject({ tipo: 'pessoa_cliente', login_id: socio.login_id })

    // A porta genérica já nasce fechada em produção: aqui se confere a trava do BPO por trás dela, direto no executor.
    const daSessao = await abrirSessao(sqlApi(), { sub: String(u!.id), auth_sub: daEquipe, escritorio_id: ESC, tipo: 'equipe', aal: 'aal2', sid: randomUUID() })
    const direto = (comando: object, validarApenas = false) => executar(sqlApi(), { sessao: daSessao, comando: { ids: [], ...comando }, rotulo: 'teste', chave: validarApenas ? null : randomUUID(), validarApenas, entradaOriginal: comando } as unknown as Pedido) as Promise<{ status: number; corpo: Record<string, any> }>
    const doGestor = (operacao_: string, ...argumentos: unknown[]) => direto({ tipo: 'operacao', operacao: operacao_, argumentos })
    const retrato = async () => (await banco()`select (select md5(string_agg(l::text, '' order by id)) from bpo_lote l) as l, (select md5(string_agg(l::text, '' order by id)) from bpo_conta l) as c, (select md5(string_agg(l::text, '' order by id)) from bpo_alcada l) as a, (select md5(string_agg(l::text, '' order by id)) from bpo_perfil l) as p, (select md5(string_agg(l::text, '' order by id)) from cartao_aprovacao l) as k`)[0]
    const antes = await retrato()
    const gravar = (tabela: string, linha: object) => operacao(app, gestor, { tipo: 'linhas', gravar: [{ tabela, linha: { escritorio_id: ESC, criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), ...linha } }], remover: [] })
    const [perfil] = await banco()`select * from bpo_perfil where escritorio_id = ${ESC} and cliente_id = 'c8'`
    // Duas pessoas com o mesmo nome e alçadas diferentes na ficha.
    const homonimo = (alcadaPagamento: number) => ({ nome: 'Ana Souza', papel: 'financeiro', assuntos: [], alcadaPagamento })
    await banco()`update cliente set extras = jsonb_set(extras, '{ficha,contatos}', ${banco().json([homonimo(100), homonimo(9000)])} || (extras->'ficha'->'contatos')) where escritorio_id = ${ESC} and id = 'c8'`
    const [item] = await banco()`select id from bpo_item_fila where escritorio_id = ${ESC} and situacao = 'aberto' order by id limit 1`
    const [rotina] = await banco()`select id from bpo_rotina where escritorio_id = ${ESC} order by id limit 1`
    const [ficha] = await banco()`select * from cliente where escritorio_id = ${ESC} and id = 'c8'`
    const comContatos = (muda: (c: Record<string, any>, i: number) => object) => ({ extras: { ...ficha!.extras, ficha: { ...ficha!.extras.ficha, contatos: ficha!.extras.ficha.contatos.flatMap(muda) } } })
    const naFicha = (campos: object) => doGestor('clientes.atualizar', 'c8', campos)
    const recusas: Record<string, () => Promise<{ status: number; corpo: Record<string, unknown> }>> = {
      'cliente aprova': () => ferramenta(app, cliente, 'pagamento_lote.aprovar', visto),
      'cliente recusa': () => ferramenta(app, cliente, 'pagamento_lote.recusar', { lote_id: aberto, motivo: 'Conta suspeita' }),
      'cliente libera': () => ferramenta(app, cliente, 'pagamento.liberar', { lote_id: aprovado }),
      'cliente aceita alçada': () => ferramenta(app, cliente, 'alcada.aceitar', { alcada_id: alcada, decisao: 'aceitar' }),
      'equipe monta lote': () => doGestor('bpo.lotes.montarEEnviar', 'c8', ['bp-3'], { saldo: 1, modo: 'M1', expiraEm: new Date(Date.now() + 86_400_000).toISOString(), podeAprovar: ['Rogério Almeida'] }),
      ...Object.fromEntries(['aprovar', 'recusar', 'liberar', 'expirar', 'refazer', 'atualizar'].map((n) => [`equipe: lote ${n}`, () => doGestor(`bpo.lotes.${n}`, aberto, 'Rogério Almeida', 'x')])),
      'equipe propõe alçada': () => doGestor('bpo.alcadas.propor', 'c8', { faixa1: 1, faixa2: 2, janela: 'x', pessoas: {} }),
      ...Object.fromEntries(['aceitar', 'recusar', 'retirar'].map((n) => [`equipe: alçada ${n}`, () => doGestor(`bpo.alcadas.${n}`, alcada, 'Rogério Almeida')])),
      'equipe dá como paga': () => doGestor('bpo.contas.marcarPaga', 'bp-2'),
      'equipe muda a etapa': () => doGestor('bpo.contas.atualizar', 'bp-3', { etapa: 'aprovada' }),
      'equipe mexe na conta do lote': () => doGestor('bpo.contas.atualizar', 'bp-1', { valor: 1 }),
      'equipe cancela a conta do lote': () => doGestor('bpo.contas.cancelar', 'bp-1', 'Duplicada'),
      'equipe troca o modo': () => doGestor('bpo.perfis.atualizar', perfil!.id, { modo_pagamento: perfil!.modo_pagamento === 'M2' ? 'M1' : 'M2' }),
      'equipe troca o teto': () => doGestor('bpo.perfis.atualizar', perfil!.id, { teto_m2: 999_999 }),
      'equipe dá a receber como recebida': () => doGestor('bpo.contas.atualizar', 'bp-r', { etapa: 'recebida' }),
      'equipe baixa a receber': () => doGestor('bpo.contas.marcarPaga', 'bp-r'),
      'equipe concilia': () => doGestor('conciliacaoOperacao.conciliar', transacao!.id, 'Vendas'),
      'equipe lança a baixa': () => doGestor('conciliacaoOperacao.marcarBaixaLancada', transacao!.id),
      'equipe concilia pelo repositório': () => doGestor('bpo.transacoes.atualizar', transacao!.id, { situacao: 'conciliada' }),
      'equipe põe no próximo lote': () => doGestor('bpo.contas.porNoProximoLote', 'bp-3'),
      'equipe passa a conferência ao cliente': () => doGestor('bpo.contas.clienteConfere', 'bp-4'),
      'equipe confere à mão': () => doGestor('bpo.contas.atualizar', 'bp-4', { etapa: 'conferida' }),
      'equipe escreve a conferência': () => doGestor('bpo.contas.atualizar', 'bp-4', { conferencias: [{ id: 'x', nome: 'Outra', gestor: true, em: new Date().toISOString() }] }),
      'equipe captura já conferida': () => doGestor('bpo.contas.capturar', { ...captura, etapa: 'conferida' }),
      'equipe captura em nome de outra pessoa': () => doGestor('bpo.contas.capturar', { ...captura, digitado_por_id: 'u-outra' }),
      'equipe muda o valor depois da conferência': () => doGestor('bpo.contas.atualizar', 'bp-3', { valor: 9 }),
      'etapa e campo que ainda não existem': () => doGestor('bpo.contas.atualizar', 'bp-4', { agendada_para: '2027-01-10' }),
      'teto que ainda não existe': () => doGestor('bpo.perfis.atualizar', perfil!.id, { teto_m3: 1 }),
      'equipe troca o aprovador': () => doGestor('bpo.perfis.atualizar', perfil!.id, { escalonamento: { ...perfil!.escalonamento, aprovador: 'Outra' } }),
      'equipe cria fornecedor com banco': () => doGestor('bpo.fornecedores.criar', { cliente_id: 'c8', nome: 'Novo', banco: '001 / 1 / 1', risco: 'recorrente' }),
      'equipe troca o banco do fornecedor': () => doGestor('bpo.fornecedores.atualizar', fornecedor!.id, { banco: '001 / 1 / 1' }),
      'equipe sobe a alçada na ficha': () => naFicha(comContatos((x) => (x.alcadaPagamento ? { ...x, alcadaPagamento: x.alcadaPagamento * 10 } : x))),
      'equipe dá alçada a outro contato': () => naFicha(comContatos((x, i) => (i ? [x] : [x, { nome: 'Outra Pessoa', papel: 'financeiro', assuntos: [], alcadaPagamento: 5 }]))),
      'equipe repete um contato com outra alçada': () => naFicha(comContatos((x) => [{ ...x, alcadaPagamento: 1 }, x])),
      'equipe dá a alçada do homônimo ao outro': () => naFicha({ extras: { ...ficha!.extras, ficha: { ...ficha!.extras.ficha, contatos: [homonimo(9000), homonimo(9000), ...ficha!.extras.ficha.contatos.slice(2)] } } }),
      'equipe muda o valor do pedido na fila': () => doGestor('bpo.fila.atualizar', item!.id, { valor: 9 }),
      'equipe troca o cliente do pedido na fila': () => doGestor('bpo.fila.atualizar', item!.id, { cliente_id: 'c2' }),
      'equipe troca o cliente da rotina': () => doGestor('bpo.rotinas.atualizar', rotina!.id, { cliente_id: 'c2' }),
      'equipe põe alguém na aprovação reforçada': () => naFicha(comContatos((x) => ({ ...x, reforcada: !x.reforcada }))),
      'equipe troca o nome de quem tem alçada': () => naFicha(comContatos((x) => ({ ...x, nome: `${x.nome} Neto` }))),
      'tabela: lote': () => gravar('bpo_lote', { id: aberto, situacao: 'aprovado' }),
      'tabela: conta': () => gravar('bpo_conta', { id: 'bp-3', etapa: 'liberada' }),
      'tabela: alçada': () => gravar('bpo_alcada', { id: alcada, situacao: 'vigente' }),
      'cartão aprovado': () => ferramenta(app, gestor, 'aprovacao.decidir', { cartao_id: cartao!.id, decisao: 'aprovado' }),
    }
    for (const [nome, chamar] of Object.entries(recusas)) {
      const r = await chamar()
      expect([r.status, r.corpo.codigo, r.corpo.mensagem], `${nome}: ${JSON.stringify(r.corpo)}`).toEqual([404, 'DEMONSTRACAO_DESLIGADA', 'O BPO financeiro no servidor ainda não está disponível.'])
    }
    expect(await retrato()).toEqual(antes)
    // O integrante chega ao executor pelo orquestrador (B3), sem passar pela porta HTTP. A recusa vem antes de existir cartão.
    const doIntegrante = (comando: object) => executar(sqlApi(), { sessao: { claims: { sub: randomUUID(), escritorio_id: ESC }, ctx: { ator: { tipo: 'integrante', id: 'i-atendimento', nome: 'Atendimento' }, origem: 'orquestrador' } }, comando, rotulo: 'teste', chave: randomUUID(), validarApenas: false, entradaOriginal: comando } as unknown as Pedido)
    const pelaTabela = ['bpo_lote', 'bpo_conta', 'bpo_alcada', 'bpo_perfil', 'bpo_transacao', 'bpo_agendamento'].flatMap((tabela) => [{ tipo: 'linhas', gravar: [{ tabela, linha: { id: 'bp-novo', cliente_id: 'c8' } }], remover: [] }, { tipo: 'linhas', gravar: [], remover: [{ tabela, id: 'bp-novo' }] }])
    const pelaOperacao = ['bpo.lotes.montarEEnviar', 'bpo.alcadas.propor', 'bpo.contas.marcarPaga', 'conciliacaoOperacao.conciliar', 'bpo.agendamentos.criar'].map((operacao_) => ({ tipo: 'operacao', operacao: operacao_, argumentos: ['c8', ['bp-3'], {}], ids: [] }))
    for (const comando of [...pelaTabela, ...pelaOperacao]) expect(await doIntegrante(comando), JSON.stringify(comando)).toMatchObject({ status: 404, corpo: { codigo: 'DEMONSTRACAO_DESLIGADA' } })
    expect(await retrato()).toEqual(antes)
    // O cartão que ficou velho também não pede outro.
    await banco()`update bpo_alcada set versao_linha = versao_linha + 1 where escritorio_id = ${ESC} and id = ${alcada}`
    const velho = { a: (await retrato())!.a, k: antes!.k }
    expect((await recusas['cartão aprovado']!()).corpo.codigo).toBe('DEMONSTRACAO_DESLIGADA')
    expect(await retrato()).toEqual({ ...antes, ...velho })
    const simulado = await direto({ tipo: 'operacao', operacao: 'bpo.lotes.expirar', argumentos: [aberto] }, true)
    expect(simulado.corpo).toMatchObject({ resultado: 'validado', erros: [{ codigo: 'DEMONSTRACAO_DESLIGADA' }] })
    expect(await retrato()).toEqual({ ...antes, ...velho })
    // O que não decide nem move dinheiro segue valendo, e tirar um dos homônimos da ficha também.
    expect((await doGestor('bpo.contas.atualizar', 'bp-3', { alerta: 'conferir dados bancários' })).status).toBe(200)
    expect((await doGestor('bpo.perfis.atualizar', perfil!.id, { sla: 'no dia' })).status).toBe(200)
    expect((await doGestor('bpo.contas.atualizar', 'bp-4', { valor: 60 })).status).toBe(200)
    // Quem propôs a alçada não confere: aqui foi outra pessoa.
    await banco()`update bpo_alcada set proposta_por_id = 'u-outra' where escritorio_id = ${ESC} and id = ${alcada}`
    const pode: Record<string, unknown[]> = { 'bpo.contas.capturar': [captura], 'bpo.contas.conferir': ['bp-4'], 'bpo.contas.cancelar': ['bp-5', 'Duplicada'] }
    for (const [n, argumentos] of Object.entries(pode)) {
      const r = await doGestor(n, ...argumentos)
      expect(r.status, `${n}: ${JSON.stringify(r.corpo)}`).toBe(200)
    }
    for (const [n, ...argumentos] of [['bpo.fila.reatribuir', item!.id, 'Outra Pessoa'], ['filaOperacao.comentar', item!.id, 'Liguei'], ['filaOperacao.resolver', item!.id, 'Feito'], ['bpo.rotinas.atualizar', rotina!.id, { ativa: false }]] as [string, ...unknown[]][]) {
      const r = await doGestor(n, ...argumentos)
      expect(r.status, `${n}: ${JSON.stringify(r.corpo)}`).toBe(200)
    }
    // O resto da ficha muda, com a alçada de cada um como estava.
    const daFicha = await naFicha(comContatos((x) => ({ ...x, whatsapp: '+55 11 90000-0000' })))
    expect(daFicha.status, JSON.stringify(daFicha.corpo)).toBe(200)
    expect((await naFicha(comContatos((x, i) => (i === 0 ? [] : [x])))).status).toBe(200)
    expect((await sessao(cliente)).statusCode).toBe(200)
  })

  it('senha fraca e token torto não passam da porta', async () => {
    expect((await post('/v1/app-cliente/convite/aceitar', { token: 'x'.repeat(43), senha: 'senha-de-teste-1' })).json().codigo).toBe('CODIGO_INVALIDO')
    expect((await post('/v1/app-cliente/convite/aceitar', { token: 'x'.repeat(43), senha: '123' })).statusCode).toBe(400)
    expect((await post('/v1/app-cliente/convite/ver', { token: "' or 1=1 --aaaaaaaaaaaa" })).statusCode).toBe(401)
  })
})

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ContextoExec, Envelope } from '@heild/processos'
import { doBanco, esperar, gerarA1, integrante, montar, mundo, pessoa, respostaJson, semear, type Ambiente, type Mundo, type Semente } from './ambiente.ts'

let m: Mundo
let a: Ambiente
let s: Semente
let admin: ContextoExec

beforeAll(async () => {
  m = await mundo()
  a = await montar(m, { workers: true })
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  s = await semear(a.sql)
  admin = await pessoa(a.sql, s.esc, 'u-admin', 'tela')
  m.limpar()
})
const dados = <T = any>(e: Envelope) => {
  if (e.resultado !== 'ok') throw new Error(JSON.stringify(e))
  return e.dados as T
}
const cliente = (cliente_id = s.cliente): ContextoExec => ({ escritorio_id: s.esc, origem: 'tela', ator: { tipo: 'pessoa_cliente', cliente_id, nome: 'Dona' } })

it('do certificado ao dado, sem configurar nada: o cliente envia e aceita, e a captura começa sozinha', async () => {
  m.estado.responder = () => respostaJson({ docs: [{ n: 1, corpo: 'a' }, { n: 2, corpo: 'b' }], ultimo: 2, ha_mais: false, espera: 3600 })
  const a1 = gerarA1({ cnpj: s.cnpj })
  const d = await a.cofre.depositar(cliente(), { tipo: 'a1_cliente', pfx: a1.pfx, senha: a1.senha })
  const v = dados(await a.registro.chamar(cliente(), 'credencial.vincular_minha', { credencial_id: d.id, servicos_autorizados: ['captura'], termo_versao: 'v1' }))
  expect(v).toMatchObject({ situacao: 'ativa', cliente_id: s.cliente })
  // O evento liga o cursor; a varredura de cada minuto (aqui, chamada pelo teste) põe na fila.
  await esperar(() => a.sql`select 1 from conexao_cursor where escritorio_id = ${s.esc}`, (l) => l.length === 1)
  await a.c.agendar()
  await esperar(() => a.sql`select 1 from conexao_item where escritorio_id = ${s.esc} and situacao = 'processado'`, (l) => l.length === 2)
  expect(dados(await a.registro.chamar(admin, 'conector.ver', { conector: 'orgao' })).conectores[0]).toMatchObject({ automatico: true, conexoes: [{ situacao: 'ativa', clientes: 1, clientes_parados: 0 }] })
  // Revogou: para só o que dependia dele.
  dados(await a.registro.chamar(cliente(), 'credencial.revogar_minha', { credencial_id: d.id }))
  await esperar(() => a.sql`select situacao, motivo from conexao_cursor where escritorio_id = ${s.esc}`, (l) => l[0]!.situacao === 'pausado' && l[0]!.motivo === 'credencial')
  await a.c.agendar()
  expect(m.pedidos()).toHaveLength(1)
})

it('a manifestação conclusiva, no app, pede um aceite só dela, com a versão do texto que o cliente leu', async () => {
  const a1 = gerarA1({ cnpj: s.cnpj })
  const d = await a.cofre.depositar(cliente(), { tipo: 'a1_cliente', pfx: a1.pfx, senha: a1.senha })
  const vincular = (e: object) => a.registro.chamar(cliente(), 'credencial.vincular_minha', { credencial_id: d.id, servicos_autorizados: ['captura', 'manifestacao_conclusiva'], termo_versao: 'v1', ...e })
  const { aceites } = dados(await a.registro.chamar(cliente(), 'credencial.listar_minhas', {}))
  const { versao, texto } = aceites.manifestacao_conclusiva as { versao: string; texto: string }
  expect(texto).toContain('não se desfaz')
  expect(await vincular({})).toMatchObject({ codigo: 'ACEITE_CONCLUSIVA', campo: 'aceite_conclusiva', mensagem: expect.stringContaining(texto) })
  expect(await vincular({ aceite_conclusiva: 'outra' })).toMatchObject({ codigo: 'ACEITE_CONCLUSIVA' })
  expect(dados(await vincular({ aceite_conclusiva: versao }))).toMatchObject({ situacao: 'ativa', servicos_autorizados: ['captura', 'manifestacao_conclusiva'] })
  expect((await a.sql`select argumentos_resumo from evento where escritorio_id = ${s.esc} and nome = 'credencial.vincular' order by criado_em desc limit 1`)[0]!.argumentos_resumo).toMatchObject({ aceites: [versao] })
})

describe('quem pode', () => {
  it('colaborador, integrante e cliente não mexem em conexão nem em credencial do escritório', async () => {
    const ana = await pessoa(a.sql, s.esc, 'u-ana', 'tela')
    const robo = await integrante(a.sql, s.esc, 'u-admin')
    const r = async (ctx: ContextoExec, nome: string, e: object) => (await a.registro.chamar(ctx, nome, e)).resultado
    const casos: [string, object][] = [
      ['conector.habilitar', { conector: 'pago', ambiente: 'producao', aceita_termo: true }],
      ['conector.pausar', { conector: 'orgao', acao: 'pausar' }],
      ['conector.teto', { teto_centavos: 100 }],
      ['conector.configurar', { conector: 'pago', configuracao: {} }],
      ['conector.testar', { conector: 'pago' }],
      ['credencial.vincular', { credencial_id: 'x', servicos_autorizados: ['captura'], termo_versao: 'v1' }],
      ['credencial.revogar', { credencial_id: 'x', motivo: 'teste' }],
      ['rotina.reprocessar', { id: 'documento:x' }],
    ]
    for (const [nome, e] of casos) for (const ctx of [ana, robo, cliente()]) expect([nome, ctx.ator.tipo, await r(ctx, nome, e)]).toEqual([nome, ctx.ator.tipo, 'negado'])
    expect(await r(robo, 'conector.ver', {})).toBe('ok')
    expect(await r(ana, 'conector.ver', {})).toBe('negado')
    expect(await r(cliente(), 'credencial.listar', {})).toBe('negado')
    expect(await r(admin, 'credencial.listar_minhas', {})).toBe('negado')
  })

  it('entrada com campo a mais é recusada', async () => {
    expect(await a.registro.chamar(admin, 'conector.teto', { teto_centavos: 1, escritorio_id: 'outro' })).toMatchObject({ resultado: 'erro', codigo: 'ENTRADA_INVALIDA' })
  })
})

describe('habilitar um fornecedor', () => {
  it('sem credencial espera; com ela pede o teste; o teste ativa; pausar e retomar; o segredo do webhook não sai em conector.ver', async () => {
    m.estado.responder = () => respostaJson({ nome: 'ok' })
    const h = dados(await a.registro.chamar(admin, 'conector.habilitar', { conector: 'pago', ambiente: 'producao', aceita_termo: true, configuracao: { remetente: 'x' } }))
    expect(h).toMatchObject({ situacao: 'aguardando_credencial', teto_centavos: 1000 })
    expect(h.webhook).toMatch(/^\/v1\/webhooks\/pago\/[\w-]{32}$/)
    expect(await a.registro.chamar(admin, 'conector.testar', { conector: 'pago' })).toMatchObject({ resultado: 'erro', codigo: 'CONEXAO_INATIVA' })
    const d = await a.cofre.depositar(admin, { tipo: 'token_api', destino: 'pago', campos: { token: 'chave-de-teste-123' } })
    dados(await a.registro.chamar(admin, 'credencial.vincular', { credencial_id: d.id, servicos_autorizados: ['consultas', 'mensagens'], termo_versao: 'v1' }))
    const situacao = async () => (await a.sql`select situacao from conexao where escritorio_id = ${s.esc} and conector_id = 'pago'`)[0]?.situacao
    await esperar(situacao, (x) => x === 'teste_pendente')
    // O serviço que a primeira capacidade usa está no termo; o teste passa e liga.
    expect(dados(await a.registro.chamar(admin, 'conector.testar', { conector: 'pago' }))).toMatchObject({ ok: true, situacao: 'ativa' })
    expect(dados(await a.registro.chamar(admin, 'conector.pausar', { conector: 'pago', acao: 'pausar', motivo: 'manutenção' })).situacao).toBe('pausada')
    dados(await a.registro.chamar(admin, 'conector.pausar', { conector: 'pago', acao: 'retomar' }))
    const visto = JSON.stringify(dados(await a.registro.chamar(admin, 'conector.ver', {})))
    expect(visto).not.toContain(h.webhook.split('/').pop())
    expect(visto).not.toContain('chave-de-teste-123')
    expect(await a.registro.chamar(admin, 'conector.configurar', { conector: 'pago', configuracao: { senha: 'x' } })).toMatchObject({ resultado: 'erro', codigo: 'ENTRADA_INVALIDA' })
  })

  it('o teste recusado diz por quê e a conexão fica em erro de credencial', async () => {
    m.estado.responder = () => ({ status: 401 })
    const d = await a.cofre.depositar(admin, { tipo: 'token_api', destino: 'pago', campos: { token: 'chave-errada-12345' } })
    await a.c.credenciais.vincular(admin, { credencial_id: d.id, servicos_autorizados: ['consultas'], termo_versao: 'v1' })
    await a.c.habilitar(admin, { conector: 'pago', ambiente: 'producao', aceita_termo: true })
    expect(dados(await a.registro.chamar(admin, 'conector.testar', { conector: 'pago' }))).toMatchObject({ ok: false, codigo: 'CREDENCIAL', situacao: 'erro_credencial' })
  })
})

it('consumo por cliente soma por conector e mostra só o do escritório', async () => {
  const d = await a.cofre.depositar(admin, { tipo: 'token_api', destino: 'pago', campos: { token: 'chave-de-teste-123' } })
  await a.c.credenciais.vincular(admin, { credencial_id: d.id, servicos_autorizados: ['consultas'], termo_versao: 'v1' })
  await a.c.habilitar(admin, { conector: 'pago', ambiente: 'producao', aceita_termo: true })
  await a.sql`update conexao set situacao = 'ativa' where escritorio_id = ${s.esc}`
  m.estado.responder = () => respostaJson({ nome: 'x' })
  for (const doc of ['1', '2']) await a.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'consultar', entrada: { doc }, cliente_id: s.cliente })
  await a.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'consultar', entrada: { doc: '3' } })
  expect(dados(await a.registro.chamar(admin, 'consumo.por_cliente', {})).linhas).toEqual([
    { cliente_id: s.cliente, cliente: 'Padaria Exemplo Ltda', conector: 'pago', chamadas: 2, centavos: 200 },
    { cliente_id: null, cliente: null, conector: 'pago', chamadas: 1, centavos: 100 },
  ])
})

it('a ronda diária limpa cache vencido e avisa validade sem precisar de sessão', async () => {
  const a1 = gerarA1({ cnpj: s.cnpj, ate: new Date(Date.now() + 14 * 86_400_000) })
  const d = await a.cofre.depositar(admin, { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha })
  await a.c.credenciais.vincular(admin, { credencial_id: d.id, servicos_autorizados: ['captura'], termo_versao: 'v1' })
  await doBanco(a.sql, s.esc, (tx) => tx`insert into conexao_cache (escritorio_id, conector_id, capacidade, chave, resposta, guardada_em, expira_em, servir_ate) values (${s.esc}, 'pago', 'x', 'k', '{}', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day')`)
  await a.c.ronda()
  expect(await a.sql`select 1 from conexao_cache where escritorio_id = ${s.esc}`).toHaveLength(0)
  expect(await a.sql`select 1 from notificacao where escritorio_id = ${s.esc} and id like 'credencial-vence:%'`).toHaveLength(1)
})

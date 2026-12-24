import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { comEscritorio, type ContextoExec } from '@heild/processos'
import { CHAMADORES, errosDaPolitica, type ArquivoDoFornecedor, type Autenticacao, type ErroCofre, type PedidoUso, type PoliticaConector, type TipoCredencial } from '../src/index.ts'
import { gerarA1, servidorHttps, type A1DeTeste, type PedidoRecebido, type RespostaSimulada } from './a1.ts'
import { cartao, conectarTeste, montarCofre, pessoa, semear, type Semente } from './ambiente.ts'

/** O certificado que o fornecedor emite para a conta do escritório (Efí Pix, Inter), guardado junto do id e do segredo. */
const sql = conectarTeste()
let s: Semente
let admin: ContextoExec
let banco: Awaited<ReturnType<typeof servidorHttps>>
let boleto: Awaited<ReturnType<typeof servidorHttps>>
const CNPJ = '11222333000181'
let cert: A1DeTeste

/** Quando dito, é o que o endereço do token responde. */
let noToken: RespostaSimulada | null = null
const atender = (p: PedidoRecebido): RespostaSimulada => (noToken && p.caminho.endsWith('/token') ? noToken : p.caminho.endsWith('/token') ? { corpo: JSON.stringify({ access_token: 'token-do-banco-abcdefgh', expires_in: 3600 }) } : { corpo: `atendido ${p.certificado}` })
beforeAll(async () => {
  cert = gerarA1({ cnpj: CNPJ, sem_icp: true, senha: '' })
  banco = await servidorHttps(['pix.banco-a.com.br', 'api.banco-b.com.br'], atender, { mtls: true })
  boleto = await servidorHttps(['boleto.banco-a.com.br'], atender)
})
afterAll(async () => {
  await Promise.all([banco.fechar(), boleto.fechar()])
  await sql.end()
})
beforeEach(async () => {
  noToken = null
  s = await semear(sql)
  admin = await pessoa(sql, s.esc, 'u-admin', 'tela')
})

const campos = { client_id: 'id+do/escritorio', client_secret: 'segredo-do-banco-123' }
const montar = (o: Parameters<typeof montarCofre>[1] = {}) => montarCofre(sql, { rede: { resolver: (h) => banco.resolver(h) ?? boleto.resolver(h) }, ...o })
const codigo = (p: Promise<unknown>) => p.then(() => 'passou', (e) => (e as ErroCofre).codigo)
const frase = (p: Promise<unknown>) => p.then(() => 'passou', (e) => (e as Error).message)
const arquivo = (c: A1DeTeste): ArquivoDoFornecedor => ({ pfx: c.pfx, senha: c.senha })
const par = (c: A1DeTeste, chave = c.chave_pem): ArquivoDoFornecedor => ({ certificado: Buffer.from(c.certificado_pem), chave: Buffer.from(chave) })
async function guardar(m: ReturnType<typeof montar>, destino: string, certificado?: ArquivoDoFornecedor, valido_ate?: Date) {
  const c = await m.cofre.depositar(admin, { tipo: 'oauth', destino, campos, certificado, valido_ate })
  await m.credenciais.vincular(admin, { credencial_id: c.id, servicos_autorizados: ['cobranca'], termo_versao: 'v1' })
  return c
}
const uso = (credencial_id: string, conector: string, capacidade: string, url: string): PedidoUso => ({ escritorio_id: s.esc, credencial_id, conector, capacidade, conexao_id: `cx-${conector}`, cliente_id: null, uso: { tipo: 'https', pedido: { metodo: 'POST', url, corpo: '{}' } } })
const pix = (id: string) => uso(id, 'banco_a', 'pix', 'https://pix.banco-a.com.br/cob')
const texto = (r: unknown) => Buffer.from((r as { corpo: Uint8Array }).corpo).toString()

describe('o certificado que o fornecedor emite', () => {
  it('vai na conexão do pedido e na do token, que sai em JSON com o id e o segredo como são', async () => {
    const m = montar()
    const c = await guardar(m, 'banco_a', arquivo(cert))
    expect(c).toMatchObject({ tipo: 'oauth', destino: 'banco_a', titular_documento: null, emissor: 'AC TESTE HEILD' })
    expect(new Date(c.valido_ate!).getTime()).toBeGreaterThan(Date.now() + 300 * 86_400_000)
    expect(texto(await m.usar(pix(c.id)))).toBe('atendido servidor qualquer')
    const token = banco.recebidos.filter((p) => p.caminho === '/oauth/token').at(-1)!
    expect(token.certificado).toBe('servidor qualquer')
    expect(token.cabecalhos).toMatchObject({ 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${campos.client_id}:${campos.client_secret}`).toString('base64')}` })
    expect(JSON.parse(token.corpo.toString())).toEqual({ grant_type: 'client_credentials' })
    expect(banco.recebidos.at(-1)!.cabecalhos.authorization).toBe('Bearer token-do-banco-abcdefgh')
  })

  it('entra também como o par .crt e .key, e o token pedido em formulário leva o id e o segredo no corpo', async () => {
    const m = montar()
    const { id } = await guardar(m, 'banco_b', par(cert))
    expect(texto(await m.usar(uso(id, 'banco_b', 'cobrar', 'https://api.banco-b.com.br/cob')))).toBe('atendido servidor qualquer')
    const token = banco.recebidos.filter((p) => p.caminho === '/token').at(-1)!
    expect(token.cabecalhos.authorization).toBeUndefined()
    expect(Object.fromEntries(new URLSearchParams(token.corpo.toString()))).toEqual({ grant_type: 'client_credentials', scope: 'cobranca.ler cobranca.criar', ...campos })
  })

  it('abre o arquivo com senha, com senha vazia e sem senha nenhuma', async () => {
    const m = montar()
    for (const senha of ['uma-senha', '', null]) {
      const c = gerarA1({ cnpj: CNPJ, sem_icp: true, senha })
      expect(await codigo(m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, certificado: arquivo(c) }))).toBe('passou')
    }
    const comSenha = gerarA1({ cnpj: CNPJ, sem_icp: true })
    expect(await codigo(m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, certificado: { pfx: comSenha.pfx, senha: '' } }))).toBe('SENHA_INCORRETA')
  })

  it('quem usa só parte da API guarda sem ele: o boleto sai, e o Pix diz o que falta sem mandar nada', async () => {
    const m = montar()
    const { id } = await guardar(m, 'banco_a')
    expect(texto(await m.usar(uso(id, 'banco_a', 'boleto', 'https://boleto.banco-a.com.br/cob')))).toContain('atendido')
    const antes = banco.recebidos.length
    expect(await codigo(m.usar(pix(id)))).toBe('CREDENCIAL_INCOMPATIVEL')
    expect(await frase(m.usar(pix(id)))).toContain('certificado que o fornecedor emite')
    expect(banco.recebidos).toHaveLength(antes)
    // Recusado antes de abrir o segredo, e não no meio do uso.
    const usos = await comEscritorio(sql, s.esc, (tx) => tx`select situacao from credencial_uso where capacidade = 'pix'`)
    expect(usos.map((u) => u.situacao)).toEqual(['negado', 'negado'])
  })

  it('o fornecedor que não atende sem ele recusa já no envio, e quem não usa certificado não o recebe', async () => {
    const m = montar()
    expect(await frase(m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_b', campos }))).toContain('Envie os dois juntos')
    expect(await frase(m.cofre.depositar(admin, { tipo: 'oauth', destino: 'asaas', campos, certificado: arquivo(cert) }))).toBe('Este conector não usa certificado.')
    expect(m.guarda.objetos.size).toBe(0)
  })

  it('recusa o da ICP-Brasil, o vencido, a chave de outro, a chave com senha, a chave curta e o que não é certificado, sem guardar nada', async () => {
    const m = montar()
    const enviar = (certificado: ArquivoDoFornecedor) => m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, certificado })
    const a1 = gerarA1({ cnpj: s.cnpj })
    // O A1 tem titular, termo e revogação próprios: guardado aqui, escaparia da revogação do cliente.
    expect(await frase(enviar(arquivo(a1)))).toContain('ICP-Brasil')
    expect(await frase(enviar(par(a1)))).toContain('ICP-Brasil')
    expect(await codigo(enviar(arquivo(gerarA1({ cnpj: CNPJ, sem_icp: true, de: new Date('2024-01-01'), ate: new Date('2025-01-01') }))))).toBe('CREDENCIAL_VENCIDA')
    expect(await frase(enviar(par(cert, a1.chave_pem)))).toContain('não é a deste certificado')
    expect(await frase(enviar(par(gerarA1({ cnpj: CNPJ, sem_icp: true, bits: 1024 }))))).toContain('2048')
    for (const x of ['', 'texto qualquer', '-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----']) expect(await codigo(enviar(par(cert, x)))).toBe('PFX_INVALIDO')
    for (const pfx of [Buffer.from('nada'), Buffer.alloc(0), cert.pfx.subarray(0, 900), gerarA1({ cnpj: CNPJ, sem_icp: true, senha: '', iteracoes: 200_000 }).pfx]) {
      expect(await codigo(enviar({ pfx, senha: '' }))).toBe('PFX_INVALIDO')
      // Quem tem um certificado do banco não sabe o que é A1.
      expect(await frase(enviar({ pfx, senha: '' }))).toMatch(/^(?!.*A1).*painel do fornecedor/)
    }
    expect(await codigo(enviar({ certificado: Buffer.from('nada'), chave: Buffer.from(cert.chave_pem) }))).toBe('PFX_INVALIDO')
    expect(await codigo(enviar({ certificado: Buffer.alloc(50_000, 'a'), chave: Buffer.from(cert.chave_pem) }))).toBe('PFX_INVALIDO')
    expect(m.guarda.objetos.size).toBe(0)
    expect(await comEscritorio(sql, s.esc, (tx) => tx`select 1 from credencial`)).toHaveLength(0)
  })

  it('a API não se apresenta com ele, e no mesmo conector usa o que não precisa dele', async () => {
    const m = montar()
    const { id } = await guardar(m, 'banco_a', arquivo(cert))
    const antes = banco.recebidos.length
    expect(await codigo(m.cofre.usar(pix(id), CHAMADORES.api))).toBe('CHAMADOR_NAO_AUTORIZADO')
    expect(banco.recebidos).toHaveLength(antes)
    expect(await codigo(m.cofre.usar(uso(id, 'banco_a', 'boleto', 'https://boleto.banco-a.com.br/cob'), CHAMADORES.api))).toBe('passou')
  })

  it('no ato que pede cartão, sem um que valha para este cliente e estes dados nem o token é pedido', async () => {
    const m = montar()
    const { id } = await guardar(m, 'banco_a', arquivo(cert))
    await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '22333444000181', 'Outra', 'ativo', now(), 'simples')`
    const entrada = { valor_centavos: 15_000 }
    const argumentos = { ...entrada, cliente_id: s.cliente }
    const usar = (cartao_id: string | null, o: Partial<PedidoUso> = {}) => m.usar({ ...pix(id), capacidade: 'pix_com_cartao', cliente_id: s.cliente, entrada, cartao_id, ...o })
    const bom = await cartao(sql, s.esc, { ferramenta: 'cobranca.criar', argumentos })
    const antes = banco.recebidos.length
    const recusados = [
      () => usar(null),
      async () => usar(await cartao(sql, s.esc, { ferramenta: 'cobranca.criar', argumentos, status: 'pendente' })),
      async () => usar(await cartao(sql, s.esc, { ferramenta: 'cobranca.criar', argumentos, status: 'recusado' })),
      async () => usar(await cartao(sql, s.esc, { ferramenta: 'cobranca.criar', argumentos: { ...argumentos, cliente_id: 'c-2' } })),
      async () => usar(await cartao(sql, s.esc, { ferramenta: 'cobranca.cancelar', argumentos })),
      () => usar(bom, { entrada: { valor_centavos: 99_000 } }),
      () => usar(bom, { cliente_id: 'c-2' }),
      () => usar(bom, { cliente_id: null }),
    ]
    for (const r of recusados) expect(await codigo(r())).toBe('SEM_CARTAO')
    expect(banco.recebidos).toHaveLength(antes)
    expect(texto(await usar(bom))).toContain('atendido')
    expect(banco.recebidos.slice(antes).map((p) => p.caminho)).toEqual(['/oauth/token', '/cob'])
  })

  it('trocada ou revogada, o token guardado não serve mais; e a nova se apresenta com o certificado dela', async () => {
    const m = montar()
    const velha = await guardar(m, 'banco_a', arquivo(cert))
    const tokens = () => banco.recebidos.filter((p) => p.caminho === '/oauth/token')
    const antes = tokens().length
    await m.usar(pix(velha.id))
    await m.usar(pix(velha.id))
    expect(tokens()).toHaveLength(antes + 1)
    const nova = await guardar(m, 'banco_a', arquivo(gerarA1({ cnpj: CNPJ, sem_icp: true, senha: '', nome: 'conta nova' })))
    expect(await codigo(m.usar(pix(velha.id)))).toBe('CREDENCIAL_REVOGADA')
    await m.usar(pix(nova.id))
    expect(tokens()).toHaveLength(antes + 2)
    expect(tokens().at(-1)!.certificado).toBe('conta nova')
    await m.credenciais.revogar(admin, { credencial_id: nova.id, motivo: 'troca de banco' })
    const total = banco.recebidos.length
    expect(await codigo(m.usar(pix(nova.id)))).toBe('CREDENCIAL_REVOGADA')
    expect(banco.recebidos).toHaveLength(total)
  })

  it('o banco que manda pedir o token em outro lugar não é seguido', async () => {
    const m = montar()
    const { id } = await guardar(m, 'banco_a', arquivo(cert))
    const [no_banco, no_boleto] = [banco.recebidos.length, boleto.recebidos.length]
    for (const status of [301, 302, 307, 308]) {
      noToken = { status, cabecalhos: { location: 'https://boleto.banco-a.com.br/token' }, corpo: JSON.stringify({ access_token: 'token-do-banco-abcdefgh' }) }
      expect(await codigo(m.usar(pix(id)))).toBe('FALHA_DE_REDE')
    }
    expect(banco.recebidos.slice(no_banco).map((p) => p.caminho)).toEqual(Array(4).fill('/oauth/token'))
    expect(boleto.recebidos).toHaveLength(no_boleto)
  })

  it('a credencial vence com o certificado, ou antes se for dito, e o aviso fala do fornecedor, não de captura', async () => {
    let agora = new Date()
    const vence = new Date(Date.now() + 20 * 86_400_000)
    const m = montar({ agora: () => agora })
    const antes = new Date(Date.now() + 10 * 86_400_000)
    const curta = await m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, certificado: arquivo(cert), valido_ate: antes })
    expect(curta.valido_ate).toBe(antes.toISOString())
    const { id } = await guardar(m, 'banco_b', arquivo(gerarA1({ cnpj: CNPJ, sem_icp: true, senha: '', ate: vence })))
    expect(await m.rotina.rondaDeValidade(s.esc)).toEqual({ vencidas: 0, avisos: 1 })
    agora = new Date(vence.getTime() + 1000)
    expect(await codigo(m.usar(uso(id, 'banco_b', 'cobrar', 'https://api.banco-b.com.br/cob')))).toBe('CREDENCIAL_VENCIDA')
    expect(await m.rotina.rondaDeValidade(s.esc)).toEqual({ vencidas: 1, avisos: 0 })
    const avisos = await comEscritorio(sql, s.esc, (tx) => tx`select titulo, corpo from notificacao order by criado_em, titulo`)
    expect(avisos.map((a) => a.titulo)).toEqual(['Certificado do fornecedor vence em 20 dias: banco_b', 'Certificado do fornecedor vencido: banco_b'])
    for (const a of avisos) expect(a.corpo).toMatch(/painel do fornecedor/)
    expect(JSON.stringify(avisos)).not.toMatch(/captura|cliente/)
  })

  it('a chave, o segredo e o token não aparecem no banco, no cifrado, na resposta nem no erro', async () => {
    const m = montar()
    const { id } = await guardar(m, 'banco_a', par(cert))
    const visto = [JSON.stringify(await m.credenciais.listar(admin, {})), texto(await m.usar(pix(id))), ...[...m.guarda.objetos.values()].map(String)]
    await m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, certificado: par(cert, `${cert.chave_pem.slice(0, 900)}\n-----END RSA PRIVATE KEY-----`) }).catch((e: Error) => visto.push(`${e.stack} ${JSON.stringify(e)}`))
    const dump = await sql`select (select string_agg(e::text, ' ') from evento e where escritorio_id = ${s.esc}) as eventos, (select string_agg(c::text, ' ') from credencial c where escritorio_id = ${s.esc}) as credenciais, (select string_agg(u::text, ' ') from credencial_uso u where escritorio_id = ${s.esc}) as usos`
    const mundo = [...visto, JSON.stringify(dump)].join('\n')
    expect(visto).toHaveLength(4)
    for (const x of [...cert.segredos, campos.client_secret, 'token-do-banco-abcdefgh', 'PRIVATE KEY']) expect(mundo).not.toContain(x)
  })
})

describe('a política', () => {
  it('o token só é pedido num host da lista, e do mesmo ambiente do pedido', () => {
    const em = (url_token: string, url = 'https://a.com.br/') => errosDaPolitica('x', { hosts: ['a.com.br', 'login.a.com.br'], hosts_teste: ['teste.a.com.br'], capacidades: { c: { servico: 'cobranca', tipos: ['oauth'], pedidos: [{ metodo: 'GET', url, autenticacao: [{ forma: 'mtls', emissor: 'fornecedor' }, { forma: 'oauth2_cliente', url_token, pedido_do_token: 'basic_json' }] }] } } })
    for (const u of ['https://a.com.br/token', 'https://login.a.com.br/token']) expect(em(u)).toEqual([])
    expect(em('https://teste.a.com.br/token', 'https://teste.a.com.br/')).toEqual([])
    for (const u of ['https://fora.com.br/token', 'http://a.com.br/token', 'https://a.com.br.fora.com.br/token', 'https://a.com.br:8443/token', 'https://a.com.br@fora.com.br/token', 'https://teste.a.com.br/token']) expect(em(u), u).toHaveLength(1)
    expect(em('https://a.com.br/token', 'https://teste.a.com.br/')).toEqual(['x.c: o endereço do token é do outro ambiente'])
  })
  const erros = (tipos: TipoCredencial[], autenticacao: Autenticacao[]) => errosDaPolitica('x', { hosts: ['a.com.br'], capacidades: { c: { servico: 'cobranca', tipos, pedidos: [{ metodo: 'GET', url: 'https://a.com.br/', autenticacao }] } } } satisfies PoliticaConector)
  it('só aceita o certificado de onde ele pode estar, e um por conexão', () => {
    expect(erros(['oauth'], [{ forma: 'mtls', emissor: 'fornecedor' }])).toEqual([])
    expect(erros(['a1_cliente'], [{ forma: 'mtls', emissor: 'fornecedor' }])).toHaveLength(1)
    expect(erros(['oauth'], [{ forma: 'mtls' }])).toHaveLength(1)
    expect(erros(['oauth', 'a1_cliente'], [{ forma: 'mtls' }, { forma: 'mtls', emissor: 'fornecedor' }])).toHaveLength(1)
  })
})

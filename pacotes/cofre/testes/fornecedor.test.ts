import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { comEscritorio, type ContextoExec } from '@heild/processos'
import { CHAMADORES, errosDaPolitica, GuardaMemoria, type ArquivoDoFornecedor, type Autenticacao, type ErroCofre, type PedidoUso, type PoliticaConector, type TipoCredencial } from '../src/index.ts'
import { conferirCadeia } from '../src/cadeia.ts'
import { abrirCertificadoDoFornecedor } from '../src/pfx.ts'
import { gerarA1, servidorHttps, type A1DeTeste, type PedidoRecebido, type RespostaSimulada } from './a1.ts'
import { cartao, conectarTeste, doCliente, montarCofre, pessoa, semear, type Semente } from './ambiente.ts'

/** O certificado que o fornecedor emite para a conta do escritório (Efí Pix, Inter), guardado junto do id e do segredo. */
const sql = conectarTeste()
let s: Semente
let admin: ContextoExec
let banco: Awaited<ReturnType<typeof servidorHttps>>
let boleto: Awaited<ReturnType<typeof servidorHttps>>
const CNPJ = '11222333000181'
let cert: A1DeTeste

/** Quando ditos, é o que o endereço do token e os outros respondem. */
let noToken: RespostaSimulada | null = null
let noPedido: RespostaSimulada | null = null
const atender = (p: PedidoRecebido): RespostaSimulada => (noToken && p.caminho.endsWith('/token') ? noToken : noPedido && !p.caminho.endsWith('/token') ? noPedido : p.caminho.endsWith('/token') ? { corpo: JSON.stringify({ access_token: 'token-do-banco-abcdefgh', expires_in: 3600 }) } : { corpo: `atendido ${p.certificado}` })
beforeAll(async () => {
  cert = gerarA1({ cnpj: CNPJ, do_banco: 'cliente', senha: '' })
  banco = await servidorHttps(['pix.banco-a.com.br', 'api.banco-b.com.br'], atender, { mtls: true })
  boleto = await servidorHttps(['boleto.banco-a.com.br', 'api.cobra.com.br', 'teste.cobra.com.br'], atender)
})
afterAll(async () => {
  await Promise.all([banco.fechar(), boleto.fechar()])
  await sql.end()
})
beforeEach(async () => {
  noToken = null
  noPedido = null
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
    expect(c).toMatchObject({ tipo: 'oauth', destino: 'banco_a', titular_documento: null, emissor: 'AC BANCO DE TESTE' })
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
      const c = gerarA1({ cnpj: CNPJ, do_banco: 'cliente', senha })
      expect(await codigo(m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, certificado: arquivo(c) }))).toBe('passou')
    }
    const comSenha = gerarA1({ cnpj: CNPJ, do_banco: 'cliente' })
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
    expect(await codigo(enviar(arquivo(gerarA1({ cnpj: CNPJ, do_banco: 'cliente', de: new Date('2024-01-01'), ate: new Date('2025-01-01') }))))).toBe('CREDENCIAL_VENCIDA')
    // Sem o código do titular, o nome que todo certificado dela traz ainda o entrega.
    expect(await frase(enviar(arquivo(gerarA1({ cnpj: CNPJ, sem_icp: true }))))).toContain('ICP-Brasil')
    expect(await frase(enviar(arquivo(gerarA1({ cnpj: CNPJ, do_banco: 'cliente', de: new Date(Date.now() + 5 * 86_400_000) }))))).toContain('só começa a valer em')
    expect(await frase(enviar(arquivo(gerarA1({ cnpj: CNPJ, do_banco: 'autoridade' }))))).toContain('quem emite')
    // Marcado como autoridade, mesmo sem poder assinar outros.
    expect(await frase(enviar(par(gerarA1({ cnpj: CNPJ, do_banco: 'marcado' }))))).toContain('quem emite')
    expect(await frase(enviar(arquivo(gerarA1({ cnpj: CNPJ, do_banco: 'servidor' }))))).toContain('não serve para se apresentar')
    expect(await frase(enviar(par(cert, a1.chave_pem)))).toContain('não é a deste certificado')
    expect(await frase(enviar(par(gerarA1({ cnpj: CNPJ, do_banco: 'cliente', bits: 1024 }))))).toContain('2048')
    for (const x of ['', 'texto qualquer', '-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----']) expect(await codigo(enviar(par(cert, x)))).toBe('PFX_INVALIDO')
    for (const pfx of [Buffer.from('nada'), Buffer.alloc(0), cert.pfx.subarray(0, 900), gerarA1({ cnpj: CNPJ, do_banco: 'cliente', senha: '', iteracoes: 200_000 }).pfx]) {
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
    const nova = await guardar(m, 'banco_a', arquivo(gerarA1({ cnpj: CNPJ, do_banco: 'cliente', senha: '', nome: 'conta nova' })))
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

  it('o token guardado tem teto, sai no 401 e na revogação desfeita, e quem chega junto divide o pedido', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const { id } = await guardar(m, 'banco_a', arquivo(cert))
    const tokens = () => banco.recebidos.filter((p) => p.caminho === '/oauth/token').length
    let antes = tokens()
    const pediu = () => tokens() - antes
    noToken = { corpo: JSON.stringify({ access_token: 'token-do-banco-abcdefgh', expires_in: 3600 }), atraso_ms: 400 }
    await Promise.all(Array.from({ length: 8 }, () => m.usar(pix(id))))
    expect(pediu()).toBe(1)

    // Um prazo sem sentido vale uma hora.
    agora = new Date(agora.getTime() + 2 * 3_600_000)
    noToken = { corpo: JSON.stringify({ access_token: 'token-do-banco-abcdefgh', expires_in: 1e12 }) }
    antes = tokens()
    await m.usar(pix(id))
    agora = new Date(agora.getTime() + 59 * 60_000)
    await m.usar(pix(id))
    expect(pediu()).toBe(1)
    agora = new Date(agora.getTime() + 2 * 60_000)
    await m.usar(pix(id))
    expect(pediu()).toBe(2)

    // O banco deixou de aceitar o token antes da hora.
    antes = tokens()
    noPedido = { status: 401 }
    expect((await m.usar(pix(id)) as { status: number }).status).toBe(401)
    noPedido = null
    await m.usar(pix(id))
    expect(pediu()).toBe(1)

    // Revogada e trazida de volta sem uso no meio: o token de antes não volta com ela.
    antes = tokens()
    await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'engano' })
    await m.credenciais.desfazerRevogacao(admin, { credencial_id: id })
    await m.usar(pix(id))
    expect(pediu()).toBe(1)

    // Um pedido que falha não fica preso para os próximos.
    agora = new Date(agora.getTime() + 2 * 3_600_000)
    noToken = { status: 503 }
    expect(await Promise.all([codigo(m.usar(pix(id))), codigo(m.usar(pix(id)))])).toEqual(['FALHA_DE_REDE', 'FALHA_DE_REDE'])
    noToken = null
    expect(await codigo(m.usar(pix(id)))).toBe('passou')
  })

  it('o 403 repetido derruba o token, um só não, e a permissão que falta sempre não faz pedir token sem parar', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const { id } = await guardar(m, 'banco_a', arquivo(cert))
    const tokens = () => banco.recebidos.filter((p) => p.caminho === '/oauth/token').length
    const antes = tokens()
    const pedir = async (status: number | null) => ((noPedido = status ? { status } : null), await m.usar(pix(id)), tokens() - antes)
    expect([await pedir(null), await pedir(403), await pedir(null), await pedir(403)]).toEqual([1, 1, 1, 1])
    // Este é o segundo seguido: vai com o token de antes, e o próximo pede outro.
    expect([await pedir(403), await pedir(null), await pedir(null)]).toEqual([1, 2, 2])
    // Dentro de dez minutos, por mais 403 que venham, com ou sem sucesso no meio, não pede de novo.
    expect([await pedir(403), await pedir(403), await pedir(403), await pedir(null), await pedir(403), await pedir(403), await pedir(403)]).toEqual(Array(7).fill(2))
    agora = new Date(agora.getTime() + 10 * 60_000)
    expect([await pedir(403), await pedir(403), await pedir(403), await pedir(403)]).toEqual([2, 3, 3, 3])
    // O 401 continua derrubando na hora.
    expect([await pedir(401), await pedir(null)]).toEqual([3, 4])
  })

  it('revogada, trocada, sem o serviço no termo ou com a conexão parada enquanto o token era pedido: o pedido não sai', async () => {
    const m = montar()
    const pedidos = () => banco.recebidos.filter((p) => p.caminho === '/cob').length
    const token = { corpo: JSON.stringify({ access_token: 'token-do-banco-abcdefgh', expires_in: 3600 }) }
    const noMeio = async (id: string, f: () => Promise<unknown>) => {
      const chamou = new Promise<void>((ok) => (noToken = { ...token, get segurar() { return (ok(), acabou) } }))
      const acabou = chamou.then(f)
      const antes = pedidos()
      const r = await codigo(m.usar(pix(id)))
      noToken = null
      expect(pedidos()).toBe(antes)
      const [u] = await comEscritorio(sql, s.esc, (tx) => tx`select situacao, codigo from credencial_uso order by criado_em desc, id desc limit 1`)
      return [r, u!.situacao, u!.codigo]
    }
    const { id } = await guardar(m, 'banco_a', arquivo(cert))
    expect(await noMeio(id, () => m.credenciais.revogar(admin, { credencial_id: id, motivo: 'saiu do escritório' }))).toEqual(['CREDENCIAL_REVOGADA', 'negado', 'CREDENCIAL_REVOGADA'])
    const outra = await guardar(m, 'banco_a', arquivo(cert))
    expect(await noMeio(outra.id, () => guardar(m, 'banco_a', arquivo(cert)))).toEqual(['CREDENCIAL_REVOGADA', 'negado', 'CREDENCIAL_REVOGADA'])
    const semServico = await guardar(m, 'banco_a', arquivo(cert))
    expect(await noMeio(semServico.id, () => m.credenciais.vincular(admin, { credencial_id: semServico.id, servicos_autorizados: ['captura'], termo_versao: 'v1' }))).toEqual(['SERVICO_NAO_AUTORIZADO', 'negado', 'SERVICO_NAO_AUTORIZADO'])
    const terceira = await guardar(m, 'banco_a', arquivo(cert))
    expect(await noMeio(terceira.id, () => sql`update conexao set situacao = 'pausada' where escritorio_id = ${s.esc} and id = 'cx-banco_a'`)).toEqual(['CREDENCIAL_INCOMPATIVEL', 'negado', 'CREDENCIAL_INCOMPATIVEL'])
  })

  it('revogada enquanto o cofre lia o segredo: nem o pedido nem o token saem, com ele guardado ou não', async () => {
    let noMeio: (() => Promise<unknown>) | null = null
    const guarda = new (class extends GuardaMemoria {
      override async ler(ref: string) {
        const lido = await super.ler(ref)
        await noMeio?.()
        return lido
      }
    })()
    const m = montar({ guarda })
    for (const guardado of [true, false]) {
      const { id } = await guardar(m, 'banco_a', arquivo(cert))
      if (guardado) await m.usar(pix(id))
      const antes = banco.recebidos.length
      noMeio = () => m.credenciais.revogar(admin, { credencial_id: id, motivo: 'saiu do escritório' })
      expect(await codigo(m.usar(pix(id)))).toBe('CREDENCIAL_REVOGADA')
      noMeio = null
      expect(banco.recebidos).toHaveLength(antes)
    }
  })

  it('renovado com a mesma chave: do arquivo com o velho e o novo, fica o que vale', async () => {
    const m = montar()
    const velho = { de: new Date('2024-01-01'), ate: new Date('2025-01-01') }
    const futuro = { de: new Date(Date.now() + 30 * 86_400_000), ate: new Date(Date.now() + 900 * 86_400_000) }
    for (const junto_de of [velho, futuro]) {
      const c = gerarA1({ cnpj: CNPJ, do_banco: 'cliente', senha: '', junto_de })
      for (const certificado of [arquivo(c), par(c)]) {
        const { id } = await guardar(m, 'banco_a', certificado)
        expect(texto(await m.usar(pix(id)))).toContain('atendido')
      }
      const { aberto } = await abrirCertificadoDoFornecedor(par(c))
      expect(aberto.certificados_pem).toHaveLength(1)
      expect(await codigo(m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', ...((a) => ({ pfx: a.pfx, senha: a.senha }))(gerarA1({ cnpj: s.cnpj, junto_de })) }))).toBe('passou')
    }
  })

  it('de vários da mesma chave, fica o que serve para se apresentar e que o banco emitiu, e não o que dura mais', async () => {
    const ate = new Date(Date.now() + 900 * 86_400_000)
    for (const junto_de of [{ ate, como: 'servidor' }, { ate, como: 'marcado' }, { ate, de_si: true }] as const) {
      const c = gerarA1({ cnpj: CNPJ, do_banco: 'cliente', senha: '', junto_de })
      for (const x of [arquivo(c), par(c)]) {
        const { dados } = await abrirCertificadoDoFornecedor(x)
        expect(dados.emissor, JSON.stringify(junto_de)).toBe('AC BANCO DE TESTE')
        expect(dados.valido_ate.getTime()).toBeLessThan(ate.getTime() - 86_400_000)
      }
    }
  })

  it('a cadeia não sobe por assinatura SHA-1 nem MD5, também na RSA-PSS, em que o resumo vem à parte', () => {
    const pasta = mkdtempSync(path.join(tmpdir(), 'heild-cadeia-'))
    const openssl = (...a: string[]) => execFileSync('openssl', a, { cwd: pasta, stdio: 'pipe' })
    const ler = (f: string) => readFileSync(path.join(pasta, f), 'utf8')
    try {
      writeFileSync(path.join(pasta, 'ca'), 'basicConstraints=CA:TRUE\nkeyUsage=keyCertSign\n')
      openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'raiz.key', '-out', 'raiz.crt', '-days', '30', '-subj', '/CN=RAIZ')
      for (const n of ['meio', 'titular']) openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${n}.key`, '-out', `${n}.csr`, '-subj', `/CN=${n}`)
      const pss = ['-sigopt', 'rsa_padding_mode:pss']
      const sobe = (doMeio: string[], doTitular: string[]) => {
        openssl('x509', '-req', '-in', 'meio.csr', '-CA', 'raiz.crt', '-CAkey', 'raiz.key', '-set_serial', '2', '-days', '20', '-extfile', 'ca', '-out', 'meio.crt', ...doMeio)
        openssl('x509', '-req', '-in', 'titular.csr', '-CA', 'meio.crt', '-CAkey', 'meio.key', '-set_serial', '3', '-days', '20', '-out', 'titular.crt', ...doTitular)
        return conferirCadeia([ler('titular.crt'), ler('meio.crt')], [ler('raiz.crt')], new Date(Date.now() + 1_000))
      }
      expect([sobe(['-sha256'], ['-sha256']), sobe(['-sha256'], ['-sha256', ...pss])]).toEqual(['ok', 'ok'])
      expect([sobe(['-sha256'], ['-sha1']), sobe(['-sha256'], ['-md5']), sobe(['-sha256'], ['-sha1', ...pss])]).toEqual(Array(3).fill('assinatura_fraca'))
      // Na intermediária também.
      expect(sobe(['-sha1'], ['-sha256'])).toBe('assinatura_fraca')
    } finally {
      rmSync(pasta, { recursive: true, force: true })
    }
  })

  it('a resposta torta do token, que repete o pedido, não chega a quem pediu', async () => {
    const m = montar()
    const { id } = await guardar(m, 'banco_b', arquivo(cert))
    for (const corpo of [JSON.stringify({ erro: campos.client_secret }), `<html>${campos.client_secret}</html>`, JSON.stringify({ access_token: { eco: campos.client_secret } })]) {
      noToken = { corpo }
      const e = await m.usar(uso(id, 'banco_b', 'cobrar', 'https://api.banco-b.com.br/cob')).then(() => null, (x) => x as ErroCofre)
      expect(e!.codigo).toBe('FALHA_DE_REDE')
      expect(`${e!.message} ${e!.stack} ${JSON.stringify(e)} ${String((e as Error).cause ?? '')}`).not.toContain(campos.client_secret)
    }
  })

  it('o pedido só vai ao host e ao caminho declarados, e nem o token é pedido para outro', async () => {
    const m = montar()
    const { id } = await guardar(m, 'banco_a', arquivo(cert))
    const antes = [banco.recebidos.length, boleto.recebidos.length]
    for (const url of ['https://boleto.banco-a.com.br/cob', 'https://api.banco-b.com.br/cob', 'https://pix.banco-a.com.br.fora.com.br/cob', 'https://pix.banco-a.com.br/pix', 'http://pix.banco-a.com.br/cob'])
      expect(await codigo(m.usar(uso(id, 'banco_a', 'pix', url))), url).toBe('HOST_NAO_PERMITIDO')
    expect([banco.recebidos.length, boleto.recebidos.length]).toEqual(antes)
  })

  it('a credencial é de uma conta só, a de produção ou a de teste, e mudar a conexão não a leva para o outro endereço', async () => {
    const m = montar()
    const dado = { tipo: 'token_api' as const, destino: 'com_teste', campos: { token: 'chave-da-conta-do-asaas' } }
    expect(await frase(m.cofre.depositar(admin, dado))).toContain('produção ou da de teste')
    expect(await frase(m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, ambiente: 'teste' }))).toContain('não tem ambiente de teste')
    const ligar = async (ambiente: 'producao' | 'teste') => {
      const { id } = await m.cofre.depositar(admin, { ...dado, ambiente })
      await m.credenciais.vincular(admin, { credencial_id: id, servicos_autorizados: ['cobranca'], termo_versao: 'v1' })
      return id
    }
    const usar = (id: string, host: string) => m.usar(uso(id, 'com_teste', 'cobrar', `https://${host}.cobra.com.br/cob`))
    const conexao = (ambiente: string) => sql`update conexao set ambiente = ${ambiente} where escritorio_id = ${s.esc} and id = 'cx-com_teste'`
    await conexao('producao')
    const producao = await ligar('producao')
    await usar(producao, 'api')
    // O cabeçalho com `_` chega como o Asaas o escreve.
    expect(boleto.recebidos.at(-1)!.cabecalhos.access_token).toBe('chave-da-conta-do-asaas')
    const antes = boleto.recebidos.length
    await conexao('teste')
    expect(await frase(usar(producao, 'teste'))).toBe('Esta credencial é da conta de produção, e a conexão está em teste.')
    expect(await codigo(usar(producao, 'api'))).toBe('HOST_NAO_PERMITIDO')
    const teste = await ligar('teste')
    await conexao('producao')
    expect(await frase(usar(teste, 'api'))).toBe('Esta credencial é da conta de teste, e a conexão está em produção.')
    expect(boleto.recebidos).toHaveLength(antes)
    // Na trilha, é recusa do cofre, e não falha do banco.
    expect((await comEscritorio(sql, s.esc, (tx) => tx`select situacao, codigo from credencial_uso where credencial_id = ${teste}`))).toEqual([{ situacao: 'negado', codigo: 'CREDENCIAL_INCOMPATIVEL' }])
    await conexao('teste')
    expect(await codigo(usar(teste, 'teste'))).toBe('passou')
  })

  it('trocar uma credencial com certificado por outra sem ele avisa o que parou', async () => {
    const m = montar()
    const avisos = () => comEscritorio(sql, s.esc, (tx) => tx`select titulo, corpo from notificacao where titulo like 'Credencial trocada%'`)
    await guardar(m, 'banco_a', arquivo(cert))
    await guardar(m, 'banco_a', arquivo(cert))
    expect(await avisos()).toHaveLength(0)
    await guardar(m, 'banco_a')
    const [a, ...resto] = await avisos()
    expect(resto).toHaveLength(0)
    expect(a!.titulo).toBe('Credencial trocada por uma sem certificado: Fornecedor banco_a')
    expect(a!.corpo).toContain('parou')
    await guardar(m, 'banco_a')
    expect(await avisos()).toHaveLength(1)
  })

  it('variável do ambiente não desliga a conferência do servidor do banco', async () => {
    const antes = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    try {
      const m = montar({ rede: { ca: [], resolver: (h) => banco.resolver(h) } })
      const { id } = await guardar(m, 'banco_a', arquivo(cert))
      const total = banco.recebidos.length
      expect(await codigo(m.usar(pix(id)))).toBe('FALHA_DE_REDE')
      expect(banco.recebidos).toHaveLength(total)
    } finally {
      if (antes === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = antes
    }
  })

  it('o certificado sai do arquivo byte a byte, também com assinatura RSA-PSS ou ECDSA', async () => {
    const m = montar()
    const pasta = mkdtempSync(path.join(tmpdir(), 'heild-cert-'))
    const openssl = (...a: string[]) => execFileSync('openssl', a, { cwd: pasta, stdio: 'pipe' })
    try {
      writeFileSync(path.join(pasta, 'ext'), 'extendedKeyUsage=clientAuth\n')
      openssl('genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', 'ec.key')
      openssl('genrsa', '-out', 'rsa.key', '2048')
      openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'conta.key', '-out', 'conta.csr', '-subj', '/CN=conta')
      for (const [nome, chave, ...pss] of [['ecdsa', 'ec.key'], ['pss', 'rsa.key', '-sigopt', 'rsa_padding_mode:pss', '-sigopt', 'rsa_pss_saltlen:-2']] as const) {
        openssl('req', '-x509', '-new', '-key', chave, '-out', 'ac.crt', '-days', '30', '-subj', '/CN=AC')
        openssl('x509', '-req', '-in', 'conta.csr', '-CA', 'ac.crt', '-CAkey', chave, '-CAcreateserial', '-days', '20', '-extfile', 'ext', '-out', 'conta.crt', ...pss)
        openssl('pkcs12', '-export', '-inkey', 'conta.key', '-in', 'conta.crt', '-certfile', 'ac.crt', '-passout', 'pass:', '-out', 'conta.p12')
        const { aberto, dados } = await abrirCertificadoDoFornecedor({ pfx: readFileSync(path.join(pasta, 'conta.p12')), senha: '' })
        const [original, ac] = ['conta.crt', 'ac.crt'].map((f) => new X509Certificate(readFileSync(path.join(pasta, f))))
        const abertos = aberto.certificados_pem.map((x) => new X509Certificate(x))
        expect(abertos.map((c) => c.raw.equals(original!.raw) || c.raw.equals(ac!.raw)), nome).toEqual([true, true])
        expect(abertos[0]!.verify(ac!.publicKey), nome).toBe(true)
        expect(dados.emissor).toBe('AC')
        expect(await codigo(m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, certificado: { pfx: readFileSync(path.join(pasta, 'conta.p12')), senha: '' } }))).toBe('passou')
      }
    } finally {
      rmSync(pasta, { recursive: true, force: true })
    }
  })

  it('a credencial vence com o certificado, ou antes se for dito, e o aviso fala do fornecedor, não de captura', async () => {
    let agora = new Date()
    const vence = new Date(Date.now() + 20 * 86_400_000)
    const m = montar({ agora: () => agora })
    const antes = new Date(Date.now() + 10 * 86_400_000)
    const curta = await m.cofre.depositar(admin, { tipo: 'oauth', destino: 'banco_a', campos, certificado: arquivo(cert), valido_ate: antes })
    expect(curta.valido_ate).toBe(antes.toISOString())
    const { id } = await guardar(m, 'banco_b', arquivo(gerarA1({ cnpj: CNPJ, do_banco: 'cliente', senha: '', ate: vence })))
    expect(await m.rotina.rondaDeValidade(s.esc)).toEqual({ vencidas: 0, avisos: 1 })
    agora = new Date(vence.getTime() + 1000)
    expect(await codigo(m.usar(uso(id, 'banco_b', 'cobrar', 'https://api.banco-b.com.br/cob')))).toBe('CREDENCIAL_VENCIDA')
    expect(await m.rotina.rondaDeValidade(s.esc)).toEqual({ vencidas: 1, avisos: 0 })
    const avisos = await comEscritorio(sql, s.esc, (tx) => tx`select titulo, corpo from notificacao order by criado_em, titulo`)
    expect(avisos.map((a) => a.titulo)).toEqual(['Certificado do fornecedor vence em 20 dias: Fornecedor banco_b', 'Certificado do fornecedor vencido: Fornecedor banco_b'])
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
    for (const u of ['https://fora.com.br/token', 'http://a.com.br/token', 'https://a.com.br.fora.com.br/token', 'https://a.com.br:8443/token', 'https://a.com.br@fora.com.br/token', 'https://teste.a.com.br/token']) expect(em(u), u).toEqual([`x.c: o endereço do token ${u.includes('//teste.') ? 'é do outro ambiente' : 'não está nos hosts do conector'}`])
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

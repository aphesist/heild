import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Cofre, CofreRemoto, GuardaMemoria, KmsLocal } from '@heild/cofre'
import { normalizarCnpj } from '@heild/dominio'
import { extensaoConectores, politicasDoCofre } from '@heild/conectores'
import { extensaoIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { conectoresDeNotas, extensaoNotas, procedimentosDeNotas } from '@heild/notas'
import { conectar, criarProcessos, FornecedorDemonstracao, PortaEventos, type Processos } from '@heild/processos'
import { AC_TESTE_PEM, gerarA1 } from '../../pacotes/cofre/testes/a1.ts'
import { FORNECEDOR, procNFe } from '../../pacotes/notas/testes/documentos.ts'
import { simulador, type Simulador } from '../../pacotes/notas/testes/simulador.ts'
import { criarApp } from '../src/app.ts'
import { autoridadesDoCofre, guardaDoAmbiente, papelDoAmbiente } from '../src/cofre/ambiente.ts'
import { criarCofreInterno, criarCofrePublico } from '../src/cofre/app.ts'
import { config } from '../src/config.ts'
import { sqlAdmin, sqlApi } from '../src/banco/pg.ts'
import { desligarProcessos, ligarProcessos, type ProcessosDaApi } from '../src/b2.ts'
import { entrar, ferramenta } from './ajuda.ts'

/**
 * E4A pela API, com cada processo no seu lugar: o app manda o certificado ao cofre (HTTP), aceita o
 * termo na API, o worker captura pelo cofre (HTTP interno, com token de serviço) no governo
 * simulado, e as notas aparecem na API.
 */
const ESC = 'esc-andrade'
const CLIENTE = 'c2'
const TOKENS = { worker: 'token-do-worker-no-teste-com-mais-de-32-caracteres', api: 'token-da-api-no-teste-com-mais-de-32-caracteres' }
/** Tudo o que os três processos HTTP escreveriam no log, no nível mais falante. */
const registros: string[] = []
const logs = { write: (linha: string) => void registros.push(linha) }
const adm = sqlAdmin()
let m: Simulador
let worker: Processos
let agendar: () => Promise<unknown>
let doApi: ProcessosDaApi
let app: FastifyInstance
let publico: FastifyInstance
let interno: FastifyInstance
let sqlCofre: ReturnType<typeof conectar>
let token: string
let cnpj: string

const depositar = (corpo: object, t: string | null = token) => publico.inject({ method: 'POST', url: '/cofre/v1/credenciais', payload: corpo, headers: t ? { authorization: `Bearer ${t}` } : {} })
const ler = async (nome: string, entrada: Record<string, unknown>) => (await ferramenta(app, token, nome, entrada, { chave: null })).corpo.dados
async function esperar(ok: () => Promise<boolean>, ms = 25_000) {
  for (const fim = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 150))) if (Date.now() > fim) throw new Error('Tempo esgotado.')
}

beforeAll(async () => {
  m = await simulador()
  const conectores = conectoresDeNotas()
  sqlCofre = conectar(config.pgApi, 4)
  const cofre = new Cofre({ sql: sqlCofre, eventos: new PortaEventos({ send: () => Promise.reject(new Error('O cofre não enfileira.')) } as never), kms: new KmsLocal(), guarda: new GuardaMemoria(), politicas: politicasDoCofre(conectores), autoridades: [AC_TESTE_PEM], rede: m.rede })
  publico = criarCofrePublico({ cofre, sql: sqlApi(), logs })
  interno = criarCofreInterno({ cofre, tokens: TOKENS, logs })
  await interno.listen({ port: 0, host: '127.0.0.1' })
  const remoto = new CofreRemoto({ url: `http://127.0.0.1:${(interno.server.address() as AddressInfo).port}`, token: TOKENS.worker })
  const ext = extensaoConectores({ conectores, confirmados: 'todos', cofre: remoto, rede: m.rede, sem_agenda: true })
  worker = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), procedimentos: [...procedimentosDosIntegrantes, ...procedimentosDeNotas], extensoes: [extensaoIntegrantes(), ext, extensaoNotas({ conectores: () => ext.conectores })], conectores: ext.paraOMotor, filas: { esperaInicialSegundos: 1 } })
  await worker.iniciarWorkers({ intervalo: 0.5 })
  // Sem o relógio do pg-boss: o teste faz o papel do minuto que passa.
  agendar = () => ext.conectores.agendar()
  doApi = await ligarProcessos(sqlApi())
  app = criarApp({ logs, processos: doApi, relogios: false })
  token = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  cnpj = normalizarCnpj((await adm`select documento from cliente where escritorio_id = ${ESC} and id = ${CLIENTE}`)[0]!.documento as string)!
})
afterAll(async () => {
  await app?.close()
  await desligarProcessos(doApi)
  await worker?.parar()
  await Promise.all([publico?.close(), interno?.close()])
  await sqlCofre?.end()
  await m?.fechar()
})

describe('E4A pela API', () => {
  it('do certificado no cofre à nota na lista, sem configurar mais nada', async () => {
    const em = `${new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 11)}10:00:00-03:00`
    m.publicar('nfe', cnpj, 'procNFe_v4.00.xsd', procNFe({ destinatario: cnpj, emitente: FORNECEDOR, numero: 31, em, valor: 2_500 }))
    const a1 = gerarA1({ cnpj })
    const d = await depositar({ tipo: 'a1_cliente', cliente_id: CLIENTE, pfx_b64: a1.pfx.toString('base64'), senha: a1.senha })
    expect(d.statusCode).toBe(201)
    expect(d.json().dados).toMatchObject({ situacao: 'a_vincular' })
    for (const segredo of [...a1.segredos, a1.senha]) expect(d.body).not.toContain(segredo)
    const credencial_id = d.json().dados.id as string

    const v = await ferramenta(app, token, 'credencial.vincular', { credencial_id, servicos_autorizados: ['captura'], termo_versao: 'v1', outro_sistema: 'nao' })
    expect(v).toMatchObject({ status: 200, corpo: { dados: { situacao: 'ativa' } } })
    await esperar(async () => {
      await agendar()
      return (await ler('nota.listar_entradas', { cliente_id: CLIENTE })).notas.length === 1
    })
    const lista = await ler('nota.listar_entradas', { cliente_id: CLIENTE })
    expect(lista.notas[0]).toMatchObject({ numero: '31', emitida_em: expect.stringMatching(/^\d{4}-.+Z$/) })
    expect(await ler('nota.obter', { nota_id: lista.notas[0].id })).toMatchObject({ numero: '31', original_guardado: true })
    await esperar(async () => (await ler('captura.saude', { cliente_id: CLIENTE })).capturas.every((c: { situacao: string }) => c.situacao === 'ok'))
    expect((await ler('captura.saude', { cliente_id: CLIENTE })).capturas).toHaveLength(3)

    // Datas pela conexão da API: a espera do órgão é respeitada também aqui.
    expect(await ferramenta(app, token, 'notas.capturar_agora', { cliente_id: CLIENTE, documento: 'nfe' })).toMatchObject({ status: 422, corpo: { codigo: 'LIMITE_EXTERNO', acao_sugerida: { tentar_de_novo_em: expect.any(String) } } })
    expect(await ler('notas.verificar_completude', { cliente_id: CLIENTE, competencia: em.slice(0, 7) })).toMatchObject({ notas: 1, entradas_centavos: 2_500 })
    expect(await ler('perfil_captura.obter', { cliente_id: CLIENTE })).toBeTruthy()
    expect(await ler('conector.ver', {})).toBeTruthy()
    expect((await ler('credencial.usar', { credencial_id })).usos.length).toBeGreaterThan(0)

    // A vencida não volta, mesmo pela API.
    await adm`update credencial set valido_ate = now() - interval '1 day', situacao = 'a_vincular' where escritorio_id = ${ESC} and id = ${credencial_id}`
    expect(await ferramenta(app, token, 'credencial.vincular', { credencial_id, servicos_autorizados: ['captura'], termo_versao: 'v1' })).toMatchObject({ status: 422, corpo: { codigo: 'CREDENCIAL_VENCIDA' } })
    const cadeia = await ferramenta(app, token, 'auditoria.verificar_cadeia', {}, { chave: null })
    expect(cadeia.corpo.dados).toMatchObject({ ok: true })
  })

  it('a porta pública do cofre só recebe, e recusa sem expor o que veio', async () => {
    const a1 = gerarA1({ cnpj: FORNECEDOR })
    const corpo = { tipo: 'a1_cliente', cliente_id: CLIENTE, pfx_b64: a1.pfx.toString('base64'), senha: a1.senha }
    expect((await depositar(corpo, null)).statusCode).toBe(401)
    expect((await depositar(corpo)).json()).toMatchObject({ codigo: 'TITULAR_NAO_CONFERE' })
    const errada = await depositar({ ...corpo, senha: 'senha-que-nao-abre' })
    expect(errada.statusCode).toBe(422)
    expect(errada.body).not.toContain('senha-que-nao-abre')
    expect(await depositar({ ...corpo, escritorio_id: 'esc-horizonte' })).toMatchObject({ statusCode: 400 })
    expect((await publico.inject({ method: 'POST', url: '/cofre/v1/credenciais', payload: '{"senha":"torto', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } })).body).not.toContain('torto')
    expect((await depositar({ ...corpo, pfx_b64: 'A'.repeat(300_000) })).statusCode).toBe(413)
    // Quem não é da equipe do cliente: outro escritório não acha o cliente, e o cliente não envia o de outro.
    const deFora = await entrar(app, { escritorio_id: 'esc-horizonte', papel: 'administrador' })
    expect((await depositar(corpo, deFora)).json()).toMatchObject({ codigo: 'NAO_ENCONTRADO' })
    const outroCliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    expect((await depositar(corpo, outroCliente)).statusCode).toBe(403)
    expect((await publico.inject({ method: 'POST', url: '/interno/v1/usar', payload: {} })).statusCode).toBe(404)
  })

  it('a porta interna exige o token de serviço', async () => {
    const usar = (autorizacao?: string) => interno.inject({ method: 'POST', url: '/interno/v1/usar', payload: { qualquer: 1 }, headers: autorizacao ? { authorization: autorizacao } : {} })
    expect((await usar()).statusCode).toBe(401)
    expect((await usar(`Bearer ${token}`)).statusCode).toBe(401)
    expect((await usar(`Bearer ${TOKENS.worker}`)).statusCode).toBe(400)
    expect(() => criarCofreInterno({ cofre: null as never, tokens: { worker: 'curto' }, logs: false })).toThrow(/32/)
    expect(() => criarCofreInterno({ cofre: null as never, tokens: { worker: TOKENS.api, api: TOKENS.api }, logs: false })).toThrow(/diferentes/)
  })

  it('a chave local só com a flag e o banco nesta máquina; fora disso, KMS, papel e cadeia da ICP-Brasil', () => {
    const aqui = 'postgres://x@127.0.0.1/heild'
    const pasta = mkdtempSync(path.join(tmpdir(), 'cofre-'))
    const dev = { HEILD_COFRE_LOCAL: '1', HEILD_COFRE_PASTA: pasta }
    for (const [env, url] of [[{}, aqui], [{ ...dev, NODE_ENV: 'production' }, aqui], [{ ...dev, HEILD_AMBIENTE: 'producao' }, aqui], [dev, 'postgres://x@db.exemplo.supabase.co/postgres']] as const) {
      expect(() => guardaDoAmbiente(env, url)).toThrow(/KMS/)
      expect(() => papelDoAmbiente(env, url)).toThrow(/HEILD_COFRE_PAPEL/)
      expect(() => autoridadesDoCofre(env, url, 'deposito')).toThrow(/HEILD_ICP_CADEIA/)
    }
    expect(guardaDoAmbiente(dev, aqui)).toMatchObject({ kms: { nome: 'local' } })
    expect([papelDoAmbiente(dev, aqui), autoridadesDoCofre(dev, aqui, 'os_dois')]).toEqual(['os_dois', 'dispensada'])
    expect(() => guardaDoAmbiente({ HEILD_COFRE_BUCKET: 'b' }, aqui)).toThrow(/HEILD_AMBIENTE/)
    expect(guardaDoAmbiente({ HEILD_COFRE_BUCKET: 'b', HEILD_AMBIENTE: 'homologacao' }, 'postgres://x@db/heild')).toMatchObject({ kms: { nome: 'aws' }, guarda: { nome: 's3' } })
    expect(papelDoAmbiente({ HEILD_COFRE_PAPEL: 'uso' }, 'postgres://x@db/heild')).toBe('uso')
    expect(() => papelDoAmbiente({ ...dev, HEILD_COFRE_PAPEL: 'tudo' }, aqui)).toThrow(/deposito ou uso/)
    const pem = path.join(pasta, 'icp.pem')
    writeFileSync(pem, AC_TESTE_PEM)
    expect(autoridadesDoCofre({ HEILD_ICP_CADEIA: pem }, 'postgres://x@db/heild', 'deposito')).toHaveLength(1)
    rmSync(pasta, { recursive: true })
  })

  it('configuração torta do cofre não derruba a API: só o que depende dele responde o que falta', async () => {
    const antes = { ...process.env }
    Object.assign(process.env, { HEILD_ICP_CADEIA: '/nao/existe.pem', HEILD_COFRE_URL: 'nada', HEILD_COFRE_TOKEN: 'curto' })
    const outra = await ligarProcessos(sqlApi())
    const x = criarApp({ logs: false, processos: outra, relogios: false })
    try {
      expect((await ferramenta(x, token, 'conector.ver', {}, { chave: null })).status).toBe(200)
      expect((await ferramenta(x, token, 'nota.listar_entradas', { cliente_id: CLIENTE }, { chave: null })).status).toBe(200)
    } finally {
      await x.close()
      await desligarProcessos(outra)
      for (const k of ['HEILD_ICP_CADEIA', 'HEILD_COFRE_URL', 'HEILD_COFRE_TOKEN']) if (antes[k] === undefined) delete process.env[k]
        else process.env[k] = antes[k]
    }
  })

  it('o segredo não vaza pelas portas HTTP: log, resposta e erro, no nível mais falante', async () => {
    const a1 = gerarA1({ cnpj })
    const corpo = { tipo: 'a1_cliente', cliente_id: CLIENTE, pfx_b64: a1.pfx.toString('base64'), senha: a1.senha }
    const chave = 'k'.repeat(32)
    const respostas = [
      await depositar(corpo),
      await depositar({ ...corpo, senha: `${a1.senha}-errada` }),
      await depositar({ ...corpo, tipo: 'nada' }),
      await publico.inject({ method: 'POST', url: `/cofre/v1/credenciais?senha=${a1.senha}`, payload: corpo }),
      await interno.inject({ method: 'POST', url: '/interno/v1/usar', payload: { segredo: a1.senha }, headers: { authorization: `Bearer ${TOKENS.api}` } }),
      await app.inject({ method: 'POST', url: `/v1/webhooks/nada/${chave}?t=1`, payload: '{}' }),
      await app.inject({ method: 'GET', url: `/v1/webhooks/nada/${chave}` }),
    ]
    expect(respostas.map((r) => r.statusCode)).toEqual([201, 422, 400, 401, 400, 404, 404])
    const tudo = [...registros, ...respostas.map((r) => r.body)].join('\n')
    expect(registros.length).toBeGreaterThan(20)
    expect(tudo).toContain('/v1/webhooks/nada/[chave]')
    for (const x of [...a1.segredos, a1.senha, corpo.pfx_b64.slice(0, 200), TOKENS.worker, TOKENS.api, chave]) expect(tudo).not.toContain(x)
  })

  it('webhook de conector que não existe é 404, com corpo de qualquer tipo; as outras rotas seguem lendo JSON', async () => {
    const r = await app.inject({ method: 'POST', url: `/v1/webhooks/nada/${'a'.repeat(32)}`, payload: '<x/>', headers: { 'content-type': 'text/xml' } })
    expect(r.statusCode).toBe(404)
    expect((await ferramenta(app, token, 'conector.ver', {}, { chave: null })).status).toBe(200)
  })

  it('restaurar a demonstração apaga também o que é da F4', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${token}` } })
    expect(r.statusCode).toBe(200)
    expect((await adm`select (select count(*) from nota where escritorio_id = ${ESC})::int as notas, (select count(*) from credencial where escritorio_id = ${ESC})::int as credenciais`)[0]).toEqual({ notas: 0, credenciais: 0 })
  })
})

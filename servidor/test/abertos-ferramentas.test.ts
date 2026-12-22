import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { extensaoConectoresAbertos } from '@heild/conectores-abertos'
import { FornecedorDemonstracao, criarProcessos, type Processos } from '@heild/processos'
import { criarApp } from '../src/app.ts'
import { sqlAdmin, sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { entrar, ferramenta } from './ajuda.ts'

/**
 * BE-ABERTOS pela API, como em produção (login app_api, `set local role api_executor`):
 * as fontes públicas respondem com o que foi gravado; nenhum teste vai à rede.
 */

const gravada = (nome: string) => readFileSync(path.resolve(import.meta.dirname, '../../pacotes/conectores-abertos/testes/respostas', nome), 'utf8')

let fora = false
const chamadas: string[] = []
const rotas: [RegExp, string][] = [
  [/feriados\/v1\/2026$/, 'feriados-2026.json'],
  [/bcdata\.sgs\.4390\//, 'sgs-4390-2026.json'],
  [/CotacaoMoedaPeriodo/, 'ptax-usd-2026-12-18.json'],
]
const falso = (async (url: unknown) => {
  if (fora) throw new TypeError('fetch failed')
  const u = decodeURIComponent(String(url))
  chamadas.push(u)
  const rota = rotas.find(([r]) => r.test(u))
  return rota ? new Response(gravada(rota[1])) : new Response('', { status: 404 })
}) as typeof fetch

let worker: Processos
let processos: Processos
let app: FastifyInstance
let token: string

beforeAll(async () => {
  // O worker só cria o esquema da fila (dono no banco de teste).
  worker = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao() })
  await sqlAdmin()`delete from fontes.cache`
  processos = await criarProcessos({
    url: config.pgApi,
    sql: sqlApi() as never,
    modo: 'api',
    fornecedor: new FornecedorDemonstracao(),
    extensoes: [extensaoConectoresAbertos({ ambiente: { fetch: falso, agora: () => new Date('2026-12-22T15:00:00Z'), dormir: async () => {} }, reservaCnpj: false })],
  })
  app = criarApp({ logs: false, relogios: false, processos })
  token = await entrar(app, { escritorio_id: 'esc-andrade', usuario_id: 'u7' })
})

afterAll(async () => {
  await app?.close()
  await processos?.parar({ fecharSql: false })
  await worker?.parar()
})

const chamar = (nome: string, entrada: Record<string, unknown>, t = token) => ferramenta(app, t, nome, entrada, { chave: null })

describe('fontes públicas pela API', () => {
  it('calcula, guarda o cache no banco e, com a fonte fora, continua respondendo', async () => {
    const entrada = { valor_centavos: 100_000, vencimento: '2026-09-20', pagamento: '2026-11-10' }
    const r = await chamar('calculo.multa_juros', entrada)
    expect(r.status).toBe(200)
    expect(r.corpo.dados.total_centavos).toBe(118_570)
    const [n] = await sqlAdmin()`select count(*)::int as n from fontes.cache`
    expect(n!.n).toBeGreaterThanOrEqual(2)

    fora = true
    const de_novo = await chamar('calculo.multa_juros', entrada)
    fora = false
    expect(de_novo.corpo.dados.marca).toBe(r.corpo.dados.marca)
  })

  it('o erro da fonte sai no envelope, com o código', async () => {
    fora = true
    const r = await chamar('cadastro.consultar_cep', { cep: '01001000' })
    fora = false
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(r.corpo).toMatchObject({ codigo: 'INDISPONIVEL' })
  })

  it('entrada fora do esquema não chama a fonte', async () => {
    const antes = chamadas.length
    const r = await chamar('calculo.cambio', { moeda: 'USD', intruso: 1 })
    expect(r.status).toBe(400)
    expect(chamadas).toHaveLength(antes)
  })

  it('sem base carregada, o CNPJ responde que está indisponível', async () => {
    const r = await chamar('cadastro.consultar_cnpj', { cnpj: '00000000000191' })
    expect(r.corpo.codigo).toBe('INDISPONIVEL')
  })

  it('sem sessão e pelo app do cliente não entra', async () => {
    const sem = await app.inject({ method: 'POST', url: '/v1/ferramentas/calculo.cambio', payload: { moeda: 'USD' } })
    expect(sem.statusCode).toBe(401)
    const [c] = await sqlAdmin()`select id from cliente where escritorio_id = 'esc-andrade' order by id limit 1`
    const cliente = await entrar(app, { escritorio_id: 'esc-andrade', cliente_id: c!.id })
    const antes = chamadas.length
    const r = await chamar('calculo.cambio', { moeda: 'USD' }, cliente)
    expect(r.status).toBe(403)
    expect(chamadas).toHaveLength(antes)
  })
})

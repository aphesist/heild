import type { FastifyInstance } from 'fastify'
import { FornecedorDemonstracao, criarProcessos, type Processos } from '@heild/processos'
import { extensaoFinanceiro } from '@heild/financeiro'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { criarApp } from '../src/app.ts'
import { desligarProcessos, ligarProcessos } from '../src/b2.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { banco, entrar, ferramenta } from './ajuda.ts'

/** O custo-hora que o Financeiro lê do Timesheet: mês fechado lá não muda com uma definição que vale desde antes. */
let app: FastifyInstance
let fernanda: string
let dono: Processos
let p: Processos
const f = async (nome: string, entrada: Record<string, unknown>) => {
  const r = await ferramenta(app, fernanda, nome, entrada)
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return r.corpo.dados
}
const FECHADO = '2026-11'
const ABERTO = '2026-12'
const definir = (competencia: string, valor: number, horas_produtivas: number) => f('custo_hora.definir', { competencia, modo: 'gastos', gastos: [{ nome: 'Folha', valor: valor * horas_produtivas }], horas_produtivas })
const apurar = (competencia: string) => f('custo_hora.apurar', { competencia })
const rentabilidade = (competencia: string) => f('rentabilidade.listar', { competencia, limite: 100 })

beforeAll(async () => {
  // As filas e os procedimentos, como o passo `publicar` deixa.
  dono = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), extensoes: [extensaoFinanceiro()] })
  p = await ligarProcessos(sqlApi())
  app = criarApp({ logs: false, processos: p, relogios: false })
  fernanda = await entrar(app, { escritorio_id: 'esc-andrade', usuario_id: 'u1' })
})

afterAll(async () => {
  await app?.close()
  if (p) await desligarProcessos(p)
  await dono?.parar()
})

it('custo-hora definido depois, valendo desde mês fechado: o fechado não muda, o aberto passa a usar', async () => {
  await definir(FECHADO, 150, 200)
  // Antes de fechar vale a última definição, no fechado de amanhã também.
  expect(await apurar(FECHADO)).toMatchObject({ horas_produtivas: 200, em_uso: { competencia: FECHADO, valor_centavos: 15_000 } })
  await banco()`update sessao_trabalho set fim = inicio + interval '1 hour' where escritorio_id = 'esc-andrade' and fim is null`
  await f('timesheet.fechar_mes', { competencia: FECHADO, sem_estimadas: true })
  const antes = { custo: await apurar(FECHADO), rent: await rentabilidade(FECHADO) }
  expect(antes.custo).toMatchObject({ horas_produtivas: 200, em_uso: { valor_centavos: 15_000 } })
  expect(antes.custo.gastos_centavos).toBeGreaterThan(0)
  expect(antes.rent.itens.some((i: { custo_centavos: number | null }) => i.custo_centavos)).toBe(true)

  await definir(FECHADO, 999, 100)
  await definir('2026-09', 888, 50)
  expect({ custo: await apurar(FECHADO), rent: await rentabilidade(FECHADO) }).toEqual(antes)
  expect(await apurar(ABERTO)).toMatchObject({ horas_produtivas: 100, em_uso: { competencia: FECHADO, valor_centavos: 99_900 } })
})

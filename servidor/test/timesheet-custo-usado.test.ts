import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { travarFechamento } from '@heild/timesheet'
import { noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * Custo-hora que vale em mês fechado não se altera (BE-E7A): a definição de um mês aberto continua
 * em vigor nos fechados depois dela, e há relatório que lê dela as horas produtivas.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string
beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
})
afterAll(() => app.close())

const ok = (r: { status: number; corpo: unknown }) => expect(r.status, JSON.stringify(r.corpo)).toBe(200)
const definir = async (competencia: string, valor: number) => {
  ok(await ferramenta(app, adm, 'custo_hora.definir', { competencia, modo: 'direto', valor }))
  const [d] = await banco()`select id from custo_hora where escritorio_id = ${ESC} and competencia = ${competencia} order by criado_em desc limit 1`
  return d!.id as string
}
const atualizar = (id: string, campos: Record<string, unknown>) => operacao(app, adm, { tipo: 'operacao', operacao: 'custosHora.atualizar', argumentos: [id, campos], ids: [] })
const linha = async (id: string) => (await banco()`select competencia, valor::float as valor, horas_produtivas::float as horas from custo_hora where id = ${id}`)[0]
const rentabilidade = async (competencia: string) => {
  const r = await ferramenta(app, adm, 'timesheet.relatorio.rentabilidade', { competencia })
  ok(r)
  return r.corpo.dados
}

// A semente tem fechados de 11/2025 a 10/2026. 09/2025 não foi fechado, e o que se define nele vale nos fechados.
describe('custo-hora que já foi usado num mês fechado', () => {
  it('alterar a definição antiga é recusado e diz a partir de quando definir; definir continua criando', async () => {
    const antes = await rentabilidade('2026-10')
    const antiga = await definir('2025-09', 111)
    const recusa = await atualizar(antiga, { horas_produtivas: 10, valor: 999 })
    expect([recusa.corpo.codigo, recusa.corpo.mensagem]).toEqual(['COMPETENCIA_FECHADA', 'Este custo-hora já foi usado num mês fechado; defina um novo a partir de 11/2026.'])
    expect(await linha(antiga)).toEqual({ competencia: '2025-09', valor: 111, horas: 0 })
    await definir('2025-09', 112)
    expect(await rentabilidade('2026-10')).toEqual(antes)
  })

  it('a definição posterior ao último fechado se altera, mas não se leva para antes dele', async () => {
    const nova = await definir('2026-11', 130)
    ok(await atualizar(nova, { valor: 131 }))
    const levar = await atualizar(nova, { competencia: '2026-10' })
    expect(levar.corpo.codigo).toBe('COMPETENCIA_FECHADA')
    expect(await linha(nova)).toMatchObject({ competencia: '2026-11', valor: 131 })
  })

  it('a alteração espera o fechamento em andamento e é recusada por ele', async () => {
    const nova = await definir('2026-12', 140)
    let soltar = () => {}
    let pegou = () => {}
    const segurando = new Promise<void>((r) => (soltar = r))
    const comTrava = new Promise<void>((r) => (pegou = r))
    const fechando = noEscritorio(sqlApi(), { sub: 'u1', escritorio_id: ESC }, async (tx) => {
      await travarFechamento(tx)
      await tx`insert into fechamento_timesheet (escritorio_id, competencia, cliente_id, pacote, horas, custo_hora) values (${ESC}, '2026-12', 'c3', 'contabil', 1, 140)`
      pegou()
      await segurando
    })
    await comTrava
    let respondeu = false
    const pedido = atualizar(nova, { valor: 141 }).then((r) => ((respondeu = true), r))
    await new Promise((r) => setTimeout(r, 400))
    expect(respondeu).toBe(false)
    soltar()
    await fechando
    expect((await pedido).corpo.codigo).toBe('COMPETENCIA_FECHADA')
    expect((await linha(nova))!.valor).toBe(140)
  })
})

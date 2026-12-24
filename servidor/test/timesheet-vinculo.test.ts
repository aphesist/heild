import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setorDaPessoa } from '../../pacotes/timesheet/src/base.ts'
import { valeNoDia } from '../../app/src/telas/timesheet/dados'
import { carregarPerfil } from '../src/auth/sessao.ts'
import { noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { sincronizar } from '../src/executor/sincronizar.ts'
import { api, banco, entrar, ferramenta } from './ajuda.ts'

/**
 * Vínculo com fim marcado para o futuro ainda vale (BE-E7A, a regra da leva 3): a pessoa continua no
 * setor dela para o Timesheet e para quem gere o setor. Datas relativas ao relógio do banco.
 */

const ESC = 'esc-andrade'
const app = api()
let gestorContabil: string // u2
beforeAll(async () => {
  gestorContabil = await entrar(app, { escritorio_id: ESC, usuario_id: 'u2' })
})
afterAll(() => app.close())

/** Troca os vínculos da pessoa por um só, no setor contábil, com início e fim em dias a partir de hoje. */
async function vinculo(usuario: string, inicio: number, fim: number | null) {
  await banco()`update vinculo_setor set arquivado_em = now() where escritorio_id = ${ESC} and usuario_id = ${usuario} and arquivado_em is null`
  await banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de, vigente_ate)
    values (${ESC}, ${randomUUID()}, ${usuario}, 'contabil', 'execucao', current_date + ${inicio}::int, current_date + ${fim}::int)`
}
const setor = (usuario: string) => noEscritorio(sqlApi(), { sub: 'u1', escritorio_id: ESC }, (tx) => setorDaPessoa(tx, usuario))
const noRelatorio = async () => {
  const r = await ferramenta(app, gestorContabil, 'timesheet.relatorio.cobertura', { de: '2026-12-01', ate: '2026-12-18', setor_id: 'contabil', limite: 50 })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return r.corpo.dados.linhas.map((l: { usuario_id: string }) => l.usuario_id) as string[]
}
// A linha da equipe decide o que não tem setor: da ausência, quem gere vê o tipo, e os outros só quem e quando.
// Direto na função: o token de demonstração não vale com a demonstração desligada.
const equipeSincronizada = () =>
  noEscritorio(sqlApi(), { sub: 'u2', escritorio_id: ESC }, async (tx) => {
    const perfil = await carregarPerfil(tx, 'u2')
    const foto = await sincronizar(tx, { ctx: { ator: { tipo: 'pessoa', perfil: perfil! }, origem: 'tela' } } as never)
    return (foto.tabelas.ausencia as { id: string; tipo?: string }[]).find((l) => l.id === 'au-vinculo')?.tipo
  })

describe('vínculo com fim marcado', () => {
  it.each([
    ['fim no futuro', -30, 10, true],
    ['fim hoje', -30, 0, true],
    ['sem fim', -30, null, true],
    ['encerrado ontem', -30, -1, false],
    ['ainda não começou', 5, null, false],
  ] as const)('%s', async (_nome, inicio, fim, vale) => {
    await vinculo('u7', inicio, fim)
    expect(await setor('u7')).toBe(vale ? 'contabil' : 'gestao_atendimento')
    expect((await noRelatorio()).includes('u7')).toBe(vale)
  })

  it('a gestão do setor registra e cancela a ausência de quem está de saída, e não a de quem já saiu', async () => {
    const registrar = () => ferramenta(app, gestorContabil, 'ausencia.registrar', { usuario_id: 'u7', tipo: 'folga', inicio: '2027-03-01', fim: '2027-03-01' })
    await vinculo('u7', -30, -2)
    expect((await registrar()).status).not.toBe(200)
    await vinculo('u7', -30, 20)
    const r = await registrar()
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const cancelar = await ferramenta(app, gestorContabil, 'ausencia.cancelar', { ausencia_id: r.corpo.dados.id })
    expect(cancelar.status, JSON.stringify(cancelar.corpo)).toBe(200)
  })

  it('fora da demonstração a sincronização da equipe não antecipa quem ainda não começou', async () => {
    await banco()`insert into ausencia (escritorio_id, id, usuario_id, tipo, inicio, fim, registrada_por) values (${ESC}, 'au-vinculo', 'u7', 'atestado', '2027-04-01', '2027-04-02', 'u1')`
    const antes = config.demonstracao
    config.demonstracao = false
    try {
      await vinculo('u7', -30, 20)
      expect(await equipeSincronizada()).toBe('atestado')
      await vinculo('u7', 5, null)
      expect(await equipeSincronizada()).toBe('ausente')
    } finally {
      config.demonstracao = antes
    }
  })

  it('a tela usa o mesmo fim', () => {
    expect([valeNoDia({}, '2026-11-18'), valeNoDia({ vigente_ate: '2026-11-18' }, '2026-11-18'), valeNoDia({ vigente_ate: '2026-11-30' }, '2026-11-18'), valeNoDia({ vigente_ate: '2026-11-17' }, '2026-11-18')]).toEqual([true, true, true, false])
  })
})

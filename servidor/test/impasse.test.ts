import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { api, banco, entrar, operacao } from './ajuda.ts'

/**
 * Duas gravações que se travam no banco (o relógio do Timesheet e quem confirma a hora, por exemplo):
 * quem perde é a transação do servidor, que tenta de novo, e não a pessoa.
 */
const ESC = 'esc-andrade'
const app = api()
let adm: string
beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
})
afterAll(() => app.close())

describe('a escrita que o banco desfez por impasse', () => {
  it('entra na segunda tentativa, uma vez só, e a pessoa não lê erro nenhum', async () => {
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${adm}` } })
    const [a, b] = (r.json().tabelas.tarefa as { id: string; titulo: string; status: string }[]).filter((t) => t.status === 'a_fazer').slice(0, 2)
    const antes = Number((await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC}`)[0].n)
    let resposta: ReturnType<typeof operacao> | undefined
    // A outra gravação: segura a segunda tarefa, espera o servidor parar nela e só então pede a primeira.
    await banco().begin(async (tx) => {
      await tx`select 1 from tarefa where escritorio_id = ${ESC} and id = ${b.id} for update`
      const [{ pid }] = await tx`select pg_backend_pid() as pid`
      resposta = operacao(app, adm, { tipo: 'linhas', gravar: [a, b].map((t) => ({ tabela: 'tarefa', linha: { ...t, titulo: `${t.titulo} (impasse)` } })), remover: [] } as never)
      await vi.waitFor(async () => expect(Number((await banco()`select count(*)::int as n from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`)[0].n)).toBeGreaterThan(0), { timeout: 5000, interval: 20 })
      await tx`select 1 from tarefa where escritorio_id = ${ESC} and id = ${a.id} for update`
    })
    const { status, corpo } = await resposta!
    expect(status, JSON.stringify(corpo)).toBe(200)
    expect(avisos.mock.calls.flat().filter((m) => String(m).includes('40P01'))).toEqual(['O banco desfez a transação (40P01); tentando de novo, 2 de 3.'])
    avisos.mockRestore()
    const depois = await banco()`select titulo from tarefa where escritorio_id = ${ESC} and id in (${a.id}, ${b.id})`
    expect(depois.map((t) => String(t.titulo).match(/\(impasse\)/g)?.length)).toEqual([1, 1])
    const [e] = await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC}`
    expect(Number(e.n) - antes).toBeLessThanOrEqual(2)
  })
})

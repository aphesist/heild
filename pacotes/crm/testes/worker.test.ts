import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { PgBoss } from 'pg-boss'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prepararBanco, urlDeTeste } from '../../processos/scripts/banco-teste.ts'

/**
 * O worker de verdade (`npm run worker -w @heild/crm`), num banco só dele. Ele roda no lugar do da B3:
 * o que não for registrado aqui deixa de rodar, sem erro nenhum. As listas são escritas à mão de propósito.
 */
const BANCO = 'heild_e6_worker'
const EXTENSOES = ['integrantes', 'crm', 'conectores-abertos']
const FILAS = {
  motor: ['cartao.expirar', 'evento.despachar', 'execucao.admitir', 'operario.executar', 'procedimento.falha', 'procedimento.iniciar', 'procedimento.passo'],
  integrantes: ['assistente.rotear', 'atendimento.triagem_retomar'],
  crm: ['crm.email_triar', 'crm.lembrete', 'crm.midia', 'crm.triar'],
}
const raiz = path.resolve(import.meta.dirname, '..')
let apagar: () => void
let processo: ChildProcess
let saida = ''
let sql: postgres.Sql

beforeAll(async () => {
  apagar = prepararBanco(BANCO)
  sql = postgres(urlDeTeste(BANCO), { max: 1, onnotice: () => {} })
  // Só o simulado: nenhuma variável de fornecedor passa ao processo.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HEILD_IA|ANTHROPIC)/.test(k)))
  processo = spawn(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], { cwd: raiz, env: { ...env, DATABASE_URL: urlDeTeste(BANCO), HEILD_DEMONSTRACAO: '1' } })
  for (const s of [processo.stdout!, processo.stderr!]) s.on('data', (b: Buffer) => void (saida += b))
  await vi.waitFor(() => expect(saida).toContain('Worker no ar'), { timeout: 60_000, interval: 100 })
})
afterAll(async () => {
  if (processo?.exitCode === null) {
    const fim = new Promise((r) => processo.once('exit', r))
    processo.kill('SIGTERM')
    await fim
  }
  await sql?.end()
  apagar?.()
})

it('carrega as três extensões', () => {
  expect(/Worker no ar \(([^;]+);/.exec(saida)?.[1]?.split(', ')).toEqual(EXTENSOES)
})
it('cria as filas do motor, da B3 e do CRM, e nenhuma fora desta lista', async () => {
  const filas = (await sql`select name from pgboss.queue where name not like '\_\_pgboss\_\_%' order by name`).map((f) => f.name)
  expect(filas).toEqual(Object.values(FILAS).flat().sort())
})
it.each([['integrantes', 'atendimento.triagem_retomar'], ['crm', 'crm.triar']])('consome a fila de %s: %s', async (_, fila) => {
  const boss = new PgBoss({ connectionString: urlDeTeste(BANCO), supervise: false, schedule: false, migrate: false })
  await boss.start()
  try {
    // Conversa que não existe: nada a fazer, e o trabalho termina sem erro.
    const id = await boss.send(fila, { escritorio_id: 'esc-nenhum', conversa_id: 'nenhuma' })
    await expect.poll(async () => (await sql`select state from pgboss.job where id = ${id}`)[0]?.state, { timeout: 30_000 }).toBe('completed')
  } finally {
    await boss.stop({ graceful: false })
  }
})

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import postgres from 'postgres'

/**
 * O banco de teste de uma rodada do cofre, dos conectores ou das notas: nome sorteado, criado com todas as
 * migrações e apagado no fim. Duas rodadas ao mesmo tempo não se encontram, e nenhuma apaga banco que não
 * criou. É o mesmo combinado de `servidor/vitest.config.ts` e `servidor/test/preparar.ts`.
 */
const porta = process.env.HEILD_PG_PORTA ?? '54329'
const nome = (process.env.HEILD_TESTE_BANCO ??= `heild_teste_${randomUUID().slice(0, 8)}`)
const url = (banco: string) => `postgres://postgres@127.0.0.1:${porta}/${banco}`
/** Para o `env` do vitest. */
export const AMBIENTE_DE_TESTE = { DATABASE_URL: url(nome), HEILD_WORKER_LOCAL: '1' }

/** O `globalSetup` do vitest. */
export default async function preparar() {
  if (!/^heild_teste_[a-z0-9]+$/.test(nome)) throw new Error('HEILD_TESTE_BANCO tem de ser heild_teste_<nome>.')
  const raiz = path.resolve(import.meta.dirname, '../../..')
  execFileSync('bash', [path.join(raiz, 'servidor/scripts/pg-local.sh'), 'iniciar'], { stdio: 'ignore' })
  const noServidor = async (comando: string) => {
    const sql = postgres(url('postgres'), { onnotice: () => {}, max: 1 })
    await sql.unsafe(comando).finally(() => sql.end())
  }
  // Sem apagar antes: se o nome existe, o banco é de outra rodada, e esta para aqui.
  await noServidor(`create database ${nome}`)
  const limpar = () => noServidor(`drop database if exists ${nome} with (force)`)
  try {
    execFileSync('bash', [path.join(import.meta.dirname, 'banco.sh')], { env: { ...process.env, HEILD_PG_BANCO: nome }, stdio: 'inherit' })
  } catch (e) {
    await limpar()
    throw e
  }
  return limpar
}

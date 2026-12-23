import { execFileSync } from 'node:child_process'
import path from 'node:path'

/**
 * Um banco por rodada de testes (`<prefixo>_<pid>`): duas rodadas ao mesmo tempo, na mesma máquina,
 * não derrubam o banco uma da outra. O nome sai do `vitest.config.ts` (a conexão dos testes usa o
 * mesmo) e o banco some no fim; o que uma rodada interrompida deixou é apagado pela seguinte.
 */
export const bancoDeTeste = (prefixo: string) => `${prefixo}_${process.pid}`
export const urlDeTeste = (prefixo: string) => `postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? '54329'}/${bancoDeTeste(prefixo)}`

const vivo = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Cria o banco com todas as migrações e devolve como apagá-lo. */
export function prepararBanco(prefixo: string): () => void {
  const banco = bancoDeTeste(prefixo)
  const psql = (sql: string) => execFileSync('psql', ['-h', '127.0.0.1', '-p', process.env.HEILD_PG_PORTA ?? '54329', '-U', 'postgres', '-d', 'postgres', '-qAt', '-c', sql], { encoding: 'utf8' })
  execFileSync('bash', [path.resolve(import.meta.dirname, 'banco.sh'), '--recriar'], { env: { ...process.env, HEILD_PG_BANCO: banco }, stdio: 'inherit' })
  for (const nome of psql(`select datname from pg_database where datname ~ '^${prefixo}_[0-9]+$'`).split('\n').filter(Boolean)) if (!vivo(Number(nome.split('_').at(-1)))) psql(`drop database if exists "${nome}" with (force)`)
  return () => void psql(`drop database if exists "${banco}" with (force)`)
}

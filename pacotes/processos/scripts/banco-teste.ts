import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

/**
 * Um banco por rodada de testes, com nome sorteado (`<prefixo>_<8 letras>`): duas rodadas ao mesmo tempo
 * não se encontram, e nenhuma apaga banco que não criou. O nome sai do `vitest.config.ts` (a conexão dos
 * testes usa o mesmo) e vai pelo ambiente ao preparo. Rodada interrompida à força deixa o banco dela.
 */
export const bancoDeTeste = (prefixo: string) => (process.env[`HEILD_BANCO_${prefixo.toUpperCase()}`] ??= `${prefixo}_${randomUUID().slice(0, 8)}`)
export const urlDeTeste = (prefixo: string) => `postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? '54329'}/${bancoDeTeste(prefixo)}`

/** Cria o banco com todas as migrações e devolve como apagá-lo. */
export function prepararBanco(prefixo: string): () => void {
  const banco = bancoDeTeste(prefixo)
  const servidor = path.resolve(import.meta.dirname, '../../../servidor')
  const psql = (sql: string) => execFileSync('psql', ['-h', '127.0.0.1', '-p', process.env.HEILD_PG_PORTA ?? '54329', '-U', 'postgres', '-d', 'postgres', '-qAt', '-c', sql], { encoding: 'utf8' })
  execFileSync('bash', [path.join(servidor, 'scripts/pg-local.sh'), 'iniciar'], { stdio: ['ignore', 'ignore', 'inherit'] })
  // Sem apagar antes: se o nome existe, o banco é de outra rodada, e esta para aqui.
  psql(`create database "${banco}"`)
  const apagar = () => void psql(`drop database if exists "${banco}" with (force)`)
  try {
    execFileSync('bash', [path.resolve(import.meta.dirname, 'banco.sh')], { env: { ...process.env, HEILD_PG_BANCO: banco }, stdio: 'inherit' })
  } catch (e) {
    apagar()
    throw e
  }
  return apagar
}

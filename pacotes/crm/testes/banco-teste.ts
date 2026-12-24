import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

/**
 * Um banco por rodada, com nome sorteado (`<prefixo>_<8 letras>`): duas rodadas ao mesmo tempo não se
 * encontram, e nenhuma apaga banco que não criou. O nome sai do `vitest.config.ts` (a conexão dos testes usa
 * o mesmo) e vai pelo ambiente ao preparo. Rodada interrompida à força deixa o banco dela.
 */
export const bancoDeTeste = (prefixo: string) => (process.env[`HEILD_BANCO_${prefixo.toUpperCase()}`] ??= `${prefixo}_${randomUUID().slice(0, 8)}`)
export const urlDeTeste = (prefixo: string) => `postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? '54329'}/${bancoDeTeste(prefixo)}`

/** Cria o banco com todas as migrações e devolve como apagá-lo. */
export function prepararBanco(prefixo: string): () => void {
  const env = { ...process.env, HEILD_PG_BANCO: bancoDeTeste(prefixo) }
  const rodar = (opcao: string) => execFileSync('bash', [path.resolve(import.meta.dirname, '../../processos/scripts/banco.sh'), opcao], { env, stdio: 'inherit' })
  // `--novo` falha se o nome já existe, então daqui em diante o banco é desta rodada.
  rodar('--novo')
  return () => rodar('--apagar')
}

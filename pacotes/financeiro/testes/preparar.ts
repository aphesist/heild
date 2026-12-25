import { execFileSync } from 'node:child_process'
import path from 'node:path'
import postgres from 'postgres'

/** Cria o banco da rodada (nome sorteado em vitest.config.ts) com todas as migrações, e apaga só ele no fim. */
export default async function preparar() {
  const banco = process.env.HEILD_E7B_BANCO ?? ''
  if (!/^heild_e7b_teste_[a-z0-9]+$/.test(banco)) throw new Error('HEILD_E7B_BANCO tem de ser heild_e7b_teste_<nome>.')
  const raiz = path.resolve(import.meta.dirname, '../../..')
  execFileSync('bash', [path.join(raiz, 'servidor/scripts/pg-local.sh'), 'iniciar'], { stdio: 'ignore' })
  const noServidor = async (comando: string) => {
    const adm = postgres(`postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? '54329'}/postgres`, { onnotice: () => {}, max: 1 })
    await adm.unsafe(comando).finally(() => adm.end())
  }
  // Sem apagar antes: se o nome existe, o banco é de outro, e a rodada para aqui.
  await noServidor(`create database ${banco}`)
  const limpar = () => noServidor(`drop database if exists ${banco} with (force)`)
  try {
    execFileSync('bash', [path.join(raiz, 'pacotes/processos/scripts/banco.sh')], { env: { ...process.env, HEILD_PG_BANCO: banco }, stdio: 'inherit' })
  } catch (e) {
    await limpar()
    throw e
  }
  return limpar
}

import { execFileSync } from 'node:child_process'
import path from 'node:path'

/** Cria o banco da rodada (nome sorteado em vitest.config.ts) com todas as migrações, e o apaga no fim. */
export default function preparar() {
  const banco = process.env.HEILD_TESTE_BANCO ?? ''
  if (!/^heild_b3_teste_[a-z0-9]+$/.test(banco)) throw new Error('HEILD_TESTE_BANCO tem de ser heild_b3_teste_<nome>.')
  const rodar = (opcao: string) => execFileSync('bash', [path.resolve(import.meta.dirname, '../../processos/scripts/banco.sh'), opcao], { env: { ...process.env, HEILD_PG_BANCO: banco }, stdio: 'inherit' })
  // `--novo` falha se o nome já existe, então daqui em diante o banco é desta rodada.
  rodar('--novo')
  return () => rodar('--apagar')
}

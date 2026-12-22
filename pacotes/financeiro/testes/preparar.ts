import { execFileSync } from 'node:child_process'
import path from 'node:path'

/** Recria o banco de teste da E7-B (heild_e7b_teste) com todas as migrações, antes da rodada. */
export default function preparar() {
  execFileSync('bash', [path.resolve(import.meta.dirname, '../../processos/scripts/banco.sh'), '--recriar'], {
    env: { ...process.env, HEILD_PG_BANCO: 'heild_e7b_teste' },
    stdio: 'inherit',
  })
}

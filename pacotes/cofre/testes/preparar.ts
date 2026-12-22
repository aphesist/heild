import { execFileSync } from 'node:child_process'
import path from 'node:path'

/** Recria o banco de teste do cofre com todas as migrações, antes da rodada. */
export default function preparar() {
  execFileSync('bash', [path.resolve(import.meta.dirname, '../../processos/scripts/banco.sh'), '--recriar'], { env: { ...process.env, HEILD_PG_BANCO: 'heild_e4a_cofre_teste' }, stdio: 'inherit' })
}

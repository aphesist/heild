import { execFileSync } from 'node:child_process'
import path from 'node:path'

/** Recria o banco de teste (heild_mcp_teste) com todas as migrações e os dois escritórios de exemplo. */
export default function preparar() {
  const servidor = path.resolve(import.meta.dirname, '../../../servidor')
  const env = { ...process.env, HEILD_PG_BANCO: 'heild_mcp_teste' }
  execFileSync('bash', [path.resolve(import.meta.dirname, '../../processos/scripts/banco.sh'), '--recriar'], { env, stdio: 'ignore' })
  execFileSync('npx', ['tsx', 'src/banco/semear.ts'], { cwd: servidor, env, stdio: 'ignore' })
}

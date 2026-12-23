import { execFileSync } from 'node:child_process'
import path from 'node:path'
import postgres from 'postgres'

/** Banco próprio (heild_abertos_teste), recriado com todas as migrações a cada rodada. */
export const PORTA = process.env.HEILD_PG_PORTA ?? '54329'
export const URL_ADMIN = `postgres://postgres@127.0.0.1:${PORTA}/heild_abertos_teste`

export default async function preparar() {
  const raiz = path.resolve(import.meta.dirname, '../../..')
  execFileSync(path.join(raiz, 'servidor/scripts/pg-local.sh'), ['iniciar'], { stdio: 'inherit' })
  const adm = postgres(`postgres://postgres@127.0.0.1:${PORTA}/postgres`, { onnotice: () => {} })
  await adm.unsafe('drop database if exists heild_abertos_teste with (force)')
  await adm.end()
  const { migrar } = await import('../../../servidor/src/banco/migrar.ts')
  await migrar(URL_ADMIN, { silencioso: true })
}

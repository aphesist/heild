import { GuardaPasta, KmsLocal } from '@heild/cofre'
import type { OpcoesFila } from '@heild/processos'
import { montar } from './ambiente.ts'

/**
 * O worker num processo à parte, para `queda.test.ts` matar com SIGKILL. Fala com o simulador do
 * teste pelas portas locais e abre o mesmo cofre de pasta.
 */
const o = JSON.parse(process.env.HEILD_TESTE_FILHO!) as { portas: Record<string, { host: string; porta: number }>; ca: string[]; pasta: string; mestra: string; filas: { filas: OpcoesFila; supervisaoSegundos: number } }
await montar(
  { estado: {}, rede: { ca: o.ca, resolver: (h: string) => o.portas[h] ?? null } } as never,
  { workers: true, ...o.filas, guarda: new GuardaPasta(o.pasta), kms: new KmsLocal(Buffer.from(o.mestra, 'base64')) },
)
process.send?.('no ar')

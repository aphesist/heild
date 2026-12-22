import { asaas } from './asaas.ts'
import type { Provedor } from './comum.ts'
import { efi } from './efi.ts'
import { inter } from './inter.ts'

export * from './comum.ts'
/** Os provedores de cobrança, pelo código da conexão. O banco do escritório é o Inter. */
export const provedores: Record<string, Provedor> = { asaas, efi, inter }
export const conectoresDeCobranca = Object.values(provedores).map((p) => p.conector)

import type { ModoPausa } from '../contrato.ts'

export interface Pausa {
  modo: Exclude<ModoPausa, 'religar'>
  /** `null`: até religar. */
  ate: string | null
}

export function novaPausa(modo: Pausa['modo'], agora: Date): Pausa {
  if (modo === 'ate_religar') return { modo, ate: null }
  if (modo === '30_min') return { modo, ate: new Date(agora.getTime() + 30 * 60_000).toISOString() }
  const fim = new Date(agora)
  fim.setHours(24, 0, 0, 0) // meia-noite local
  return { modo, ate: fim.toISOString() }
}

export const emPausa = (p: Pausa | null | undefined, agora: number) => !!p && (p.ate === null || Date.parse(p.ate) > agora)

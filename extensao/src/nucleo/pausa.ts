import type { AteDaPausa } from '../contrato.ts'

export type ModoPausa = '30_min' | 'fim_do_dia' | 'ate_religar' | 'religar'

/** O nome de cada modo na API. */
export const NA_API: Record<ModoPausa, AteDaPausa> = { '30_min': '30min', fim_do_dia: 'fim_do_dia', ate_religar: 'religar', religar: 'retomar' }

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

/** A pausa feita em outro lugar (a plataforma), como o servidor a devolve no pulso. */
export function pausaDoServidor(ate: string | null, agora: number): Pausa | null {
  const t = ate ? Date.parse(ate) : NaN
  if (!(t > agora)) return null
  return t - agora > 366 * 86_400_000 ? { modo: 'ate_religar', ate: null } : { modo: '30_min', ate: new Date(t).toISOString() }
}

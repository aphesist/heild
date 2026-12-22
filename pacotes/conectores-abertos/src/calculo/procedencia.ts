import { canonizar, sha256Hex } from '@heild/dominio'
import type { Procedencia } from '../nucleo/fonte.ts'

/** Uma linha por fonte: a data mais antiga usada e, se houve, a degradação. */
export function juntar(ps: Procedencia[]): Procedencia[] {
  const por = new Map<string, Procedencia>()
  for (const p of ps) {
    const a = por.get(p.fonte)
    por.set(p.fonte, a ? { fonte: p.fonte, obtido_em: a.obtido_em < p.obtido_em ? a.obtido_em : p.obtido_em, degradado: a.degradado ?? p.degradado } : p)
  }
  return [...por.values()]
}

/** A marca `[k-…]` do número calculado (API_INTERNA 2.2): muda se a entrada ou o resultado mudar. */
export const marcar = (funcao: string, entrada: unknown, resultado: unknown) => `k-${sha256Hex(canonizar({ funcao, entrada, resultado })).slice(0, 12)}`

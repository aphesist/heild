import { canonizar, sha256Hex } from '@heild/dominio'
import { ErroFonte } from '../nucleo/erro.ts'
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

/** Dado vencido (fonte fora) pode estar incompleto ou parcial: nunca entra em conta. */
export function exigirAtual(ps: Procedencia[]): void {
  const p = ps.find((x) => x.degradado)
  if (p) throw new ErroFonte('INDISPONIVEL', `A fonte ${p.fonte} está fora e o dado guardado pode estar desatualizado; não calculo com ele.`, p.fonte)
}

/** A marca `[k-…]` do número calculado (API_INTERNA 2.2): muda se a entrada ou o resultado mudar. */
export const marcar = (funcao: string, entrada: unknown, resultado: unknown) => `k-${sha256Hex(canonizar({ funcao, entrada, resultado })).slice(0, 12)}`

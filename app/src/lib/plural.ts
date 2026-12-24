/**
 * Quantidade com o nome concordando: `plural(1, 'dia', 'dias')` = "1 dia". Todo
 * número seguido de nome na tela passa por aqui (a regra `regra-plural`, no
 * build, recusa "(s)" e o plural fixo depois de um número).
 */
export const plural = (n: number, um: string, varios: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`
/** Só a palavra, quando o número já está escrito: `concorda(n, 'pronta', 'prontas')`. */
export const concorda = (n: number, um: string, varios: string) => (n === 1 ? um : varios)

/** Com artigo, um só fica sem o número: `comArtigo(n, ['o', 'os'], ['cartão', 'cartões'])` = "o cartão", "os 3 cartões". */
export const comArtigo = (n: number, artigo: Par, nome: Par) => (n === 1 ? `${artigo[0]} ${nome[0]}` : `${artigo[1]} ${plural(n, ...nome)}`)

/** A legenda de um número: a forma de um e a de vários, `['divergência', 'divergências']`. */
export type Par = readonly [um: string, varios: string]
/** Legenda que é a mesma para um e para vários ("sem cliente", "em implantação"): só por `semPlural`, que diz isso. */
export interface SemPlural {
  readonly mesma: string
}
export const semPlural = (texto: string): SemPlural => ({ mesma: texto })
export type Legenda = Par | SemPlural
/**
 * Um número e o texto que o acompanha. Contagem (`number`) pede a legenda que concorda; valor já escrito ("R$ 10,00",
 * "3/5", "92%") leva um texto. Contagem virada em texto antes (`${n}`, `fmt(n)`) a regra do plural recusa.
 */
export type ValorComLegenda<V, T = string> = { valor: number; legenda: Legenda } | { valor: V; legenda: T }
export function legendaDe(valor: number, legenda: Legenda): string
export function legendaDe<T>(valor: unknown, legenda: Legenda | T): string | T
export function legendaDe<T>(valor: unknown, legenda: Legenda | T): string | T {
  if (typeof legenda === 'object' && legenda !== null && 'mesma' in legenda) return legenda.mesma
  return Array.isArray(legenda) && typeof valor === 'number' ? concorda(valor, legenda[0] as string, legenda[1] as string) : (legenda as T)
}

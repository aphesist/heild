/**
 * Dinheiro no Financeiro: sempre centavos inteiros, em real (`BRL`), da entrada à conta.
 * As tabelas da S07 guardam reais em numeric(14,2): a conversão acontece só na borda, aqui.
 * Arredondamento: meio centavo para cima (longe do zero), uma vez, no fim da conta.
 */
export type Centavos = number
export const MOEDA = 'BRL' as const

const inteiro = (c: number) => {
  if (!Number.isSafeInteger(c)) throw new Error(`Valor em centavos precisa ser inteiro: ${c}`)
  return c
}

/** Arredonda para o centavo inteiro, meio para longe do zero. */
export const arredondar = (v: number): Centavos => inteiro(Math.sign(v) * Math.round(Math.abs(v) + 1e-9) || 0)
export const deReais = (r: number | string | null | undefined): Centavos => arredondar(Number(r ?? 0) * 100)
export const paraReais = (c: Centavos): number => inteiro(c) / 100
export const emReais = (c: Centavos): string => `R$ ${(inteiro(c) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** `pct` por cento de `c` (2 = 2%). */
export const percentual = (c: Centavos, pct: number): Centavos => arredondar((c * pct) / 100)
export const somar = (cs: Iterable<Centavos>): Centavos => [...cs].reduce((s, c) => s + inteiro(c), 0)

/** Divide sem perder centavo: a sobra vai um a um para as primeiras partes. */
export function ratear(total: Centavos, partes: number): Centavos[] {
  if (!Number.isInteger(partes) || partes < 1) throw new Error('Rateio precisa de ao menos uma parte.')
  const base = Math.trunc(inteiro(total) / partes)
  const sobra = total - base * partes
  return Array.from({ length: partes }, (_, i) => base + (i < Math.abs(sobra) ? Math.sign(sobra) : 0))
}

/* ---------- Datas (sempre AAAA-MM-DD, no fuso do escritório) ---------- */

let relogio: () => Date = () => new Date()
/** Troca o relógio (testes). Sem argumento, volta ao real. */
export const definirRelogio = (r?: () => Date) => {
  relogio = r ?? (() => new Date())
}
export const agora = () => relogio()
export const hoje = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(relogio())
export const dia = (d: unknown): string => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10))
export const somarDias = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
export const diasEntre = (de: string, ate: string) => Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 864e5)
export const somarMeses = (comp: string, n: number) => {
  const total = Number(comp.slice(0, 4)) * 12 + Number(comp.slice(5, 7)) - 1 + n
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`
}
/** Soma dias úteis de segunda a sexta (sem feriados: o calendário de feriados é da agenda). */
export function somarDiasUteis(d: string, n: number) {
  let r = d
  for (let k = 0; k < n; ) {
    r = somarDias(r, 1)
    const s = new Date(`${r}T12:00:00Z`).getUTCDay()
    if (s !== 0 && s !== 6) k++
  }
  return r
}
export const dataCurta = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

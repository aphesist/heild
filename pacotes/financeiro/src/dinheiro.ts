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
/** Domingo de Páscoa do ano (algoritmo gregoriano anônimo). */
function pascoa(ano: number): string {
  const a = ano % 19
  const b = Math.floor(ano / 100)
  const c = ano % 100
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const n = h + l - 7 * m + 114
  return `${ano}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`
}
const FIXOS = new Set(['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'])
/** Dias em relação à Páscoa sem compensação bancária: segunda e terça de Carnaval, Sexta-feira Santa e Corpus Christi. */
const MOVEIS = [-48, -47, -2, 60]
/**
 * Dia de banco aberto no país inteiro. O feriado municipal ou estadual não está aqui: nele a conta
 * pode vencer um dia antes do que o banco local aceitaria, e quem ajusta é uma pessoa.
 */
export function diaUtil(d: string): boolean {
  const s = new Date(`${d}T12:00:00Z`).getUTCDay()
  if (s === 0 || s === 6 || FIXOS.has(d.slice(5))) return false
  const p = pascoa(Number(d.slice(0, 4)))
  return !MOVEIS.some((n) => somarDias(p, n) === d)
}
/** O próprio dia, se é útil, ou o primeiro útil depois dele: até lá o pagamento é em dia. */
export function proximoDiaUtil(d: string): string {
  let r = d
  while (!diaUtil(r)) r = somarDias(r, 1)
  return r
}
/** Em `d`, está atrasado o que venceu ANTES desta data (o que venceu no fim de semana ainda pode ser pago no primeiro dia útil). */
export function atrasadoAntesDe(d: string): string {
  let r = d
  while (!diaUtil(somarDias(r, -1))) r = somarDias(r, -1)
  return r
}
export function somarDiasUteis(d: string, n: number) {
  let r = d
  for (let k = 0; k < n; ) {
    r = somarDias(r, 1)
    if (diaUtil(r)) k++
  }
  return r
}
/** O dia no fuso do escritório: a hora que veio com fuso é convertida; a que veio sem é daqui. */
export const diaLocal = (t: string): string => (/T.*(Z|[+-]\d{2}:?\d{2})$/i.test(t) ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(t)) : t.slice(0, 10))
/** Boleto nunca sai com menos disto até o vencimento (vale ao preparar, ao aprovar e ao emitir). */
export const PRAZO_MINIMO = 5
export const comPrazo = (vencimento: string): string => {
  const minimo = somarDias(hoje(), PRAZO_MINIMO)
  return vencimento < minimo ? minimo : vencimento
}
export const dataCurta = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
/** O vencimento com que o boleto sai hoje. No lote, sempre com o prazo mínimo. Nas outras, a data é a que a pessoa escolheu, e só muda se já passou. */
export const vencimentoAoSair = (vencimento: string, origem: string): string => (origem === 'lote' || vencimento < hoje() ? comPrazo(vencimento) : vencimento)
/** O que o cartão diz do vencimento: a data de hoje e o que acontece se a emissão atrasar. É a regra de `vencimentoAoSair`. */
export const vencimentoNoCartao = (vencimento: string, origem: string): string => {
  const d = vencimentoAoSair(vencimento, origem)
  return `vencimento ${dataCurta(d)} (se o boleto sair depois ${origem === 'lote' ? `de ${dataCurta(somarDias(d, -PRAZO_MINIMO))}` : 'desse dia'}, vence ${PRAZO_MINIMO} dias depois de sair)`
}

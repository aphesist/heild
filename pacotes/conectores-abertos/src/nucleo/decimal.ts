/**
 * Aritmética decimal exata com BigInt, em escala fixa de 18 casas. Dinheiro, índice, taxa e
 * cotação nunca passam por ponto flutuante: entram como texto (ou inteiro de centavos) e saem
 * como texto ou inteiro. O arredondamento é sempre "meio para longe do zero".
 */
const CASAS = 18
const ESCALA = 10n ** BigInt(CASAS)

function dividir(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new Error('Divisão por zero.')
  const negativo = a < 0n !== b < 0n
  const x = a < 0n ? -a : a
  const y = b < 0n ? -b : b
  const q = (x + y / 2n) / y
  return negativo ? -q : q
}

export class Decimal {
  private constructor(private readonly v: bigint) {}

  static readonly zero = new Decimal(0n)
  static readonly um = new Decimal(ESCALA)

  /** `'5.76800'`, `'-0,5'` não vale (use ponto); número só se for inteiro seguro. */
  static de(x: string | number | bigint): Decimal {
    if (typeof x === 'bigint') return new Decimal(x * ESCALA)
    if (typeof x === 'number') {
      if (!Number.isSafeInteger(x)) throw new Error(`Decimal não aceita ponto flutuante: ${x}`)
      return new Decimal(BigInt(x) * ESCALA)
    }
    const m = /^\s*(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,3}))?\s*$/.exec(x)
    if (!m) throw new Error(`Número decimal inválido: ${x.slice(0, 40)}`)
    const [, sinal, inteiro, fracao = '', expoente = '0'] = m
    const casas = CASAS - fracao.length + Number(expoente)
    let v = BigInt(inteiro + fracao)
    v = casas >= 0 ? v * 10n ** BigInt(casas) : dividir(v, 10n ** BigInt(-casas))
    return new Decimal(sinal ? -v : v)
  }

  mais(o: Decimal) {
    return new Decimal(this.v + o.v)
  }
  menos(o: Decimal) {
    return new Decimal(this.v - o.v)
  }
  vezes(o: Decimal) {
    return new Decimal(dividir(this.v * o.v, ESCALA))
  }
  dividido(o: Decimal) {
    return new Decimal(dividir(this.v * ESCALA, o.v))
  }
  comparar(o: Decimal): -1 | 0 | 1 {
    return this.v < o.v ? -1 : this.v > o.v ? 1 : 0
  }
  minimo(o: Decimal) {
    return this.v <= o.v ? this : o
  }
  /** Fator de uma taxa em por cento: `1 + taxa/100`. */
  comoFator() {
    return new Decimal(ESCALA + dividir(this.v, 100n))
  }

  /** Inteiro mais próximo (para centavos). */
  inteiro(): number {
    const n = Number(dividir(this.v, ESCALA))
    if (!Number.isSafeInteger(n)) throw new Error('Valor grande demais.')
    return n
  }

  /** Texto com exatamente `casas` casas (arredondado). */
  fixo(casas: number): string {
    const fator = 10n ** BigInt(CASAS - casas)
    const q = dividir(this.v, fator)
    const neg = q < 0n
    const s = (neg ? -q : q).toString().padStart(casas + 1, '0')
    const int = s.slice(0, s.length - casas)
    return (neg ? '-' : '') + (casas ? `${int}.${s.slice(-casas)}` : int)
  }

  /** Texto sem zeros sobrando. */
  texto(): string {
    const t = this.fixo(CASAS)
    return t.includes('.') ? t.replace(/\.?0+$/, '') : t
  }
}

/**
 * JSON com todo número como TEXTO, sem perder dígito (a PTAX e a Calculadora devolvem número
 * JSON). Os textos entre aspas ficam intocados.
 */
export function jsonComNumerosEmTexto(texto: string): unknown {
  return JSON.parse(texto.replace(/("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, (_, aspas: string | undefined, numero: string) => aspas ?? `"${numero}"`))
}

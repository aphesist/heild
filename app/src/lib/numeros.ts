/**
 * Como cada tipo de número se escreve. Uma conta só para cada um, e a `regra-numeros`, no build, recusa a feita à mão:
 *   - inteiro e decimal: `comMilhar` (lib/plural.ts), com a contagem e o nome por `plural`;
 *   - dinheiro: `dinheiro`; porcentagem: `porcento`; duração: `duracao` (de minutos) e `horas` (de horas);
 *   - tamanho de arquivo: `tamanhoLegivel` (lib/tamanho.ts).
 * Zero nunca tem sinal ("−0%"), e o que não é número (falta o dado, conta sem divisor) sai como "—".
 * Ano, código, CNPJ, CEP e telefone são nome, e não quantidade: não passam por aqui.
 */
import { comMilhar } from './plural'

/** O que pode chegar de um dado que falta: sai "—". */
type Numero = number | null | undefined
const SEM = '—'
const ehNumero = (v: Numero): v is number => typeof v === 'number' && Number.isFinite(v)
/** Escreve e tira o sinal do que arredondou para zero. */
const escrever = (v: number, min: number, max: number) => {
  const t = v.toLocaleString('pt-BR', { minimumFractionDigits: min, maximumFractionDigits: max })
  return /[1-9]/.test(t) ? t : t.replace('-', '')
}

const emReais = (casas: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: casas, maximumFractionDigits: casas })
const reais = { 0: emReais(0), 2: emReais(2) }
/** "R$ 1.234,50"; com `casas` 0, "R$ 1.235". */
export const dinheiro = (v: Numero, casas: 0 | 2 = 2) => {
  if (!ehNumero(v)) return SEM
  const t = reais[casas].format(v)
  return /[1-9]/.test(t) ? t : t.replace('-', '')
}

/** Número com as casas pedidas: `decimal(0.5, 2)` = "0,50". */
export const decimal = (v: Numero, casas = 1) => (ehNumero(v) ? escrever(v, casas, casas) : SEM)

/** Corta sem arredondar para cima: 0,995 com duas casas é 0,99. O `toFixed` tira o resto da conta (0,29 × 100 = 28,999…). */
const cortar = (v: number, casas: number) => Math.floor(+(v * 10 ** casas).toFixed(6)) / 10 ** casas
/** Confiança de 0 a 1, "0,97": só diz "1,00" quando é exatamente 1. */
export const confianca = (v: Numero) => (ehNumero(v) ? decimal(cortar(v, 2), 2) : SEM)
/** A mesma confiança em porcentagem, "97%": só diz "100%" quando é exatamente 1. */
export const confiancaPct = (v: Numero) => (ehNumero(v) ? porcento(cortar(v, 2) * 100, 0) : SEM)

/** O teto da porcentagem: acima disso o número não diz nada a quem lê, só a ordem de grandeza. */
const TETO = 999
/**
 * Porcentagem, já de 0 a 100: "12%", "4,62%", "−30%". Sem `ate`, mostra as casas que o dado tem: alíquota e taxa não se
 * arredondam (7,625% é 7,625%). Medida calculada diz até quantas casas (`ate`) e ao menos quantas (`min`).
 * Passou de mil, "acima de 999%" ou "abaixo de −999%": é o que sobra de uma receita quase zero, e não uma medida.
 */
export const porcento = (v: Numero, ate = 6, min = 0) => {
  if (!ehNumero(v)) return SEM
  return Math.abs(v) > TETO ? `${v < 0 ? 'abaixo de −' : 'acima de '}${TETO}%` : `${escrever(v, min, ate).replace('-', '−')}%`
}

/** Com o sinal na frente, para variação: "+4,5%", "−3%"; no teto e no zero, sem o "+". */
export const variacao = (v: Numero, ate = 6, min = 0) => {
  const t = porcento(v, ate, min)
  return ehNumero(v) && v > 0 && v <= TETO && /[1-9]/.test(t) ? `+${t}` : t
}

/** Valor para planilha (CSV): vírgula nos centavos e sem o ponto do milhar, que a planilha leria como texto. */
export const paraPlanilha = (v: Numero) => (ehNumero(v) ? v.toFixed(2).replace('.', ',') : '')

/** Valor dentro de um campo que a pessoa vai editar: vírgula, sem ponto do milhar nem resto de conta ("1234,5"). `lerNumero` lê de volta. */
export const paraCampo = (v: Numero) => (ehNumero(v) ? v.toLocaleString('pt-BR', { useGrouping: false, maximumFractionDigits: 6 }).replace(/^-0$/, '0') : '')

/**
 * O número que a pessoa escreveu num campo, exatamente como ela o vê, ou NaN. Nunca adivinha: letra ou sinal no meio, ponto
 * depois da vírgula, "1e3" e sobra de texto não são número. Aceita "R$" na frente, "%" no fim e os espaços.
 * Sem vírgula, o ponto é milhar quando separa de três em três ("1.234"); em "49.90" só pode ser a vírgula.
 * Texto livre que traz um valor no meio não é campo: ver `valorNoTexto`.
 */
const NUMERO = /^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$|^,\d+$/
export const lerNumero = (texto: string) => {
  const [, antes, depois, n] = texto.trim().match(/^([-−]?)\s*(?:R\$\s*)?([-−]?)\s*([\d.,]+)\s*%?$/) ?? []
  if (!n || (antes && depois)) return NaN
  const v = NUMERO.test(n) && !/^0\d*\./.test(n) ? Number(n.replace(/\./g, '').replace(',', '.')) : /^\d+\.\d+$/.test(n) ? Number(n) : NaN
  return antes || depois ? -v : v
}

/** Dinheiro que se grava ou se paga: ao centavo, nunca ao real. É o mesmo arredondamento de `dinheiro`, que o mostra. */
export const centavos = (v: number) => Math.round(+(v * 100).toFixed(4)) / 100

/**
 * Reparte um total em dinheiro pelos pesos, que não precisam somar 100. Cada parte vai ao centavo de baixo e a sobra fica com
 * quem tem a maior: a soma fecha sempre, e nenhuma parte fica negativa. Sem total ou sem peso, tudo é zero.
 */
export function repartir(total: number, pesos: number[]): number[] {
  const soma = pesos.reduce((a, b) => a + b, 0)
  const inteiro = Math.round(total * 100) // numero: em centavos inteiros
  if (!(inteiro > 0) || !(soma > 0)) return pesos.map(() => 0)
  const partes = pesos.map((p) => Math.floor(+((inteiro * p) / soma).toFixed(6))) // numero: em centavos inteiros
  partes[pesos.indexOf(Math.max(...pesos))] += inteiro - partes.reduce((a, b) => a + b, 0)
  return partes.map((c) => c / 100)
}

/** Logo depois do valor, o que muda o valor: outro número, "mil", "a 2.000", "ou", "/h", "por mês", "menos 10%", "x 3". */
const MUDA_DEPOIS = /^\s*(?:\d|[.,]\d|[/%+*×]|[-–−]\s*(?:R\$|\d)|(?:k|mil|mi|milh\p{L}+|bi|bilh\p{L}+|a|ou|x|por|cada|vezes|menos|mais)(?!\p{L})|(?:e|até)\s+(?:R\$|\d[\d.,]*(?![\d/])))/iu
/** E logo antes: "2x", "de 300 a", "menos". */
const MUDA_ANTES = /(?:[-−+*×/]|(?<!\p{L})(?:x|menos|mais|ou|vezes)|\d\s*(?:a|e|até))\s*$/iu

/**
 * O valor em reais dentro de um texto livre ("aprox. R$ 360", "R$ 1.500.", "360,00 -"), e onde ele está. Só responde quando há um
 * só e ele está dito: com "R$" ou "reais", ou (sem `dito`) sozinho, sem palavra em volta. Nenhum, mais de um, uma conta ("2x R$ 180"),
 * uma faixa ("R$ 1.500 a 2.000") ou um preço por algo ("R$ 180/h"): null, e quem chama pergunta.
 */
export const acharValor = (texto: string, dito = false): { valor: number; ini: number; fim: number } | null => {
  const N = '\\d[\\d.]*(?:,\\d+)?'
  const ditos = [...texto.matchAll(new RegExp(`R\\$\\s*(${N})(?:\\s*(?:reais|real)(?!\\p{L}))?|(?<![\\d.,])(${N})\\s*(?:reais|real)(?!\\p{L})`, 'giu'))]
  const achados = ditos.length || dito || /[\p{L}%/]/u.test(texto) ? ditos : [...texto.matchAll(new RegExp(`(${N})`, 'g'))]
  if (achados.length !== 1) return null
  const [m] = achados
  const antes = texto.slice(0, m.index)
  const depois = texto.slice(m.index + m[0].length)
  if (MUDA_DEPOIS.test(depois) || MUDA_ANTES.test(antes) || /\d\s*(?:%|(?:[x×]|vezes|parcelas?|mil)(?!\p{L}))/iu.test(`${antes} ${depois}`) || /\d\s*$/.test(antes)) return null
  const valor = lerNumero((m[1] ?? m[2]).replace(/\.+$/, ''))
  return Number.isNaN(valor) ? null : { valor, ini: m.index, fim: m.index + m[0].length }
}
export const valorNoTexto = (texto: string): number | null => acharValor(texto)?.valor ?? null

/** O que um campo de número aceita. Sem `min` e `max`, valem os do tipo. */
export interface FaixaNumero {
  tipo: 'dinheiro' | 'porcento' | 'horas' | 'minutos' | 'dias' | 'quantidade'
  min?: number
  max?: number
  /** Aceita casas; dinheiro, porcentagem e horas já aceitam. */
  fracao?: boolean
  /** Dinheiro escrito em milhares de reais ("R$ mil"): três casas ainda são reais inteiros. */
  emMil?: boolean
}
const PLAUSIVEL: Record<FaixaNumero['tipo'], [number, number]> = { dinheiro: [0, 99_999_999_999.99], porcento: [0, 100], horas: [0, 9_999], minutos: [0, 99_999], dias: [0, 3_650], quantidade: [0, 9_999_999] }
const noTipo = (v: number, tipo: FaixaNumero['tipo']) =>
  tipo === 'dinheiro' ? dinheiro(v) : tipo === 'porcento' ? `${escrever(v, 0, 6)}%` : `${escrever(v, 0, 6)}${{ horas: ' h', minutos: ' min', dias: v === 1 ? ' dia' : ' dias', quantidade: '' }[tipo]}`

/**
 * Lê um campo de número e confere a faixa: devolve o valor, ou a frase que diz por que não. É a única porta: o que não dá para
 * ler não vira zero nem o valor padrão. "2.125" num campo de juros é 2125%: a frase mostra o que foi lido e como escrever.
 */
export const conferirNumero = (texto: string, faixa: FaixaNumero, nome = 'Isto'): { valor: number; erro?: undefined } | { valor: null; erro?: string; fora?: 'min' | 'max' } => {
  if (!texto.trim()) return { valor: null }
  const v = lerNumero(texto)
  const casas = faixa.fracao ?? /^(?:dinheiro|porcento|horas)$/.test(faixa.tipo)
  if (Number.isNaN(v)) return { valor: null, erro: `Não dá para ler “${texto.trim()}” como um número. Escreva só o valor, como ${faixa.tipo === 'dinheiro' ? '1.234,50' : casas ? '12,5' : '12'}.` }
  const min = faixa.min ?? PLAUSIVEL[faixa.tipo][0]
  const max = faixa.max ?? PLAUSIVEL[faixa.tipo][1]
  const dito = (x: number) => (faixa.emMil ? `R$ ${escrever(x, 0, 3)} mil` : noTipo(x, faixa.tipo))
  if (v > max || v < min) {
    const comVirgula = Number(texto.replace(/[^\d.]/g, ''))
    if (v > max && /^\D*\d{1,3}\.\d{3}\D*$/.test(texto) && comVirgula >= min && comVirgula <= max) return { valor: null, fora: 'max', erro: `${nome}: ${dito(v)}? Use a vírgula para as casas: ${paraCampo(comVirgula)}.` }
    return { valor: null, fora: v > max ? 'max' : 'min', erro: v > max ? `O máximo é ${dito(max)}.` : `O mínimo é ${dito(min)}.` }
  }
  const partes = faixa.emMil ? 1000 : 100
  if (faixa.tipo === 'dinheiro' && Math.abs(v * partes - Math.round(v * partes)) > 1e-6) return { valor: null, erro: faixa.emMil ? 'Em milhares de reais, até três casas depois da vírgula: 1,234 é R$ 1.234,00.' : 'Dinheiro vai até os centavos: duas casas depois da vírgula.' }
  if (!Number.isInteger(v) && !casas) return { valor: null, erro: 'Só número inteiro, sem casas depois da vírgula.' }
  return { valor: v }
}

/**
 * Horas: "31,5 h"; de mil em diante, inteiras ("19.997 h"). Com `ate`, até essas casas em qualquer tamanho: onde a hora e
 * quarto importa, `horas(1.25, 2)` = "1,25 h".
 */
export const horas = (h: Numero, ate?: number) => (ehNumero(h) ? `${escrever(h, 0, ate ?? (Math.abs(h) >= 1000 ? 0 : 1))} h` : SEM)
/** Minutos em horas e minutos: "7h20", "35 min", "1.440h". */
export const duracao = (m: Numero) => {
  if (!ehNumero(m)) return SEM
  const total = Math.round(Math.abs(m)) // antes de separar: 59,6 min é "1h", e não "60 min"
  const h = Math.floor(total / 60)
  const r = total % 60
  return `${m < 0 && total ? '−' : ''}${h ? `${comMilhar(h)}h${r ? String(r).padStart(2, '0') : ''}` : `${r} min`}`
}

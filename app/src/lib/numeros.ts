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
export const paraCampo = (v: Numero) => (ehNumero(v) ? String(+v.toFixed(6)).replace('.', ',') : '')

/**
 * O número que a pessoa escreveu num campo: "1.234,56", "1234,56" e "R$ 49,90". Sem vírgula, o ponto só é milhar se
 * separa de três em três ("1.234"); em "49.90" ele é a vírgula. Nada que se leia como número: NaN.
 */
export const lerNumero = (texto: string) => {
  const t = texto.replace('−', '-').replace(/[^\d.,-]/g, '')
  const semMilhar = t.includes(',') || /^-?[1-9]\d{0,2}(?:\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t
  return /\d/.test(t) ? Number(semMilhar.replace(',', '.')) : NaN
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

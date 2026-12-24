/**
 * Como cada tipo de número se escreve. Uma conta só para cada um, e a `regra-numeros`, no build, recusa a feita à mão:
 *   - inteiro e decimal: `comMilhar` (lib/plural.ts), com a contagem e o nome por `plural`;
 *   - dinheiro: `dinheiro`; porcentagem: `porcento`; duração: `duracao` (de minutos) e `horas` (de horas);
 *   - tamanho de arquivo: `tamanhoLegivel` (lib/tamanho.ts).
 * Ano, código, CNPJ, CEP e telefone são nome, e não quantidade: não passam por aqui.
 */
import { comMilhar } from './plural'

const emReais = (casas: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: casas, maximumFractionDigits: casas })
const reais = { 0: emReais(0), 2: emReais(2) }
/** "R$ 1.234,50"; com `casas` 0, "R$ 1.235". */
export const dinheiro = (v: number, casas: 0 | 2 = 2) => reais[casas].format(v)

/** Número com as casas pedidas: `decimal(0.5, 2)` = "0,50". */
export const decimal = (v: number, casas = 1) => v.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })

/** O teto da porcentagem: acima disso o número não diz nada a quem lê, só a ordem de grandeza. */
const TETO = 999
/**
 * Porcentagem, já de 0 a 100: "12%", "4,62%", "−30%". Até `ate` casas; com `min`, ao menos essas.
 * Passou de mil, "acima de 999%" ou "abaixo de −999%": é o que sobra de uma receita quase zero, e não uma medida.
 */
export const porcento = (v: number, ate = 2, min = 0) =>
  Math.abs(v) > TETO ? `${v < 0 ? 'abaixo de −' : 'acima de '}${TETO}%` : `${v.toLocaleString('pt-BR', { minimumFractionDigits: min, maximumFractionDigits: ate }).replace('-', '−')}%`

/** Com o sinal na frente, para variação: "+4,5%", "−3%"; no teto, sem o "+". */
export const variacao = (v: number, ate = 2, min = 0) => `${v > 0 && v <= TETO ? '+' : ''}${porcento(v, ate, min)}`

/** Valor para planilha (CSV): vírgula nos centavos e sem o ponto do milhar, que a planilha leria como texto. */
export const paraPlanilha = (v: number) => v.toFixed(2).replace('.', ',')

/** Valor dentro de um campo que a pessoa vai editar: vírgula, sem ponto do milhar nem resto de conta ("1234,5"). `lerNumero` lê de volta. */
export const paraCampo = (v: number) => String(+v.toFixed(6)).replace('.', ',')

/**
 * O número que a pessoa escreveu num campo: "1.234,56", "1234,56" e "R$ 49,90". Sem vírgula, o ponto só é milhar se
 * separa de três em três ("1.234"); em "49.90" ele é a vírgula. Nada que se leia como número: NaN.
 */
export const lerNumero = (texto: string) => {
  const t = texto.replace('−', '-').replace(/[^\d.,-]/g, '')
  const semMilhar = t.includes(',') || /^-?[1-9]\d{0,2}(?:\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t
  return /\d/.test(t) ? Number(semMilhar.replace(',', '.')) : NaN
}

/** Horas: "31,5 h"; de mil em diante, inteiras ("19.997 h"). */
export const horas = (h: number) => `${h.toLocaleString('pt-BR', { maximumFractionDigits: Math.abs(h) >= 1000 ? 0 : 1 })} h`
/** Minutos em horas e minutos: "7h20", "35 min", "1.440h". */
export const duracao = (m: number) => {
  const total = Math.round(m) // antes de separar: 59,6 min é "1h", e não "60 min"
  const h = Math.floor(total / 60)
  const r = total % 60
  return h ? `${comMilhar(h)}h${r ? String(r).padStart(2, '0') : ''}` : `${r} min`
}

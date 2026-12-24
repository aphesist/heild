// Casos da regra dos números (scripts/regra-numeros.mjs --prova). A linha com "acusa" tem de ser apontada; a com
// "passa", não. Este arquivo não entra no app nem no build do Vite.
import { dinheiro, duracao, horas, lerNumero, paraCampo, porcento, variacao } from '@/lib/numeros'
import { comMilhar } from '@/lib/plural'

declare const n: number
declare const talvez: number | undefined
declare const nome: string
declare const dados: { pct: number; horas: number }
declare const item: { valor: number; valor_padrao?: number; versao: number }
declare const dia: Date
declare const unidade: 'h' | 'min' | '%'
declare const config: { unidade?: string }

export const acusa = [
  `${n}%`, // acusa
  <p>{n}%</p>, // acusa
  <p>{dados.pct}% do dia</p>, // acusa
  `${Math.round(n * 100)}%`, // acusa
  `${talvez}%`, // acusa
  <p>{n} h</p>, // acusa
  `${dados.horas} h`, // acusa
  `${Math.round(n)}h`, // acusa
  `${n} min`, // acusa
  `${n} KB`, // acusa
  <p>{n} GB</p>, // acusa
  <p aria-label={`${n}% usado`} />, // acusa
  n.toLocaleString('pt-BR'), // acusa
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }), // acusa
  new Intl.NumberFormat('pt-BR'), // acusa
  n.toFixed(1).replace('.', ','), // acusa
  `${n.toFixed(2)}`, // acusa
  <p>{n} {unidade}</p>, // acusa
  <p>{Math.round(n)} {unidade}</p>, // acusa
  `${nome}: ${n} ${unidade}`, // acusa
  `${n}${config.unidade}`, // acusa
  String(n).replace('.', ','), // acusa
  <p>{String(dados.horas).replace('.', ',')}</p>, // acusa
  `${n}`.replace('.', ','), // acusa
  Number(nome.replace(/\./g, '').replace(',', '.')), // acusa
  Number(nome.replace(/\./g, '').replace(',', '.').replace(/[^\d.]/g, '')), // acusa
  String(item.valor), // acusa
  String(item.valor_padrao ?? 0), // acusa
]
export const passa = [
  porcento(n), // passa
  variacao(n), // passa
  dinheiro(n), // passa
  <p>{comMilhar(n)} h</p>, // passa
  <p>{horas(n)}</p>, // passa
  duracao(n), // passa
  lerNumero(nome), // passa
  paraCampo(item.valor), // passa
  String(item.versao), // passa
  Number(nome.replace(',', '.')), // passa
  nome.replace(/\./g, ''), // passa
  `${nome}%`, // passa
  <p>{comMilhar(n)} {unidade}</p>, // passa
  `${n} ${nome}`, // passa
  nome.replace('.', ','), // passa
  `${n} horas`, // passa
  `${n} minutos`, // passa
  <p>50%</p>, // passa
  <p style={{ width: `${n}%` }} />, // passa
  <svg><rect width={`${n}%`} /></svg>, // passa
  { width: `${n}%` }, // passa
  `calc(${n}% - 1px)`, // passa
  +n.toFixed(2), // passa
  Number(n.toFixed(2)), // passa
  dia.toLocaleString('pt-BR'), // passa
  `${n}%`, // numero: o motivo escrito na linha // passa
]

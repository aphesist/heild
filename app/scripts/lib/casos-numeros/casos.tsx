// Casos da regra dos números (scripts/regra-numeros.mjs --prova). A linha com "acusa" tem de ser apontada; a com
// "passa", não. Este arquivo não entra no app nem no build do Vite.
import { dinheiro, duracao, horas, lerNumero, paraCampo, porcento, variacao } from '@/lib/numeros'
import { comMilhar } from '@/lib/plural'

declare const n: number
declare const CampoNumero: (x: { tipo: string; valor: number; onMudar?: (v: number | null, erro?: string) => void; onGravar?: (v: number) => void }) => null
declare const gravar: (x: unknown) => void
declare const talvez: number | undefined
declare const nome: string
declare const dados: { pct: number; horas: number }
declare const item: { valor: number; valor_padrao?: number; versao: number }
declare const dia: Date
declare const unidade: 'h' | 'min' | '%'
declare const config: { unidade?: string }

declare const el: HTMLElement
const largura = `${n}%` // passa
const repassada = largura
const caminho = `M 0 0 V ${n} h ${n}` // passa
const naTela = `${n}%` // acusa
const nosDois = `${n}%` // acusa
export const semLeitura = `${n}%` // acusa
export const barras = [<i key="a" style={{ width: repassada }} />, <path key="b" d={caminho} />, <i key="c" title={naTela} />, <i key="d" style={{ width: nosDois }}>{nosDois}</i>]
export function mexer() {
  el.style.width = `${n}%` // passa
  el.style.setProperty('--parte', `${n}%`) // passa
  el.setAttribute('width', `${n}%`) // passa
  el.setAttribute('aria-label', `${n}%`) // acusa
  el.title = `${n}%` // acusa
}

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
  Number(nome.replace(',', '.')), // acusa
  Number(nome), // acusa
  Number(nome.trim() || 0), // acusa
  parseFloat(nome), // acusa
  Number.parseFloat(nome), // acusa
  parseInt(nome, 10), // acusa
  +nome, // acusa
  +nome.replace(',', '.'), // acusa
  Number(nome.replaceAll('.', '').replaceAll(',', '.')), // acusa
  Number(nome.split('.').join('').split(',').join('.')), // acusa
  Number(nome.split(',').join('.')), // acusa
  Number(nome.replace(/[^\d,]/g, '').replace(',', '.')), // acusa
  Number(`${nome}`), // acusa
  item.valor.toString(), // acusa
  `${item.valor}`, // acusa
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
  nome.replace(/\./g, ''), // passa
  Number(nome.slice(0, 4)), // passa
  +nome.slice(0, 2), // passa
  Number(nome.match(/\d+/)?.[0]), // passa
  Number(nome.split('/')[0]), // passa
  <input type="number" />, // acusa
  <input type="text" inputMode="decimal" />, // passa
  parseInt(nome, 16), // passa
  Number(/(\d+)/.exec(nome)?.[1]), // passa
  parseFloat(getComputedStyle(document.body).fontSize), // passa
  <input type="range" onChange={(e) => Number(e.target.value)} />, // passa
  <input onChange={(e) => Number(e.target.value)} />, // acusa
  Number(n), // passa
  +n, // passa
  Number(nome), // numero: id gravado por nós // passa
  item.versao.toString(), // passa
  `${item.versao}`, // passa
  `${nome}%`, // passa
  <p>{comMilhar(n)} {unidade}</p>, // passa
  `${n} ${nome}`, // passa
  nome.replace('.', ','), // passa
  `${n} horas`, // passa
  `${n} minutos`, // passa
  <p>50%</p>, // passa
  <p style={{ width: `${n}%` }} />, // passa
  <svg><rect width={`${n}%`} /></svg>, // passa
  `vencida há ${n} d`, // acusa
  `(${n} d)`, // acusa
  `vencida há ${comMilhar(n)} d`, // passa
  `${n} de 12`, // passa
  { width: `${n}%` }, // passa
  `calc(${n}% - 1px)`, // passa
  `M${n} 0 h ${n} v 4`, // passa
  +n.toFixed(2), // passa
  Number(n.toFixed(2)), // passa
  dia.toLocaleString('pt-BR'), // passa
  `${n}%`, // numero: o motivo escrito na linha // passa
  <CampoNumero tipo="horas" valor={n} onMudar={(v) => v !== null && gravar(v)} />, // acusa
  <CampoNumero tipo="horas" valor={n} onMudar={(v) => { if (v === null) return; gravar(v) }} />, // acusa
  <CampoNumero tipo="horas" valor={n} onMudar={(v) => { if (v) gravar(v) }} />, // acusa
  <CampoNumero tipo="horas" valor={n} onMudar={(v) => gravar(v ?? 0)} />, // acusa
  <CampoNumero tipo="horas" valor={n} onMudar={(v) => gravar(v || 0)} />, // acusa
  <CampoNumero tipo="horas" valor={n} onMudar={(v) => gravar({ ...item, valor: v })} />, // passa
  <CampoNumero tipo="horas" valor={n} onMudar={gravar} />, // passa
  <CampoNumero tipo="horas" valor={n} onGravar={(v) => gravar({ horas: v })} />, // passa
  <CampoNumero tipo="horas" valor={n} onMudar={(v, erro) => (gravar(v), gravar(!!erro))} />, // passa
]

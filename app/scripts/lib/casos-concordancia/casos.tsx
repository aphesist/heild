// Casos da regra da concordância pelo tipo (scripts/regra-concordancia.mjs --prova). A linha com "acusa" tem de ser
// apontada; a com "passa", não. Este arquivo não entra no app nem no build do Vite.
import type { ReactNode } from 'react'
import { comArtigo, comMilhar, concorda, plural } from '@/lib/plural'

declare const n: number
declare const talvez: number | undefined
declare const itens: string[]
declare const dados: { abertas: number; nome: string; unidade: string }
declare const quando: string
declare const elemento: ReactNode
const fmt = (v: number) => v.toLocaleString('pt-BR')
const emTexto = n.toString()
const colado = '' + n
const Kpi = (p: { valor: ReactNode; rotulo: string }) => <b>{p.rotulo}</b>
const falso = { plural: (v: number, _um: string, varios: string) => `${v} ${varios}` } // plural: acusa? não: é a função errada, usada abaixo

export const acusa = [
  <p>{n} itens</p>, // acusa
  <p className="text-2xl">{dados.abertas} pendências</p>, // acusa
  <p>{itens.length} pré-requisitos</p>, // acusa
  <p>Falta {n} documentos</p>, // acusa
  <p>São {n}</p>, // acusa
  <p>{n.toString()} itens</p>, // acusa
  <p>{String(n)} itens</p>, // acusa
  <p>{'' + n} itens</p>, // acusa
  <p>{`${n}`} itens</p>, // acusa
  <p>{n.toLocaleString('pt-BR')} itens</p>, // acusa
  <p>{fmt(n)} itens</p>, // acusa
  <p>{comMilhar(n)} itens</p>, // acusa
  <p>{emTexto} itens</p>, // acusa
  <p>{colado} itens</p>, // acusa
  <p>{talvez ?? 0} itens</p>, // acusa
  <p>{n > 0 ? n : 'nenhum'} itens</p>, // acusa
  <p><span>{n}</span> itens</p>, // acusa
  <p><span>{n}</span> <b>itens</b></p>, // acusa
  <p><span>{n}</span><span>vencidas</span></p>, // acusa
  <p>{n}{' '}itens</p>, // acusa
  <p>{n} {dados.nome}</p>, // acusa
  <p>{n} {dados.unidade}</p>, // acusa
  <p title={`${n} abertas`} />, // acusa
  <p aria-label={'há ' + n + ' abertas'} />, // acusa
  `${n} ficou sem conferir`, // acusa
  `${n} e-mails`, // acusa
  `${n + 1} linhas`, // acusa
  <Kpi valor={n} rotulo="vencidas" />, // acusa
  ['lidas', n], // acusa
  { v: n, r: 'lidas' }, // acusa
  <p>{falso.plural(n, 'item', 'itens')} {n} itens</p>, // acusa
  <div>
    <span className="tabular-nums">
      {n /* acusa */}
    </span>
    <span>
      respostas
    </span>
  </div>,
]
export const passa = [
  <p>{plural(n, 'item', 'itens')} para hoje</p>, // passa
  <p>{n} {concorda(n, 'item', 'itens')}</p>, // passa
  <p>{comArtigo(n, ['o', 'os'], ['item', 'itens'])}</p>, // passa
  <p>{n}%</p>, // passa
  <p>{n} h</p>, // passa
  <p>{n} de {n}</p>, // passa
  <p>{n} esperando você</p>, // passa
  <p>versão {n} publicada</p>, // passa
  <p>{n === 1 ? 'um item' : `${n} itens`}</p>, // passa
  <p>{n > 1 && <span>{n} itens</span>}</p>, // passa
  <p>{dados.nome} itens</p>, // passa
  <p>{quando} · {n}</p>, // passa
  <p><span>{n}</span> {elemento}</p>, // passa
  <p>{n}</p>, // passa
  <p>3 itens</p>, // passa
  `x${n.toString(36)}abc`, // passa
  [<li key="a">{n}</li>, <li key="b">itens</li>], // passa
  /* plural: o motivo escrito na linha */ `${n} itens`, // passa
]

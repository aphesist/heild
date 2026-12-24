// Casos da regra da concordância pelo tipo (scripts/regra-concordancia.mjs --prova). A linha com "acusa" tem de ser
// apontada; a com "passa", não. Este arquivo não entra no app nem no build do Vite.
import type { ReactNode } from 'react'
import { comArtigo, comMilhar, concorda, plural } from '@/lib/plural'
import { comModelo, comReturn, emTexto as deFora, Palavra, quantosHa, total, totalEmTexto } from './outro'

declare const n: number
declare const talvez: number | undefined
declare const itens: string[]
declare const dados: { abertas: number; nome: string; unidade: string }
declare const quando: string
declare const elemento: ReactNode
const fmt = (v: number) => v.toLocaleString('pt-BR')
const emTexto = n.toString()
const colado = '' + n
const Kpi = (p: { valor?: ReactNode; quantos?: number; rotulo?: string; titulo?: string }) => <b>{p.rotulo}</b>
const Realce = (p: { children?: ReactNode; texto?: string }) => <b>{p.children}</b>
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
  // A releitura do 31c7fc60.
  <Kpi quantos={n} titulo="vencidas" />, // acusa
  <Kpi valor={n} rotulo="Vencidas" />, // acusa
  <Kpi valor={n} rotulo={talvez ? 'vencidas' : 'abertas'} />, // acusa
  ['Há', n, 'itens'].join(' '), // acusa
  <p>{['Há', n, 'itens'].join(' ')}</p>, // acusa
  <p>{deFora(n)} itens</p>, // acusa
  <p>{comModelo(n)} itens</p>, // acusa
  <p>{comReturn(n)} itens</p>, // acusa
  <p>{quantosHa()} itens</p>, // acusa
  <p>{total} itens</p>, // acusa
  <p>{totalEmTexto} itens</p>, // acusa
  <p>{n} <Realce>itens</Realce></p>, // acusa
  <p>{n} <Realce texto="itens" /></p>, // acusa
  <p>{n} <Palavra /></p>, // acusa
  <p>{n}, itens</p>, // acusa
  <p>{n} (itens)</p>, // acusa
  <p>{n} "itens"</p>, // acusa
  `${n} “itens”`, // acusa
  <p>Restou {n}</p>, // acusa
  <p>Chegam {n}</p>, // acusa
  <p>Sobraram {n}</p>, // acusa
  <p>{n} se perderam</p>, // acusa
  <p>{n} não chegou</p>, // acusa
  <p>{n} já foram</p>, // acusa
  <p>{plural(n, 'guia', 'guias')} enviada</p>, // acusa
  <p>{plural(n, 'guia', 'guias')} enviadas</p>, // acusa
  `${plural(n, 'guia', 'guias')} vence amanhã`, // acusa
  plural(n, 'itens', 'item'), // acusa
  plural(n, 'item', 'item'), // acusa
  plural(n, 'guia', 'contas'), // acusa
  plural(n, 'guia enviada', 'guias enviada'), // acusa
  <p>Os {concorda(n, 'item', 'itens')}</p>, // acusa
  <p>estão {concorda(n, 'pronta', 'prontas')}</p>, // acusa
  <p>{n} comando</p>, // acusa
  <p>{n} memorandos</p>, // acusa
  <p>{n} memorando</p>, // acusa
  <p>{n}+ itens</p>, // acusa
  <p>{n === 1 ? `${n} itens` : 'vários'}</p>, // acusa
  <p>{n > 1 ? `${n} item` : 'um'}</p>, // acusa
  <p>Expira em {n} dia</p>, // acusa
  <p>Expira em {n} dias</p>, // acusa
  <p>até o dia {n} guias</p>, // acusa
  <p>{n}<br />itens</p>, // acusa
  `${n} em implantação ainda não conta`, // acusa
  <p>{n} em implantação ainda não contam</p>, // acusa
  <p>{n} sem cliente já vencem</p>, // acusa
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
  <p>{n} só</p>, // passa
  <p>{n} hoje</p>, // passa
  <p>{n} agora, {n} depois</p>, // passa
  <p>{n} cada</p>, // passa
  <p>{n} <span>{quando}</span></p>, // passa
  <p>dia {n} vence a guia</p>, // passa
  <p>em {n} de novembro</p>, // passa
  <p>{plural(n, 'dia', 'dias')} parado</p>, // passa
  <p>{plural(n, 'cliente', 'clientes')} com guia enviada</p>, // passa
  <p>{n} {concorda(n, 'foi', 'foram')} para a fila</p>, // passa
  <p>{concorda(n, 'é', 'são')} {n}</p>, // passa
  plural(n, 'guia com prazo vencido', 'guias com prazo vencido'), // passa
  plural(n, 'mês', 'meses'), // passa
  <p>{n > 1 && `${n} itens`}</p>, // passa
  <p>{n}<br />Total</p>, // passa
  <p>{n} de novembro já conta</p>, // passa
  <p>3 itens</p>, // passa
  `x${n.toString(36)}abc`, // passa
  [<li key="a">{n}</li>, <li key="b">itens</li>], // passa
  /* plural: o motivo escrito na linha */ `${n} itens`, // passa
]

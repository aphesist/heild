// Casos da regra-chaves.mjs: cada linha marcada no fim diz se a regra deve acusar ou deixar passar. Não entra no app.
import { Fragment } from 'react'

type Cliente = { id: string; nome: string; pasta: string; tipo: 'mei' | 'ltda'; codigo: string; rotulo?: string; uid?: string }
type Setor = 'fiscal' | 'dp'
declare const clientes: Cliente[]
declare const textos: string[]
declare const setores: Setor[]
declare const porNome: Map<string, Cliente[]>
declare const aberta: Cliente
declare const editando: { id?: string }
declare function Lista<T>(p: { itens: T[]; chave: (x: T, i: number) => string }): null
const FIXOS = ['um', 'dois', 'três']
const REPETE = ['um', 'dois', 'um']
const PARES = [['R', 'Resultado'], ['C', 'Caixa']]

export const casos = [
  clientes.map((c) => <li key={c.nome} />), // acusa
  clientes.map((c) => <li key={c.pasta} />), // acusa
  clientes.map((c) => <li key={c.rotulo ?? c.id} />), // acusa
  clientes.map((c) => <li key={c.uid ?? c.nome} />), // acusa
  clientes.map((c) => <li key={c.uid || c.nome} />), // acusa
  clientes.map((c) => <li key={c.uid ? c.uid : c.nome} />), // acusa
  clientes.map((c) => <li key={`${c.nome}-${c.pasta}`} />), // acusa
  clientes.map((c) => <li key={`cliente-${c.nome}`} />), // acusa
  clientes.map((c) => <li key={c.nome + c.pasta} />), // acusa
  clientes.map((c) => <li key={'cliente-' + c.nome} />), // acusa
  clientes.map((c) => <li key={c.nome.toLowerCase()} />), // acusa
  clientes.map((c) => <li key={c.nome as string} />), // acusa
  clientes.map((c) => <Fragment key={c.nome}>x</Fragment>), // acusa
  clientes.map(({ nome }) => <li key={nome} />), // acusa
  textos.map((t) => <li key={t} />), // acusa
  textos.filter(Boolean).map((t) => <li key={t} />), // acusa
  REPETE.map((t) => <li key={t} />), // acusa
  <Lista key="a" itens={clientes} chave={(c) => c.nome} />, // acusa
  <Lista key="b" itens={clientes} chave={(c) => c.uid ?? c.pasta} />, // acusa
  <Lista key="c" itens={textos} chave={(t) => t} />, // acusa
  clientes.map((c) => <li key={c.id} />), // passa
  clientes.map((c) => <li key={c.codigo} />), // passa
  clientes.map((c) => <li key={c.tipo} />), // passa
  clientes.map((c) => <li key={c.uid ?? c.id} />), // passa
  clientes.map((c, i) => <li key={`${i}-${c.nome}`} />), // passa
  clientes.map((c) => <li key={`${c.id}-${c.nome}`} />), // passa
  clientes.map((c) => <li key={c.id + c.nome} />), // passa
  clientes.map((c, i) => <li key={c.uid ?? `${i}-${c.nome}`} />), // passa
  clientes.map((_, i) => <li key={i} />), // passa
  clientes.map((c) => c.id).map((id) => <li key={id} />), // passa
  setores.map((s) => <li key={s} />), // passa
  FIXOS.map((t) => <li key={t} />), // passa
  ['um', 'dois'].map((t) => <li key={t} />), // passa
  PARES.map(([sigla, nome]) => <li key={sigla}>{nome}</li>), // passa
  [...new Set(textos)].map((t) => <li key={t} />), // passa
  [...new Set(textos)].sort().map((t) => <li key={t} />), // passa
  Object.keys(aberta).map((k) => <li key={k} />), // passa
  Object.entries(aberta).map(([k, v]) => <li key={k}>{v}</li>), // passa
  [...porNome.keys()].map((nome) => <li key={nome} />), // passa
  clientes.map((c) => <li key={c.nome /* chave: um cliente por nome aqui */} />), // passa
  <section key={aberta.nome} />, // passa
  <section key={editando.id ?? 'novo'} />, // passa
  <Lista key="d" itens={clientes} chave={(c) => c.id} />, // passa
  <Lista key="e" itens={clientes} chave={(c, i) => `${i}-${c.nome}`} />, // passa
  <Lista key="f" itens={clientes} chave={(_, i) => String(i)} />, // passa
]

import { canonizar, podeLerLinha, type EscopoLeitura, type NomeTabela, type Registro } from '@heild/dominio'
import { atorCliente, clienteVeDocumento, clienteVeSetor, nomesDasEscritas, temArea, type Area, type AtorCliente } from '@heild/arquivos'
import type { Tx } from '../banco/pg.ts'
import type { BancoServidor } from './banco-servidor.ts'
import { ErroApi } from './erro.ts'
import type { Pedido } from './executor.ts'

/**
 * O recorte da E2 por cima das regras do domínio: o que a pessoa do cliente lê e grava, e quem pode
 * mexer na parte protegida de um documento do índice.
 */

type Linha = Registro & Record<string, unknown>

/** Custo, desempenho e captação do escritório: têm `cliente_id`, mas não são do cliente. */
const INTERNAS_DO_ESCRITORIO = new Set<string>(['fechamento_timesheet', 'sessao_trabalho', 'item_confirmacao', 'lead', 'pulso_portal'])
const AREA_DA_TABELA: Record<string, Area> = { cobranca: 'financeiro', contrato_honorarios: 'financeiro', servico_avulso: 'financeiro', despesa_adiantada: 'financeiro', nota_servico_escritorio: 'financeiro' }

/** `podeLerLinha` do domínio com o recorte do app do cliente (visibilidade, área do login e o que é interno). */
export function podeLer(e: EscopoLeitura, t: NomeTabela, l: Linha): boolean {
  if (!podeLerLinha(e, t, l)) return false
  const a = atorCliente(e.ctx)
  if (!a) return true
  if (INTERNAS_DO_ESCRITORIO.has(t)) return false
  if (t === 'documento') return clienteVeDocumento(a, l)
  if (!a.areas) return true
  if (t === 'conversa' && !temArea(a, 'chat')) return false
  const area = AREA_DA_TABELA[t] ?? (t.startsWith('bpo_') ? 'bpo' : null)
  if (area && !temArea(a, area)) return false
  return typeof l.setor_id === 'string' ? clienteVeSetor(a, l.setor_id) : true
}

/** Com login próprio, estas só mudam pelas ferramentas da E2 (pedido, pendência, conversa e documento). */
const SO_PELA_FERRAMENTA = new Set<string>(['documento', 'tarefa', 'conversa', 'mensagem', 'registro_entrega', 'pessoa', 'identidade'])

/**
 * Confere o que a operação vai gravar antes de gravar:
 *  - a pessoa do cliente só grava linha da empresa dela, qualquer que seja a porta;
 *  - o documento do índice (`backend_id` `arq:`) só muda de dono, visibilidade, hash, versão ou lugar
 *    pela ferramenta tipada, que confere o motivo e a regra da pasta.
 */
export async function conferirRecorte(tx: Tx, bs: BancoServidor, p: Pedido): Promise<void> {
  const daE2 = p.confiavel && escritasDaE2.has(p.rotulo)
  const a = atorCliente(p.sessao.ctx)
  for (const e of bs.escritas) {
    const antes = bs.antes(e.tabela, e.id) as Linha | undefined
    const linha = e.linha as Linha | null
    if (e.tabela === 'documento' && !daE2) conferirIndice(antes, linha)
    if (a) await conferirCliente(tx, bs, a, e.tabela, antes, linha, daE2)
  }
}

const escritasDaE2 = new Set(nomesDasEscritas())
const PROTEGIDOS = ['visivel_ao_cliente', 'hash_sha256', 'cliente_id', 'caminho', 'backend_id', 'tamanho_bytes', 'versao', 'versao_de', 'origem'] as const

function conferirIndice(antes: Linha | undefined, linha: Linha | null) {
  const doIndice = (l: Linha | null | undefined) => String(l?.backend_id ?? '').startsWith('arq:')
  if (!linha || (!doIndice(antes) && !doIndice(linha))) return
  const mudou = antes ? PROTEGIDOS.find((k) => canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null)) : 'backend_id'
  if (mudou) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: `documento.${mudou}`, mensagem: `documento.${mudou} não muda por esta porta: use documento.registrar, documento.mover ou documento.forcar_visibilidade.` })
}

async function conferirCliente(tx: Tx, bs: BancoServidor, a: AtorCliente, tabela: string, antes: Linha | undefined, linha: Linha | null, daE2: boolean) {
  const fora = () => new ErroApi('FORA_DO_APP_CLIENTE', { campo: `${tabela}.cliente_id`, mensagem: 'Isso não está disponível no app do cliente.' })
  for (const l of [antes, linha]) {
    const dono = tabela === 'cliente' ? l?.id : l?.cliente_id
    // Trocar de empresa grava a empresa nova no próprio login: a ferramenta já conferiu a conta.
    if (typeof dono === 'string' && dono !== a.cliente_id && !(daE2 && tabela === 'evento')) throw fora()
  }
  if (daE2 || tabela === 'evento') return
  if (a.login_id && SO_PELA_FERRAMENTA.has(tabela)) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: tabela, mensagem: 'No app do cliente, use pedido.abrir, pendencia.enviar, conversa.responder ou documento.registrar.' })
  if ((tabela === 'tarefa' || tabela === 'conversa' || tabela === 'documento') && linha && linha.cliente_id !== a.cliente_id) throw fora()
  if (tabela === 'documento' && !antes && linha && (linha.origem !== 'upload_cliente_app' || linha.visivel_ao_cliente === false)) throw fora()
  // Sem cliente na linha: o dono é o do pai.
  const pai = tabela === 'mensagem' ? (['conversa', linha?.conversa_id] as const) : tabela === 'registro_entrega' ? (['documento', linha?.documento_id] as const) : null
  if (!pai) return
  const novo = bs.escritas.find((x) => x.tabela === pai[0] && x.id === pai[1])?.linha as Linha | undefined
  const [p] = novo ? [novo] : await tx`select * from ${tx(pai[0])} where id = ${String(pai[1])}`
  if (!p || p.cliente_id !== a.cliente_id || (pai[0] === 'documento' && !clienteVeDocumento(a, p))) throw fora()
}

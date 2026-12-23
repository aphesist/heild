import { canonizar, nomeNaTrilha, podeLerDocumento, podeLerLinha, projetarParaCliente, regraDoDocumento, setorDoDocumento, type EscopoLeitura, type NomeTabela, type Registro } from '@heild/dominio'
import { atorCliente, clienteVeDocumento, clienteVeSetor, nomesDasEscritas, porAutomacao, temArea, type Area, type AtorCliente } from '@heild/arquivos'
import type { Tx } from '../banco/pg.ts'
import type { BancoServidor } from './banco-servidor.ts'
import { conferirBpo, conferirPortaDoBpo } from './bpo.ts'
import { CAMPOS_DO_LOGIN, TABELAS_DA_DEMONSTRACAO } from './campos-do-cliente.ts'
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
  // `usuario` e `todos` são a equipe; o aviso do cliente é o da pessoa dele.
  if (t === 'notificacao' && l.destinatario_tipo !== 'pessoa') return false
  if (t === 'tarefa' && !ehPedido(l) && !ehPendencia(l)) return false
  // O item interno da fila do BPO é anotação da equipe. Sem a marca, também não vai.
  if (t === 'bpo_item_fila' && l.visibilidade !== 'compartilhada') return false
  // Com login próprio, só as tabelas da lista fechada.
  if (a.login_id && !CAMPOS_DO_LOGIN[t]) return false
  if (!a.areas) return true
  if (t === 'conversa' && !temArea(a, 'chat')) return false
  const area = AREA_DA_TABELA[t] ?? (t.startsWith('bpo_') ? 'bpo' : null)
  if (area && !temArea(a, area)) return false
  return typeof l.setor_id === 'string' ? clienteVeSetor(a, l.setor_id) : true
}

/**
 * A tarefa no app do cliente (06, 4.1 e 4.3): só a que é pedido dele ou espera algo dele, e só com
 * os campos que essas duas telas usam. Descrição, checklist, responsável, risco, prioridade e
 * `extras` são texto e controle internos do escritório.
 */
const ehPedido = (l: Linha) => l.origem === 'pedido_cliente'
/** Itens com `orgao` são o protocolo de um órgão, não algo que o cliente deva enviar. */
const itensDoCliente = (l: Linha) => {
  const d = l.aguardando_detalhe as { itens?: string[]; orgao?: string } | null | undefined
  return d?.itens?.length && !d.orgao ? d.itens : null
}
const ehPendencia = (l: Linha) => l.status === 'aguardando_cliente' || !!itensDoCliente(l)

const DA_TAREFA = ['id', 'escritorio_id', 'criado_em', 'atualizado_em', 'arquivado_em', 'versao_linha', 'cliente_id', 'setor_id', 'atividade_id', 'titulo', 'competencia', 'origem', 'status', 'status_desde', 'prazo_legal', 'prazo_interno', 'conversa_id'] as const
/** Campos que o modelo da tela exige: vão com valor neutro. */
const NEUTROS_DA_TAREFA = { checklist: [], prioridade: 'normal', risco: false, quem_conclui: 'pessoa', extras: {} }

function tarefaParaCliente(l: Linha): Linha {
  const itens = itensDoCliente(l)
  const r: Record<string, unknown> = { ...NEUTROS_DA_TAREFA, aguardando_detalhe: itens ? { itens } : null }
  for (const k of DA_TAREFA) if (k in l) r[k] = l[k]
  if (ehPedido(l)) {
    r.cancelada_motivo = l.cancelada_motivo ?? null
    const p = (l.extras as { pedido?: Record<string, unknown> } | null)?.pedido
    if (p) r.extras = { pedido: { tipo: p.tipo, campos: p.campos, por: p.por } }
  }
  return r as Linha
}

/** O caminho, dentro da linha, do que o escritório escreveu para si: a observação da ficha e o resumo da conversa. */
const ANOTACOES: Partial<Record<NomeTabela, string[][]>> = { cliente: [['extras', 'ficha', 'observacao']], conversa: [['resumo'], ['extras', 'tela', 'resumo']] }
type Solto = Record<string, unknown>

/** Cópia da linha com `valor` no caminho (`undefined` tira o campo). Sem o objeto de cima, nada muda. */
function comCampo(l: Solto, [k, ...resto]: string[], valor: unknown): Solto {
  if (!resto.length) {
    const { [k!]: _fora, ...r } = l
    void _fora
    return valor === undefined ? r : { ...r, [k!]: valor }
  }
  const dentro = l[k!]
  return dentro && typeof dentro === 'object' ? { ...l, [k!]: comCampo(dentro as Solto, resto, valor) } : l
}
const campo = (l: Solto, caminho: string[]) => caminho.reduce<unknown>((v, k) => (v as Solto | null | undefined)?.[k], l)

/** Com login próprio: os campos da lista, e do `extras` só o que as telas usam da tarefa e do documento. */
function projetarParaOLogin(t: NomeTabela, l: Linha): Linha {
  const base = t === 'tarefa' ? tarefaParaCliente(l) : ({ ...Object.fromEntries((CAMPOS_DO_LOGIN[t] ?? []).filter((c) => c in l).map((c) => [c, l[c]])), extras: null } as unknown as Linha)
  if (t === 'documento') return { ...base, extras: { area: (l.extras as Solto | null)?.area ?? null } }
  // Quem aprovou, quando e por onde; o id do login fica na trilha do escritório.
  if (t === 'bpo_lote' && Array.isArray(l.aprovacoes)) return { ...base, aprovacoes: (l.aprovacoes as Solto[]).map(({ nome, quando, canal }) => ({ nome, quando, canal })) } as Linha
  return base
}

/** A linha como a conta pode ver. Vale igual no `sincronizar`, na leitura e na resposta das escritas. */
export function projetar(e: EscopoLeitura, t: NomeTabela, l: Linha): Linha {
  const a = atorCliente(e.ctx)
  if (!a) return l
  if (a.login_id) return projetarParaOLogin(t, l)
  if (t === 'tarefa') return tarefaParaCliente(l)
  return (ANOTACOES[t] ?? []).reduce<Solto>((r, c) => comCampo(r, c, undefined), projetarParaCliente(t, l)) as Linha
}

/** As linhas da resposta de uma escrita, como a conta as leria: para o cliente, sem o que ele não recebe no `sincronizar`. */
export function comoAContaVe(p: Pedido, linhas: Record<string, Record<string, unknown>[]>): Record<string, Record<string, unknown>[]> {
  const e: EscopoLeitura = { ctx: p.sessao.ctx }
  if (e.ctx.ator.tipo !== 'pessoa_cliente') return linhas.documento ? { ...linhas, documento: linhas.documento.filter((l) => podeLerDocumento(e.ctx, l)) } : linhas
  const r: Record<string, Record<string, unknown>[]> = {}
  for (const [t, ls] of Object.entries(linhas)) {
    const vistas = (ls as Linha[]).filter((l) => podeLer(e, t as NomeTabela, l)).map((l) => projetar(e, t as NomeTabela, l))
    if (vistas.length) r[t] = vistas
  }
  return r
}

const daE2 = (p: Pedido) => p.confiavel && escritasDaE2.has(p.rotulo)

/**
 * A porta, antes de rodar qualquer coisa: a do BPO (`bpo.ts`), para todo mundo, e a da pessoa do cliente. Com login próprio, ela grava só pelas
 * ferramentas da E2 (documento, pedido, pendência, conversa, serviço e BPO), que tiram da sessão quem
 * age e conferem a área. O resto da API não é dela, seja qual for a operação ou a tabela.
 */
export function conferirPorta(p: Pedido): void {
  conferirPortaDoBpo(p)
  const a = atorCliente(p.sessao.ctx)
  if (!a || daE2(p)) return
  if (a.login_id) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: 'comando', mensagem: 'No app do cliente, use as ferramentas dele: pedido.abrir, pendencia.enviar, conversa.responder, documento.registrar, pagamento_lote.aprovar.' })
  if (/^cartoes\.|^aprovacao\./.test(p.rotulo)) throw new ErroApi('FORA_DO_APP_CLIENTE', { campo: 'comando', mensagem: 'Isso não está disponível no app do cliente.' })
}

/**
 * Confere o que a operação vai gravar antes de gravar:
 *  - a pessoa do cliente só grava linha da empresa dela, qualquer que seja a porta;
 *  - o cartão que guarda uma ação (`argumentos_hash` ou `execucao_id`) só nasce no executor e no motor, e
 *    só se decide por `aprovacao.decidir`: por outra porta, alguém escreveria o próprio pedido e aprovaria;
 *  - o lote, a conta e a alçada do BPO seguem a trava de `bpo.ts`;
 *  - documento de folha não muda pela mão de quem não o lê;
 *  - o documento do índice (`backend_id` `arq:`) só muda de dono, visibilidade, hash, versão, lugar ou
 *    arquivamento pela ferramenta tipada, que confere o motivo e a regra da pasta;
 *  - em qualquer documento, o que decide quem o vê (mensagem de origem, login que enviou, área) não muda
 *    por aqui, e só uma pessoa na tela mostra ao cliente ou troca o cliente.
 */
export async function conferirRecorte(tx: Tx, bs: BancoServidor, p: Pedido): Promise<void> {
  const ferramentaDaE2 = daE2(p)
  const a = atorCliente(p.sessao.ctx)
  conferirBpo(bs, p)
  for (const e of bs.escritas) {
    const antes = bs.antes(e.tabela, e.id) as Linha | undefined
    const linha = e.linha as Linha | null
    if (e.tabela === 'cartao_aprovacao') conferirCartao(antes, linha)
    if (e.tabela === 'evento' && linha && !ferramentaDaE2) fecharEvento(bs, linha)
    if (e.tabela === 'documento' && antes && !podeLerDocumento(p.sessao.ctx, antes)) throw new ErroApi('NAO_ENCONTRADO', { campo: 'documento', mensagem: `Não encontrei ${e.id}.` })
    if (e.tabela === 'documento' && !ferramentaDaE2) conferirIndice(antes, linha, porAutomacao(p.sessao.ctx))
    if (a) await conferirCliente(tx, bs, a, e.tabela, antes, linha, ferramentaDaE2)
  }
}

/**
 * O evento da porta genérica leva o nome do arquivo na frase. O de folha e holerite fica com o setor
 * dono; o de documento ainda sem tipo não diz o nome, porque a trilha não se reescreve depois.
 */
function fecharEvento(bs: BancoServidor, evento: Linha) {
  const id = String(evento.resultado_ref ?? '')
  const depois = bs.escritas.filter((x) => x.tabela === 'documento' && x.id === id).at(-1)?.linha as Linha | null | undefined
  const antes = bs.antes('documento', id) as Linha | undefined
  for (const d of [antes, depois]) {
    if (!d) continue
    const setor = setorDoDocumento(d)
    if (setor) evento.setor_id = setor
    const nome = nomeNaTrilha(d)
    if (nome !== d.nome_arquivo && typeof evento.texto === 'string') evento.texto = evento.texto.replaceAll(String(d.nome_arquivo), nome)
  }
}

const escritasDaE2 = new Set(nomesDasEscritas())
const PROTEGIDOS = ['visivel_ao_cliente', 'hash_sha256', 'cliente_id', 'caminho', 'backend_id', 'tamanho_bytes', 'versao', 'versao_de', 'origem', 'arquivado_em'] as const
/** Em `extras`: quem enviou (vê sempre), a área (que logins veem) e o palpite de documento de pessoal (quem lê). */
const DO_ACESSO = ['enviado_por_login', 'area', 'tipo_sugerido'] as const

const DA_ACAO = ['argumentos', 'argumentos_hash', 'execucao_id', 'tipo', 'ferramenta', 'status', 'pode_aprovar', 'pedido_por_tipo', 'pedido_por_id', 'usuario_dono_id', 'expira_em'] as const
function conferirCartao(antes: Linha | undefined, linha: Linha | null) {
  const guardaAcao = (l: Linha | null | undefined) => Boolean(l?.argumentos_hash || l?.execucao_id)
  if (!guardaAcao(antes) && !guardaAcao(linha)) return
  const mudou = antes && linha ? DA_ACAO.find((k) => canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null)) : 'argumentos_hash'
  if (mudou) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: `cartao_aprovacao.${mudou}`, mensagem: 'Cartão que guarda uma ação só nasce do pedido do integrante e só se decide por aprovacao.decidir.' })
}

function conferirIndice(antes: Linha | undefined, linha: Linha | null, automatico: boolean) {
  if (!linha) return
  const recusar = (campo: string) => new ErroApi('USE_FERRAMENTA_TIPADA', { campo: `documento.${campo}`, mensagem: `documento.${campo} não muda por esta porta: use documento.registrar, documento.mover, documento.classificar, documento.arquivar ou documento.forcar_visibilidade.` })
  // A marca libera o documento para a conversa de qualquer cliente: só a ferramenta que a confere grava.
  const doEscritorio = (l: Linha | null | undefined) => (l?.metadados as { do_escritorio?: unknown } | null | undefined)?.do_escritorio
  if (doEscritorio(linha) !== undefined && canonizar(doEscritorio(antes) ?? null) !== canonizar(doEscritorio(linha))) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: 'documento.metadados', mensagem: 'Quem diz que o documento é do escritório é uma pessoa, por documento.marcar_do_escritorio.' })
  const doIndice = (l: Linha | null | undefined) => String(l?.backend_id ?? '').startsWith('arq:')
  const extras = (l: Linha | null | undefined) => (l?.extras ?? {}) as Solto
  const noIndice = doIndice(antes) || doIndice(linha)
  // A tela regrava `extras` com o que ela conhece: a chave que ela não mandou volta a ser a de antes.
  for (const k of DO_ACESSO) if (antes && extras(linha)[k] === undefined && extras(antes)[k] !== undefined) linha.extras = { ...extras(linha), [k]: extras(antes)[k] }
  const mexida = DO_ACESSO.find((k) => canonizar(extras(antes)[k] ?? null) !== canonizar(extras(linha)[k] ?? null))
  if (mexida && (noIndice || automatico || mexida === 'enviado_por_login')) throw recusar(`extras.${mexida}`)
  if (antes && canonizar(antes.mensagem_id ?? null) !== canonizar(linha.mensagem_id ?? null)) throw recusar('mensagem_id')
  if (antes && (noIndice || automatico) && regraDoDocumento(antes) && !regraDoDocumento(linha)) throw recusar('tipo')
  if (automatico && linha.visivel_ao_cliente && !antes?.visivel_ao_cliente) throw recusar('visivel_ao_cliente')
  if (automatico && antes && (antes.cliente_id ?? null) !== (linha.cliente_id ?? null)) throw recusar('cliente_id')
  if (!noIndice) return
  const mudou = antes ? PROTEGIDOS.find((k) => canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null)) : 'backend_id'
  if (mudou) throw recusar(mudou)
}

/** O navegador regrava a linha que recebeu, já cortada: o que o cliente não vê fica como estava. */
function devolverOculto(t: NomeTabela, antes: Linha, linha: Linha) {
  const l = linha as Solto
  if (t === 'tarefa') {
    const visto = tarefaParaCliente(antes) as Solto
    for (const k of Object.keys(antes)) {
      const cortado = canonizar(visto[k] ?? null) !== canonizar(antes[k] ?? null)
      if (cortado && canonizar(l[k] ?? null) === canonizar(visto[k] ?? null)) l[k] = antes[k]
    }
  }
  for (const c of ANOTACOES[t] ?? []) if (campo(l, c) === undefined && campo(antes, c) !== undefined) Object.assign(l, comCampo(l, c, campo(antes, c)))
}

async function conferirCliente(tx: Tx, bs: BancoServidor, a: AtorCliente, tabela: string, antes: Linha | undefined, linha: Linha | null, ferramentaDaE2: boolean) {
  const fora = () => new ErroApi('FORA_DO_APP_CLIENTE', { campo: `${tabela}.cliente_id`, mensagem: 'Isso não está disponível no app do cliente.' })
  for (const l of [antes, linha]) {
    const dono = tabela === 'cliente' ? l?.id : l?.cliente_id
    // Trocar de empresa grava a empresa nova no próprio login: a ferramenta já conferiu a conta.
    if (typeof dono === 'string' && dono !== a.cliente_id && !(ferramentaDaE2 && tabela === 'evento')) throw fora()
  }
  if (ferramentaDaE2 || tabela === 'evento') return
  // O cartão do lote muda junto com o lote, dentro da operação do BPO.
  if (!TABELAS_DA_DEMONSTRACAO.has(tabela) && !(tabela === 'cartao_aprovacao' && bs.escritas.some((x) => x.tabela === 'bpo_lote'))) throw fora()
  if ((tabela === 'tarefa' || tabela === 'conversa' || tabela === 'documento') && linha && linha.cliente_id !== a.cliente_id) throw fora()
  if (antes && linha) devolverOculto(tabela as NomeTabela, antes, linha)
  if (tabela === 'documento' && !antes && linha && (linha.origem !== 'upload_cliente_app' || linha.visivel_ao_cliente === false)) throw fora()
  // Sem cliente na linha: o dono é o do pai.
  const pai = tabela === 'mensagem' ? (['conversa', linha?.conversa_id] as const) : tabela === 'registro_entrega' ? (['documento', linha?.documento_id] as const) : null
  if (!pai) return
  const novo = bs.escritas.find((x) => x.tabela === pai[0] && x.id === pai[1])?.linha as Linha | undefined
  const [p] = novo ? [novo] : await tx`select * from ${tx(pai[0])} where id = ${String(pai[1])}`
  if (!p || p.cliente_id !== a.cliente_id || (pai[0] === 'documento' && !clienteVeDocumento(a, p))) throw fora()
}

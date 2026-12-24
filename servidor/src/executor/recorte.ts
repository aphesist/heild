import { canonizar, nomeNaTrilha, podeLerDocumento, podeLerLinha, projetarLinha, setorDoDocumento, type EscopoLeitura, type NomeTabela, type Registro } from '@heild/dominio'
import { atorCliente, clienteVeDocumento, clienteVePedido, clienteVeSetor, mudouOAcesso, nomesDasEscritas, porAutomacao, recusaDaTroca, semASuspeita, suspeitaDePessoal, tarefaAVista, temArea, type Area } from '@heild/arquivos'
import { paraJson, type Tx } from '../banco/pg.ts'
import type { BancoServidor } from './banco-servidor.ts'
import { conferirBpo, conferirPortaDoBpo } from './bpo.ts'
import { ErroApi } from './erro.ts'
import type { Pedido } from './executor.ts'

/**
 * O recorte da E2 por cima das regras do domínio: o que cada login do cliente lê, e quem pode
 * mexer na parte protegida de um documento do índice.
 */

type Linha = Registro & Record<string, unknown>

const AREA_DA_TABELA: Record<string, Area> = { cobranca: 'financeiro', contrato_honorarios: 'financeiro', servico_avulso: 'financeiro', despesa_adiantada: 'financeiro', nota_servico_escritorio: 'financeiro' }

/** O escopo da pessoa do cliente leva também as tarefas a que os documentos e os avulsos dela estão ligados: eles herdam o recorte da tarefa. */
export type Escopo = EscopoLeitura & { tarefas?: ReadonlyMap<string, Linha> }

/** Nulo para a equipe, que não tem esse recorte. Sem as tarefas no escopo, o documento ligado a uma fica fechado (`clienteVeDocumento`). */
export async function tarefasDoCliente(tx: Tx, ctx: EscopoLeitura['ctx']): Promise<{ tarefas?: Map<string, Linha> }> {
  const a = atorCliente(ctx)
  if (!a?.cliente_id) return {}
  const ls = await tx`select id, cliente_id, setor_id, origem, extras from tarefa where id in (select tarefa_id from documento where cliente_id = ${a.cliente_id} and tarefa_id is not null union select tarefa_id from servico_avulso where cliente_id = ${a.cliente_id} and tarefa_id is not null)`
  return { tarefas: new Map(ls.map((t) => [String(t.id), paraJson(t) as Linha])) }
}

/** `projetarLinha` do domínio, sem o id da tarefa que a pessoa do cliente não vê. */
export function projetar(e: Escopo, t: NomeTabela, l: Linha): Linha {
  const r = projetarLinha(e, t, l) as Linha
  const a = atorCliente(e.ctx)
  return a && r.tarefa_id && !tarefaAVista(a, e.tarefas?.get(String(r.tarefa_id))) ? { ...r, tarefa_id: null } : r
}

/**
 * `podeLerLinha` do domínio e, para a pessoa do cliente, o que depende de quem é o login: o documento
 * que ela vê e as áreas dela. Que tabelas e campos o app recebe está em `CAMPOS_DO_CLIENTE` (domínio).
 */
export function podeLer(e: Escopo, t: NomeTabela, l: Linha): boolean {
  if (!podeLerLinha(e, t, l)) return false
  const a = atorCliente(e.ctx)
  if (!a) return true
  if (t === 'documento') return clienteVeDocumento(a, l, e.tarefas?.get(String(l.tarefa_id)))
  if (!a.areas) return true
  if (t === 'tarefa' && l.origem === 'pedido_cliente') return clienteVePedido(a, l)
  if (t === 'conversa' && !temArea(a, 'chat')) return false
  const area = AREA_DA_TABELA[t] ?? (t.startsWith('bpo_') ? 'bpo' : null)
  if (area && !temArea(a, area)) return false
  return typeof l.setor_id === 'string' ? clienteVeSetor(a, l.setor_id) : true
}

type Solto = Record<string, unknown>

export const daE2 = (p: Pedido) => p.confiavel && escritasDaE2.has(p.rotulo)

/**
 * A porta, antes de rodar qualquer coisa: a do BPO (`bpo.ts`), para todo mundo, e a da pessoa do cliente. Com login próprio, ela grava só pelas
 * ferramentas da E2 (documento, pedido, pendência, conversa, serviço e BPO), que tiram da sessão quem
 * age e conferem a área. O resto da API não é dela, seja qual for a operação ou a tabela.
 */
export function conferirPorta(p: Pedido): void {
  conferirPortaDoBpo(p)
  const a = atorCliente(p.sessao.ctx)
  if (!a || daE2(p)) return
  if (a.login_id) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: 'comando', mensagem: 'No app do cliente, use as ferramentas dele: pedido.abrir, pendencia.enviar, conversa.escrever_no_app, documento.registrar, pagamento_lote.aprovar.' })
  if (/^cartoes\.|^aprovacao\./.test(p.rotulo)) throw new ErroApi('FORA_DO_APP_CLIENTE', { campo: 'comando', mensagem: 'Isso não está disponível no app do cliente.' })
}

/**
 * Confere o que a operação vai gravar antes de gravar (o cartão é com `cartao.ts`; a pessoa do cliente,
 * com `cliente.ts`):
 *  - o lote, a conta e a alçada do BPO seguem a trava de `bpo.ts`;
 *  - documento de folha não muda pela mão de quem não o lê;
 *  - o documento do índice (`backend_id` `arq:`) só muda de dono, visibilidade, hash, versão, lugar ou
 *    arquivamento pela ferramenta tipada, que confere o motivo e a regra da pasta;
 *  - em qualquer documento, a mensagem de origem e o login que enviou não mudam por aqui, e trocar o tipo
 *    pede os setores do que sai e do que entra;
 *  - integrante e automação não mudam quem vê um documento, por porta nenhuma (`mudouOAcesso`): a ferramenta
 *    tipada guarda a sugestão, e o que passar dela é recusado aqui. Há duas exceções: o envio ao cliente que
 *    uma pessoa aprovou num cartão, e esconder o documento junto da sugestão de que ele é de outro cliente.
 */
export function conferirRecorte(bs: BancoServidor, p: Pedido): void {
  const ferramentaDaE2 = daE2(p)
  const automatico = porAutomacao(p.sessao.ctx)
  const aprovado = ferramentaDaE2 && p.rotulo === 'documento.enviar_cliente' && Boolean(p.aprovacaoId)
  conferirBpo(bs, p)
  const noFim = (tabela: NomeTabela, id: string) => (bs.escritas.filter((x) => x.tabela === tabela && x.id === id).at(-1)?.linha ?? bs.antes(tabela, id)) as Linha | undefined
  const fim = (id: string) => ({ doc: noFim('documento', id), arq: noFim('documento_arquivo' as NomeTabela, id) })
  for (const e of bs.escritas) {
    const antes = bs.antes(e.tabela, e.id) as Linha | undefined
    const linha = e.linha as Linha | null
    if (e.tabela === 'evento' && linha && !ferramentaDaE2) fecharEvento(bs, linha)
    const mudou = automatico && !aprovado ? mudouOAcesso(e.tabela, antes, ferramentaDaE2 && /^documento/.test(e.tabela) ? semASuspeita(e.tabela, antes, linha, fim(e.id)) as Linha | null : linha) : null
    if (mudou && !(e.tabela === 'documento' && antes && !podeLerDocumento(p.sessao.ctx, antes))) throw new ErroApi(ferramentaDaE2 ? 'REGRA_DE_NEGOCIO' : 'USE_FERRAMENTA_TIPADA', { campo: `${e.tabela}.${mudou}`, mensagem: `${e.tabela}.${mudou} decide quem vê o documento, e só uma pessoa muda, na tela. Para sugerir, use documento.classificar, documento.mover ou documento.confirmar_origem.` })
    if (e.tabela !== 'documento') continue
    if (antes && !podeLerDocumento(p.sessao.ctx, antes)) throw new ErroApi('NAO_ENCONTRADO', { campo: 'documento', mensagem: `Não encontrei ${e.id}.` })
    if (!ferramentaDaE2) conferirIndice(antes, linha, p)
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
const PROTEGIDOS = ['tipo', 'visivel_ao_cliente', 'hash_sha256', 'cliente_id', 'caminho', 'backend_id', 'tamanho_bytes', 'versao', 'versao_de', 'origem', 'arquivado_em'] as const
/** Em `extras`: quem enviou (vê sempre), a área (que logins veem), o palpite de documento de pessoal (quem lê), quem disse que não é, o de outro cliente, se o leitor já leu, quem confirmou o tipo, a versão nova que espera, o lugar na corrente de versões e o que uma pessoa mostrou ou escondeu para um cliente anterior. */
const DO_ACESSO = ['enviado_por_login', 'area', 'tipo_sugerido', 'nao_e_pessoal', 'cliente_sugerido', 'leitura', 'tipo_confirmado', 'versao_nova', 'versao_em', 'sucessora', 'forcada_em', 'sugestoes_recusadas'] as const

function conferirIndice(antes: Linha | undefined, linha: Linha | null, p: Pedido) {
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
  if (mexida && (noIndice || mexida === 'enviado_por_login')) throw recusar(`extras.${mexida}`)
  if (antes && canonizar(antes.mensagem_id ?? null) !== canonizar(linha.mensagem_id ?? null)) throw recusar('mensagem_id')
  // O que o cliente enviou ele vê sempre: a origem não muda depois.
  if (antes && canonizar(antes.origem ?? null) !== canonizar(linha.origem ?? null)) throw recusar('origem')
  // Trocar o tipo do que pode ser de pessoal, ou tirar a suspeita, é do DP.
  const suspeita = antes && (antes.tipo !== linha.tipo || !suspeitaDePessoal(linha)) ? suspeitaDePessoal(antes) : null
  const negada = antes && !noIndice ? recusaDaTroca(p.sessao.ctx, antes.tipo, linha.tipo, (antes.cliente_id as string | null) ?? null, suspeita) : null
  if (negada) throw new ErroApi('NEGADO', { campo: 'documento.tipo', mensagem: negada })
  if (!noIndice) return
  const mudou = antes ? PROTEGIDOS.find((k) => canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null)) : 'backend_id'
  if (mudou) throw recusar(mudou)
}

import { canonizar, idDoAtor } from '@heild/dominio'
import type { BancoServidor } from './banco-servidor.ts'
import { config } from '../config.ts'
import { ErroApi } from './erro.ts'
import type { Pedido } from './executor.ts'

/**
 * A trava do dinheiro do BPO (10, 3.6 e 3.7), por cima dos repositórios da tela: o lote só anda pelas
 * operações do lote, a conta que o cliente está decidindo (ou já decidiu) não muda, e a alçada só vale
 * pelo aceite do sócio. Vale para todo mundo, o Administrador e o Gestor do BPO também.
 */

type Linha = Record<string, any>
const DO_LOTE = new Set(['bpo.lotes.montarEEnviar', 'bpo.lotes.aprovar', 'bpo.lotes.recusar', 'bpo.lotes.liberar', 'bpo.lotes.expirar', 'bpo.lotes.refazer', 'arquivos.pagamentoLoteAprovar', 'arquivos.pagamentoLoteRecusar', 'arquivos.pagamentoLiberar'])
const DO_ACEITE = new Set(['bpo.alcadas.aceitar', 'arquivos.alcadaAceitar'])
const DECISAO = ['cliente_id', 'conta_ids', 'total', 'saldo', 'expira_em', 'situacao', 'aprovacoes', 'removidos', 'modo_pagamento', 'cartao_id'] as const
const PAGAMENTO = ['valor', 'contraparte', 'vencimento', 'fornecedor_id', 'cliente_id', 'tipo'] as const
const ALCADA = ['cliente_id', 'faixa1', 'faixa2', 'pessoas', 'extras'] as const
const COM_O_CLIENTE = new Set(['aguardando_cliente', 'aprovada', 'liberada', 'paga'])

/**
 * A aprovação de pagamento só existe na demonstração até a entrega própria do BPO no servidor, com os
 * requisitos de docs/backend/entregas/BE-E2.md, "O que a entrega do BPO tem de fechar". Fora dela vale a
 * lista do que PODE: as operações abaixo, e nelas só os campos abaixo. O resto não passa, o que ainda não
 * existe também. A recusa vem antes de rodar, pelo comando (nem cartão sai), e de novo antes de gravar,
 * pelo que mudou na linha: nenhuma porta fica de fora, nem a do cartão aprovado, nem a escrita de tabela.
 */
const DO_BPO = /^(?:bpo|documentosBpo|filaOperacao|conciliacaoOperacao|fechamentoOperacao)\.|^arquivos\.(?:pagamento|alcada)/
const PODE = /^(?:bpo\.contas\.(?:capturar|conferir|cancelar|atualizar)|bpo\.perfis\.atualizar|bpo\.(?:fila|rotinas)\.\w+|filaOperacao\.\w+|documentosBpo\.(?:receber|registrarLeitura|anexar|descartar))$/
const DE_CONTROLE = ['id', 'escritorio_id', 'criado_em', 'atualizado_em', 'versao_linha', 'ordem']
const CONTA_NOVA = [...PAGAMENTO, 'categoria', 'origem', 'etapa', 'digitado_por_id', 'digitado_por_nome', 'conferencias', 'alerta', 'lancar_no_erp']
const PERFIL = ['responsavel_nome', 'analista_nome', 'onboarding', 'sla', 'volume', 'honorario', 'horas_mes']
/** Pedido e rotina não levam dinheiro a lugar nenhum: `valor` é o que a pessoa escreveu no pedido, e só ao abrir. */
const ITEM_FILA = ['responsavel_nome', 'situacao', 'bola', 'faltando', 'sla_inicio', 'extras', 'prazo', 'detalhe', 'departamento']
const ITEM_NOVO = [...ITEM_FILA, 'cliente_id', 'subinquilino_id', 'cliente_final', 'tipo', 'texto', 'codigo', 'canal', 'prazo_legal', 'sla_meta_h', 'valor', 'visibilidade']
const ROTINA = ['nome', 'quando', 'cadencia', 'ativa', 'feita_em', 'feita_por', 'extras']
const ROTINA_NOVA = [...ROTINA, 'cliente_id', 'codigo']
/** Antes de qualquer conferência; depois dela, o que será pago não muda mais. */
const SEM_CONFERENCIA = new Set(['capturada', 'aberta', 'atrasada'])

const bpoDesligado = (campo: string) => new ErroApi('DEMONSTRACAO_DESLIGADA', { campo, mensagem: 'O BPO financeiro no servidor ainda não está disponível.' })
const doBpo = (tabela: string) => tabela.startsWith('bpo_')

export function conferirPortaDoBpo(p: Pedido): void {
  if (config.demonstracao) return
  const c = p.comando
  if (c.tipo === 'operacao' && DO_BPO.test(c.operacao) && !PODE.test(c.operacao)) throw bpoDesligado('comando')
  // Escrita de tabela não diz qual operação é: no BPO, só pelas operações.
  const direta = c.tipo === 'linhas' ? [...c.gravar, ...c.remover].find((x) => doBpo(x.tabela)) : undefined
  if (direta) throw bpoDesligado(direta.tabela)
}

/** O primeiro campo que mudou e não está na lista. */
const foraDaLista = (pode: readonly string[], antes: Linha, linha: Linha) => [...new Set([...Object.keys(antes), ...Object.keys(linha)])].find((k) => !DE_CONTROLE.includes(k) && !pode.includes(k) && canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null))

function recusarBpoDesligado(bs: BancoServidor, p: Pedido) {
  const op = p.comando.tipo === 'operacao' ? p.comando.operacao : ''
  for (const e of bs.escritas) {
    const antes = bs.antes(e.tabela, e.id) as Linha | undefined
    const linha = e.linha as Linha | null
    if (e.tabela === 'cliente') conferirAlcadaDaFicha(antes, linha)
    if (!doBpo(e.tabela)) continue
    const lista = { bpo_item_fila: [ITEM_NOVO, ITEM_FILA], bpo_rotina: [ROTINA_NOVA, ROTINA] }[e.tabela as string]
    const campo = !linha ? 'id' : lista ? foraDaLista(lista[antes ? 1 : 0]!, antes ?? {}, linha) : e.tabela === 'bpo_conta' ? foraDaConta(op, antes, linha, idDoAtor(p.sessao.ctx.ator)) : e.tabela === 'bpo_perfil' ? (antes ? foraDaLista(PERFIL, antes, linha) : 'id') : e.tabela === 'bpo_documento' ? mudou(['conta_id', 'lancado_por'], antes ?? {}, linha) : 'id'
    if (campo) throw bpoDesligado(`${e.tabela}.${campo}`)
  }
}

function foraDaConta(op: string, antes: Linha | undefined, linha: Linha, eu: string | null): string | undefined {
  if (!antes) {
    // Quem digita é quem está na sessão: é por aí que se sabe quem não pode conferir.
    if (op !== 'bpo.contas.capturar' || !SEM_CONFERENCIA.has(linha.etapa) || linha.conferencias?.length || (linha.digitado_por_id ?? null) !== eu) return 'etapa'
    return foraDaLista(CONTA_NOVA, {}, linha)
  }
  if (COM_O_CLIENTE.has(antes.etapa) || antes.lote_id) return 'etapa'
  if (op === 'bpo.contas.conferir') return foraDaLista(['conferencias', 'etapa'], antes, linha)
  if (op === 'bpo.contas.cancelar') return antes.etapa === 'recebida' ? 'etapa' : foraDaLista(['etapa', 'motivo'], antes, linha)
  if (op !== 'bpo.contas.atualizar') return 'id'
  const livre = SEM_CONFERENCIA.has(antes.etapa) && !antes.conferencias?.length
  return foraDaLista(['alerta', 'categoria', ...(livre ? PAGAMENTO.filter((k) => k !== 'tipo' && k !== 'cliente_id') : [])], antes, linha)
}

/** Quanto cada contato aprova mora na ficha do cliente, e é por ela que o pagamento sai: não muda. Tirar o contato pode. */
function conferirAlcadaDaFicha(antes: Linha | undefined, linha: Linha | null) {
  const contatos = (l: Linha | null | undefined) => {
    const c = l?.extras?.ficha?.contatos
    return (Array.isArray(c) ? c : []).map((x: Linha) => ({ nome: String(x?.nome), alcada: canonizar([x?.alcadaPagamento ?? null, x?.reforcada ?? null]) }))
  }
  // Contato a contato, cada um gastando um de antes com o mesmo nome e a mesma alçada: nem o homônimo leva a
  // alçada do outro. Quem não estava na ficha entra sem nenhuma.
  const tinha = contatos(antes)
  const nomes = new Set(tinha.map((x) => x.nome))
  const nenhuma = canonizar([null, null])
  for (const c of contatos(linha)) {
    const i = tinha.findIndex((x) => x.nome === c.nome && x.alcada === c.alcada)
    if (i >= 0) tinha.splice(i, 1)
    else if (c.alcada !== nenhuma || nomes.has(c.nome)) throw bpoDesligado('cliente.extras.ficha.contatos')
  }
}

const mudou = <K extends string>(campos: readonly K[], antes: Linha, linha: Linha): K | undefined => campos.find((k) => canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null))

export function conferirBpo(bs: BancoServidor, p: Pedido): void {
  if (!config.demonstracao) return recusarBpoDesligado(bs, p)
  const op = p.comando.tipo === 'operacao' ? p.comando.operacao : ''
  const doLote = DO_LOTE.has(op)
  if (doLote) soltarAlheias(bs)
  for (const e of bs.escritas) {
    const antes = bs.antes(e.tabela, e.id) as Linha | undefined
    const linha = e.linha as Linha | null
    if (e.tabela === 'bpo_lote' && !doLote) conferirLote(antes, linha)
    if (e.tabela === 'bpo_conta') conferirConta(antes, linha, op, doLote)
    if (e.tabela === 'bpo_alcada' && !DO_ACEITE.has(op)) conferirAlcada(antes, linha)
  }
}

/**
 * Recusar e expirar alcançam todas as contas que o lote já teve. A que o cliente tirou pode estar em
 * outro lote, e a cancelada continua cancelada: a decisão deste não mexe nelas.
 */
function soltarAlheias(bs: BancoServidor) {
  const lotes = new Set(bs.escritas.filter((e) => e.tabela === 'bpo_lote').map((e) => e.id))
  bs.escritas = bs.escritas.filter((e) => {
    if (e.tabela !== 'bpo_conta') return true
    const antes = bs.antes(e.tabela, e.id) as Linha | undefined
    // `montarEEnviar` põe no lote novo a conta que não está em nenhum.
    const entra = e.linha && lotes.has((e.linha as Linha).lote_id) && !antes?.lote_id
    return antes?.etapa !== 'cancelada' && (entra || lotes.has(antes?.lote_id))
  })
}

function conferirLote(antes: Linha | undefined, linha: Linha | null) {
  const recusa = (campo: string) => new ErroApi('USE_FERRAMENTA_TIPADA', { campo: `bpo_lote.${campo}`, mensagem: 'O lote só anda pelas operações dele: o escritório monta, expira e refaz; quem aprova, recusa e libera é o cliente, no app.' })
  if (!antes || !linha) throw recusa('id')
  const campo = mudou(DECISAO, antes, linha)
  if (campo) throw recusa(campo)
  // A tela pode pedir mais rigor num lote com exceção; nunca menos.
  if (Number(linha.aprovadores_necessarios) < Number(antes.aprovadores_necessarios)) throw recusa('aprovadores_necessarios')
  if (antes.extras?.s08c_excecao && !linha.extras?.s08c_excecao) throw recusa('extras.s08c_excecao')
}

function conferirConta(antes: Linha | undefined, linha: Linha | null, op: string, doLote: boolean) {
  const presa = COM_O_CLIENTE.has(antes?.etapa)
  const recusa = (campo: string) => new ErroApi('REGRA_DE_NEGOCIO', { campo: `bpo_conta.${campo}`, mensagem: presa ? 'Esta conta está num lote que foi ao cliente: ela não muda. Para corrigir, o cliente recusa ou o lote expira, e a conta volta para o escritório.' : 'A conta só passa a aguardar o cliente, aprovada, liberada ou paga pelas operações do lote e pela conciliação.' })
  if (!linha) {
    if (presa) throw recusa('id')
    return
  }
  if (presa) {
    const campo = mudou(PAGAMENTO, antes!, linha)
    if (campo) throw recusa(campo)
  }
  if (doLote || (!presa && !COM_O_CLIENTE.has(linha.etapa))) return
  if (presa && (antes!.lote_id ?? null) !== (linha.lote_id ?? null)) throw recusa('lote_id')
  if (antes?.etapa === linha.etapa) return
  // Quem confirma a baixa é a conciliação; o cancelamento, com motivo, só antes da aprovação (o repositório confere).
  const pode = (op === 'bpo.contas.marcarPaga' && linha.etapa === 'paga') || (op === 'bpo.contas.cancelar' && linha.etapa === 'cancelada')
  if (!pode) throw recusa('etapa')
}

function conferirAlcada(antes: Linha | undefined, linha: Linha | null) {
  const recusa = (campo: string) => new ErroApi('USE_FERRAMENTA_TIPADA', { campo: `bpo_alcada.${campo}`, mensagem: 'A alçada muda por uma proposta nova, e só vale quando o sócio aceita no app.' })
  if (linha?.situacao === 'vigente' && antes?.situacao !== 'vigente') throw recusa('situacao')
  if (!antes || (antes.situacao !== 'vigente' && antes.situacao !== 'proposta')) return
  if (!linha) throw recusa('id')
  if (antes.situacao === 'vigente' && linha.situacao !== 'vigente') throw recusa('situacao')
  const campo = mudou(ALCADA, antes, linha)
  if (campo) throw recusa(campo)
}

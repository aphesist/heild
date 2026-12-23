import { canonizar } from '@heild/dominio'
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

/** O que manda dinheiro à decisão, decide ou dá como pago. O resto do BPO (capturar, conferir, fila de pedidos) segue valendo. */
const MOVE_DINHEIRO = /^(?:bpo\.(?:lotes|alcadas)\.|bpo\.contas\.marcarPaga$|arquivos\.(?:pagamento|alcada))/
const MODO = ['modo_pagamento', 'teto_m2'] as const

/**
 * A aprovação de pagamento só existe na demonstração até a entrega própria do BPO no servidor, com os
 * requisitos de docs/backend/entregas/BE-E2.md, "O que a entrega do BPO tem de fechar". Fora dela, a
 * recusa vem antes de rodar, pelo nome da operação, e de novo antes de gravar, pelo que mudou na linha:
 * nenhuma porta fica de fora, nem a do cartão aprovado, nem a escrita de tabela.
 */
const bpoDesligado = (campo: string) => new ErroApi('DEMONSTRACAO_DESLIGADA', { campo, mensagem: 'O BPO financeiro no servidor ainda não está disponível.' })
export function conferirPortaDoBpo(p: Pedido): void {
  if (!config.demonstracao && p.comando.tipo === 'operacao' && MOVE_DINHEIRO.test(p.comando.operacao)) throw bpoDesligado('comando')
}
function recusarBpoDesligado(bs: BancoServidor) {
  for (const e of bs.escritas) {
    const antes = bs.antes(e.tabela, e.id) as Linha | undefined
    const linha = e.linha as Linha | null
    if (e.tabela === 'bpo_lote' || e.tabela === 'bpo_alcada') throw bpoDesligado(e.tabela)
    if (e.tabela === 'bpo_conta' && (COM_O_CLIENTE.has(antes?.etapa) || COM_O_CLIENTE.has(linha?.etapa))) throw bpoDesligado('bpo_conta.etapa')
    if (e.tabela === 'bpo_perfil' && linha && mudou(MODO, antes ?? { modo_pagamento: 'M1' }, linha)) throw bpoDesligado('bpo_perfil.modo_pagamento')
  }
}

const mudou = <K extends string>(campos: readonly K[], antes: Linha, linha: Linha): K | undefined => campos.find((k) => canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null))

export function conferirBpo(bs: BancoServidor, p: Pedido): void {
  if (!config.demonstracao) return recusarBpoDesligado(bs)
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

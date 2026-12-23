import { autorizarPerfil, type Alvo } from './autorizar'
import { ferramenta } from './ferramentas'
import type { Contexto } from './perfil'

/**
 * Quem pode decidir um cartão de aprovação (BE-SYNC). Vale para todo cartão, guarde ele uma ação
 * ou não:
 *  - com `pode_aprovar`, vale a lista: a conta (id), `administrador`, `gestor:<setor>` e, só para a
 *    pessoa do cliente, o nome dela num cartão do cliente dela (lote do BPO);
 *  - sem lista, vale a autorização no alvo do cartão (papel, setor e carteira). Sem setor e sem
 *    cliente, só o Administrador. Quem pediu não decide o próprio pedido.
 * Devolve o motivo da recusa, ou null quando pode.
 */
export interface CartaoADecidir {
  pode_aprovar?: string[] | null
  pedido_por_tipo?: string | null
  pedido_por_id?: string | null
  argumentos?: Record<string, unknown> | null
  extras?: Record<string, unknown> | null
}

const FORA_DA_LISTA = 'Este cartão não é para você decidir: só quem está em "pode aprovar".'
const texto = (v: unknown) => (typeof v === 'string' && v ? v : null)

/** O setor e o cliente do cartão, de onde a tela ou o servidor os guardou. */
export function alvoDoCartao(c: CartaoADecidir): Alvo {
  const a = c.argumentos ?? {}
  const alvo = (a.alvo ?? {}) as Record<string, unknown>
  const setor = texto(alvo.setor_id) ?? texto(a.setor_id) ?? texto(c.extras?.setor)
  const cliente = texto(alvo.cliente_id) ?? texto(a.cliente_id) ?? texto(c.extras?.cliente_id)
  // As mesas do BPO (pagar, receber, conciliação) são do mesmo setor.
  return { setor_id: setor?.startsWith('bpo_') ? 'bpo_financeiro' : setor, cliente_id: cliente }
}

export function motivoParaNaoDecidir(ctx: Contexto, c: CartaoADecidir): string | null {
  const a = ctx.ator
  if (a.tipo === 'sistema' || a.tipo === 'integrante') return 'Aprovar é decisão de uma pessoa.'
  const lista = c.pode_aprovar ?? []
  const alvo = alvoDoCartao(c)
  if (a.tipo === 'pessoa_cliente') return a.cliente_id && alvo.cliente_id === a.cliente_id && lista.includes(a.nome) ? null : FORA_DA_LISTA
  const p = a.perfil
  if (lista.length) {
    const gere = (setor: string) => p.papel === 'administrador' || (p.papel === 'gestor' && p.vinculos.some((v) => v.setor === setor && v.modo === 'gestao'))
    return lista.some((x) => x === p.usuario_id || (x === 'administrador' && p.papel === 'administrador') || (x.startsWith('gestor:') && gere(x.slice(7)))) ? null : FORA_DA_LISTA
  }
  if (c.pedido_por_tipo === 'usuario' && c.pedido_por_id === p.usuario_id) return 'Quem pediu não decide o próprio pedido: outra pessoa precisa aprovar.'
  if (p.papel !== 'administrador' && !alvo.setor_id && !alvo.cliente_id) return 'Este cartão não diz de que setor é: só o Administrador decide.'
  const d = autorizarPerfil(p, { ...ferramenta('aprovacao.decidir'), setor: 'alvo' }, alvo)
  return d.permitido ? null : d.motivo
}

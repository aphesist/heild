import { autorizarPerfil, type Alvo } from './autorizar'
import { ferramenta, ferramentas } from './ferramentas'
import type { Contexto, Perfil } from './perfil'

/**
 * Quem pode decidir um cartão de aprovação (BE-SYNC). Vale para todo cartão, guarde ele uma ação
 * ou não:
 *  - com `pode_aprovar`, vale a lista: a conta (id), `administrador`, `gestor:<setor>` e, só para a
 *    pessoa do cliente, o cadastro (`pessoa_id`), num cartão do cliente dela (lote do BPO). O nome só vale
 *    na demonstração, sem acento e sem caixa;
 *  - sem lista, vale a autorização no alvo do cartão (papel, setor e carteira). Sem setor e sem
 *    cliente, só o Administrador;
 *  - com lista ou sem, a pessoa que pediu não decide o próprio pedido, salvo ferramenta que declare
 *    `quem_pede_decide` e a proposta de um assistente de fora (`extras.mcp_aberto`), que ela só confirma.
 * Devolve o motivo da recusa, ou null quando pode.
 */
export interface CartaoADecidir {
  ferramenta?: string | null
  pode_aprovar?: string[] | null
  /** Só no cartão do CRM, quando a conversa mudou de setor depois do pedido: o setor e quem decide agora (gatilho no banco). */
  setor_agora?: string | null
  decide_agora?: string[] | null
  pedido_por_tipo?: string | null
  pedido_por_id?: string | null
  argumentos?: Record<string, unknown> | null
  extras?: Record<string, unknown> | null
}

const FORA_DA_LISTA = 'Este cartão não é para você decidir: só quem está em "pode aprovar".'
const chaveDoNome = (n: string) => n.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
/** A lista fala desta pessoa do cliente? Pelo cadastro; pelo nome, só na demonstração, e papel não é nome. */
export function ehEstaPessoa(a: { nome: string; pessoa_id?: string | null; decide_por_nome?: boolean }, x: unknown): boolean {
  if (typeof x !== 'string' || !x) return false
  if (x === a.pessoa_id) return true
  return a.decide_por_nome === true && x !== 'administrador' && !x.startsWith('gestor:') && chaveDoNome(x) === chaveDoNome(a.nome)
}
const texto = (v: unknown) => (typeof v === 'string' && v ? v : null)

/** As colunas "de agora" não são assinadas: fora do CRM, que as refaz ao decidir, não valem. */
const doCrm = (c: CartaoADecidir) => typeof c.argumentos?.crm === 'string'
/** Quem decide este cartão: a lista dele ou, se a conversa mudou de setor, a de agora. */
export const quemPodeAprovar = (c: CartaoADecidir): string[] => (doCrm(c) ? c.decide_agora : null) ?? c.pode_aprovar ?? []

/** O setor e o cliente do cartão, de onde a tela ou o servidor os guardou. */
export function alvoDoCartao(c: CartaoADecidir): Alvo {
  const a = c.argumentos ?? {}
  const alvo = (a.alvo ?? {}) as Record<string, unknown>
  const setor = (doCrm(c) ? texto(c.setor_agora) : null) ?? texto(alvo.setor_id) ?? texto(a.setor_id) ?? texto(c.extras?.setor)
  const cliente = texto(alvo.cliente_id) ?? texto(a.cliente_id) ?? texto(c.extras?.cliente_id)
  // As mesas do BPO (pagar, receber, conciliação) são do mesmo setor.
  return { setor_id: setor?.startsWith('bpo_') ? 'bpo_financeiro' : setor, cliente_id: cliente }
}

const confirmaOProprio = (c: CartaoADecidir) => !!c.extras?.mcp_aberto || ferramentas.some((f) => f.nome === c.ferramenta && f.quem_pede_decide)

/** A pessoa está na lista de quem decide: pela conta, pelo papel ou por gerir o setor. */
export function estaNaLista(p: Perfil, lista: readonly string[]): boolean {
  const gere = (setor: string) => p.papel === 'administrador' || (p.papel === 'gestor' && p.vinculos.some((v) => v.setor === setor && v.modo === 'gestao'))
  return lista.some((x) => x === p.usuario_id || (x === 'administrador' && p.papel === 'administrador') || (x.startsWith('gestor:') && gere(x.slice(7))))
}

export function motivoParaNaoDecidir(ctx: Contexto, c: CartaoADecidir): string | null {
  const a = ctx.ator
  if (a.tipo === 'sistema' || a.tipo === 'integrante') return 'Aprovar é decisão de uma pessoa.'
  const lista = quemPodeAprovar(c)
  const alvo = alvoDoCartao(c)
  if (a.tipo === 'pessoa_cliente') {
    const nomeada = lista.some((x) => ehEstaPessoa(a, x))
    return a.cliente_id && alvo.cliente_id === a.cliente_id && nomeada ? null : FORA_DA_LISTA
  }
  const p = a.perfil
  if (lista.length && !estaNaLista(p, lista)) return FORA_DA_LISTA
  if (c.pedido_por_tipo === 'usuario' && c.pedido_por_id === p.usuario_id && !confirmaOProprio(c)) return 'Quem pediu não decide o próprio pedido: outra pessoa precisa aprovar.'
  if (lista.length) return null
  if (p.papel !== 'administrador' && !alvo.setor_id && !alvo.cliente_id) return 'Este cartão não diz de que setor é: só o Administrador decide.'
  const d = autorizarPerfil(p, { ...ferramenta('aprovacao.decidir'), setor: 'alvo' }, alvo)
  return d.permitido ? null : d.motivo
}

import { bancoAtual, IdEsquema as Id, repos } from '@heild/dominio'
import { z } from 'zod'
import { definirEscrita, erro, naoEncontrei, obter, type AtorCliente, type ChamadaEscrita, type Linha } from '../nucleo.ts'

/**
 * O que a pessoa do cliente decide no BPO pelo app (10, 3.6 e 3.8). A regra do pagamento continua no
 * repositório; aqui fica quem decide: o nome e o login saem da sessão, nunca da chamada. É o que
 * impede um login só de fazer sozinho a aprovação de duas pessoas.
 */

const Motivo = z.string().trim().min(3).max(500)
type Aprovacao = { nome: string; quando: string; canal: string; login_id?: string }

/** O lote da empresa do login, se ele está entre quem o escritório chamou para decidir. */
function doLote(c: ChamadaEscrita, id: string): { a: AtorCliente; l: Linha } {
  const a = c.cliente!
  const l = obter('bpo_lote', id)
  if (!l || l.cliente_id !== a.cliente_id) throw naoEncontrei('esse lote')
  const cartao = l.cartao_id ? obter('cartao_aprovacao', l.cartao_id) : undefined
  if (!(cartao?.pode_aprovar as string[] | undefined)?.includes(a.nome)) throw erro('NEGADO', 'Este lote não está com você: o escritório pediu a aprovação a outra pessoa da empresa.')
  return { a, l }
}
/** Assina a última decisão do lote com o login. */
const assinar = (a: AtorCliente, id: string) =>
  bancoAtual().transacao((tx) => {
    const l = tx.obter('bpo_lote', id)!
    const aprovacoes = (l.aprovacoes as Aprovacao[]).map((x, i, t) => (i === t.length - 1 && a.login_id ? { ...x, login_id: a.login_id } : x))
    tx.gravar('bpo_lote', { ...l, aprovacoes } as never)
    return { lote_id: id, situacao: l.situacao, aprovacoes: aprovacoes.length, aprovadores_necessarios: l.aprovadores_necessarios }
  })

definirEscrita({
  nome: 'pagamento_lote.aprovar',
  descricao: 'A pessoa do cliente aprova o lote de pagamentos pelo app, inteiro ou tirando contas. Acima da segunda faixa, são duas pessoas: o mesmo login não aprova duas vezes.',
  entrada: z.object({ lote_id: Id, removidos: z.array(Id).max(500).default([]) }),
  so: 'cliente',
  areas: ['bpo'],
  erros: ['NAO_ENCONTRADO', 'NEGADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const { a, l } = doLote(c, e.lote_id)
    if (a.login_id && (l.aprovacoes as Aprovacao[]).some((x) => x.login_id === a.login_id)) throw erro('REGRA_DE_NEGOCIO', 'Você já aprovou este lote: falta a outra pessoa.')
    repos.bpo.lotes.aprovar(e.lote_id, a.nome, e.removidos, 'app')
    return assinar(a, e.lote_id)
  },
})

definirEscrita({
  nome: 'pagamento_lote.recusar',
  meta: { modulo: 'bpo', setor: 'bpo_financeiro' },
  descricao: 'A pessoa do cliente recusa o lote de pagamentos, com o motivo. As contas voltam para o escritório.',
  entrada: z.object({ lote_id: Id, motivo: Motivo }),
  so: 'cliente',
  areas: ['bpo'],
  erros: ['NAO_ENCONTRADO', 'NEGADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const { a } = doLote(c, e.lote_id)
    repos.bpo.lotes.recusar(e.lote_id, a.nome, e.motivo)
    return assinar(a, e.lote_id)
  },
})

definirEscrita({
  nome: 'pagamento.liberar',
  descricao: 'A pessoa do cliente avisa que liberou no banco o lote já aprovado. A conciliação confirma cada baixa.',
  entrada: z.object({ lote_id: Id }),
  so: 'cliente',
  areas: ['bpo'],
  erros: ['NAO_ENCONTRADO', 'NEGADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const { a } = doLote(c, e.lote_id)
    return { lote_id: e.lote_id, situacao: repos.bpo.lotes.liberar(e.lote_id, a.nome).situacao }
  },
})

definirEscrita({
  nome: 'alcada.aceitar',
  descricao: 'O sócio aceita ou recusa, no app, a proposta de alçadas do BPO. Aceita, vale a partir do próximo lote.',
  entrada: z.object({ alcada_id: Id, decisao: z.enum(['aceitar', 'recusar']) }),
  so: 'cliente',
  areas: ['bpo'],
  erros: ['NAO_ENCONTRADO', 'NEGADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const a = c.cliente!
    const p = obter('bpo_alcada', e.alcada_id)
    if (!p || p.cliente_id !== a.cliente_id) throw naoEncontrei('essa proposta')
    if (a.papeis && !a.papeis.includes('socio')) throw erro('NEGADO', 'O aceite das alçadas é do sócio da empresa.')
    if (p.situacao !== 'proposta') throw erro('REGRA_DE_NEGOCIO', 'Esta proposta já foi decidida.')
    const r = repos.bpo.alcadas[e.decisao](e.alcada_id, a.nome)
    return { alcada_id: r.id, situacao: r.situacao }
  },
})

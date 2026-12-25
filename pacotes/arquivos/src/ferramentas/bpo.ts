import { bancoAtual, canonizar, ehEstaPessoa, IdEsquema as Id, repos, sha256Hex } from '@heild/dominio'
import { z } from 'zod'
import { agora, definirEscrita, erro, gravar, naoEncontrei, obter, type AtorCliente, type ChamadaEscrita, type Linha } from '../nucleo.ts'

/**
 * O que a pessoa do cliente decide no BPO pelo app (10, 3.6 e 3.8). Quem decide sai da sessão, nunca
 * da chamada: é o que impede um login só de fazer sozinho a aprovação de duas pessoas. O que ela
 * decide vem na chamada, conta a conta, e tem de ser o que está no banco: ninguém aprova um lote
 * diferente do que viu. Dinheiro aqui é sempre centavo inteiro.
 */

const Motivo = z.string().trim().min(3).max(500)
/** `conjunto`: o hash do que a pessoa aprovou. A segunda aprovação tem de ser do mesmo conjunto. */
type Aprovacao = { nome: string; quando: string; canal: string; login_id?: string; pessoa_id?: string; conjunto?: string }

/** Reais do banco em centavos. Valor com fração de centavo não se aprova: o que a tela mostra não seria o que se paga. */
export function centavos(v: unknown): number {
  const c = Math.round(Number(v) * 100)
  if (!Number.isSafeInteger(c) || Math.abs(Number(v) * 100 - c) > 1e-4) throw erro('REGRA_DE_NEGOCIO', 'Este lote tem um valor com fração de centavo: peça ao escritório para corrigir.')
  return c
}
const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/**
 * Esta pessoa está na lista? Vale o cadastro dela (`pessoa_id` da sessão). Na demonstração, a tela de hoje
 * chama pelo nome, que só vale se for de um login só: com dois acessos no mesmo nome, não dá para saber
 * quem foi chamado.
 */
function naLista(a: AtorCliente, lista: string[]): boolean {
  if (a.pessoa_id && lista.includes(a.pessoa_id)) return true
  if (!lista.some((x) => ehEstaPessoa(a, x))) return false
  if (!a.login_id) return true
  const contas = bancoAtual().ler('conta_cliente' as never) as unknown as Linha[]
  const logins = new Set(contas.filter((x) => x.cliente_id === a.cliente_id && x.situacao === 'ativa').map((x) => x.login_id as string))
  const xara = [...logins].some((id) => id !== a.login_id && ehEstaPessoa(a, obter('login_cliente', id)?.nome))
  if (xara) throw erro('NEGADO', 'Há dois acessos com o seu nome nesta empresa: peça ao escritório para corrigir um deles antes de decidir.')
  return true
}

/**
 * Quanto a pessoa pode aprovar e se ela entra na reforçada: a alçada que o sócio aceitou; sem ela, a ficha
 * do cliente. As duas ainda guardam nomes: fora da demonstração, sem o `pessoa_id` nelas, a alçada é zero.
 */
export function alcadaDe(a: AtorCliente): { limite: number; reforcada: boolean } {
  const dela = <T>(pares: [string | undefined, T][]) => (pares.find(([x]) => !!x && x === a.pessoa_id) ?? pares.find(([x]) => ehEstaPessoa(a, x)))?.[1]
  const vigente = (bancoAtual().ler('bpo_alcada') as unknown as Linha[]).find((x) => x.cliente_id === a.cliente_id && x.situacao === 'vigente')
  type Contato = { nome: string; pessoa_id?: string; alcadaPagamento?: number; reforcada?: boolean }
  const contatos: Contato[] = (obter('cliente', a.cliente_id!) as Record<string, any> | undefined)?.extras?.ficha?.contatos ?? []
  const ficha = dela(contatos.flatMap((x): [string | undefined, Contato][] => [[x.pessoa_id, x], [x.nome, x]]))
  const aceitas = Object.keys(vigente?.pessoas ?? {}).length ? (vigente!.pessoas as Record<string, number>) : null
  const reforcadas = Object.entries((vigente?.extras?.reforcada ?? {}) as Record<string, boolean>)
  return { limite: centavos((aceitas ? dela(Object.entries(aceitas)) : ficha?.alcadaPagamento) ?? 0), reforcada: Boolean(dela(reforcadas) ?? ficha?.reforcada) }
}

/** O lote da empresa do login, se ele está entre quem o escritório chamou para decidir. */
function doLote(c: ChamadaEscrita, id: string): { a: AtorCliente; l: Linha } {
  const a = c.cliente!
  const l = obter('bpo_lote', id)
  if (!l || l.arquivado_em || l.cliente_id !== a.cliente_id) throw naoEncontrei('esse lote')
  const cartao = l.cartao_id ? obter('cartao_aprovacao', l.cartao_id) : undefined
  if (!naLista(a, (cartao?.pode_aprovar as string[] | undefined) ?? [])) throw erro('NEGADO', 'Este lote não está com você: o escritório pediu a aprovação a outra pessoa da empresa.')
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
  descricao: 'A pessoa do cliente aprova o lote de pagamentos pelo app, inteiro ou tirando contas. A chamada diz o que ela viu: o total em centavos e cada conta aprovada com a versão. Se algo mudou, recusa. Acima da segunda faixa, são duas pessoas, do mesmo conjunto de contas; o mesmo login não aprova duas vezes.',
  entrada: z.object({
    lote_id: Id,
    total_centavos: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).describe('A soma das contas aprovadas, em centavos, como a pessoa viu.'),
    contas: z.array(z.strictObject({ conta_id: Id, versao_linha: z.number().int().nonnegative() })).min(1).max(500).describe('As contas aprovadas, com a versão que a tela mostrou.'),
    removidos: z.array(Id).max(500).default([]).describe('As contas que a pessoa tirou. Com `contas`, tem de dar o lote inteiro.'),
  }),
  so: 'cliente',
  areas: ['bpo'],
  erros: ['NAO_ENCONTRADO', 'NEGADO', 'REGRA_DE_NEGOCIO', 'VERSAO_DESATUALIZADA', 'ENTRADA_INVALIDA'],
  executar: (e, c) => {
    const { a, l } = doLote(c, e.lote_id)
    const feitas = l.aprovacoes as Aprovacao[]
    if (l.situacao === 'expirado' || !(Date.parse(l.expira_em) > Date.now())) throw erro('REGRA_DE_NEGOCIO', 'O prazo deste lote venceu: nada é pago. O escritório monta um lote novo.')
    if (l.situacao !== 'aguardando' && l.situacao !== 'parcial') throw erro('REGRA_DE_NEGOCIO', 'Este lote já foi decidido.')
    if (feitas.some((x) => (a.login_id && x.login_id === a.login_id) || (a.pessoa_id && x.pessoa_id === a.pessoa_id) || ehEstaPessoa(a, x.nome))) throw erro('REGRA_DE_NEGOCIO', 'Você já aprovou este lote: falta a outra pessoa.')

    // 1. O que a chamada diz é o lote inteiro: nada fica sem decisão, nada entra de fora.
    const tiradas = new Set(feitas.length ? (l.removidos as string[]) : e.removidos)
    if (feitas.length && e.removidos.some((id) => !tiradas.has(id))) throw erro('REGRA_DE_NEGOCIO', 'A outra pessoa já aprovou este lote, e os dois têm de aprovar as mesmas contas. Para tirar uma conta agora, recuse o lote com o motivo: o escritório refaz.')
    const doLoteTodo = l.conta_ids as string[]
    const ficam = e.contas.map((x) => x.conta_id)
    const ditas = new Set([...ficam, ...tiradas])
    if (new Set(ficam).size !== ficam.length || ficam.some((id) => tiradas.has(id)) || ditas.size !== doLoteTodo.length || doLoteTodo.some((id) => !ditas.has(id))) throw erro('VERSAO_DESATUALIZADA', 'As contas do lote não são as que você viu: atualize a tela e confira de novo.')

    // 2. Cada conta é a que a pessoa viu, e ainda espera a decisão neste lote.
    const contas = e.contas.map((x) => {
      const k = obter('bpo_conta', x.conta_id)
      if (!k || k.cliente_id !== l.cliente_id || k.lote_id !== l.id || k.etapa !== 'aguardando_cliente') throw erro('REGRA_DE_NEGOCIO', `${k?.contraparte ?? 'Uma conta'} não espera mais a sua decisão neste lote: tire a conta ou recuse o lote.`)
      if (Number(k.versao_linha) !== x.versao_linha) throw erro('VERSAO_DESATUALIZADA', `${k.contraparte} mudou desde que você abriu o lote: atualize a tela e confira de novo.`)
      return k
    })
    const total = contas.reduce((s, k) => s + centavos(k.valor), 0)
    if (total !== e.total_centavos) throw erro('VERSAO_DESATUALIZADA', `O total do lote é ${reais(total)}, diferente do que você viu: atualize a tela e confira de novo.`)
    const conjunto = sha256Hex(canonizar(contas.map((k) => [k.id, centavos(k.valor), k.contraparte, k.vencimento]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))))
    if (feitas.some((x) => x.conjunto !== conjunto)) throw erro('REGRA_DE_NEGOCIO', 'O lote mudou depois da primeira aprovação: recuse, e o escritório monta um novo.')

    // 3. A pessoa tem alçada para isso, seja quem for que o escritório tenha chamado.
    const faixa2 = centavos(repos.bpo.contas.faixas(l.cliente_id).faixa2)
    const excecao = Boolean(l.extras?.s08c_excecao)
    const alcada = alcadaDe(a)
    if (total > faixa2 ? !alcada.reforcada || alcada.limite <= 0 : alcada.limite < total) throw erro('NEGADO', total > faixa2 ? 'Este lote pede a aprovação reforçada, e você não está nela.' : `A sua alçada vai até ${reais(alcada.limite)}, e este lote é de ${reais(total)}.`)

    const necessarios = total > faixa2 || excecao ? 2 : 1
    const quando = agora()
    const aprovacoes: Aprovacao[] = [...feitas, { nome: a.nome, quando, canal: 'app', ...(a.login_id ? { login_id: a.login_id } : {}), ...(a.pessoa_id ? { pessoa_id: a.pessoa_id } : {}), conjunto }]
    const completo = aprovacoes.length >= necessarios
    const situacao = completo ? 'aprovado' : 'parcial'
    repos.bpo.lotes.atualizar(
      l.id,
      { aprovacoes, removidos: [...tiradas], total: total / 100, aprovadores_necessarios: necessarios, situacao } as never,
      { ferramenta: 'pagamento_lote.aprovar', texto: `${a.nome} aprovou${tiradas.size ? ' com edição' : ''} o lote “${l.titulo}” (${reais(total)}) no app${completo ? '' : ': falta a segunda aprovação'}` },
    )
    bancoAtual().transacao((tx) => {
      for (const id of tiradas) {
        const k = tx.obter('bpo_conta', id)
        // A conta tirada na primeira aprovação já pode estar em outro lote.
        if (k && k.lote_id === l.id && k.etapa === 'aguardando_cliente') tx.gravar('bpo_conta', { ...k, etapa: 'conferida', lote_id: null, alerta: `tirada do lote por ${a.nome}`, atualizado_em: quando })
      }
      if (!completo) return
      for (const k of contas) tx.gravar('bpo_conta', { ...k, etapa: l.modo_pagamento === 'M2' ? 'liberada' : 'aprovada', atualizado_em: quando } as never)
      const cartao = tx.obter('cartao_aprovacao', l.cartao_id)
      if (cartao?.status === 'pendente') tx.gravar('cartao_aprovacao', { ...cartao, status: tiradas.size ? 'editado_e_aprovado' : 'aprovado', decidido_por: a.nome, decidido_em: quando, atualizado_em: quando, extras: { ...cartao.extras, decidido_por_nome: a.nome } })
    })
    return { lote_id: l.id, situacao, total_centavos: total, aprovacoes: aprovacoes.length, aprovadores_necessarios: necessarios }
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
    // O nome não diz quem é: ficam a pessoa e o login que decidiram.
    if (a.pessoa_id || a.login_id) bancoAtual().transacao((tx) => gravar(tx, 'bpo_alcada', { ...tx.obter('bpo_alcada', r.id)!, extras: { ...r.extras, decidida_por: { pessoa_id: a.pessoa_id ?? null, login_id: a.login_id ?? null } } }))
    return { alcada_id: r.id, situacao: r.situacao }
  },
})

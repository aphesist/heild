import { randomUUID } from 'node:crypto'
import { autorizar, bancoAtual, contextoAtual, ErroAlcada, ErroPermissao, ErroRegra, ferramentaDoCatalogo, idDoAtor, nomeDoAtor, pedirJob, podeAprovar, registrarEvento, type Alcada } from '@heild/dominio'
import { agora, hoje, somarMeses, dia } from './dinheiro.ts'
import { contestacaoDe, creditoLivre, pausasQueValem, SETOR, type Aprovador, type Pausa } from './regras.ts'

/** O banco de um pedido (executor da B1), visto daqui: síncrono, sem efeito até o fim. */
export type Fila = Record<string, unknown>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Reg = Record<string, any> & { id: string }
interface BancoPedido {
  escritorioId: string | null
  ler(t: string): Reg[]
  obter(t: string, id: string): Reg | undefined
  /** Só os filhos de um registro (extensão da E7-B no BancoServidor). */
  lerPor(t: string, coluna: string, valor: string): Reg[]
  /** Quantas linhas atendem ao filtro, sem carregar nem travar (extensão da E7-B no BancoServidor). */
  contar(t: string, c: { igual: Record<string, string>; em: { coluna: string; valores: string[] }; entre?: { coluna: string; de: string; ate: string }; nulas?: string[] }): number
  /** As linhas destes ids como estão no banco, só para mostrar: não trava, e não serve para decidir nem gravar (extensão da E7-B no BancoServidor). */
  espiar(t: string, ids: string[]): Reg[]
  /** Os ids das primeiras linhas que atendem ao filtro, sem travar (extensão da E7-B no BancoServidor). */
  achar(t: string, c: Parameters<BancoPedido['contar']>[1], limite: number): string[]
  transacao(f: (tx: { gravar(t: string, l: Reg): void }) => void): void
  /** Cartões do sistema que perderam o motivo: o executor cancela ao aplicar. */
  cancelamentos: { cartao_ids: string[]; motivo: string }[]
  decisao?: { cartao_id: string; ferramentas: ReadonlySet<string> } | null
}
export const banco = () => bancoAtual() as unknown as BancoPedido
export const novoId = (p: string) => `${p}-${randomUUID().replaceAll('-', '').slice(0, 20)}`

export function exigirLinha(t: string, id: string, oque: string): Reg {
  const r = banco().obter(t, id)
  if (!r || r.arquivado_em) throw new ErroRegra(`Não encontrei ${oque} ${id}.`, 'NAO_ENCONTRADO')
  return r
}
/** `detalhes` vai na resposta do erro, para a tela mostrar o que impede. */
export const recusar = (m: string, codigo = 'REGRA_DE_NEGOCIO', detalhes?: Fila): never => {
  const e = new ErroRegra(m, codigo)
  throw detalhes ? Object.assign(e, { detalhes }) : e
}

/** Autoriza pela função única. Devolve se a decisão pede uma pessoa (integrante em ação irreversível). */
export function autorizado(ferramenta: string, cliente_id: string | null = null): { aprovacao: boolean; motivo: string } {
  const d = autorizar(contextoAtual(), ferramenta, { setor_id: SETOR, cliente_id })
  if (!d.permitido) throw new ErroPermissao(ferramenta, d.motivo)
  return { aprovacao: d.aprovacao === true, motivo: d.aprovacao ? d.motivo : '' }
}

/** Quem tem alçada no Financeiro: Administradores e Gestores que gerem o setor, ativos. */
export function aprovadoresDe(b: { usuarios: Reg[]; vinculos: Reg[]; setores: Reg[] }): Aprovador[] {
  const ids = new Set([SETOR, ...b.setores.filter((s) => s.codigo === SETOR).map((s) => s.id)])
  const gere = new Set(b.vinculos.filter((v) => !v.arquivado_em && ids.has(v.setor_id) && v.modo === 'gestao' && !v.vigente_ate).map((v) => v.usuario_id))
  return b.usuarios
    .filter((u) => !u.arquivado_em && u.situacao === 'ativo' && (u.papel === 'administrador' || (u.papel === 'gestor' && gere.has(u.id))))
    .map((u) => ({ id: u.id, papel: u.papel }))
}
export const aprovadores = () => aprovadoresDe({ usuarios: banco().ler('usuario'), vinculos: banco().ler('vinculo_setor'), setores: banco().ler('setor') })

/**
 * Dinheiro que sai, documento fiscal e o que não volta atrás: sempre por cartão, para qualquer
 * ator. Sem decisão, para aqui e o executor acha quem decide (regra comum de alçada); com decisão,
 * a alçada que vale agora é conferida em quem aprovou.
 *
 * `outraPessoa`: o que reduz o que o cliente deve, mexe no caixa ou não tem volta (fechar o mês, cancelar
 * NFS-e, pausar o cliente) não é aprovado por quem pediu. Nas demais, a alçada diz `quem_pede_decide`.
 * Se não há outra pessoa com alçada, quem pediu aprova, e o evento guarda a exceção.
 * Quem aprova não edita: só o texto do lembrete se muda no cartão (`editaveis`, em ferramentas.ts).
 */
export function exigirCartao(o: { ferramenta: string; papel: 'financeiro' | 'administrador'; resumo: string; cliente_id?: string | null; registro?: { tabela: string; id?: string }; outraPessoa?: boolean; congelado?: Fila; /** O pedido como ele fica se este cartão nascer no lugar de outro. */ entrada?: Fila }): { excecao_segregacao?: string } {
  autorizado(o.ferramenta, o.cliente_id ?? null)
  const alvo = { setor_id: SETOR, cliente_id: o.cliente_id ?? null }
  const papel_minimo = o.papel === 'administrador' ? 'administrador' : 'gestor'
  const pediu = o.outraPessoa ? quemPediu(o.ferramenta) : null
  const podem = pediu ? aprovadores().filter((a) => papel_minimo === 'gestor' || a.papel === 'administrador').map((a) => a.id) : []
  const sozinho = !!pediu && podem.includes(pediu) && podem.length === 1
  const alcada: Alcada = { papel_minimo, fora: pediu && !sozinho ? [pediu] : [], ...(!o.outraPessoa || sozinho ? { quem_pede_decide: true } : {}) }
  const dec = banco().decisao
  const a = contextoAtual().ator
  if (dec?.ferramentas.has(o.ferramenta) && a.tipo === 'pessoa') {
    if (!podeAprovar(a.perfil, ferramentaDoCatalogo(o.ferramenta), alvo, alcada)) throw new ErroPermissao(o.ferramenta, 'Sua alçada mudou: este cartão é de outra pessoa.')
    return sozinho ? { excecao_segregacao: 'Quem pediu aprovou: não há outra pessoa com alçada no escritório.' } : {}
  }
  const e = new ErroAlcada(o.ferramenta, alcada.fora.length ? 'Quem pediu não aprova: outra pessoa com alçada precisa aprovar.' : 'Uma pessoa com alçada precisa aprovar.', alvo, { alcada, resumo: o.resumo, registro: o.registro })
  throw Object.assign(e, o.congelado ? { congelado: o.congelado } : {}, o.entrada ? { entrada: o.entrada } : {})
}
/** O cartão que está sendo executado agora, se é o desta ferramenta. */
function cartaoEmExecucao(ferramenta: string): Reg | undefined {
  const d = banco().decisao
  return d?.ferramentas.has(ferramenta) ? banco().obter('cartao_aprovacao', d.cartao_id) : undefined
}
/** Quem pediu: a pessoa, ou o dono do integrante que pediu. Na aprovação, quem está no cartão. */
function quemPediu(ferramenta: string): string | null {
  const c = cartaoEmExecucao(ferramenta)
  return c ? (c.usuario_dono_id ?? (c.pedido_por_tipo === 'usuario' ? c.pedido_por_id : null)) : pessoaResponsavel()
}
/** A pessoa por trás do pedido: ela mesma, ou o dono do integrante. Pedir ou lançar pelo integrante é pedir ou lançar. */
export function pessoaResponsavel(): string | null {
  const a = contextoAtual().ator
  return a.tipo === 'pessoa' ? a.perfil.usuario_id : a.tipo === 'integrante' ? (a.dono?.usuario_id ?? null) : null
}
/** O que a conta do cartão usou (o dia, a multa, os juros, o total): aprovar amanhã executa o que a pessoa viu, mesmo que a política tenha mudado. */
export const congelado = <T extends Fila>(ferramenta: string): T | null => ((cartaoEmExecucao(ferramenta)?.argumentos as { congelado?: T } | undefined)?.congelado ?? null)

export const quem = () => nomeDoAtor(contextoAtual().ator)
export const quemId = () => idDoAtor(contextoAtual().ator)
export const pessoaAtual = () => {
  const a = contextoAtual().ator
  return a.tipo === 'pessoa' ? a.perfil.usuario_id : null
}

/** Nasceu crédito do cliente: o que a régua já tinha pedido para cobrá-lo cai, e o passo volta depois, se ainda houver o que cobrar. */
function cartoesQueCaem(linhas: [string, Reg][]): [string, Reg][] {
  const donos = new Set(linhas.filter(([t, r]) => t === 'recebimento' && creditoLivre([r])).map(([, r]) => (r.cliente_id ?? banco().obter('cobranca', r.cobranca_id)?.cliente_id) as string))
  const mexidos = new Set(linhas.filter(([t]) => t === 'passo_regua').map(([, p]) => p.id))
  const atual = banco().decisao?.cartao_id
  return [...donos].flatMap((id) => banco().lerPor('passo_regua', 'cliente_id', id)).filter((p) => p.situacao === 'cartao' && !mexidos.has(p.id)).map((p) => {
    if (p.cartao_id && p.cartao_id !== atual) banco().cancelamentos.push({ cartao_ids: [p.cartao_id], motivo: 'O cliente tem crédito no escritório: abata ou devolva antes de cobrar.' })
    return ['passo_regua', { ...p, situacao: 'expirado' }]
  })
}

type LinhaPausa = Reg & Pausa
const ABERTAS = ['emitida', 'paga_parcial']
/** A pausa gravada só na cobrança (de antes da tabela, ou pela gravação genérica) é da pessoa: sem isto, a primeira pausa de outro dono a apagaria. */
function pausaSemDono(c: Reg, ps: readonly LinhaPausa[]): LinhaPausa[] {
  if (!c.regua_pausada_ate || ps.some((p) => dia(p.ate) === dia(c.regua_pausada_ate) && (p.dono === 'marca' || p.cobranca_id === c.id))) return []
  return [{ id: `pu-${c.id}`, cliente_id: c.cliente_id, cobranca_id: c.id, dono: 'pessoa', motivo: String(c.regua_pausa_motivo ?? 'sem motivo'), ref: null, ate: dia(c.regua_pausada_ate), encerrada_em: null }]
}
const doCliente = (cliente_id: string) => banco().lerPor('pausa_regua', 'cliente_id', cliente_id) as LinhaPausa[]
/** As pausas ainda não encerradas que tocam esta cobrança, vencidas ou não. */
export function pausasDe(c: Reg): LinhaPausa[] {
  const ps = doCliente(c.cliente_id)
  return [...ps, ...pausaSemDono(c, ps)].filter((p) => !p.encerrada_em && (p.dono === 'marca' || p.cobranca_id === c.id))
}
export const encerrarPausa = (p: LinhaPausa, por: string): [string, Reg] => ['pausa_regua', { ...p, encerrada_em: agora().toISOString(), encerrada_por: por }]
/**
 * `regua_pausada_ate` e o motivo são o resumo das pausas, para a tela: nenhuma operação os grava. Aqui eles se refazem em toda
 * cobrança que muda (a nova já nasce com a pausa do cliente) e nas que uma pausa mexida alcança.
 */
function comPausas(linhas: [string, Reg][]): [string, Reg][] {
  const mexidas = linhas.filter(([t]) => t === 'pausa_regua').map(([, p]) => p as LinhaPausa)
  const nelas = new Set(linhas.filter(([t]) => t === 'cobranca').map(([, c]) => c.id))
  // A que já vai nas linhas não se procura: a nova, que recebe a pausa da substituída, ainda não está no banco.
  const tocadas = mexidas.flatMap((p) => (p.dono === 'marca' ? banco().lerPor('cobranca', 'cliente_id', p.cliente_id) : nelas.has(p.cobranca_id) ? [] : [banco().obter('cobranca', p.cobranca_id)])).filter((c): c is Reg => !!c && ABERTAS.includes(c.situacao) && !nelas.has(c.id))
  const semDono: LinhaPausa[] = []
  const resumir = (c: Reg): Reg => {
    const gravadas = doCliente(c.cliente_id)
    // Uma linha mexida que mudou de cobrança (substituída, ou em acordo) já não é desta.
    const juntas = (antigas: LinhaPausa[]) => [...new Map([...gravadas, ...antigas, ...mexidas.filter((p) => p.cliente_id === c.cliente_id)].map((p) => [p.id, p])).values()]
    if (!ABERTAS.includes(c.situacao)) return { ...c, regua_pausada_ate: null, regua_pausa_motivo: c.situacao === 'em_acordo' ? 'acordo' : null, contestacao: contestacaoDe(juntas([]), c.id) }
    const antiga = mexidas.some((p) => p.id === `pu-${c.id}`) ? [] : pausaSemDono(c, gravadas)
    semDono.push(...antiga)
    const novas = juntas(antiga)
    const [p] = pausasQueValem(novas, c.id, hoje())
    return { ...c, regua_pausada_ate: p ? dia(p.ate) : null, regua_pausa_motivo: p?.motivo ?? null, contestacao: contestacaoDe(novas, c.id) }
  }
  const prontas = [...linhas, ...[...new Map(tocadas.map((c) => [c.id, c])).values()].map((c) => ['cobranca', c] as [string, Reg])].map(([t, l]) => (t === 'cobranca' ? [t, resumir(l)] : [t, l]) as [string, Reg])
  return [...prontas, ...semDono.map((p) => ['pausa_regua', p] as [string, Reg])]
}

/** Grava linhas e o evento numa transação só. Linha nova recebe id de quem chama. */
export function gravar(linhas: [string, Reg][], ev: { nome: string; ferramenta: string; texto: string; cliente_id?: string | null; ref?: string | null; dados?: Record<string, unknown> }) {
  const quando = agora().toISOString()
  linhas = comPausas([...linhas, ...cartoesQueCaem(linhas)])
  banco().transacao((tx) => {
    for (const [t, l] of linhas) tx.gravar(t, { criado_em: quando, ...l, atualizado_em: quando })
    registrarEvento(tx as never, contextoAtual(), { nome: ev.nome, ferramenta: ev.ferramenta, texto: ev.texto, cliente_id: ev.cliente_id ?? null, setor_id: SETOR, resultado_ref: ev.ref ?? null, argumentos_resumo: ev.dados })
  })
}

export function politica(): Reg {
  return banco().ler('politica_financeira').find((p) => !p.arquivado_em) ?? recusar('O escritório ainda não tem política financeira: configure o Financeiro.')
}
export const mesFechado = (comp: string) => banco().ler('fechamento_financeiro').some((f) => f.competencia === comp && f.situacao === 'fechado')
/** O mês de hoje, ou o primeiro ainda aberto depois dele. */
export function primeiroMesAberto(): string {
  let m = hoje().slice(0, 7)
  while (mesFechado(m)) m = somarMeses(m, 1)
  return m
}
export function exigirMesAberto(comp: string) {
  if (mesFechado(comp)) recusar(`A competência ${comp} está fechada. Reabra o mês com motivo.`, 'COMPETENCIA_FECHADA')
}
/** Aviso no sino da gestão do Financeiro, gravado junto com a operação. */
/** Cada ato de uma pessoa é um aviso novo: respondida, trocada e respondida de novo, a mesma dúvida avisa outra vez. */
export const avisoDaGestao = (a: { id: string; titulo: string; corpo: string; cliente_id: string | null; acao: Fila }): [string, Reg] => [
  'notificacao',
  { ...a, id: `${a.id}-${novoId('n')}`, destinatario_tipo: 'usuario', destinatario_ids: aprovadores().map((x) => x.id), setor_id: SETOR, categoria: 'financeiro', prioridade: 'alta', publicada_por_tipo: 'sistema', quando: 'agora' },
]
export const FILAS_FIN = { emitir: 'financeiro.emitir', aviso: 'financeiro.aviso', sobra: 'financeiro.cancelar_sobra', lote: 'financeiro.lote', nota: 'financeiro.nota', regua: 'financeiro.regua', rotina: 'financeiro.rotina', varrer: 'financeiro.varrer', reguaDiaria: 'financeiro.regua_diaria' } as const
export const pedir = (fila: string, dados: Record<string, unknown>) => pedirJob({ fila, dados: { escritorio_id: banco().escritorioId, ...dados }, prioridade: 20 })
export const historico = (c: Reg, texto: string) => [...((c.historico as unknown[]) ?? []), { quando: agora().toISOString(), texto }]

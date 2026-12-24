import { textoDoValor } from '@/components/kit/valor-editavel/tipos'
import type { ArgumentoCartao, Cartao } from '@/dados/tipos'
import type { CartaoAprovacao, Cliente } from '@/nucleo/modelo/entidades'
import { rotuloSetorCurto } from '@/nucleo/permissoes'
import { dataCurta, diaDoRegistro, diasEntre, HOJE, noDiaDoRegistro } from '@/telas/financeiro/dominio'
import { plural } from '@/lib/plural'
import type { SetorIntegrante } from '@/theme/tipos'

/**
 * Cartões de aprovação vistos fora do chat (central de aprovações, fase 6).
 * Funções puras sobre a linha de `cartao_aprovacao`: valem para os dois modos
 * (local e api), porque só leem o que o banco devolve.
 *
 * - `argumentosParaGuardar`: o produtor grava os argumentos de exibição junto
 *   da ação (`extras.argumentos_exibidos`), sem funções nem ícones;
 * - `argumentosDaLinha`: monta as linhas do cartão a partir do banco (os
 *   exibidos, com o valor atual da ação; senão, derivados da ação, só leitura);
 * - `linhaDoChat`: a linha do cartão que nasce numa conversa (não existe cartão sem linha);
 * - `quemDecide`: se a pessoa decide e, se não, quem (lista vazia = Gestor do setor e Administrador).
 */

type CartaoChat = Extract<Cartao, { tipo: 'aprovacao' }>

/** Tira funções (validar, prévia) e componentes (ícones): o que vai para o banco precisa virar JSON. */
function semFuncoes(v: unknown): unknown {
  if (typeof v === 'function') return undefined
  if (Array.isArray(v)) return v.map(semFuncoes)
  if (v && typeof v === 'object') {
    if ('$$typeof' in v) return undefined
    const saida: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      if (k === 'icone') continue
      const limpo = semFuncoes(x)
      if (limpo !== undefined) saida[k] = limpo
    }
    return saida
  }
  return v
}

/** Os argumentos de exibição prontos para `extras.argumentos_exibidos`. */
export function argumentosParaGuardar(args: ArgumentoCartao[]): ArgumentoCartao[] {
  return args.map((a) => semFuncoes(a) as ArgumentoCartao)
}

/* ---------- Da ação para linhas legíveis (quando o produtor não guardou as de exibição) ---------- */

const rotulosConhecidos: Record<string, string> = {
  competencia: 'Competência',
  vigencia: 'Vigência',
  regime: 'Regime',
  motivo: 'Motivo',
  canal: 'Canal',
  cliente: 'Cliente',
  clientes: 'Clientes',
  setor: 'Setor',
  nome: 'Nome',
  total: 'Total',
  valor: 'Valor',
  rotulo: 'O quê',
  uf: 'UF',
  cnaes: 'CNAEs',
  descricao: 'Descrição',
  observacao: 'Observação',
  vencimento: 'Vencimento',
  prazo: 'Prazo',
  quantidade: 'Quantidade',
}
/** Ids, hashes e o tipo da ação não aparecem para a pessoa. */
const oculta = (k: string) => k === 'tipo' || k === 'id' || k === 'ids' || /(_id|_ids|Id|Ids)$/.test(k) || /^hash/i.test(k)
const rotuloDaChave = (k: string) => {
  if (rotulosConhecidos[k]) return rotulosConhecidos[k]
  const t = k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}
function textoDe(k: string, v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null
  if (k === 'setor' && typeof v === 'string') return rotuloSetorCurto[v as SetorIntegrante] ?? v
  if (typeof v === 'string') return v
  if (typeof v === 'number') return v.toLocaleString('pt-BR')
  if (typeof v === 'boolean') return v ? 'sim' : 'não'
  if (Array.isArray(v) && v.every((x) => ['string', 'number'].includes(typeof x))) {
    if (!v.length) return null
    const mostra = v.slice(0, 6).map(String).join(', ')
    return v.length > 6 ? `${mostra} e mais ${v.length - 6}` : mostra
  }
  return null
}

function derivarDaAcao(acao: Record<string, unknown>, nomeCliente: (id: string) => string | undefined): ArgumentoCartao[] {
  const linhas: ArgumentoCartao[] = []
  for (const [k, v] of Object.entries(acao ?? {})) {
    if ((k === 'cliente_id' || k === 'clienteId') && typeof v === 'string') {
      const nome = nomeCliente(v)
      if (nome && !linhas.some((l) => l.rotulo === 'Cliente')) linhas.push({ rotulo: 'Cliente', valor: nome })
      continue
    }
    if (oculta(k)) continue
    const valor = textoDe(k, v)
    if (valor) linhas.push({ rotulo: rotuloDaChave(k), valor })
  }
  return linhas
}

/** Linhas do cartão a partir do banco: as de exibição (com o valor atual da ação) ou as derivadas da ação. */
export function argumentosDaLinha(c: CartaoAprovacao, nomeCliente: (id: string) => string | undefined): ArgumentoCartao[] {
  const exibidos = (c.extras?.argumentos_exibidos ?? c.extras?.argumentos_tela) as ArgumentoCartao[] | undefined
  if (Array.isArray(exibidos) && exibidos.length) {
    const acao = (c.argumentos ?? {}) as Record<string, unknown>
    // A correção feita em outro lugar (chat, sino) já aparece: o valor vem da ação guardada.
    return exibidos.map((a) => {
      if (!a.campo || !a.editavel || acao[a.campo] === undefined) return a
      const bruto = acao[a.campo] as ArgumentoCartao['bruto']
      return { ...a, bruto, valor: textoDoValor(a.editavel, bruto) || a.valor }
    })
  }
  return derivarDaAcao(c.argumentos as Record<string, unknown>, nomeCliente)
}

/* ---------- Setor, cliente, prazo ---------- */

/** Setor do cartão: o do integrante que pediu; no Financeiro, o da alçada. */
export function setorDaLinha(c: CartaoAprovacao): SetorIntegrante {
  const s = c.extras?.setor
  if (typeof s === 'string' && s in rotuloSetorCurto) return s as SetorIntegrante
  if (c.id.startsWith('s07-') || c.extras?.s07) return 'financeiro_escritorio'
  const gestor = c.pode_aprovar.find((p) => p.startsWith('gestor:'))?.slice(7)
  if (gestor && gestor in rotuloSetorCurto) return gestor as SetorIntegrante
  return 'geral'
}

export function clienteDaLinha(c: CartaoAprovacao): string | null {
  const a = (c.argumentos ?? {}) as Record<string, unknown>
  const v = c.extras?.cliente_id ?? a.cliente_id ?? a.clienteId
  return typeof v === 'string' && v ? v : null
}

const semSufixo = (n: string) => n.replace(/\s+(ME|EPP|Ltda\.?|EIRELI|S\/?A|MEI)$/i, '').trim()

/** Cliente de um cartão que nasceu numa conversa: pelo argumento "Cliente" (ou "Empresa") ou pelo nome no resumo. */
export function clienteDoTexto(cartao: Pick<CartaoChat, 'resumo' | 'argumentos'>, clientes: Pick<Cliente, 'id' | 'nome'>[]): string | null {
  const doArg = cartao.argumentos?.find((a) => /^(cliente|empresa)$/i.test(a.rotulo))?.valor
  const textos = [doArg, cartao.resumo].filter(Boolean) as string[]
  for (const t of textos) {
    const achado = clientes.find((c) => t.includes(c.nome)) ?? clientes.find((c) => semSufixo(c.nome).length > 4 && t.includes(semSufixo(c.nome)))
    if (achado) return achado.id
  }
  return null
}

const maisDias = (dia: string, n: number) => new Date(Date.parse(`${dia}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)

/** O dia que o texto do produtor quer dizer ("expira em 2 dias", "48 h", "25/11/2026"), contado do dia em que o cartão nasceu. */
function diaDoTexto(texto: string, nasceu: string): string | null {
  const dia = nasceu.slice(0, 10)
  const data = /\b(\d{2})\/(\d{2})(?:\/(\d{4}))?/.exec(texto)
  if (data) {
    const lido = `${data[3] ?? dia.slice(0, 4)}-${data[2]}-${data[1]}`
    // Sem o ano, uma data já passada é a do ano que vem.
    return data[3] || lido >= dia ? lido : `${Number(dia.slice(0, 4)) + 1}${lido.slice(4)}`
  }
  const n = Number(/(\d+)\s*(?:dia|h\b)/.exec(texto)?.[1] ?? NaN)
  if (/\d+\s*dia/.test(texto)) return maisDias(dia, n)
  if (/amanhã/.test(texto)) return maisDias(dia, 1)
  if (/\d+\s*h\b/.test(texto)) return maisDias(dia, Math.floor((Number(nasceu.slice(11, 13)) + n) / 24))
  return /hoje/.test(texto) ? dia : null
}

/** Até que dia o cartão vale: a data guardada ou a do texto do produtor. Nada, quando ele não tem validade. */
function validade(c: CartaoAprovacao): string | null {
  if (c.expira_em) return diaDoRegistro(c.expira_em)
  return typeof c.extras?.expira === 'string' ? diaDoTexto(c.extras.expira, noDiaDoRegistro(c.criado_em)) : null
}

/** A validade passou? Compara com o dia da demonstração: não há relógio que mude o estado do cartão sozinho. */
export function vencido(c: CartaoAprovacao): boolean {
  const dia = validade(c)
  return !!dia && dia < HOJE
}

/** Ainda espera alguém: pendente e dentro da validade. */
export const esperaDecisao = (c: CartaoAprovacao): boolean => c.status === 'pendente' && !vencido(c)

/** "expira em 2 dias": o texto que o produtor guardou ou a conta a partir da data. */
export function expiraDaLinha(c: CartaoAprovacao): string | undefined {
  if (typeof c.extras?.expira === 'string') return c.extras.expira
  const dia = validade(c)
  if (!dia) return undefined
  const n = diasEntre(HOJE, dia)
  return n <= 0 ? 'expira hoje' : `expira em ${plural(n, 'dia', 'dias')}`
}

/* ---------- Como terminou ---------- */

/**
 * A frase do cartão que já não espera ninguém: cancelado (com o motivo), vencido, trocado por outro ou decidido por
 * outra pessoa (quem e quando). Nada, quando ainda espera ou quando foi a própria pessoa que decidiu.
 */
export function fimDaLinha(c: CartaoAprovacao | undefined, quem: { id: string; nome: string }): { texto: string; aprovado?: boolean; novo?: string } | null {
  if (!c || esperaDecisao(c)) return null
  if (c.status === 'pendente') return { texto: 'Passou do prazo sem decisão: nada foi feito' }
  const novo = c.extras?.substituido_por
  if (c.status === 'cancelado') return typeof novo === 'string' ? { texto: 'Substituído por outro cartão', novo } : { texto: `Cancelado${c.comentario ? `: ${c.comentario}` : ''}` }
  if (c.status === 'expirado') return { texto: 'Passou do prazo sem decisão: nada foi feito' }
  const nome = String(c.extras?.decidido_por_nome ?? c.decidido_por ?? 'outra pessoa')
  if (c.decidido_por === quem.id || nome === quem.nome) return null
  const quando = c.decidido_em ? noDiaDoRegistro(c.decidido_em) : ''
  const aprovado = c.status !== 'recusado'
  return { texto: `${aprovado ? 'Aprovado' : 'Recusado'} por ${nome}${quando ? ` em ${dataCurta(quando.slice(0, 10))}, às ${quando.slice(11, 16)}` : ''}${c.status === 'editado_e_aprovado' ? ', com correção' : ''}`, aprovado }
}

/* ---------- Quem decide ---------- */

/** Cartões que o cliente decide no app (lote de pagamento do BPO): esperam o cliente, não o escritório. */
export const decideOCliente = (c: Pick<CartaoAprovacao, 'ferramenta'>) => c.ferramenta === 'pagamento_lote.aprovar'

/**
 * Pode decidir este cartão? Lista vazia: Gestor do setor e Administrador. Com
 * lista: o id ou o nome da pessoa, `administrador` ou `gestor:<setor>`.
 */
export function podeAprovarCartao(c: Pick<CartaoAprovacao, 'pode_aprovar'> & { setor: string }, u: { id: string; nome: string; papel: string }, gere: readonly string[]): boolean {
  const admin = u.papel === 'administrador'
  if (!c.pode_aprovar.length) return admin || gere.includes(c.setor)
  return c.pode_aprovar.some((p) => p === u.id || p === u.nome || (p === 'administrador' && admin) || (p.startsWith('gestor:') && (admin || gere.includes(p.slice(7)))))
}

/** O setor na frase "o Gestor …": os que não são "do". */
const doSetor: Partial<Record<SetorIntegrante, string>> = { notas: 'das Notas', consultor: 'da Consultoria', gestao_atendimento: 'de Gestão e Atendimento', financeiro_escritorio: 'do Financeiro', bpo_financeiro: 'do BPO', bpo_pagar: 'do BPO', bpo_receber: 'do BPO', bpo_conciliacao: 'do BPO', bpo_gerencial: 'do BPO' }

/** "a", "a ou b", "a, b ou c". */
const juntaOu = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ou ${xs[xs.length - 1]}`)

/**
 * A pessoa decide este cartão? Nada, quando sim; senão, a frase que o cartão mostra no lugar dos botões.
 * O do Assistente é de quem conversou com ele (o da demonstração, de quem estiver olhando).
 */
export function quemDecide(c: CartaoAprovacao, u: { id: string; nome: string; papel: string }, gere: readonly string[], nomeDaPessoa: (id: string) => string | undefined = () => undefined): string | null {
  if (decideOCliente(c)) return 'Só o cliente pode decidir, no app.'
  const setor = setorDaLinha(c)
  if (c.extras?.setor === 'geral' && !c.pode_aprovar.length && (!c.usuario_dono_id || c.usuario_dono_id === u.id)) return null
  if (podeAprovarCartao({ pode_aprovar: c.pode_aprovar, setor }, u, gere)) return null
  const gestor = (s: string) => `o Gestor ${doSetor[s as SetorIntegrante] ?? `do ${rotuloSetorCurto[s as SetorIntegrante] ?? s}`}`
  const quem = c.pode_aprovar.length
    ? [...new Set(c.pode_aprovar.filter((p) => p !== 'administrador').map((p) => (p.startsWith('gestor:') ? gestor(p.slice(7)) : (nomeDaPessoa(p) ?? p)))), ...(c.pode_aprovar.some((p) => p === 'administrador' || p.startsWith('gestor:')) ? ['o Administrador'] : [])]
    : [...(setor === 'geral' ? [] : [gestor(setor)]), 'o Administrador']
  return `Só ${juntaOu(quem)} pode decidir.`
}

/* ---------- O cartão que nasce na conversa ---------- */

/**
 * A linha do cartão que o integrante deixou numa conversa (aprovação, ou aviso que pede decisão). Todo cartão com
 * decisão tem linha: é ela que diz quem decide, até quando e como terminou.
 */
export function linhaDoChat(c: Cartao, de: { conversa: string; setor: SetorIntegrante; dono?: string | null }, clientes: Pick<Cliente, 'id' | 'nome'>[]): Omit<CartaoAprovacao, 'escritorio_id' | 'criado_em' | 'atualizado_em'> | null {
  const doAviso = c.tipo === 'aviso' ? c.aviso : null
  const pedido = c.tipo === 'aprovacao' ? c : doAviso?.decisao
  if (!pedido) return null
  const resumo = 'resumo' in pedido ? pedido.resumo : pedido.texto
  const argumentos: ArgumentoCartao[] = c.tipo === 'aprovacao' ? (c.argumentos ?? []) : [...(doAviso?.fiz ? [{ rotulo: 'Fiz', valor: doAviso.fiz }] : []), ...(doAviso?.informacao ? [{ rotulo: 'Informação', valor: doAviso.informacao }] : [])]
  return {
    id: c.id,
    ferramenta: 'aprovacao.decidir',
    argumentos: {},
    resumo_humano: resumo,
    pedido_por_tipo: 'integrante',
    pedido_por_id: de.conversa.startsWith('time:') ? de.conversa.slice(5) : null,
    usuario_dono_id: de.dono ?? null,
    pode_aprovar: [],
    status: 'pendente',
    expira_em: null,
    extras: { conversa: de.conversa, setor: doAviso?.setor ?? de.setor, cliente_id: clienteDoTexto({ resumo, argumentos }, clientes), argumentos_exibidos: argumentosParaGuardar(argumentos), expira: pedido.expiraEm ?? null, lote: pedido.lote ?? null },
  }
}

/* ---------- Abrir a central de qualquer lugar (e por link) ---------- */

/** O que a central mostra ao abrir: um cartão em foco, um setor ou um cliente. */
export interface FiltroAprovacoes {
  cartao?: string
  setor?: string
  cliente?: string
}

export const EVENTO_ABRIR_APROVACOES = 'heild:abrir-aprovacoes'

/** Abre a central de aprovações (sino, aviso da Home, chat, toasts), já filtrada se pedir. */
export const abrirAprovacoes = (filtro: FiltroAprovacoes = {}) => window.dispatchEvent(new CustomEvent<FiltroAprovacoes>(EVENTO_ABRIR_APROVACOES, { detail: filtro }))

/**
 * Parâmetro `aprovacoes` do endereço (`#/inicio?aprovacoes=todas`):
 * `todas`, `setor:fiscal`, `cliente:c1` ou o id do cartão em foco.
 */
export function filtroDoParametro(v: string | null | undefined): FiltroAprovacoes | null {
  if (!v) return null
  if (v === 'todas') return {}
  if (v.startsWith('setor:')) return { setor: v.slice(6) }
  if (v.startsWith('cliente:')) return { cliente: v.slice(8) }
  return { cartao: v }
}

export function parametroDoFiltro(f: FiltroAprovacoes): string {
  return f.cartao ?? (f.setor ? `setor:${f.setor}` : f.cliente ? `cliente:${f.cliente}` : 'todas')
}

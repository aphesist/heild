import type { Id, NomeTabela, Registro } from '../modelo/entidades'

/**
 * Diário de uma ação: o que ela gravou, linha por linha, com o antes e o depois.
 * É o que o "Desfazer" devolve: as linhas como estavam, nunca a edição refeita ao
 * contrário (que muda só o campo clicado e deixa o resto do que a ação levou junto).
 * O evento fica de fora: histórico não se desfaz, ganha o registro do desfazer.
 */
export interface Mudanca {
  tabela: NomeTabela
  id: Id
  /** Sem `antes`, a ação criou a linha; sem `depois`, tirou. */
  antes?: Registro
  depois?: Registro
  /** A ferramenta que gravou (do evento): é ela que confere a permissão ao desfazer. */
  ferramenta?: string
  /** Estado de tela: o que a tela mostrava sem nada gravado. Vale para a linha nova e para a entrada nova de um mapa. */
  inicial?: unknown
  /** Grupos que a linha ainda não tinha e a tela mostrava com o padrão (ver `OpcoesEscrita.padrao`). */
  padrao?: Record<string, unknown>
  /** O cliente do evento da ação: o estado de tela não diz de quem é, e o registro do desfazer precisa dizer. */
  cliente_id?: Id | null
}

const vazio = (v: unknown) => (v ?? null) === null
const RETOQUES = Symbol.for('heild:retoques')
/**
 * Mapa vazio de retoques por cima de um padrão (`guias`, por id: o que a pessoa mudou em cada guia). Usado no
 * valor inicial de um estado de tela, diz que a entrada nova parte de `{}`: cada campo dela é uma mudança à parte,
 * e desfazer um não esbarra no outro.
 */
export const retoques = <T>(): Record<string, T> => Object.defineProperty({}, RETOQUES, { value: true })
const ehRetoques = (v: unknown) => objeto(v) && RETOQUES in v
const comMarca = <T extends object>(novo: T, ...de: unknown[]): T => (de.some(ehRetoques) ? Object.defineProperty(novo, RETOQUES, { value: true }) : novo)

/** Do que a tela mostrava, só o que ainda não estava gravado, em qualquer profundidade. */
function oQueFaltava(mostrava: unknown, gravado: unknown): unknown {
  if (vazio(gravado)) return mostrava
  if (!objeto(mostrava) || !objeto(gravado)) return undefined
  const partes = Object.entries(mostrava).flatMap(([k, v]) => {
    const falta = oQueFaltava(v, gravado[k])
    return falta === undefined ? [] : [[k, falta] as const]
  })
  return partes.length ? comMarca(Object.fromEntries(partes), mostrava) : undefined
}
/** Junta o que a tela mostrava em duas gravações da mesma ação: vale a primeira. */
function vale(primeira: unknown, depois: unknown): unknown {
  if (primeira === undefined) return depois
  if (!objeto(primeira) || !objeto(depois)) return primeira
  return comMarca(Object.fromEntries([...new Set([...Object.keys(primeira), ...Object.keys(depois)])].map((k) => [k, vale(primeira[k], depois[k])])), primeira, depois)
}

export class Diario {
  private porLinha = new Map<string, Mudanca>()
  private cliente: Id | null = null

  anotar(tabela: NomeTabela, id: Id, antes: Registro | undefined, depois: Registro | undefined) {
    if (tabela === 'evento') {
      const e = depois as (Registro & { resultado_ref?: string | null; ferramenta?: string; cliente_id?: Id | null }) | undefined
      this.cliente ??= e?.cliente_id ?? null
      for (const m of this.porLinha.values()) if (e?.resultado_ref === m.id && !m.ferramenta) m.ferramenta = e.ferramenta
      return
    }
    const chave = `${tabela}:${id}`
    const ja = this.porLinha.get(chave)
    if (ja) ja.depois = depois
    else this.porLinha.set(chave, { tabela, id, antes, depois })
  }

  /**
   * A ação pode gravar a mesma chave várias vezes: vale o que a tela mostrava antes da primeira. As seguintes só
   * acrescentam a entrada que ainda não existia (`gravado` é o valor de antes desta escrita).
   */
  anotarInicial(tabela: NomeTabela, id: Id, inicial: unknown, gravado: unknown) {
    const m = this.porLinha.get(`${tabela}:${id}`)
    if (!m) return
    m.inicial = m.inicial === undefined ? inicial : vale(m.inicial, oQueFaltava(inicial, gravado))
  }

  /** O mesmo para os grupos de uma linha (as configurações do escritório): só o que ela não tinha antes desta escrita. */
  anotarPadrao(tabela: NomeTabela, id: Id, padrao: Record<string, unknown>, gravado: unknown) {
    const m = this.porLinha.get(`${tabela}:${id}`)
    if (m?.antes) m.padrao = (vale(m.padrao, oQueFaltava(padrao, gravado)) ?? m.padrao) as Record<string, unknown> | undefined
  }

  juntar(outro: Diario) {
    for (const m of outro.porLinha.values()) {
      const chave = `${m.tabela}:${m.id}`
      const ja = this.porLinha.get(chave)
      if (ja) {
        ja.depois = m.depois
        ja.ferramenta ??= m.ferramenta
        if (m.inicial !== undefined) this.anotarInicial(m.tabela, m.id, m.inicial, (m.antes as { valor?: unknown } | undefined)?.valor)
        if (m.padrao) this.anotarPadrao(m.tabela, m.id, m.padrao, undefined)
      } else this.porLinha.set(chave, { ...m })
    }
    this.cliente ??= outro.cliente
  }

  get mudancas(): Mudanca[] {
    return [...this.porLinha.values()].filter((m) => m.antes !== m.depois).map((m) => ({ ...m, cliente_id: this.cliente }))
  }
}

export const igual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return (a ?? null) === (b ?? null)
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => igual(x, b[i]))
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => igual(x[k], y[k]))
}

export class MudouDepois extends Error {
  /** `saiu`: o que a ação mexeu foi excluído depois, e não há mais campo para acertar. */
  constructor(saiu = false) {
    super(saiu ? 'Isto foi excluído depois. Não há mais o que desfazer aqui.' : 'Isto mudou de novo depois. Para não perder a mudança mais nova, acerte pelo próprio campo.')
  }
}

/** O carimbo de quando mudou e a marca de quem leu não são conteúdo: não contam como mudança de outra pessoa. */
const NAO_E_CONTEUDO = new Set(['atualizado_em', 'lida_por', 'lidoPor'])
const conteudo = (v: unknown) => (objeto(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !NAO_E_CONTEUDO.has(k))) : v)
export const mesmoConteudo = (a: unknown, b: unknown) => igual(conteudo(a), conteudo(b))

const objeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const comId = (xs: unknown[]) => xs.every((x) => objeto(x) && typeof x.id === 'string')

/**
 * Sacolas de campos independentes, que podem nascer com a primeira edição: sobrar
 * um campo é seguro. Um grupo que a tela lê inteiro não entra aqui: quem grava diz
 * o que ela mostrava antes (`padrao`, em `atualizar`), ou o desfazer recusa.
 */
const SACOLAS = new Set(['extras', 'configuracao', 'entrega', 's09', 'papeis'])

/**
 * Tira de `atual` só o que levou de `antes` a `depois`. Se nada mudou no meio, o
 * resultado é o próprio `antes`; o que outra edição mudou depois continua. Quando as
 * duas mexeram no mesmo ponto, recusa: desfazer não apaga a mudança mais nova.
 */
export function semAMudanca(antes: unknown, depois: unknown, atual: unknown, grupo = ''): unknown {
  if (igual(atual, depois)) return antes
  if (igual(antes, depois)) return atual
  // A sacola nasceu com a ação: olha por dentro, e some se nada sobrar.
  if ((antes ?? null) === null && objeto(depois) && objeto(atual) && SACOLAS.has(grupo)) {
    const r = semAMudanca({}, depois, atual, grupo) as Record<string, unknown>
    return Object.keys(r).length ? r : antes
  }
  if (objeto(antes) && objeto(depois) && objeto(atual)) {
    const r: Record<string, unknown> = { ...atual }
    for (const k of new Set([...Object.keys(antes), ...Object.keys(depois)])) {
      if (k === 'atualizado_em' || (igual(antes[k], depois[k]) && k in antes === k in depois)) continue
      // Contador de versão que as duas ações subiram: também não é conteúdo, e versão não volta.
      if (k === 'versao' && typeof atual[k] === 'number' && !igual(atual[k], depois[k])) continue
      let v: unknown
      try {
        v = semAMudanca(antes[k], depois[k], atual[k], k)
      } catch (e) {
        // A marca de leitura volta quando dá; quando não dá, não é motivo para recusar.
        if (!NAO_E_CONTEUDO.has(k)) throw e
        v = atual[k]
      }
      if (v === undefined && !(k in antes)) delete r[k]
      else r[k] = v
    }
    return r
  }
  if (Array.isArray(antes) && Array.isArray(depois) && Array.isArray(atual)) return listaSemAMudanca(antes, depois, atual)
  throw new MudouDepois()
}

/** A ação que só trocou a ordem: os itens dela voltam à ordem de antes, nos lugares que ocupam hoje. */
function ordemDeAntes(antes: unknown[], depois: unknown[], r: unknown[]): unknown[] {
  const id = (x: unknown) => (x as { id: string }).id
  const nosTres = new Set(antes.map(id).filter((i) => depois.some((x) => id(x) === i) && r.some((x) => id(x) === i)))
  const ordem = (xs: unknown[]) => xs.map(id).filter((i) => nosTres.has(i))
  const [a, d, t] = [ordem(antes), ordem(depois), ordem(r)]
  if (igual(a, d) || igual(a, t)) return r
  if (!igual(d, t)) throw new MudouDepois()
  let i = 0
  return r.map((x) => {
    if (!nosTres.has(id(x))) return x
    const daVez = a[i++]
    return r.find((y) => id(y) === daVez)
  })
}

/**
 * O que nasceu aos pedaços: a entrada de um mapa (um fluxo por número), o grupo que estava nulo (o rascunho) ou o
 * grupo de configurações que a linha ainda não tinha (o silêncio dos avisos). A comparação
 * parte do que a tela mostrava ali (`inicial`), só no que a ação criou: o que alguém tirou antes não volta.
 */
export function comOQueMostrava(antes: unknown, depois: unknown, inicial: unknown): unknown {
  if (vazio(antes)) return vazio(depois) || inicial === undefined ? antes : objeto(inicial) ? comOQueMostrava(inicial, depois, inicial) : inicial
  if (!objeto(antes) || !objeto(depois) || !objeto(inicial)) return antes
  const r = { ...antes }
  for (const k of Object.keys(depois)) {
    const v = comOQueMostrava(antes[k], depois[k], inicial[k] ?? (ehRetoques(inicial) ? {} : undefined))
    if (v !== antes[k]) r[k] = v
  }
  return r
}

/** O que voltou a ser o que a tela mostrava deixa de estar gravado, como era antes. */
export function semOQueMostrava(volta: unknown, antes: unknown, base: unknown): unknown {
  if (vazio(antes)) return igual(volta, base) ? antes : volta
  if (!objeto(volta) || !objeto(antes) || !objeto(base)) return volta
  return Object.fromEntries(
    Object.entries(volta)
      .map(([k, v]) => [k, k in base ? semOQueMostrava(v, antes[k], base[k]) : v] as const)
      .filter(([k, v]) => v !== undefined || k in antes),
  )
}

/** Onde o item `i` de `antes` volta em `r`: logo depois do vizinho que vinha antes dele e ainda está lá. */
function lugarDeAntes(antes: unknown[], i: number, r: unknown[]): number {
  const id = (x: unknown) => (x as { id: string }).id
  for (let k = i - 1; k >= 0; k--) {
    const j = r.findIndex((y) => id(y) === id(antes[k]))
    if (j >= 0) return j + 1
  }
  return 0
}

function listaSemAMudanca(antes: unknown[], depois: unknown[], atual: unknown[]): unknown[] {
  if (comId([...antes, ...depois, ...atual])) {
    const de = (xs: unknown[]) => new Map(xs.map((x) => [(x as { id: string }).id, x]))
    const [a, d, t] = [de(antes), de(depois), de(atual)]
    const r = atual.flatMap((x) => {
      const id = (x as { id: string }).id
      // Item que a ação criou: sai, a não ser que alguém já tenha mexido nele.
      if (!a.has(id) && d.has(id)) {
        if (!mesmoConteudo(x, d.get(id))) throw new MudouDepois()
        return []
      }
      return a.has(id) && d.has(id) ? [semAMudanca(a.get(id), d.get(id), x)] : [x]
    })
    // Quem a ação tirou volta ao lugar; quem mudou e saiu depois não tem mais onde desfazer.
    antes.forEach((x, i) => {
      const id = (x as { id: string }).id
      if (t.has(id)) return
      if (!d.has(id)) r.splice(lugarDeAntes(antes, i, r), 0, x)
      else if (!igual(x, d.get(id))) throw new MudouDepois(true)
    })
    return ordemDeAntes(antes, depois, r)
  }
  const r = [...atual]
  if (antes.length === depois.length) {
    antes.forEach((x, i) => {
      if (igual(x, depois[i])) return
      // O item pode ter mudado de posição: acha pelo que a ação deixou nele.
      const j = igual(r[i], depois[i]) ? i : r.findIndex((y) => igual(y, depois[i]))
      if (j >= 0) r[j] = x
      else if (atual.length === depois.length) r[i] = semAMudanca(x, depois[i], r[i])
      else throw new MudouDepois()
    })
    return r
  }
  for (const x of depois.filter((x) => !antes.some((y) => igual(x, y)))) {
    const j = r.findIndex((y) => igual(x, y))
    if (j < 0) throw new MudouDepois()
    r.splice(j, 1)
  }
  antes.forEach((x, i) => {
    if (!depois.some((y) => igual(x, y)) && !r.some((y) => igual(x, y))) r.splice(i, 0, x)
  })
  return r
}

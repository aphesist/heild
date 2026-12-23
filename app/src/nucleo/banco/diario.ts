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
  /** Estado de tela gravado pela primeira vez: o valor que a tela mostrava antes. */
  inicial?: unknown
}

export class Diario {
  private porLinha = new Map<string, Mudanca>()

  anotar(tabela: NomeTabela, id: Id, antes: Registro | undefined, depois: Registro | undefined) {
    if (tabela === 'evento') {
      const e = depois as (Registro & { resultado_ref?: string | null; ferramenta?: string }) | undefined
      for (const m of this.porLinha.values()) if (e?.resultado_ref === m.id && !m.ferramenta) m.ferramenta = e.ferramenta
      return
    }
    const chave = `${tabela}:${id}`
    const ja = this.porLinha.get(chave)
    if (ja) ja.depois = depois
    else this.porLinha.set(chave, { tabela, id, antes, depois })
  }

  anotarInicial(tabela: NomeTabela, id: Id, inicial: unknown) {
    const m = this.porLinha.get(`${tabela}:${id}`)
    if (m && !m.antes) m.inicial = inicial
  }

  juntar(outro: Diario) {
    for (const m of outro.porLinha.values()) {
      const chave = `${m.tabela}:${m.id}`
      const ja = this.porLinha.get(chave)
      if (ja) ja.depois = m.depois
      else this.porLinha.set(chave, { ...m })
    }
  }

  get mudancas(): Mudanca[] {
    return [...this.porLinha.values()].filter((m) => m.antes !== m.depois)
  }
}

const igual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return (a ?? null) === (b ?? null)
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => igual(x, b[i]))
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => igual(x[k], y[k]))
}

export class MudouDepois extends Error {
  constructor() {
    super('Isto mudou de novo depois. Para não perder a mudança mais nova, acerte pelo próprio campo.')
  }
}

const objeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const comId = (xs: unknown[]) => xs.every((x) => objeto(x) && typeof x.id === 'string')

/**
 * Tira de `atual` só o que levou de `antes` a `depois`. Se nada mudou no meio, o
 * resultado é o próprio `antes`; o que outra edição mudou depois continua. Quando as
 * duas mexeram no mesmo ponto, recusa: desfazer não apaga a mudança mais nova.
 */
export function semAMudanca(antes: unknown, depois: unknown, atual: unknown): unknown {
  if (igual(atual, depois)) return antes
  if (igual(antes, depois)) return atual
  if (objeto(antes) && objeto(depois) && objeto(atual)) {
    const r: Record<string, unknown> = { ...atual }
    for (const k of new Set([...Object.keys(antes), ...Object.keys(depois)])) {
      if (igual(antes[k], depois[k])) continue
      const v = semAMudanca(antes[k], depois[k], atual[k])
      if (v === undefined && !(k in antes)) delete r[k]
      else r[k] = v
    }
    return r
  }
  if (Array.isArray(antes) && Array.isArray(depois) && Array.isArray(atual)) return listaSemAMudanca(antes, depois, atual)
  throw new MudouDepois()
}

function listaSemAMudanca(antes: unknown[], depois: unknown[], atual: unknown[]): unknown[] {
  if (comId([...antes, ...depois, ...atual])) {
    const de = (xs: unknown[]) => new Map(xs.map((x) => [(x as { id: string }).id, x]))
    const [a, d, t] = [de(antes), de(depois), de(atual)]
    const r = atual.flatMap((x) => {
      const id = (x as { id: string }).id
      if (!a.has(id) && d.has(id)) return []
      return a.has(id) && d.has(id) ? [semAMudanca(a.get(id), d.get(id), x)] : [x]
    })
    // Quem a ação tirou volta ao lugar; quem mudou e saiu depois não tem mais onde desfazer.
    antes.forEach((x, i) => {
      const id = (x as { id: string }).id
      if (t.has(id)) return
      if (!d.has(id)) r.splice(i, 0, x)
      else if (!igual(x, d.get(id))) throw new MudouDepois()
    })
    return r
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

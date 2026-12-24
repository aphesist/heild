import type { Id, NomeTabela, Registro } from '../modelo/entidades'
import { atoDepois } from './consumo'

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

export const vazio = (v: unknown) => (v ?? null) === null
const RETOQUES = Symbol.for('heild:retoques')
/**
 * Mapa vazio de retoques por cima de um padrão (`guias`, por id: o que a pessoa mudou em cada guia). Usado no
 * valor inicial de um estado de tela, diz que a entrada nova parte de `{}`, em qualquer profundidade: cada campo dela
 * é uma mudança à parte, e desfazer um não esbarra no outro.
 */
export const retoques = <T>(): Record<string, T> => Object.defineProperty({}, RETOQUES, { value: true })
export const ehRetoques = (v: unknown) => objeto(v) && RETOQUES in v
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

/** Já iguais no conteúdo: têm também as mesmas chaves, em qualquer nível? Chave ausente e chave vazia são estados diferentes. */
function mesmasChaves(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.every((x, i) => mesmasChaves(x, b[i]))
  if (!objeto(a) || !objeto(b)) return a === b || !(vazio(a) && vazio(b))
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => mesmasChaves(a[k], b[k]))
}

/** A ação que não mudou conteúdo, só pôs ou tirou uma chave vazia: a chave volta a estar como era. */
function devolverChaves(antes: unknown, depois: unknown, atual: unknown): unknown {
  if (!objeto(antes) || !objeto(depois) || !objeto(atual) || mesmasChaves(antes, depois)) return atual
  const r: Record<string, unknown> = { ...atual }
  for (const k of new Set([...Object.keys(antes), ...Object.keys(depois)])) {
    if (objeto(depois[k])) r[k] = devolverChaves(antes[k], depois[k], r[k])
    else if (vazio(depois[k]) && vazio(r[k])) {
      if (k in antes) r[k] = antes[k]
      else delete r[k]
    }
  }
  return r
}

export class MudouDepois extends Error {
  /** `saiu`: o que a ação mexeu foi excluído depois, e não há mais campo para acertar. */
  readonly saiu: boolean
  /** As partes que mudaram, quando dá para dizer quais. */
  readonly partes: Ficou[]
  /** O ato que consumiu a edição ("publicado", "enviado"). */
  readonly ato?: string
  /** Por onde se chega ao que mudou, de fora para dentro: é com ele que a recusa diz o campo. */
  readonly caminho: string[] = []
  constructor(saiu = false, partes: Ficou[] = [], ato?: string) {
    super(saiu ? 'Isto foi excluído depois, então nada voltou.' : 'Isto mudou de novo depois, então nada voltou. Acerte pelo próprio campo.')
    this.saiu = saiu
    this.partes = partes
    this.ato = ato
  }
}

/** O carimbo de quando mudou e a marca de quem leu não são conteúdo: não contam como mudança de outra pessoa. */
const NAO_E_CONTEUDO = new Set(['atualizado_em', 'lida_por', 'lidoPor'])
const conteudo = (v: unknown) => (objeto(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !NAO_E_CONTEUDO.has(k))) : v)
export const mesmoConteudo = (a: unknown, b: unknown) => igual(conteudo(a), conteudo(b))

export const objeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const comId = (xs: unknown[]) => xs.every((x) => objeto(x) && typeof x.id === 'string')

/**
 * Sacolas de campos independentes, que podem nascer com a primeira edição: sobrar
 * um campo é seguro. Um grupo que a tela lê inteiro não entra aqui: quem grava diz
 * o que ela mostrava antes (`padrao`, em `atualizar`), ou o desfazer recusa.
 */
export const SACOLAS = new Set(['extras', 'configuracao', 'entrega', 's09', 'papeis'])

/** O que ficou como está, porque mudou (ou saiu) depois da ação. */
export interface Ficou {
  /** A chave da entrada no mapa, ou o id do item na lista. */
  chave: string
  item: unknown
  saiu: boolean
  ato?: string
  caminho?: string[]
}
export interface Volta {
  valor: unknown
  /** Quantas coisas voltaram ao que eram. */
  voltou: number
  ficaram: Ficou[]
}
interface ComoVoltar {
  /** A ação é uma coisa só: ou volta inteira, ou não volta. */
  inteiro?: boolean
  /** Onde um mapa tem entradas independentes (o estado de tela); numa linha de tabela, a linha é uma coisa só. */
  mapas?: boolean
}

/**
 * A ação passou uma escolha de um lugar para o outro (o contato principal: um deixa de ser, outro passa a ser).
 * Devolver só um lado deixaria dois escolhidos, ou nenhum.
 */
export function escolhaUnica(pares: [unknown, unknown][]): boolean {
  const [ligou, desligou] = [new Set<string>(), new Set<string>()]
  for (const [a, d] of pares)
    if (objeto(a) && objeto(d)) for (const k of Object.keys({ ...a, ...d })) if (!!a[k] !== !!d[k] && [a[k], d[k]].every((v) => vazio(v) || typeof v === 'boolean')) (d[k] ? ligou : desligou).add(k)
  return [...ligou].some((k) => desligou.has(k))
}

/** Quantas coisas a ação mudou: entrada de mapa e item de lista contam um a um; os campos de uma coisa só contam como uma. */
function quantas(antes: unknown, depois: unknown, como: ComoVoltar): number {
  if (como.inteiro) return 1
  if (objeto(antes) && objeto(depois)) {
    const mudou = [...new Set([...Object.keys(antes), ...Object.keys(depois)])].filter((k) => !NAO_E_CONTEUDO.has(k) && !igual(antes[k], depois[k]))
    const mapa = como.mapas && mudou.every((k) => [antes[k], depois[k]].every((v) => vazio(v) || objeto(v))) && !escolhaUnica(mudou.map((k) => [antes[k], depois[k]]))
    if (mapa || mudou.length === 1) return Math.max(1, mudou.reduce((s, k) => s + quantas(antes[k], depois[k], como), 0))
    return 1
  }
  if (Array.isArray(antes) && Array.isArray(depois) && comId([...antes, ...depois])) {
    const de = (xs: unknown[]) => new Map(xs.map((x) => [(x as { id: string }).id, x]))
    const [a, d] = [de(antes), de(depois)]
    return Math.max(1, [...new Set([...a.keys(), ...d.keys()])].filter((id) => !igual(a.get(id), d.get(id))).length)
  }
  return 1
}

const parada = (atual: unknown): Volta => ({ valor: atual, voltou: 0, ficaram: [] })
/** Junta as partes: se nada voltou e algo ficou, a recusa sobe para quem contém. */
function fechar(v: Volta): Volta {
  if (!v.voltou && v.ficaram.length) {
    const e = new MudouDepois(v.ficaram.every((x) => x.saiu), v.ficaram, v.ficaram.find((x) => x.ato)?.ato)
    if (v.ficaram.length === 1) e.caminho.push(...(v.ficaram[0].caminho ?? []))
    throw e
  }
  return v
}

/**
 * Devolve o que a ação levou de `antes` a `depois`, em cima do que está valendo (`atual`):
 *   - o que ainda está como a ação deixou volta;
 *   - o que já voltou sozinho ao valor de antes não é conflito;
 *   - o que mudou depois para outra coisa fica como está, e sai em `ficaram`;
 *   - se nada pode voltar, lança `MudouDepois`.
 * Item de lista com id e entrada de mapa são independentes; os campos de um mesmo item, não: ou voltam juntos, ou
 * o item inteiro fica (o início do lançamento não volta sem o fim).
 */
export function voltarParte(antes: unknown, depois: unknown, atual: unknown, como: ComoVoltar = {}, grupo = ''): Volta {
  if (igual(antes, depois)) return parada(devolverChaves(antes, depois, atual))
  // Iguais no conteúdo, mas com uma chave vazia a mais ou a menos: olha por dentro, para não trazê-la de volta.
  const porDentro = (objeto(antes) && objeto(depois) && objeto(atual)) || (Array.isArray(antes) && Array.isArray(depois) && Array.isArray(atual) && comId([...antes, ...depois, ...atual]))
  if (igual(atual, depois) && !(porDentro && !mesmasChaves(atual, depois))) return { valor: antes, voltou: quantas(antes, depois, como), ficaram: [] }
  if (igual(atual, antes)) {
    if (como.inteiro) throw new MudouDepois()
    return parada(atual)
  }
  // A sacola nasceu com a ação: olha por dentro, e some se nada sobrar.
  if (vazio(antes) && objeto(depois) && objeto(atual) && SACOLAS.has(grupo)) {
    const r = voltarParte({}, depois, atual, como, grupo)
    return Object.keys(r.valor as object).length ? r : { ...r, valor: antes }
  }
  if (objeto(antes) && objeto(depois) && objeto(atual)) {
    const mudou = [...new Set([...Object.keys(antes), ...Object.keys(depois)])].filter((k) => k !== 'atualizado_em' && !(k in antes === k in depois && igual(antes[k], depois[k]) && mesmasChaves(antes[k], depois[k])))
    // Contador de versão que as duas ações subiram: também não é conteúdo, e versão não volta.
    // A coisa foi publicada, enviada, aprovada ou fechada depois da edição: nada nela volta. Num estado de tela, o que a
    // ação mudou dentro de um item de lista é do item, e a situação de quem o contém não conta.
    const doItem = como.mapas && mudou.every((k) => Array.isArray(depois[k]) && Array.isArray(antes[k]) && comId([...(antes[k] as unknown[]), ...(depois[k] as unknown[])]))
    const ato = doItem ? undefined : atoDepois(depois, atual, antes, !!como.mapas && !grupo)
    if (ato) throw new MudouDepois(false, [], ato)
    const chaves = mudou.filter((k) => !(k === 'versao' && typeof atual[k] === 'number' && !igual(atual[k], depois[k])))
    const partes = chaves.filter((k) => !NAO_E_CONTEUDO.has(k) && !igual(antes[k], depois[k]))
    const mapa = como.mapas && !como.inteiro && partes.every((k) => [antes[k], depois[k], atual[k]].every((v) => vazio(v) || objeto(v))) && !escolhaUnica(partes.map((k) => [antes[k], depois[k]]))
    const r: Record<string, unknown> = { ...atual }
    const total: Volta = { valor: r, voltou: 0, ficaram: [] }
    for (const k of chaves) {
      // A ação só pôs a chave vazia (ou a tirou vazia): volta sem contar.
      if (igual(antes[k], depois[k])) {
        Object.assign(r, devolverChaves({ [k]: antes[k] }, { [k]: depois[k] }, { [k]: r[k] }))
        if (!(k in antes) && vazio(r[k])) delete r[k]
        continue
      }
      let v: Volta
      try {
        v = voltarParte(antes[k], depois[k], atual[k], como, k)
      } catch (e) {
        if (!(e instanceof MudouDepois)) throw e
        // A marca de leitura volta quando dá; quando não dá, não é motivo para recusar.
        if (NAO_E_CONTEUDO.has(k)) continue
        // Um campo só: a recusa é da coisa inteira. Entradas de um mapa: esta fica, as outras voltam.
        e.caminho.unshift(k)
        if (!mapa || partes.length === 1) throw e
        total.ficaram.push({ chave: k, item: atual[k] ?? antes[k], saiu: !e.ato && vazio(atual[k]), ato: e.ato, caminho: e.caminho })
        continue
      }
      // Dentro de uma coisa só, parte que fica segura o resto.
      if (v.ficaram.length && !mapa && partes.length > 1) {
        const e = new MudouDepois(false, [], v.ficaram.find((x) => x.ato)?.ato)
        e.caminho.push(k, ...(v.ficaram[0].caminho ?? []))
        throw e
      }
      if (v.valor === undefined && !(k in antes)) delete r[k]
      else r[k] = v.valor
      total.voltou += v.voltou
      total.ficaram.push(...v.ficaram)
    }
    // Os campos de uma coisa só contam como uma.
    if (!mapa && total.voltou > 1 && partes.length > 1) total.voltou = 1
    return fechar(total)
  }
  if (Array.isArray(antes) && Array.isArray(depois) && Array.isArray(atual)) return voltarLista(antes, depois, atual, como)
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

/** O que a tela mostrava dentro de um grupo; num mapa de retoques, o grupo que ainda não existe parte de `{}`. */
export const mostravaEm = (mostrava: unknown, chave: string, depois: unknown): unknown =>
  objeto(mostrava) ? (mostrava[chave] ?? (ehRetoques(mostrava) && objeto(depois) ? retoques() : undefined)) : undefined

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
    const v = comOQueMostrava(antes[k], depois[k], mostravaEm(inicial, k, depois[k]))
    if (v !== antes[k]) r[k] = v
  }
  return r
}

/** O que voltou a ser o que a tela mostrava deixa de estar gravado, como era antes. */
export function semOQueMostrava(volta: unknown, antes: unknown, base: unknown): unknown {
  if (vazio(antes)) return !vazio(base) && igual(volta, base) ? antes : volta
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

function voltarLista(antes: unknown[], depois: unknown[], atual: unknown[], como: ComoVoltar): Volta {
  if (comId([...antes, ...depois, ...atual])) {
    const idDe = (x: unknown) => (x as { id: string }).id
    const de = (xs: unknown[]) => new Map(xs.map((x) => [idDe(x), x]))
    const [a, d, t] = [de(antes), de(depois), de(atual)]
    const inteiro = como.inteiro || escolhaUnica(antes.flatMap((x) => (d.has(idDe(x)) ? [[x, d.get(idDe(x))] as [unknown, unknown]] : [])))
    const total: Volta = { valor: [], voltou: 0, ficaram: [] }
    const fica = (x: unknown, saiu = false, e?: MudouDepois) => {
      const ato = e?.ato ?? (saiu ? undefined : atoDepois(d.get(idDe(x)), x, a.get(idDe(x))))
      if (inteiro) throw e ?? new MudouDepois(saiu, [], ato)
      total.ficaram.push({ chave: idDe(x), item: x, saiu, ato, caminho: e?.caminho })
    }
    const r = atual.flatMap((x) => {
      const id = idDe(x)
      if (!d.has(id)) {
        // A ação tirou e outra pôs de novo: vale a de agora.
        if (a.has(id) && !mesmoConteudo(x, a.get(id))) fica(x)
        return [x]
      }
      // Item que a ação criou: sai, a não ser que alguém já tenha mexido nele.
      if (!a.has(id)) {
        if (!mesmoConteudo(x, d.get(id))) {
          fica(x)
          return [x]
        }
        total.voltou++
        return []
      }
      try {
        const v = voltarParte(a.get(id), d.get(id), x, { inteiro })
        total.voltou += Math.min(v.voltou, 1)
        total.ficaram.push(...v.ficaram)
        return [v.valor]
      } catch (e) {
        if (!(e instanceof MudouDepois)) throw e
        fica(x, e.saiu, e)
        return [x]
      }
    })
    // Quem a ação tirou volta ao lugar; quem mudou e saiu depois não tem mais onde desfazer.
    antes.forEach((x, i) => {
      const id = idDe(x)
      if (t.has(id)) return
      if (!d.has(id)) {
        r.splice(lugarDeAntes(antes, i, r), 0, x)
        total.voltou++
      } else if (!igual(x, d.get(id))) fica(x, true)
    })
    try {
      total.valor = ordemDeAntes(antes, depois, r)
    } catch (e) {
      // A ordem mudou de novo: se era só ela, recusa; senão, o resto volta e a ordem de agora fica.
      if (!total.voltou || inteiro) throw e
      total.valor = r
    }
    if (total.valor !== r && !total.voltou) total.voltou = 1
    return fechar(total)
  }
  const r = [...atual]
  if (antes.length === depois.length) {
    antes.forEach((x, i) => {
      if (igual(x, depois[i])) return
      // O item pode ter mudado de posição: acha pelo que a ação deixou nele.
      const j = igual(r[i], depois[i]) ? i : r.findIndex((y) => igual(y, depois[i]))
      if (j >= 0) r[j] = x
      else if (atual.length === depois.length) {
        const v = voltarParte(x, depois[i], r[i], { inteiro: true })
        r[i] = v.valor
      } else throw new MudouDepois()
    })
    return { valor: r, voltou: 1, ficaram: [] }
  }
  for (const x of depois.filter((x) => !antes.some((y) => igual(x, y)))) {
    const j = r.findIndex((y) => igual(x, y))
    if (j < 0) throw new MudouDepois()
    r.splice(j, 1)
  }
  antes.forEach((x, i) => {
    if (!depois.some((y) => igual(x, y)) && !r.some((y) => igual(x, y))) r.splice(i, 0, x)
  })
  return { valor: r, voltou: 1, ficaram: [] }
}

/** Só o valor, para quem não precisa do que ficou. */
export const semAMudanca = (antes: unknown, depois: unknown, atual: unknown) => voltarParte(antes, depois, atual).valor

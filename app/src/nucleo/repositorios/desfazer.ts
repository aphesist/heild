import { banco } from '../banco'
import { comId, comOQueMostrava, ehRetoques, igual, mesmoConteudo, mostravaEm, MudouDepois, objeto, SACOLAS, escolhaUnica, semOQueMostrava, vazio, voltarParte, type Ficou, type Mudanca } from '../banco/diario'
import type { Transacao } from '../banco/banco'
import type { NomeTabela, Registro, RegistroTela } from '../modelo/entidades'
import { ErroPermissao } from '../permissoes/autorizar'
import { nomeDoAtor } from '../permissoes/perfil'
import { concorda, plural } from '@/lib/plural'
import { gravarPreferencia, lerPreferencia } from '@/lib/preferencias'
import type { PontoDesfazer } from './pontos-desfazer.gerado'
import { contextoAtual } from './contexto'
import { repos } from './index'
import { agora, registrarEvento, Repositorio } from './repositorio'

/**
 * A regra do "Desfazer", uma só para o sistema inteiro:
 *   - devolve tudo o que ainda está como a ação deixou;
 *   - o que voltou sozinho ao valor de antes não é conflito;
 *   - o que mudou depois para outra coisa fica como está, e o aviso diz o quê;
 *   - se nada pode voltar, diz que nada voltou;
 *   - tudo numa transação só.
 *
 * `Devolver` é o que o aviso aceita. Só este arquivo fabrica: a classe não sai daqui (sai o tipo), e quem executa lê
 * um campo privado. Uma volta escrita à mão (a cópia de antes regravada, a ação refeita ao contrário) não compila; e,
 * forçada com `as any` ou `Object.assign`, não executa.
 */
class Volta {
  readonly #voltar: () => string | null
  constructor(voltar: () => string | null) {
    this.#voltar = voltar
  }
  /** Desfaz. Devolve o que dizer à pessoa quando alguma parte ficou, ou `null` se voltou tudo. Lança se nada voltou. */
  agora(): string | null {
    return this.#voltar()
  }
}
export type Devolver = Volta

export interface OpcoesDesfazer {
  /** Confere, na hora de desfazer, o que a comparação das linhas não vê. Lança o erro com o motivo. */
  conferir?: () => void
  /** A ação é uma coisa só (escolher um entre vários): ou volta inteira, ou nada volta. */
  inteiro?: boolean
  /** O nome de uma entrada pela chave dela ("dfe" é o Portal da NF-e), para o aviso dizer o que ficou. */
  nomear?: (chave: string) => string | undefined
}

interface Passo extends OpcoesDesfazer {
  mudancas: Mudanca[]
  oQue: string
}
const passosDe = new WeakMap<Devolver, Passo[]>()

/**
 * Desfazer pela linha inteira. `anotando` roda a ação e devolve, junto do
 * resultado, o que põe de volta tudo o que ela gravou. Um só caminho para o
 * `ValorEditavel` e para os avisos com "Desfazer" das telas.
 *
 * `ponto` é o nome deste lugar do código em scripts/lib/pontos-desfazer.cjs, com
 * o roteiro que prova o desfazer. Lugar novo pede nome novo: o build confere.
 *
 *   loja.fazerComDesfazer('tarefa/prazo', 'Prazo mudado', () => acoesTarefa.reprogramar(t.id, data))
 */
export function anotando<R>(ponto: PontoDesfazer, oQue: string, fazer: () => R, opcoes: OpcoesDesfazer = {}): { resultado: R; desfazer: Devolver; gravou: boolean } {
  const { resultado, mudancas } = banco.comDiario(fazer)
  lembrarNascidos(mudancas)
  const passo = { ...opcoes, mudancas, oQue }
  const desfazer = new Volta(() => desfazerPassos([passo]))
  passosDe.set(desfazer, [passo])
  // Sem o `conferir`, que olha o resto do sistema: aqui se prova a volta das linhas.
  prova()?.({ ponto, oQue, mudancas, banco, desfazer: () => desfazerPassos([{ mudancas, oQue }]), anotarOutra, repor: () => (desfeitas.delete(mudancas), lembrarNascidos(mudancas)) })
  return { resultado, gravou: mudancas.length > 0, desfazer }
}

/** Só para o `ValorEditavel`: o valor que vive no estado da tela. O que a ação gravou no banco sai pelo diário, sempre. */
export function anotandoValor<R>(ponto: PontoDesfazer, oQue: string, fazer: () => R, soDaTela: () => void) {
  const r = anotando(ponto, oQue, fazer)
  return r.gravou ? r : { ...r, desfazer: new Volta(() => (soDaTela(), null)) as Devolver }
}

/** Várias ações num aviso só: a última volta primeiro, e todas na mesma transação. */
export function devolverTodas(voltas: Devolver[]): Devolver {
  const passos = voltas.flatMap((v) => passosDe.get(v) ?? [])
  const desfazer = new Volta(() => desfazerPassos(passos))
  passosDe.set(desfazer, passos)
  return desfazer
}

/**
 * Preferência do navegador que muda ao longo de um gesto (o arranjo dos widgets): volta o que o gesto levou. `padrao`
 * é o que a tela mostra sem nada guardado; quando a volta chega nele, a preferência deixa de existir.
 */
export function devolverPreferencia<T>(ponto: PontoDesfazer, oQue: string, { chave, antes, depois, padrao }: { chave: string; antes: T | null; depois: T | null; padrao: T }): Devolver {
  const desfazer = new Volta(() => {
    const v = voltarParte(antes ?? padrao, depois ?? padrao, lerPreferencia<T | null>(chave, null) ?? padrao)
    gravarPreferencia(chave, igual(v.valor, padrao) ? null : v.valor)
    return frase(v.voltou, v.ficaram.map((f) => ({ nome: nomeDoItem(f.item), saiu: f.saiu })))
  })
  prova()?.({
    ponto,
    oQue,
    desfazer: () => desfazer.agora(),
    preferencia: { chave, antes: antes ?? padrao, depois: depois ?? padrao, ler: () => lerPreferencia<T | null>(chave, null), gravar: (v: T | null) => gravarPreferencia(chave, v) },
  })
  return desfazer
}

/** A prova do desfazer (scripts/lib/vigia-desfazer.cjs) confere cada ação na hora em que ela acontece. */
const prova = () => (globalThis as { __provaDesfazer?: (p: object) => void }).__provaDesfazer
/** Para a prova: a mudança que outra pessoa fez no meio, com o seu próprio desfazer. */
function anotarOutra(fazer: () => void) {
  const { mudancas } = banco.comDiario(fazer)
  lembrarNascidos(mudancas)
  return () => desfazerPassos([{ mudancas, oQue: 'prova' }])
}

/* ---------- O que nasceu com uma edição ---------- */

/**
 * O rascunho, a marca de "alterado", a entrada de um mapa: existem só porque houve edição. Quem os criou sabe o que
 * havia antes (nada) e o que a tela mostrava (`base`). Desfeita a ação que os criou, eles somem assim que o conteúdo
 * volta à base, em qualquer ordem: o desfazer que chega na base pode ser o de outra ação. Enquanto ela vale, ficam.
 * Vale enquanto a página está aberta, que é quanto dura o "Desfazer".
 */
interface Nascido {
  caminho: Passagem[]
  era: null | undefined
  base: unknown
  /** A ação que o criou. */
  dona: Mudanca[]
  /** Já sumiu: o que aparecer ali de novo é de outra edição. */
  sumiu?: boolean
}
/** As ações já desfeitas. */
const desfeitas = new WeakSet<Mudanca[]>()
type Passagem = string | { id: string }
const nascidos = new Map<string, Map<string, Nascido>>()
const linhaDe = (tabela: NomeTabela, id: string) => `${banco.escritorioId}:${tabela}:${id}`

function lembrarNascidos(dona: Mudanca[]) {
  for (const m of dona) lembrarDaLinha(m, dona)
}
function lembrarDaLinha(m: Mudanca, dona: Mudanca[]) {
  if (!m.depois) return
  const deTela = m.tabela === 'registro_tela'
  if (!m.antes && !deTela) return
  const linha = linhaDe(m.tabela, m.id)
  const desta = nascidos.get(linha) ?? new Map<string, Nascido>()
  const andar = (antes: unknown, depois: unknown, base: unknown, grupo: string, caminho: Passagem[], soDentro = false) => {
    if (vazio(depois) || antes === depois) return
    if (vazio(antes)) {
      const de = base ?? (SACOLAS.has(grupo) && objeto(depois) ? {} : undefined)
      if (de === undefined) return
      if (!soDentro) desta.set(JSON.stringify(caminho), { caminho, era: antes as null | undefined, base: de, dona })
      // Num mapa de retoques e numa sacola, cada grupo de dentro também some sozinho. Num grupo que a tela lê inteiro,
      // não: só o mapa de retoques que houver mais fundo.
      const solto = ehRetoques(de) || SACOLAS.has(grupo)
      if (objeto(depois)) for (const k of Object.keys(depois)) if (objeto(depois[k])) andar(undefined, depois[k], mostravaEm(de, k, depois[k]), k, [...caminho, k], !solto)
      return
    }
    if (objeto(antes) && objeto(depois)) for (const k of Object.keys(depois)) andar(antes[k], depois[k], mostravaEm(base, k, depois[k]), k, [...caminho, k])
    if (Array.isArray(antes) && Array.isArray(depois) && comId([...antes, ...depois])) {
      const de = new Map(antes.map((x) => [(x as { id: string }).id, x]))
      for (const x of depois as { id: string }[]) if (de.has(x.id)) andar(de.get(x.id), x, undefined, '', [...caminho, { id: x.id }])
    }
  }
  if (deTela) andar((m.antes as RegistroTela | undefined)?.valor, (m.depois as RegistroTela).valor, m.inicial, '', ['valor'])
  else andar(m.antes, m.depois, m.padrao, '', [])
  if (desta.size) nascidos.set(linha, desta)
}

/** A data da última mudança e o contador de versão não voltam: para saber se o conteúdo é o mesmo, não contam. */
const semCarimbo = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(semCarimbo) : objeto(v) ? Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (k === 'atualizado_em' || k === 'versao' ? [] : [[k, semCarimbo(x)]]))) : v

/** O valor com as partes que faltam nele e a tela mostra. */
const completar = (v: unknown, base: unknown): unknown =>
  vazio(v) ? base : objeto(v) && objeto(base) ? { ...v, ...Object.fromEntries(Object.entries(base).map(([k, b]) => [k, completar(v[k], b)])) } : v

/** A linha sem o que nasceu de uma edição e já voltou ao que a tela mostrava sem ela. */
function semNascidos(tabela: NomeTabela, linha: Registro): Registro {
  const desta = nascidos.get(linhaDe(tabela, linha.id))
  if (!desta) return linha
  const tirar = (v: unknown, [passo, ...resto]: Passagem[], n: Nascido): unknown => {
    if (typeof passo === 'object') return Array.isArray(v) ? v.map((x) => ((x as { id?: string })?.id === passo.id ? tirar(x, resto, n) : x)) : v
    if (!objeto(v) || vazio(v[passo])) return v
    if (resto.length) {
      const dentro = tirar(v[passo], resto, n)
      return dentro === v[passo] ? v : { ...v, [passo]: dentro }
    }
    // O que um grupo de dentro já perdeu, por ter voltado ao que a tela mostrava, conta como o que ela mostra.
    if (!igual(semCarimbo(completar(v[passo], n.base)), semCarimbo(n.base))) return v
    if (n.era === null) return { ...v, [passo]: null }
    const { [passo]: _, ...sem } = v
    return sem
  }
  // De dentro para fora: o grupo que esvaziou pode levar junto o que o continha.
  const donas = [...desta.values()].filter((n) => desfeitas.has(n.dona) && !n.sumiu).sort((a, b) => b.caminho.length - a.caminho.length)
  const r = donas.reduce<unknown>((v, n) => tirar(v, n.caminho, n), linha) as Registro
  for (const n of donas) n.sumiu = vazio(n.caminho.reduce<unknown>((v, c) => (typeof c === 'object' ? (Array.isArray(v) ? v.find((x) => (x as { id?: string })?.id === c.id) : undefined) : objeto(v) ? v[c] : undefined), r))
  return r
}

/**
 * O contrário: o que nasceu de uma edição e já sumiu, porque voltou ao que a tela mostrava, vale o que ela mostra.
 * Só onde a ação tinha deixado algo: o que ela mesma tirou continua fora.
 */
function comNascidos(m: Mudanca, atual: Registro | undefined): Registro | undefined {
  const desta = nascidos.get(linhaDe(m.tabela, m.id))
  if (!desta || !m.depois) return atual
  const por = (v: unknown, depois: unknown, [passo, ...resto]: Passagem[], n: Nascido): unknown => {
    if (typeof passo === 'object') {
      const dela = Array.isArray(depois) ? depois.find((x) => (x as { id?: string })?.id === passo.id) : undefined
      return Array.isArray(v) && dela ? v.map((x) => ((x as { id?: string })?.id === passo.id ? por(x, dela, resto, n) : x)) : v
    }
    if (!objeto(v) || !objeto(depois) || vazio(depois[passo])) return v
    if (resto.length) {
      const dentro = por(v[passo], depois[passo], resto, n)
      return dentro === v[passo] ? v : { ...v, [passo]: dentro }
    }
    if (!vazio(v[passo])) return v
    // De volta para a conta deste desfazer: se o conteúdo continuar na base, some de novo no fim.
    n.sumiu = false
    return { ...v, [passo]: n.base }
  }
  const caixa = atual ?? (m.tabela === 'registro_tela' && desta.has(JSON.stringify(['valor'])) ? { ...m.depois, valor: undefined } : undefined)
  return caixa && ([...desta.values()].sort((a, b) => a.caminho.length - b.caminho.length).reduce<unknown>((v, n) => por(v, m.depois, n.caminho, n), caixa) as Registro)
}

/* ---------- Desfazer ---------- */

const porTabela = () => {
  const m = new Map<NomeTabela, Repositorio<NomeTabela>>()
  for (const r of [...Object.values(repos), ...Object.values(repos.bpo)]) if (r instanceof Repositorio) m.set(r.tabela, r as unknown as Repositorio<NomeTabela>)
  return m
}

const sem = (r: object) => ({ ...r, atualizado_em: null })

interface Sobrou {
  nome?: string
  saiu: boolean
}
interface VoltaDaLinha {
  /** `undefined`: nada a gravar nesta linha. */
  grava?: { linha: Registro } | { tirar: true }
  voltou: number
  ficaram: Sobrou[]
}

function nomeDoItem(x: unknown): string | undefined {
  if (!objeto(x)) return undefined
  for (const k of ['nome', 'nome_fantasia', 'titulo', 'pergunta', 'rotulo', 'nome_arquivo', 'nome_exibido', 'descricao']) if (typeof x[k] === 'string' && x[k]) return (x[k] as string).length > 40 ? `${(x[k] as string).slice(0, 39).trimEnd()}…` : (x[k] as string)
  return undefined
}

/** O que volta numa linha, sem gravar. */
function voltarLinha(tx: Transacao, m: Mudanca, { inteiro, nomear }: OpcoesDesfazer, tabela?: Repositorio<NomeTabela>): VoltaDaLinha {
  const atual = comNascidos(m, tx.obter(m.tabela, m.id) as Registro | undefined)
  const nome = () => {
    const linha = (atual ?? m.depois ?? m.antes)!
    return nomeDoItem(linha) ?? (m.tabela === 'registro_tela' ? undefined : tabela?.regras.rotulo(linha as never))
  }
  const fica = (saiu = false): VoltaDaLinha => {
    if (inteiro) throw new MudouDepois(saiu)
    return { voltou: 0, ficaram: [{ nome: nome(), saiu }] }
  }
  if (!m.antes && (!atual || m.inicial === undefined)) {
    // Linha que a ação criou: sai inteira, a não ser que alguém já tenha mexido nela.
    if (!atual) return { voltou: 0, ficaram: [] }
    return mesmoConteudo(atual, m.depois) ? { grava: { tirar: true }, voltou: 1, ficaram: [] } : fica()
  }
  // A ação tirou a linha: ela volta, a não ser que outra já esteja no lugar.
  if (!m.depois) return !atual ? { grava: { linha: m.antes! }, voltou: 1, ficaram: [] } : mesmoConteudo(atual, m.antes) ? { voltou: 0, ficaram: [] } : fica()
  // Excluída depois: desfazer a edição não a traz de volta.
  if (!atual) return fica(true)

  const deTela = m.tabela === 'registro_tela'
  const sobrou = (f: Ficou): Sobrou => ({ nome: nomeDoItem(f.item) ?? nomear?.(f.chave), saiu: f.saiu })
  try {
    // Do estado de tela, só o valor: a linha é a caixa onde ele mora.
    const [antes, depois, agoraEh, mostrava] = deTela
      ? [(m.antes as RegistroTela | undefined)?.valor, (m.depois as RegistroTela).valor, (atual as RegistroTela).valor, m.inicial]
      : [sem(m.antes!), sem(m.depois), sem(atual), m.padrao]
    const base = comOQueMostrava(antes, depois, mostrava)
    const v = voltarParte(base, depois, agoraEh, { inteiro, mapas: deTela })
    const ficaram = v.ficaram.map(sobrou)
    if (!v.voltou) return { voltou: 0, ficaram }
    // O que voltou ao que a tela mostrava sem nada gravado deixa de estar gravado, como era antes.
    const valor = semOQueMostrava(v.valor, antes, base)
    const linha = semNascidos(m.tabela, (deTela ? { ...atual, valor } : { ...(valor as object), atualizado_em: agora() }) as Registro)
    return { grava: deTela && (linha as RegistroTela).valor === undefined ? { tirar: true } : { linha }, voltou: v.voltou, ficaram }
  } catch (e) {
    if (e instanceof MudouDepois && !inteiro) return { voltou: 0, ficaram: e.partes.length ? e.partes.map(sobrou) : [{ nome: nome(), saiu: e.saiu }] }
    throw e
  }
}

/** "8 voltaram; Portal da NF-e mudou depois e ficou como está." Sem nome para dizer, diz quantos. */
function frase(voltou: number, ficaram: Sobrou[]): string | null {
  if (!voltou && !ficaram.length) return 'Já estava como antes.'
  if (!ficaram.length) return null
  const parte = (xs: Sobrou[], um: string, varios: string) => {
    if (!xs.length) return []
    const nomes = [...new Set(xs.flatMap((x) => x.nome ?? []))]
    const quem = nomes.length === xs.length && nomes.length <= 2 ? nomes.join(' e ') : xs.length === 1 ? 'uma parte' : `${xs.length} partes`
    return [`${quem} ${concorda(xs.length, um, varios)}`]
  }
  const partes = [...parte(ficaram.filter((x) => !x.saiu), 'mudou depois e ficou como está', 'mudaram depois e ficaram como estão'), ...parte(ficaram.filter((x) => x.saiu), 'não existe mais', 'não existem mais')]
  return `${plural(voltou, 'voltou', 'voltaram')}; ${partes.join('; ')}.`
}

function desfazerPassos(passos: Passo[]): string | null {
  for (const p of passos) p.conferir?.()
  const repositorios = porTabela()
  const ctx = contextoAtual()
  return banco.transacao((tx) => {
    let voltou = 0
    const ficaram: Sobrou[] = []
    // A última ação volta primeiro, e cada uma enxerga o que a anterior já devolveu.
    for (const p of [...passos].reverse()) {
      desfeitas.add(p.mudancas)
      const inteiro = p.inteiro || escolhaUnica(p.mudancas.map((m) => [m.antes, m.depois]))
      const voltas = p.mudancas.map((m) => ({ m, v: voltarLinha(tx, m, { ...p, inteiro }, repositorios.get(m.tabela)) }))
      // O aviso que a ação publicou acompanha o resto: não conta como volta nem como sobra.
      const conta = voltas.filter(({ m }) => m.tabela !== 'notificacao')
      const principais = conta.length ? conta : voltas
      const destas = principais.reduce((s, { v }) => s + v.voltou, 0)
      ficaram.push(...principais.flatMap(({ v }) => v.ficaram))
      if (!destas) continue
      voltou += destas
      const gravam = voltas.flatMap(({ m, v }) => (v.grava ? [{ m, grava: v.grava, alvo: m.ferramenta ? repositorios.get(m.tabela) : undefined }] : []))
      for (const { m, grava, alvo } of gravam) if (alvo && !alvo.permite(m.ferramenta!, ('linha' in grava ? grava.linha : m.depois) as never)) throw new ErroPermissao(m.ferramenta!, 'Você não pode mais mudar isto.')
      let contou = false
      for (const { m, grava, alvo } of gravam) {
        if ('tirar' in grava) tx.remover(m.tabela, m.id)
        else if (alvo) {
          alvo.reverter(grava.linha as never, { ferramenta: m.ferramenta, tx })
          contou = true
        } else tx.gravar(m.tabela, grava.linha as never)
      }
      const cliente_id = p.mudancas.map((m) => (m.antes ?? m.depois) as { cliente_id?: string | null }).find((r) => r?.cliente_id)?.cliente_id ?? p.mudancas[0]?.cliente_id ?? null
      if (!contou) registrarEvento(tx, ctx, { cliente_id, nome: 'tela.desfazer', ferramenta: 'evento.listar', texto: `${nomeDoAtor(ctx.ator)} desfez: ${p.oQue}` })
    }
    // Nada voltou: a ação continua valendo.
    if (!voltou && ficaram.length) for (const p of passos) desfeitas.delete(p.mudancas)
    if (!voltou && ficaram.length) throw new MudouDepois(ficaram.every((x) => x.saiu))
    return frase(voltou, ficaram)
  })
}

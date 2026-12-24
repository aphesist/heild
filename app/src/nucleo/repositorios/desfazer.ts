import { banco } from '../banco'
import { comId, comOQueMostrava, ehRetoques, igual, mesmoConteudo, mostravaEm, MudouDepois, objeto, SACOLAS, escolhaUnica, semOQueMostrava, vazio, voltarParte, type Ficou, type Mudanca } from '../banco/diario'
import { atoDepois } from '../banco/consumo'
import type { Transacao } from '../banco/banco'
import type { NomeTabela, Registro, RegistroTela } from '../modelo/entidades'
import { ErroPermissao } from '../permissoes/autorizar'
import { nomeDoAtor } from '../permissoes/perfil'
import { concorda, plural, type Par } from '@/lib/plural'
import { soLendo } from '@/lib/so-leitura'
import { gravarPreferencia, lerPreferencia } from '@/lib/preferencias'
import type { PontoDesfazer } from './pontos-desfazer.gerado'
import { contextoAtual } from './contexto'
import { repos } from './index'
import { agora, registrarEvento, Repositorio } from './repositorio'
import { nesta, rotuloDe } from './rotulos'

/**
 * A regra do "Desfazer", uma só para o sistema inteiro:
 *   - devolve tudo o que ainda está como a ação deixou;
 *   - o que voltou sozinho ao valor de antes não é conflito;
 *   - dentro de uma coisa (uma linha, um item de lista) é tudo ou nada; entre coisas, volta o que pode;
 *   - o que mudou depois para outra coisa fica como está, e o aviso diz o quê;
 *   - o que já foi publicado, enviado, aprovado ou fechado não volta, e o aviso diz o porquê;
 *   - se nada pode voltar, diz que nada voltou, e qual campo mudou;
 *   - tudo numa transação só.
 *
 * `Devolver` é o que o aviso aceita. Só este arquivo fabrica: a classe não sai daqui (sai o tipo) e o que ela executa
 * fica guardado aqui, por objeto. Uma volta escrita à mão (a cópia de antes regravada, a ação refeita ao contrário) não
 * compila; e, forçada com `as any`, o aviso recusa: não está entre as que o núcleo fabricou.
 */
class Volta {
  /** Só para o tipo não aceitar um objeto parecido. */
  readonly #doNucleo = true
  static vale(v: unknown): v is Volta {
    return typeof v === 'object' && v !== null && #doNucleo in v && fabricadas.has(v as Volta)
  }
}
export type Devolver = Volta
const fabricadas = new WeakMap<Volta, () => string | null>()
function fabricar(voltar: () => string | null): Volta {
  const v = new Volta()
  fabricadas.set(v, voltar)
  return v
}
/** O aviso confere antes de aparecer: volta que o núcleo não fabricou é erro de quem escreveu a tela. */
export function exigirVolta(v: unknown): asserts v is Devolver {
  if (!Volta.vale(v)) throw new Error('A volta deste "Desfazer" não veio do núcleo: use `anotando`, `devolverTodas` ou `devolverPreferencia`.')
}
/** Desfaz. Devolve o que dizer à pessoa quando alguma parte ficou, ou `null` se voltou tudo. Lança se nada voltou. */
export function desfazerAgora(v: Devolver): string | null {
  exigirVolta(v)
  return fabricadas.get(v)!()
}

export interface OpcoesDesfazer {
  /** Confere, na hora de desfazer, o que a comparação das linhas não vê. Lança o erro com o motivo. */
  conferir?: () => void
  /** A ação é uma coisa só (escolher um entre vários): ou volta inteira, ou nada volta. */
  inteiro?: boolean
  /** O nome de uma entrada pela chave dela ("dfe" é o Portal da NF-e), para o aviso dizer o que ficou. */
  nomear?: (chave: string) => string | undefined
  /** O nome do campo que a ação muda, quando é um só (o rótulo do valor editável): a recusa diz por ele. */
  campo?: string
  /** O que o aviso conta: `['conector', 'conectores']`. Sem isto, só o número. */
  coisa?: Par
  /** Linhas que a ação levou junto e não são o que a pessoa conta (o valor do teto), com o nome para o aviso. */
  acompanha?: Record<string, string>
}

interface Passo extends OpcoesDesfazer {
  mudancas: Mudanca[]
  oQue: string
  /** O que valia fora destas linhas quando a ação acabou. */
  quando: Quando
}
/** A fotografia do escritório e, por linha, o ato de fora que já a tinha consumido (o mês dela já fechado). */
interface Quando {
  geracao: number
  fechadas: Map<Mudanca, string | undefined>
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
  const passo: Passo = { ...opcoes, mudancas, oQue, quando: agoraVale(mudancas) }
  const desfazer = fabricar(() => desfazerPassos([passo]))
  passosDe.set(desfazer, [passo])
  // Sem o `conferir`, que olha o resto do sistema: aqui se prova a volta das linhas.
  prova()?.({ ponto, oQue, mudancas, banco, desfazer: () => desfazerPassos([{ ...passo, conferir: undefined }]), anotarOutra, semRotulo: () => (opcoes.campo ? [] : camposSemRotulo(mudancas)), repor: () => (desfeitas.delete(mudancas), lembrarNascidos(mudancas)) })
  return { resultado, gravou: mudancas.length > 0, desfazer }
}

/** Só para o `ValorEditavel`: o valor que vive no estado da tela. O que a ação gravou no banco sai pelo diário, sempre. */
export function anotandoValor<R>(ponto: PontoDesfazer, oQue: string, fazer: () => R, soDaTela: () => void) {
  const r = anotando(ponto, oQue, fazer, { campo: oQue })
  return r.gravou ? r : { ...r, desfazer: fabricar(() => (soDaTela(), null)) }
}

/** Várias ações num aviso só: a última volta primeiro, e todas na mesma transação. */
export function devolverTodas(voltas: Devolver[]): Devolver {
  for (const v of voltas) exigirVolta(v)
  const passos = voltas.flatMap((v) => passosDe.get(v) ?? [])
  const desfazer = fabricar(() => desfazerPassos(passos))
  passosDe.set(desfazer, passos)
  return desfazer
}

/**
 * Preferência do navegador que muda ao longo de um gesto (o arranjo dos widgets): volta o que o gesto levou. `padrao`
 * é o que a tela mostra sem nada guardado; quando a volta chega nele, a preferência deixa de existir.
 */
export function devolverPreferencia<T>(ponto: PontoDesfazer, oQue: string, { chave, antes, depois, padrao }: { chave: string; antes: T | null; depois: T | null; padrao: T }): Devolver {
  const desfazer = fabricar(() => {
    const v = voltarParte(antes ?? padrao, depois ?? padrao, lerPreferencia<T | null>(chave, null) ?? padrao)
    gravarPreferencia(chave, igual(v.valor, padrao) ? null : v.valor)
    return frase(v.voltou, v.ficaram.map((f) => ({ nome: nomeDoItem(f.item), saiu: f.saiu })))
  })
  prova()?.({
    ponto,
    oQue,
    desfazer: () => desfazerAgora(desfazer),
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
  return () => desfazerPassos([{ mudancas, oQue: 'prova', quando: agoraVale(mudancas) }])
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
let geracaoDosNascidos = 0
const linhaDe = (tabela: NomeTabela, id: string) => `${banco.escritorioId}:${tabela}:${id}`

function lembrarNascidos(dona: Mudanca[]) {
  // Outra fotografia (restaurou a demonstração, trocou de escritório): o que nasceu na de antes não existe mais.
  if (banco.geracao !== geracaoDosNascidos) nascidos.clear()
  geracaoDosNascidos = banco.geracao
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
    // Só o que sumiu por ter voltado à base. Se quem o tirou foi outra ação (publicar o rascunho), ele não vale a base: não existe mais.
    if (!vazio(v[passo]) || !n.sumiu) return v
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
  /** O ato que consumiu a edição, ou a regra que a fechou. */
  ato?: string
  impede?: string
  caminho?: string[]
  /** A entidade ("a tarefa"). */
  artigo?: string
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
function voltarLinha(tx: Transacao, m: Mudanca, { inteiro, nomear, quando, acompanha }: Passo, tabela?: Repositorio<NomeTabela>): VoltaDaLinha {
  const atual = comNascidos(m, tx.obter(m.tabela, m.id) as Registro | undefined)
  const nome = () => {
    const linha = (atual ?? m.depois ?? m.antes)!
    return acompanha?.[m.id] ?? nomeDoItem(linha) ?? (m.tabela === 'registro_tela' ? undefined : tabela?.regras.rotulo(linha as never))
  }
  const artigo = m.tabela === 'registro_tela' ? undefined : tabela?.regras.artigo
  const fica = (saiu = false, porque: Partial<Sobrou> = { ato: saiu ? undefined : atoDepois(m.depois, atual, m.antes) }): VoltaDaLinha => ({ voltou: 0, ficaram: [{ nome: nome(), saiu, artigo, ...porque }] })
  // O ato que fecha esta linha pode morar em outra: o tema publicado, o mês fechado.
  const fechou = fechadaPor(m, atual)
  if (atual && fechou && fechou.ato !== quando.fechadas.get(m)) return fica(false, { ato: fechou.dito })
  // A regra da entidade diz se a linha ainda aceita mudança (a competência fechada do financeiro).
  const impede = atual && m.ferramenta ? tabela?.impedimento(atual as never) : null
  if (impede) return fica(false, { impede })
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
  const sobrou = (f: Ficou): Sobrou => ({ nome: nomeDoItem(f.item) ?? (nomear && soLendo(() => nomear(f.chave))), saiu: f.saiu, ato: f.ato, caminho: f.caminho, artigo })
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
    if (e instanceof MudouDepois) return { voltou: 0, ficaram: e.partes.length ? e.partes.map(sobrou) : [{ nome: nome(), saiu: e.saiu, ato: e.ato, caminho: e.caminho, artigo }] }
    throw e
  }
}

/** "8 conectores voltaram; Portal da NF-e mudou depois e ficou como está." Sem nome para dizer, diz quantos. */
function frase(voltou: number, ficaram: Sobrou[], coisa?: Par): string | null {
  if (!voltou && !ficaram.length) return 'Já estava como antes.'
  if (!ficaram.length) return null
  const quem = (xs: Sobrou[]) => {
    const nomes = [...new Set(xs.flatMap((x) => x.nome ?? []))]
    return nomes.length === xs.length && nomes.length <= 2 ? nomes.join(' e ') : xs.length === 1 ? (coisa ? `1 ${coisa[0]}` : 'uma parte') : `${xs.length} ${coisa?.[1] ?? 'partes'}` // plural: `coisa` é o par
  }
  const parte = (xs: Sobrou[], um: string, varios: string) => (xs.length ? [`${quem(xs)} ${concorda(xs.length, um, varios)}`] : [])
  const consumidas = ficaram.filter((x) => x.ato || x.impede)
  const resto = ficaram.filter((x) => !consumidas.includes(x))
  const partes = [
    ...parte(resto.filter((x) => !x.saiu), 'mudou depois e ficou como está', 'mudaram depois e ficaram como estão'),
    ...parte(resto.filter((x) => x.saiu), 'não existe mais', 'não existem mais'),
    ...(consumidas.length ? [`${quem(consumidas)} ${concorda(consumidas.length, 'ficou como está', 'ficaram como estão')} (${porque(consumidas)})`] : []),
  ]
  return `${coisa ? `${plural(voltou, ...coisa)} ` : `${voltou.toLocaleString('pt-BR')} `}${concorda(voltou, 'voltou', 'voltaram')}; ${partes.join('; ')}.`
}

/** Por que não volta: "já foi enviado", ou a regra que fechou a linha. */
function porque(xs: Sobrou[]): string {
  const impede = xs.find((x) => x.impede)?.impede
  if (impede) return impede.replace(/\.$/, '').replace(/^\p{Lu}(?=\p{Ll}* )/u, (l) => l.toLowerCase())
  const atos = [...new Set(xs.flatMap((x) => x.ato ?? []))]
  return `isto já foi ${atos.join(' ou ')}`
}

/** Nada voltou: diz o porquê. Lançado de dentro da transação, para nada ficar gravado. */
class NadaVoltou extends Error {}
function recusa(ficaram: Sobrou[], coisa?: Par, daAcao?: string): NadaVoltou {
  const [um] = ficaram
  const impede = ficaram.find((x) => x.impede)?.impede
  if (impede) return new NadaVoltou(`Nada voltou. ${impede}`)
  const atos = ficaram.filter((x) => x.ato)
  if (atos.length) return new NadaVoltou(`Isto já foi ${[...new Set(atos.map((x) => x.ato))].join(' ou ')}, então nada voltou${atos.length === 1 ? nesta(um.artigo) : ''}.${atos.some((x) => x.ato === 'publicado') ? ' Para mudar, edite e publique de novo.' : ''}`)
  if (ficaram.every((x) => x.saiu)) return new NadaVoltou('Isto foi excluído depois, então nada voltou.')
  if (coisa && ficaram.length > 1) return new NadaVoltou(`${plural(ficaram.length, ...coisa)} ${concorda(ficaram.length, 'mudou', 'mudaram')} depois, então nada voltou.`)
  const campo = ficaram.length !== 1 ? undefined : daAcao ? `“${daAcao}”` : rotuloDe(um.caminho ?? [])
  if (campo) return new NadaVoltou(`${campo[0].toUpperCase()}${campo.slice(1)} ${/^[oa]s /.test(campo) ? 'mudaram' : 'mudou'} depois, então nada voltou${nesta(um.artigo)}. Acerte pelo próprio campo.`)
  return new NadaVoltou('Isto mudou de novo depois, então nada voltou. Acerte pelo próprio campo.')
}

/* ---------- O que está em outra linha ---------- */

/**
 * O ato que fecha uma linha e mora em outra: publicar o tema guarda o publicado à parte; fechar o mês é uma linha do
 * fechamento. `ato` diz qual foi (para saber se já valia quando a edição foi feita).
 */
function fechadaPor(m: Mudanca, atual: Registro | undefined): { ato: string; dito: string } | undefined {
  const linha = (atual ?? m.depois ?? m.antes) as (Registro & Record<string, unknown>) | undefined
  if (!linha) return undefined
  const de = (r: Registro | undefined, dito: string) => r && { ato: `${r.id}:${r.atualizado_em}`, dito }
  if (m.tabela === 'registro_tela' && m.id.startsWith('cfg.tema.rascunho.')) return de(banco.obter('registro_tela', m.id.replace('.rascunho.', '.publicado.')), 'publicado')
  const mes = (d: unknown) => (typeof d === 'string' ? d.slice(0, 7) : '')
  if (m.tabela === 'bpo_transacao') return de(banco.ler('bpo_entrega').find((e) => e.tipo === 'fechamento' && e.situacao === 'enviado' && e.cliente_id === linha.cliente_id && e.competencia === mes(linha.data)), 'incluído no mês fechado')
  if (m.tabela === 'sessao_trabalho') return de(banco.ler('fechamento_timesheet').find((f) => f.cliente_id === linha.cliente_id && f.competencia === mes(linha.inicio)), 'incluído no mês fechado')
  return undefined
}
const agoraVale = (mudancas: Mudanca[]): Quando => ({ geracao: banco.geracao, fechadas: new Map(mudancas.map((m) => [m, fechadaPor(m, m.depois)?.ato])) })

/** Para a prova: os campos que a ação mudou e a recusa não saberia dizer. */
function camposSemRotulo(mudancas: Mudanca[]): string[] {
  const faltam = new Set<string>()
  const andar = (a: unknown, d: unknown, caminho: string[]) => {
    if (a === d || igual(a, d)) return
    if (objeto(a) && objeto(d)) return void [...new Set([...Object.keys(a), ...Object.keys(d)])].forEach((k) => andar(a[k], d[k], [...caminho, k]))
    if (Array.isArray(a) && Array.isArray(d) && comId([...a, ...d])) return void a.forEach((x) => andar(x, d.find((y) => (y as { id: string }).id === (x as { id: string }).id) ?? x, caminho))
    if (!caminho.some((k) => /^(?:atualizado_em|versao|lida_por|lidoPor|ordem)$/.test(k)) && !rotuloDe(caminho)) faltam.add(caminho.join('.'))
  }
  for (const m of mudancas) {
    if (!m.antes || !m.depois) continue
    if (m.tabela === 'registro_tela') andar((m.antes as RegistroTela).valor, (m.depois as RegistroTela).valor, [])
    else andar(m.antes, m.depois, [])
  }
  return [...faltam]
}

/* ---------- A transação ---------- */

function desfazerPassos(passos: Passo[]): string | null {
  if (passos.some((p) => p.quando.geracao !== banco.geracao)) throw new NadaVoltou('Os dados foram recarregados depois disto, então não há o que desfazer.')
  for (const p of passos) if (p.conferir) soLendo(p.conferir)
  // O que este desfazer anota fora do banco volta junto se a transação não for até o fim.
  const jaDesfeitas = new Set(passos.filter((p) => desfeitas.has(p.mudancas)))
  const sumidos = passos.flatMap((p) => p.mudancas.flatMap((m) => [...(nascidos.get(linhaDe(m.tabela, m.id))?.values() ?? [])].map((n) => [n, n.sumiu] as const)))
  try {
    return banco.transacao((tx) => voltarPassos(tx, passos))
  } catch (e) {
    for (const p of passos) if (!jaDesfeitas.has(p)) desfeitas.delete(p.mudancas)
    for (const [n, sumiu] of sumidos) n.sumiu = sumiu
    throw e
  }
}

function voltarPassos(tx: Transacao, passos: Passo[]): string | null {
  const repositorios = porTabela()
  const ctx = contextoAtual()
  let voltou = 0
  let juntas = 0
  const ficaram: Sobrou[] = []
  const coisa = passos.every((p) => p.coisa && p.coisa === passos[0].coisa) ? passos[0]?.coisa : undefined
  // A última ação volta primeiro, e cada uma enxerga o que a anterior já devolveu.
  for (const p of [...passos].reverse()) {
    desfeitas.add(p.mudancas)
    const inteiro = p.inteiro || escolhaUnica(p.mudancas.map((m) => [m.antes, m.depois]))
    const voltas = p.mudancas.map((m) => ({ m, v: voltarLinha(tx, m, { ...p, inteiro }, repositorios.get(m.tabela)) }))
    // O aviso que a ação publicou e a linha que a acompanha (o valor do teto) não são o que a pessoa conta.
    const conta = voltas.filter(({ m }) => m.tabela !== 'notificacao' && !p.acompanha?.[m.id])
    const principais = conta.length ? conta : voltas.filter(({ m }) => m.tabela !== 'notificacao').length ? voltas.filter(({ m }) => m.tabela !== 'notificacao') : voltas
    const destas = principais.reduce((s, { v }) => s + v.voltou, 0)
    const sobraram = principais.flatMap(({ v }) => v.ficaram)
    if (inteiro && sobraram.length) throw recusa(sobraram, p.coisa, p.campo)
    ficaram.push(...sobraram)
    // Nada voltou e algo ficou: a ação continua valendo, e o que a acompanha também.
    if (!destas && sobraram.length) continue
    voltou += destas
    const acompanhantes = voltas.filter((x) => !principais.includes(x) && x.m.tabela !== 'notificacao')
    juntas += acompanhantes.reduce((s, { v }) => s + v.voltou, 0)
    // O que acompanha e mudou depois não conta como volta, mas a pessoa fica sabendo.
    ficaram.push(...acompanhantes.flatMap(({ v }) => v.ficaram))
    const gravam = voltas.flatMap(({ m, v }) => (v.grava ? [{ m, grava: v.grava, alvo: m.ferramenta ? repositorios.get(m.tabela) : undefined }] : []))
    if (!gravam.length) continue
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
  if (!voltou && !juntas && ficaram.length) throw recusa(ficaram, coisa, passos.length === 1 ? passos[0].campo : undefined)
  // Só o que acompanha voltou (os conectores já tinham sido retomados à mão): voltou o que faltava.
  if (!voltou && juntas && !ficaram.length) return null
  return frase(voltou, ficaram, coisa)
}

/**
 * Quantidade com o nome concordando: `plural(1, 'dia', 'dias')` = "1 dia". Todo
 * número seguido de nome na tela passa por aqui (a regra `regra-plural`, no
 * build, recusa "(s)" e o plural fixo depois de um número).
 */
export const plural = (n: number, um: string, varios: string) => `${comMilhar(n)} ${n === 1 ? um : varios}` // plural: é aqui que a palavra concorda
/** Só a palavra, quando o número já está escrito: `concorda(n, 'pronta', 'prontas')`. */
export const concorda = (n: number, um: string, varios: string) => (n === 1 ? um : varios)

/** Com artigo, um só fica sem o número: `comArtigo(n, ['o', 'os'], ['cartão', 'cartões'])` = "o cartão", "os 3 cartões". */
export const comArtigo = (n: number, artigo: Par, nome: Par) => (n === 1 ? `${artigo[0]} ${nome[0]}` : `${artigo[1]} ${plural(n, ...nome)}`)

/** A legenda de um número: a forma de um e a de vários, `['divergência', 'divergências']`. */
export type Par = readonly [um: string, varios: string]
/** Legenda que é a mesma para um e para vários ("sem cliente", "em implantação"): só por `semPlural`, que diz isso. */
export interface SemPlural {
  readonly mesma: string
}
export const semPlural = (texto: string): SemPlural => ({ mesma: texto })
export type Legenda = Par | SemPlural
/**
 * Um número e o texto que o acompanha. Contagem (`number`) pede a legenda que concorda; valor já escrito ("R$ 10,00",
 * "3/5", "92%") leva um texto. Contagem virada em texto antes (`${n}`, `fmt(n)`) a regra do plural recusa.
 */
export type ValorComLegenda<V, T = string> = { valor: number; legenda: Legenda } | { valor: V; legenda: T }
export function legendaDe(valor: number, legenda: Legenda): string
export function legendaDe<T>(valor: unknown, legenda: Legenda | T): string | T
export function legendaDe<T>(valor: unknown, legenda: Legenda | T): string | T {
  if (typeof legenda === 'object' && legenda !== null && 'mesma' in legenda) return legenda.mesma
  return Array.isArray(legenda) && typeof valor === 'number' ? concorda(valor, legenda[0] as string, legenda[1] as string) : (legenda as T)
}

/** Unidade de um valor: a sigla, que não muda, ou o par da palavra (`['dia', 'dias']`). Palavra solta não entra: "1 dias". */
export type Unidade = '%' | 'h' | 'min' | 'GB' | Par
/** A unidade já com o espaço e concordando: `unidadeDe(1, ['dia', 'dias'])` = " dia". Sem unidade, nada. */
export const unidadeDe = (valor: number, unidade?: Unidade) => (!unidade ? '' : unidade === '%' ? '%' : ` ${typeof unidade === 'string' ? unidade : concorda(Math.abs(valor), unidade[0], unidade[1])}`)
/** Contagem com o ponto do milhar; o que já é texto ou elemento passa como está. Conta sem resultado é "—", nunca "NaN" nem "∞". */
export const comMilhar = <T,>(valor: T) => (typeof valor === 'number' ? (!Number.isFinite(valor) ? '—' : (valor || 0).toLocaleString('pt-BR')) : valor)

/** O item é plural pela gramática, e não pela contagem da lista: "documentos do cliente final" é um item só, no plural. */
const DOIS_OU_MAIS = /^(?:[ao]s|dois|duas|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|[cq]u?atorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|mil|alvarás|crachás|\p{L}*(?:[^\P{L}éêíáú]|[A-Z])s)(?!\p{L})/u
const TERMINA_EM_S = /^(?:lápis|status|bônus|ônus|vírus|ônibus|atlas|campus|menos|mais|simples|ao menos)(?!\p{L})/iu
const ehPlural = (item: string) => {
  const numero = item.match(/^\d[\d.]*(?![\d.,ºª°])/)?.[0]
  return numero ? Number(numero.replace(/\./g, '')) > 1 : DOIS_OU_MAIS.test(item) && !TERMINA_EM_S.test(item)
}

/**
 * O que falta, com o verbo concordando com o item: `faltam('3 compras sem XML')` = "faltam 3 compras sem XML",
 * `faltam('o recibo')` = "falta o recibo", `faltam(['documentos do cliente'])` = "faltam documentos do cliente",
 * `faltam(['CPF', 'RG'])` = "faltam CPF, RG". Só o que falta: uma situação ("aguardando o cliente") não entra aqui.
 * "13º salário" e "2ª via" são um só. Lista vazia não diz nada (texto vazio): quem chama pergunta antes se falta algo.
 * Com outro verbo: `faltam('os documentos', ['Chegou', 'Chegaram'])`.
 */
export const faltam = (oQue: string | readonly string[], verbo: Par = ['falta', 'faltam'], juntar = (itens: readonly string[]) => itens.join(', ')) => {
  const itens = (typeof oQue === 'string' ? [oQue] : oQue).filter((x) => x.trim())
  if (!itens.length) return ''
  return `${itens.length > 1 || ehPlural(itens[0]) ? verbo[1] : verbo[0]} ${juntar(itens)}`
}

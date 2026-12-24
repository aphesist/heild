import type { Tx } from '../banco.ts'
import { ErroRegra } from '../contexto.ts'

/**
 * O envio que pode ter chegado ao órgão. O efeito externo (`efeito_externo`) guarda, em `resultado`, todos os
 * que passaram pela porta de saída e ainda não têm resposta certa, e não só o último: o órgão pode mostrar
 * qualquer um deles depois. De quem é o que ele mostra se decide aqui.
 */

/** De quem é um envio: o pedido, o cartão e os argumentos com que ele saiu. */
export interface OrigemDoEnvio {
  execucao_id: string
  cartao_id: string | null
  argumentos_hash: string
}

export interface ControleDoEnvio {
  /** Passaram pela porta de saída e podem ter chegado, do mais antigo ao mais novo. */
  envios: OrigemDoEnvio[]
  /**
   * Os que contam como não saídos pela palavra de alguém: o pedido desistido antes da porta e o que uma pessoa disse
   * que não chegou. A marca do órgão pode mostrar que era um deles; sem marca, nenhum vira dono sozinho.
   */
  desistidos: OrigemDoEnvio[]
  /** Quem está com o envio na mão agora, e até quando ele ainda pode estar saindo. */
  posse: { id: string; ate: string | null } | null
  /** A `posse` do último que passou pela porta: a resposta que chega atrasada só encerra a dúvida se for dele. */
  ultima: string | null
}

/** O que aconteceu com um envio deste pedido que passou pela porta. */
export interface DesteEnvio {
  /** `registrado` é o que ficou como o ato; `aceito`, o que o órgão aceitou além dele. */
  situacao: 'registrado' | 'sem_resposta' | 'aceito' | 'recusado' | 'mesmo_recibo'
  recibo?: string | null
  /** O que o órgão disse ao recusar. */
  resposta?: string
}

export const mesmoEnvio = (a: OrigemDoEnvio, b: OrigemDoEnvio) => a.execucao_id === b.execucao_id && a.cartao_id === b.cartao_id && a.argumentos_hash === b.argumentos_hash
const origem = (o: OrigemDoEnvio): OrigemDoEnvio => ({ execucao_id: o.execucao_id, cartao_id: o.cartao_id, argumentos_hash: o.argumentos_hash })
export const comEnvio = (lista: OrigemDoEnvio[], o: OrigemDoEnvio) => (lista.some((x) => mesmoEnvio(x, o)) ? lista : [...lista, origem(o)])
export const semEnvio = (lista: OrigemDoEnvio[], o: OrigemDoEnvio) => lista.filter((x) => !mesmoEnvio(x, o))

type LinhaEfeito = OrigemDoEnvio & { estado: string; resultado: Record<string, unknown> | null }

/** O que o efeito guarda. A linha gravada antes desta lista existir não diz se saiu: conta como quem pode ter saído. */
export function controleDe(ef: LinhaEfeito | null | undefined): ControleDoEnvio {
  const r = (ef?.resultado ?? {}) as Partial<ControleDoEnvio> & { anterior?: OrigemDoEnvio; codigo?: string }
  if (!ef) return { envios: [], desistidos: [], posse: null, ultima: null }
  if (Array.isArray(r.envios)) return { envios: r.envios, desistidos: r.desistidos ?? [], posse: r.posse ?? null, ultima: r.ultima ?? null }
  const antes = r.anterior ? [origem(r.anterior)] : []
  return r.codigo === 'DESISTIU' ? { envios: antes, desistidos: [origem(ef)], posse: null, ultima: null } : { envios: comEnvio(antes, ef), desistidos: [], posse: null, ultima: null }
}

/** O que o conector devolve em `consultar` quando sabe que nada desta chave saiu. `null` não diz isso. */
export const NAO_SAIU = { nao_saiu: true } as const
/** A dúvida foi encerrada pela palavra de uma pessoa: solta a chave, mas ninguém sabe se saiu, e os candidatos ficam. */
export const DADO_COMO_NAO_SAIDO = { nao_saiu: true, sem_prova: true } as const
export const naoSaiu = (r: Record<string, unknown> | null): boolean => r?.nao_saiu === true
export const provaQueNaoSaiu = (r: Record<string, unknown> | null): boolean => naoSaiu(r) && r?.sem_prova !== true

/**
 * O conector parou, e o que saiu antes (ou agora) continua sem resposta certa. O efeito fica reservado: só o
 * órgão, ou uma pessoa, diz que não chegou. Os outros `ErroRegra` do `executar` são a recusa do órgão.
 */
export class ErroEnvioEmDuvida extends ErroRegra {}

/** Esta tentativa perdeu a vez: outra está com o envio, ou ele já se resolveu. Não é falha, e ela não faz mais nada. */
export class ErroForaDaVez extends Error {}
/** Outro envio desta chave ainda pode estar saindo: espera o prazo dele antes de mandar. */
export class ErroAindaSaindo extends Error {
  constructor(readonly ate: Date) {
    super('O envio anterior ainda pode estar saindo.')
  }
}

/** Os campos com que o conector fala com o motor; só ficam no resultado do passo que os declara no esquema. */
const DO_MOTOR = new Set(['envio', 'marca', 'repetido', 'aprovacao_a_conferir'])
export const semOsDoMotor = (r: Record<string, unknown>, declarados: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => !DO_MOTOR.has(k) || Object.hasOwn(declarados, k)))

/**
 * `de_fora`: o órgão mostra um envio que não é de nenhum pedido da Heild. `sem_prova`: o dono é o único candidato, e o
 * órgão não disse nada que o confirme (pode ser um envio feito por fora).
 */
export type DonoDoEnvio = { dono: OrigemDoEnvio; sem_prova?: true } | { dono: null; de_fora: boolean }

/** Todos os que podem ser o dono do que o órgão mostrar, uma vez cada. */
export const candidatosDe = (c: Pick<ControleDoEnvio, 'envios' | 'desistidos'>) => c.desistidos.reduce(comEnvio, c.envios)

/**
 * De quem é o que o órgão mostrou, na ordem do que prova mais: o cartão que o conector aponta (`envio`), a
 * marca do conteúdo (`marca`, o hash do arquivo) comparada com o que cada cartão aprovou, e, sem nada disso,
 * haver um candidato só. Na dúvida, ninguém: a entrega não se grava em nome de quem pode não ter enviado.
 */
export async function donoDoQueChegou(tx: Tx, o: { resposta: Record<string, unknown>; controle: Pick<ControleDoEnvio, 'envios' | 'desistidos'>; eu: OrigemDoEnvio; marca?: (argumentos: Record<string, unknown>) => string }): Promise<DonoDoEnvio> {
  const todos = candidatosDe(o.controle)
  const envio = o.resposta.envio as { cartao_id?: string | null } | undefined
  if (envio && typeof envio === 'object' && envio.cartao_id !== undefined) {
    if (envio.cartao_id === null) return { dono: null, de_fora: true }
    const conhecido = [...todos, o.eu].find((x) => x.cartao_id === envio.cartao_id)
    if (conhecido) return { dono: conhecido }
    const [c] = await tx`select execucao_id, id as cartao_id, argumentos_hash from cartao_aprovacao where id = ${envio.cartao_id} and execucao_id is not null`
    return c ? { dono: origem(c as unknown as OrigemDoEnvio) } : { dono: null, de_fora: false }
  }
  if (typeof o.resposta.marca === 'string' && o.marca) {
    const cartoes = await tx`select id, coalesce(argumentos_editados, argumentos) as argumentos from cartao_aprovacao where id = any(${todos.flatMap((x) => x.cartao_id ?? [])})`
    const iguais = todos.filter((x) => cartoes.some((c) => c.id === x.cartao_id && o.marca!(c.argumentos as Record<string, unknown>) === o.resposta.marca))
    return iguais.length === 1 ? { dono: iguais[0]! } : { dono: null, de_fora: iguais.length === 0 }
  }
  // Sem marca, o desistido também pode ser o dono: ele tira a certeza, e não a ganha.
  return todos.length === 1 && o.controle.envios.length === 1 ? { dono: todos[0]!, sem_prova: true } : { dono: null, de_fora: false }
}

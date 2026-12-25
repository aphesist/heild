import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { canonico, hashDe, type Tx } from './banco.ts'
import { naDecisaoDoCartao } from './cartao.ts'

/**
 * O selo da decisão de um cartão. Quem decide é a API, com a chave PRIVADA; o worker e o cofre só têm a
 * PÚBLICA e conferem. Assim, quem escreve no banco não fabrica aprovação, e quem só confere não assina.
 *
 * O selo cobre o pedido como foi feito e o que de fato vai ser executado: num `editado_e_aprovado`, o que
 * vale é a edição. O `argumentos_hash` entra como está: no cartão do executor ele é um HMAC, e só o do
 * motor se compara com os argumentos.
 */
export interface DecisaoDoCartao {
  escritorio_id: string
  id: string
  execucao_id: string | null
  /** Um cartão de orçamento aprovado não vale como aprovação de ato. */
  tipo: string
  ferramenta: string
  argumentos: unknown
  argumentos_hash: string | null
  argumentos_editados: unknown
  status: string
  decidido_por: string | null
  decidido_em: Date | string | null
  expira_em: Date | string | null
  /** Até quando quem aprovou ainda poderá aprovar isto, pelo que já se sabia na decisão. Nulo, nada vence. */
  decisao_vale_ate?: Date | string | null
}

/** O que será executado: o que a pessoa corrigiu, ou o pedido como veio. */
export const argumentosEfetivos = (c: Pick<DecisaoDoCartao, 'status' | 'argumentos' | 'argumentos_editados'>) => (c.status === 'editado_e_aprovado' ? c.argumentos_editados : c.argumentos)

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null)
const mensagem = (c: DecisaoDoCartao) =>
  Buffer.from(
    canonico({
      finalidade: 'heild.cartao.decisao.v1', escritorio_id: c.escritorio_id, id: c.id, execucao_id: c.execucao_id, tipo: c.tipo, ferramenta: c.ferramenta,
      argumentos_hash: c.argumentos_hash, pedido: hashDe(c.argumentos ?? null), executa: hashDe(argumentosEfetivos(c) ?? null),
      status: c.status, decidido_por: c.decidido_por, decidido_em: iso(c.decidido_em), expira_em: iso(c.expira_em),
      // Só quando há: o selo de antes deste campo continua conferindo, e tirar o prazo de um cartão desfaz o dele.
      ...(c.decisao_vale_ate ? { decisao_vale_ate: iso(c.decisao_vale_ate) } : {}),
    }),
  )

export const selarDecisao = (c: DecisaoDoCartao, privada: KeyObject) => sign(null, mensagem(c), privada).toString('base64')

export const seloConfere = (c: DecisaoDoCartao, selo: string | null | undefined, publica: KeyObject) => Boolean(selo) && verify(null, mensagem(c), publica, Buffer.from(selo!, 'base64'))

/**
 * O que o selo cobre, lido do banco (o cartão com o apelido `c`), com o próprio selo em `selo`. As horas
 * vêm em texto e em milissegundos: a conexão da API e a do worker leem data de jeitos diferentes, e o
 * selo tem de dar o mesmo nas duas.
 */
export const colunasDaDecisao = (tx: Tx) => {
  const ms = (coluna: string) => tx`to_char(date_trunc('milliseconds', ${tx(coluna)}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
  return tx`c.escritorio_id, c.id, c.execucao_id, c.tipo, c.ferramenta, c.argumentos, c.argumentos_hash, c.argumentos_editados, c.status, c.decidido_por, ${ms('c.decidido_em')} as decidido_em, ${ms('c.expira_em')} as expira_em, ${ms('c.decisao_vale_ate')} as decisao_vale_ate, c.selo_decisao as selo`
}

/**
 * A decisão caiu depois de tomada? Quem aprovou perdeu o acesso (a marca, que o banco põe na origem), ou passou
 * o dia em que o perderia (`decisao_vale_ate`). Só colunas do cartão: o cofre não lê vínculo, setor nem carteira.
 */
export const colunasDaQueda = (tx: Tx) => tx`c.decisao_revogada_em, c.decisao_revogada_motivo, coalesce(c.decisao_vale_ate <= clock_timestamp(), false) as decisao_venceu`
export const decisaoCaiu = (c: { decisao_revogada_em?: unknown; decisao_revogada_motivo?: unknown; decisao_venceu?: unknown }): string | null =>
  c.decisao_revogada_em ? String(c.decisao_revogada_motivo) : c.decisao_venceu ? 'O acesso de quem aprovou tinha data para acabar, e ela passou.' : null

/**
 * Sela a decisão que esta transação acabou de gravar. É a última escrita da decisão: depois do selo, nada
 * do que ele cobre muda. Sem a chave (desenvolvimento), só o prazo da decisão fica gravado.
 */
export async function selarCartao(tx: Tx, cartao_id: string, privada: KeyObject | null | undefined, vale_ate: Date | null = null): Promise<void> {
  if (vale_ate) await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set decisao_vale_ate = ${vale_ate} where id = ${cartao_id}`)
  if (!privada) return
  const [c] = await tx`select ${colunasDaDecisao(tx)} from cartao_aprovacao c where c.id = ${cartao_id}`
  if (!c?.decidido_por) throw new Error('Só se sela um cartão decidido.')
  await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set selo_decisao = ${selarDecisao(c as unknown as DecisaoDoCartao, privada)} where id = ${cartao_id}`)
}

const ed25519 = (k: KeyObject, nome: string) => {
  if (k.asymmetricKeyType !== 'ed25519') throw new Error(`${nome} tem de ser uma chave Ed25519.`)
  return k
}

/**
 * Com que chaves se confere: a pública de agora e, durante uma troca do par, a anterior (o cartão decidido
 * antes da troca segue valendo). `dispensado` é a única forma de não conferir, e só a máquina de
 * desenvolvimento diz isso. Sem nada, ninguém confere e nada passa.
 */
export type ChavesDoSelo = readonly KeyObject[] | 'dispensado'

/** A API assinou esta decisão? Falha fechada: lista vazia ou ausente recusa. */
export const decisaoAssinada = (c: DecisaoDoCartao, selo: string | null | undefined, chaves: ChavesDoSelo | null | undefined) => chaves === 'dispensado' || Boolean(chaves?.some((k) => seloConfere(c, selo, k)))

/** As públicas, em base64 (DER, SPKI), separadas por vírgula. Uma torta e o processo não sobe. */
export function chavesDoSelo(env: NodeJS.ProcessEnv = process.env): KeyObject[] {
  const textos = (env.HEILD_CARTAO_CHAVE_PUBLICA ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return textos.map((s) => ed25519(createPublicKey({ key: Buffer.from(s, 'base64'), format: 'der', type: 'spki' }), 'HEILD_CARTAO_CHAVE_PUBLICA'))
}

/** A chave privada, em base64 (DER, PKCS8), só no processo da API. O erro nunca leva o valor. */
export function chavePrivadaDoSelo(env: NodeJS.ProcessEnv = process.env): KeyObject | null {
  const texto = env.HEILD_CARTAO_CHAVE_PRIVADA?.trim()
  if (!texto) return null
  let k: KeyObject
  try {
    k = createPrivateKey({ key: Buffer.from(texto, 'base64'), format: 'der', type: 'pkcs8' })
  } catch {
    throw new Error('HEILD_CARTAO_CHAVE_PRIVADA não pôde ser lida: é uma chave Ed25519 em base64 (DER, PKCS8).')
  }
  return ed25519(k, 'HEILD_CARTAO_CHAVE_PRIVADA')
}

/** O selo como este processo o usa: a API assina, o worker confere, e no desenvolvimento um só faz os dois. */
export interface Selo {
  privada?: KeyObject | null
  publicas?: ChavesDoSelo | null
}

/** O da API: assina, e confere com a pública do próprio par (e com a anterior, se a lista vier). */
export function seloDaApi(env: NodeJS.ProcessEnv = process.env): Selo {
  const privada = chavePrivadaDoSelo(env)
  const publicas = chavesDoSelo(env)
  if (!privada) return { publicas }
  if (!publicas.length) return { privada, publicas: [createPublicKey(privada)] }
  if (!publicas.some((k) => createPublicKey(privada).equals(k))) throw new Error('HEILD_CARTAO_CHAVE_PRIVADA e HEILD_CARTAO_CHAVE_PUBLICA não são do mesmo par.')
  return { privada, publicas }
}

/**
 * A partida de quem só confere (o worker e o cofre que usa a chave). Fora do desenvolvimento DECLARADO, sem
 * a chave pública ele aceitaria um cartão fabricado no banco: não sobe. E não sobe com a privada em lugar
 * nenhum: quem confere não pode assinar.
 */
export function exigirChavesDoSelo(o: { desenvolvimento: boolean; quem: string }, env: NodeJS.ProcessEnv = process.env): ChavesDoSelo {
  const publicas = chavesDoSelo(env)
  if (o.desenvolvimento) return publicas.length ? publicas : 'dispensado'
  if (env.HEILD_CARTAO_CHAVE_PRIVADA) throw new Error(`Tire HEILD_CARTAO_CHAVE_PRIVADA de ${o.quem}: quem confere a decisão do cartão não pode assiná-la. Ela é só da API.`)
  if (!publicas.length) throw new Error(`Defina HEILD_CARTAO_CHAVE_PUBLICA em ${o.quem}: sem ela, um cartão aprovado direto no banco valeria como decisão de uma pessoa. Na máquina de desenvolvimento, com o banco local, diga HEILD_WORKER_LOCAL=1 (no cofre, HEILD_COFRE_LOCAL=1).`)
  return publicas
}

/**
 * A máquina de desenvolvimento do worker, dita com todas as letras: `HEILD_WORKER_LOCAL=1`. O endereço do
 * banco sozinho não prova nada (um proxy do banco também atende em 127.0.0.1), mas o de fora desmente.
 */
export const workerLocal = (url: string, env: NodeJS.ProcessEnv = process.env) =>
  env.HEILD_WORKER_LOCAL === '1' && !/^prod/i.test(env.NODE_ENV ?? '') && !env.HEILD_AMBIENTE && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)

/** O do worker: só confere. No desenvolvimento declarado, assina também o que ele mesmo decide. */
export function seloDoWorker(url: string, env: NodeJS.ProcessEnv = process.env): Selo {
  const desenvolvimento = workerLocal(url, env)
  return { publicas: exigirChavesDoSelo({ desenvolvimento, quem: 'worker' }, env), privada: desenvolvimento ? chavePrivadaDoSelo(env) : null }
}

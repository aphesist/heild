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
  return tx`c.escritorio_id, c.id, c.execucao_id, c.tipo, c.ferramenta, c.argumentos, c.argumentos_hash, c.argumentos_editados, c.status, c.decidido_por, ${ms('c.decidido_em')} as decidido_em, ${ms('c.expira_em')} as expira_em, c.selo_decisao as selo`
}

/**
 * Sela a decisão que esta transação acabou de gravar. É a última escrita da decisão: depois do selo, nada
 * do que ele cobre muda. Sem a chave (desenvolvimento), não faz nada.
 */
export async function selarCartao(tx: Tx, cartao_id: string, privada: KeyObject | null | undefined): Promise<void> {
  if (!privada) return
  const [c] = await tx`select ${colunasDaDecisao(tx)} from cartao_aprovacao c where c.id = ${cartao_id}`
  if (!c?.decidido_por) throw new Error('Só se sela um cartão decidido.')
  await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set selo_decisao = ${selarDecisao(c as unknown as DecisaoDoCartao, privada)} where id = ${cartao_id}`)
}

const ed25519 = (k: KeyObject, nome: string) => {
  if (k.asymmetricKeyType !== 'ed25519') throw new Error(`${nome} tem de ser uma chave Ed25519.`)
  return k
}

/** A chave pública, em base64 (DER, SPKI). Presente e torta, o processo não sobe: falha fechada. */
export function chaveDoSelo(env: NodeJS.ProcessEnv = process.env): KeyObject | null {
  const texto = env.HEILD_CARTAO_CHAVE_PUBLICA?.trim()
  return texto ? ed25519(createPublicKey({ key: Buffer.from(texto, 'base64'), format: 'der', type: 'spki' }), 'HEILD_CARTAO_CHAVE_PUBLICA') : null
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

/** O selo como este processo o usa: assina, confere, ou nenhum dos dois (desenvolvimento). */
export interface Selo {
  privada?: KeyObject | null
  publica?: KeyObject | null
}

export function seloDoAmbiente(env: NodeJS.ProcessEnv = process.env): Selo {
  const s = { privada: chavePrivadaDoSelo(env), publica: chaveDoSelo(env) }
  if (s.privada && s.publica && !createPublicKey(s.privada).equals(s.publica)) throw new Error('HEILD_CARTAO_CHAVE_PRIVADA e HEILD_CARTAO_CHAVE_PUBLICA não são do mesmo par.')
  return s
}

/**
 * A partida de quem só confere (o worker e o cofre que usa a chave). Fora do desenvolvimento, sem a chave
 * pública ele aceitaria um cartão fabricado no banco: não sobe. E não sobe com a privada em lugar nenhum:
 * quem confere não pode assinar.
 */
export function exigirChaveDoSelo(o: { desenvolvimento: boolean; quem: string }, env: NodeJS.ProcessEnv = process.env): KeyObject | null {
  const publica = chaveDoSelo(env)
  if (o.desenvolvimento) return publica
  if (env.HEILD_CARTAO_CHAVE_PRIVADA) throw new Error(`Tire HEILD_CARTAO_CHAVE_PRIVADA de ${o.quem}: quem confere a decisão do cartão não pode assiná-la. Ela é só da API.`)
  if (!publica) throw new Error(`Defina HEILD_CARTAO_CHAVE_PUBLICA em ${o.quem}: sem ela, um cartão aprovado direto no banco valeria como decisão de uma pessoa.`)
  return publica
}

/** A máquina de desenvolvimento: o banco é daqui, e nada diz que é produção. */
export const bancoDeDesenvolvimento = (url: string, env: NodeJS.ProcessEnv = process.env) => env.NODE_ENV !== 'production' && !env.HEILD_AMBIENTE && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)

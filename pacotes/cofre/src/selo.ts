import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { canonico } from '@heild/processos'

/**
 * O selo da decisão de um cartão (combinado com a trilha do MCP aberto; ver BE-E4A.md). Quem decide é a
 * API, com a chave PRIVADA; o cofre e o worker só têm a PÚBLICA e conferem. Assim, quem escreve no
 * banco não fabrica aprovação, e quem só confere não assina.
 *
 * Sem `HEILD_CARTAO_CHAVE_PUBLICA` no processo, o selo não é exigido e valem as conferências do banco.
 */
export interface DecisaoDoCartao {
  escritorio_id: string
  id: string
  execucao_id: string | null
  /** Um cartão de orçamento aprovado não vale como aprovação de ato. */
  tipo: string
  ferramenta: string
  argumentos_hash: string | null
  status: string
  decidido_por: string | null
  decidido_em: Date | string | null
  expira_em: Date | string | null
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null)
const mensagem = (c: DecisaoDoCartao) =>
  Buffer.from(canonico({ finalidade: 'heild.cartao.decisao.v1', tipo: c.tipo, escritorio_id: c.escritorio_id, id: c.id, execucao_id: c.execucao_id, ferramenta: c.ferramenta, argumentos_hash: c.argumentos_hash, status: c.status, decidido_por: c.decidido_por, decidido_em: iso(c.decidido_em), expira_em: iso(c.expira_em) }))

/** O que a API grava em `selo_decisao`, na mesma escrita que decide. */
export const selarDecisao = (c: DecisaoDoCartao, privada: KeyObject) => sign(null, mensagem(c), privada).toString('base64')

export const seloConfere = (c: DecisaoDoCartao, selo: string | null | undefined, publica: KeyObject) => Boolean(selo) && verify(null, mensagem(c), publica, Buffer.from(selo!, 'base64'))

/** A chave pública vem em base64 (DER, SPKI). Presente e torta, o processo não sobe: falha fechada. */
export function chaveDoSelo(env: NodeJS.ProcessEnv = process.env): KeyObject | null {
  const texto = env.HEILD_CARTAO_CHAVE_PUBLICA?.trim()
  if (!texto) return null
  const k = createPublicKey({ key: Buffer.from(texto, 'base64'), format: 'der', type: 'spki' })
  if (k.asymmetricKeyType !== 'ed25519') throw new Error('HEILD_CARTAO_CHAVE_PUBLICA tem de ser uma chave Ed25519.')
  return k
}

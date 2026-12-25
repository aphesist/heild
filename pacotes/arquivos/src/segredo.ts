import { createHash, createHmac } from 'node:crypto'
import { segredoProprio } from '@heild/dominio'

/**
 * Os tokens de convite e de link compartilhado são derivados: HMAC(segredo do servidor, tipo e id).
 * O banco guarda só o hash; a fila e a resposta de idempotência levam só o id. Quem tem o banco não
 * tem o link, e o servidor consegue montar o mesmo link de novo sem guardá-lo.
 */
const LOCAL = 'segredo-local-dos-links-nao-usar-fora-daqui'

export function segredoDosLinks(env: NodeJS.ProcessEnv = process.env): string {
  const s = env.HEILD_SEGREDO_LINKS
  if (s) {
    if (!segredoProprio(s)) throw new Error('HEILD_SEGREDO_LINKS precisa de 32 caracteres ou mais, e não pode ser um dos segredos do repositório.')
    return s
  }
  if ((env.HEILD_DEMONSTRACAO ?? '1') !== '1') throw new Error('Defina HEILD_SEGREDO_LINKS (o mesmo na API e no worker): é com ele que os links de convite e de compartilhamento são assinados.')
  return LOCAL
}

export type TipoToken = 'convite' | 'link'
export const tokenDe = (tipo: TipoToken, escritorio_id: string, id: string) => createHmac('sha256', segredoDosLinks()).update(`${tipo}\u0000${escritorio_id}\u0000${id}`).digest('base64url')
export const hashDoToken = (token: string) => createHash('sha256').update(token).digest('hex')

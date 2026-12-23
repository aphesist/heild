import { ErroHeild } from '@heild/processos'

/** O cursor das listas: a data e o id da última linha, opaco para quem recebe. */
export const marca = (em: Date, id: string) => Buffer.from(JSON.stringify([em.toISOString(), id])).toString('base64url')

export function lerMarca(v: string | undefined): [string, string] | null {
  if (!v) return null
  try {
    const [d, id] = JSON.parse(Buffer.from(v, 'base64url').toString()) as [string, string]
    if (typeof id === 'string' && !Number.isNaN(Date.parse(d))) return [new Date(d).toISOString(), id]
  } catch {
    // cai no erro abaixo
  }
  throw new ErroHeild('CURSOR_INVALIDO', 'O cursor da lista não vale mais; comece do início.', 'depois_de')
}

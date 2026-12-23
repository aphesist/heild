/**
 * Limpeza de texto que vem de fora (nome de aplicativo, dado de cliente): tira controle, marca de
 * direção e caracteres invisíveis, que escondem instrução de quem lê e aparecem para o modelo.
 */
const FAIXAS: [number, number][] = [
  [0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x34f, 0x34f], [0x61c, 0x61c], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f],
  [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff0, 0xfffb], [0xe0000, 0xe0fff],
]
const INVISIVEIS = new RegExp(`[${FAIXAS.map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join('')}]`, 'gu')

export const semInvisiveis = (v: string): string => v.replace(INVISIVEIS, '')

/** Uma linha só, com teto. */
export const umaLinha = (v: string, maximo: number): string => {
  const t = semInvisiveis(v).replace(/\s+/g, ' ').trim()
  return t.length > maximo ? `${t.slice(0, maximo - 1)}…` : t
}

/** Limpa todo texto de um valor JSON. */
export function limpar(v: unknown): unknown {
  if (typeof v === 'string') return semInvisiveis(v)
  if (Array.isArray(v)) return v.map(limpar)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [semInvisiveis(k), limpar(x)]))
  return v
}

export const escapar = (v: string): string => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

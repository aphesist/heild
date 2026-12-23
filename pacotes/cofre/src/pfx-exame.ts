/**
 * Exame do arquivo ANTES de qualquer biblioteca abrir: anda pela estrutura (ASN.1) e recusa o que só
 * existe para gastar processador. Um .pfx de verdade tem poucos envelopes e alguns milhares de
 * iterações; um hostil declara milhões e prende quem tentar a senha. Sem dependências: roda também na
 * thread do certificado.
 */
export const MAX_ITERACOES = 100_000
/** Derivações de chave à vista (cada saco cifrado e o lacre têm a sua). */
const MAX_DERIVACOES = 10
const MAX_NOS = 5_000
const MAX_PROFUNDIDADE = 40

interface No {
  tag: number
  de: number
  ate: number
  fim: number
}

/** Um elemento em `i`. Comprimento indefinido (BER) termina em 00 00 e é resolvido por quem percorre. */
function ler(b: Uint8Array, i: number, limite: number): (No & { indefinido: boolean }) | null {
  if (i + 2 > limite) return null
  const tag = b[i]!
  if ((tag & 0x1f) === 0x1f) return null
  let p = i + 1
  const l = b[p++]!
  if (l === 0x80) return tag & 0x20 ? { tag, de: p, ate: limite, fim: limite, indefinido: true } : null
  let n = l
  if (l & 0x80) {
    const casas = l & 0x7f
    if (casas > 4 || p + casas > limite) return null
    n = 0
    for (let k = 0; k < casas; k++) n = n * 256 + b[p++]!
  }
  return p + n > limite ? null : { tag, de: p, ate: p + n, fim: p + n, indefinido: false }
}

const inteiro = (b: Uint8Array, n: No): number => {
  let v = 0
  for (let k = n.de; k < n.ate; k++) v = Math.min(v * 256 + b[k]!, Number.MAX_SAFE_INTEGER)
  return v
}

/** `ok`, ou o motivo da recusa. */
export function examinarPfx(b: Uint8Array): 'ok' | 'fora_do_formato' | 'caro_demais' {
  let nos = 0
  let derivacoes = 0
  let caro = false
  /** Percorre os irmãos de `de` até `ate`; devolve onde parou, ou -1 se não é ASN.1. */
  const andar = (de: number, ate: number, fundo: number, indefinido: boolean): number => {
    if (fundo > MAX_PROFUNDIDADE) return (caro = true), -1
    let i = de
    let antes: No | null = null
    while (i < ate) {
      if (indefinido && b[i] === 0 && b[i + 1] === 0) return i + 2
      const n = ler(b, i, ate)
      if (!n) return -1
      if (++nos > MAX_NOS) return (caro = true), -1
      if (n.tag & 0x20) {
        const parou = andar(n.de, n.ate, fundo + 1, n.indefinido)
        if (parou < 0) return -1
        if (n.indefinido) n.fim = n.ate = parou
      } else if (n.tag === 0x04 && b[n.de] === 0x30) {
        // O conteúdo do PKCS#12 vem embrulhado: outra estrutura dentro de uma cadeia de bytes. Se não for, é só um dado.
        const marca = { nos, derivacoes }
        if (andar(n.de, n.ate, fundo + 1, false) < 0) {
          if (caro) return -1
          ;({ nos, derivacoes } = marca)
        }
      } else if (n.tag === 0x02 && antes && (antes.tag & 0xdf) === 0x04) {
        // Sal seguido de número: iterações da derivação de chave (PKCS#12, PBKDF2 e o lacre).
        derivacoes++
        if (inteiro(b, n) > MAX_ITERACOES || derivacoes > MAX_DERIVACOES) return (caro = true), -1
      }
      antes = n
      i = n.fim
    }
    return indefinido ? -1 : i
  }
  if (b[0] !== 0x30) return 'fora_do_formato'
  const parou = andar(0, b.length, 0, false)
  return caro ? 'caro_demais' : parou < 0 ? 'fora_do_formato' : 'ok'
}

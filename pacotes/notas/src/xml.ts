import { gunzipSync } from 'node:zlib'
import { XMLParser } from 'fast-xml-parser'
import { ErroConector } from '@heild/conectores'

export type No = Record<string, any>

const leitor = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  // Tudo texto: chave, NSU e valor perdem zero e precisão quando viram número.
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (nome) => nome === 'det' || nome === 'docZip' || nome === 'retEvento' || nome === 'autXML',
})

export const foraDoFormato = (oque: string) => new ErroConector('ESQUEMA_EXTERNO', `${oque} veio num formato que não conhecemos.`)

/** Lê XML de fora. É dado, nunca instrução: DOCTYPE e entidade própria são recusados. */
export function lerXml(xml: string, oque: string): No {
  if (/<!(DOCTYPE|ENTITY)/i.test(xml)) throw foraDoFormato(oque)
  try {
    return leitor.parse(xml) as No
  } catch {
    throw foraDoFormato(oque)
  }
}

export function descomprimir(base64: string, oque: string): string {
  try {
    return gunzipSync(Buffer.from(base64, 'base64'), { maxOutputLength: 20 * 1024 * 1024 }).toString('utf8')
  } catch {
    throw foraDoFormato(oque)
  }
}

export const escapar = (t: string) => t.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)

/** "1234.5" vira 123450 centavos, sem passar por ponto flutuante. */
export function centavos(v: unknown): number {
  const m = /^(\d{1,15})(?:\.(\d+))?$/.exec(typeof v === 'string' ? v.trim() : '')
  if (!m) return 0
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0').slice(0, 2))
}

export const texto = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
/** O digest que o `Signature` de um evento declara: identifica aquele envio, e volta igual do órgão. */
export const digestDe = (assinado: No | undefined): string | null => texto(assinado?.Signature?.SignedInfo?.Reference?.DigestValue)?.replaceAll(/\s/g, '') ?? null
export const documentoDe = (n: No | undefined): string | null => texto(n?.CNPJ) ?? texto(n?.CPF)

export function dataHora(v: unknown): Date | null {
  const t = texto(v)
  const d = t ? new Date(t) : null
  return d && !Number.isNaN(d.getTime()) ? d : null
}

/** Competência pelo relógio de quem emitiu (os primeiros sete caracteres), não pelo UTC. */
export const competenciaDe = (v: unknown): string | null => /^\d{4}-(0[1-9]|1[0-2])/.exec(texto(v) ?? '')?.[0] ?? null

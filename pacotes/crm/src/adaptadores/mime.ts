import { randomUUID } from 'node:crypto'
import type { Saida } from './contrato.ts'

/** O cabeçalho que liga o e-mail enviado à nossa mensagem (a caixa devolve o enviado na captura). */
export const CABECALHO_HEILD = 'X-Heild-Mensagem'

const limpo = (s: string) => s.replace(/[\r\n]+/g, ' ').trim()
const palavra = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`)
const em76 = (b64: string) => b64.replace(/.{1,76}/g, '$&\r\n')

export const endereco = (nome: string | null, email: string) => (nome ? `"${palavra(limpo(nome)).replace(/["\\]/g, '')}" <${limpo(email)}>` : limpo(email))
/** `"Maria" <maria@x.com>` → partes. */
export function lerEndereco(v: string): { nome: string | null; email: string } | null {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(v) ?? /([^\s<>,;"]+@[^\s<>,;"]+)/.exec(v)
  if (!m) return null
  const nome = v.slice(0, m.index).replace(/["<]/g, '').trim()
  return { nome: nome && nome !== m[1] ? nome.slice(0, 120) : null, email: m[1]!.toLowerCase() }
}

/** RFC 5322 com anexos: o que o Gmail recebe em `raw`. Cabeçalho nunca leva quebra de linha de fora. */
export function montarMime(de: string, s: Saida): string {
  const divisa = `heild-${randomUUID()}`
  const cab = [
    `From: ${limpo(de)}`,
    `To: ${endereco(s.email?.para_nome ?? null, s.chat_id)}`,
    `Subject: ${palavra(limpo(s.email?.assunto ?? ''))}`,
    'MIME-Version: 1.0',
    `${CABECALHO_HEILD}: ${limpo(s.mensagem_id)}`,
    ...(s.email?.rfc_id ? [`In-Reply-To: ${limpo(s.email.rfc_id)}`, `References: ${limpo(s.email.rfc_id)}`] : []),
  ]
  const texto = `Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${em76(Buffer.from(s.texto).toString('base64'))}`
  if (!s.anexos.length) return `${cab.join('\r\n')}\r\n${texto}`
  const anexos = s.anexos.map((a) => `--${divisa}\r\nContent-Type: ${limpo(a.mime)}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${palavra(limpo(a.nome)).replace(/"/g, '')}"\r\n\r\n${em76(Buffer.from(a.bytes).toString('base64'))}`)
  return `${cab.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${divisa}"\r\n\r\n--${divisa}\r\n${texto}\r\n${anexos.join('\r\n')}\r\n--${divisa}--\r\n`
}

export const textoDeHtml = (html: string) =>
  html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<\/?(?:a|b|i|u|em|strong|span|font|small|sup|sub|mark)\b[^>]*>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

export const MAX_CORPO = 100_000

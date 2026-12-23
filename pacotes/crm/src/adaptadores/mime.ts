import { randomUUID } from 'node:crypto'
import type { Saida } from './contrato.ts'

/** O cabeçalho que liga o e-mail enviado à nossa mensagem (a caixa devolve o enviado na captura). */
export const CABECALHO_HEILD = 'X-Heild-Mensagem'

const limpo = (s: string) => s.replace(/[\r\n]+/g, ' ').trim()
const palavra = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`)
const em76 = (b64: string) => b64.replace(/.{1,76}/g, '$&\r\n')

export const endereco = (nome: string | null, email: string) => (nome ? `"${palavra(limpo(nome)).replace(/["\\]/g, '')}" <${limpo(email)}>` : limpo(email))
/**
 * O cabeçalho com o texto entre aspas e os comentários apagados (RFC 5322, 3.2.2 e 3.2.4), no mesmo
 * tamanho: o que quem mandou escreveu ali é texto, nunca endereço nem resultado. Nulo se não fecha.
 */
function semTextoLivre(v: string): string | null {
  let fora = ''
  let aspas = false
  let comentario = 0
  for (let i = 0; i < v.length; i++) {
    const c = v[i]!
    if ((aspas || comentario) && c === '\\') {
      fora += '  '
      i++
    } else if (!comentario && c === '"') {
      aspas = !aspas
      fora += ' '
    } else if (!aspas && (c === '(' || (comentario && c === ')'))) {
      comentario += c === '(' ? 1 : -1
      fora += ' '
    } else fora += aspas || comentario ? ' ' : c
  }
  return aspas || comentario ? null : fora.slice(0, v.length)
}
/**
 * Os endereços de um From ou To. O nome pode trazer outro endereço (`"Marina <a@x.com>" <b@y.com>`):
 * vale só o que está fora das aspas. `unico`: há um endereço só, sem sobra; senão, não há de quem provar.
 */
export function lerEnderecos(v: string): { lista: { nome: string | null; email: string }[]; unico: boolean } {
  const fora = semTextoLivre(v)
  const achados = [...(fora ?? '').matchAll(/[^\s<>,;:"@]+@[^\s<>,;:"@]+/g)]
  // Fora do formato (parte local entre aspas, aspas que não fecham): a mensagem entra, sem prova de quem é.
  if (!achados.length) return { lista: v.includes('@') ? [{ nome: null, email: v.replace(/[\s<>]/g, '').slice(0, 200).toLowerCase() }] : [], unico: false }
  let ate = 0
  let coladas = false
  const lista = achados.map((m) => {
    // `<"x"cliente@padaria.com>`: as aspas são parte do endereço, que então é outro.
    if (v[m.index - 1] === '"' || v[m.index + m[0].length] === '"') coladas = true
    const nome = v.slice(ate, m.index).replace(/["<>,;\\]/g, ' ').replace(/\s+/g, ' ').trim()
    ate = m.index + m[0].length
    return { nome: nome ? nome.slice(0, 120) : null, email: m[0].toLowerCase() }
  })
  return { lista, unico: !coladas && new Set(lista.map((x) => x.email)).size === 1 && fora!.split('@').length - 1 === achados.length }
}
/** Quem mandou: o último endereço do From, que é o que o provedor confere. */
export const lerRemetente = (v: string) => lerEnderecos(v).lista.at(-1) ?? null

/**
 * O provedor da caixa provou que o remetente é quem diz ser? Vale só o `Authentication-Results` do
 * topo, que é o do próprio provedor (os de baixo podem ter vindo com o e-mail), com um único
 * `dmarc=pass` para o domínio exato do From. `servidor`: quem assina o resultado (Gmail); nulo quando ele
 * não se identifica (Microsoft 365 começa direto pelos resultados). O cabeçalho repete dados de quem
 * mandou (o MAIL FROM): resultado entre aspas ou em comentário não conta e só é aceito no `arc=` (o Gmail
 * resume ali o que o servidor anterior viu); dois resultados ou parte local entre aspas anulam a prova. Mais de um From, ou mais de um endereço nele: não há de quem provar.
 */
export function remetenteAutenticado(cabecalhos: { name: string; value: string }[], remetente: string, servidor: string | null): boolean {
  const de = (nome: string) => cabecalhos.filter((h) => h.name.toLowerCase() === nome)
  const topo = de('authentication-results')[0]?.value
  const from = de('from')
  if (!topo || from.length > 1) return false
  if (from[0]) {
    const f = lerEnderecos(from[0].value)
    if (!f.unico || f.lista[0]!.email !== remetente.toLowerCase()) return false
  }
  const fora = semTextoLivre(topo)
  if (fora === null || /"\s*@/.test(topo) || fora.match(/dmarc\s*=/gi)?.length !== 1) return false
  // `fora` tem o mesmo tamanho: dá para ver, parte a parte, o que estava em comentário ou aspas.
  let ate = 0
  for (const p of fora.split(';')) {
    const escondidos = (topo.slice(ate, ate + p.length).match(/dmarc\s*=/gi)?.length ?? 0) - (p.match(/dmarc\s*=/gi)?.length ?? 0)
    if (escondidos && !/^\s*arc\s*=/i.test(p)) return false
    ate += p.length + 1
  }
  const partes = fora.split(';').map((p) => p.trim().toLowerCase()).filter(Boolean)
  if (servidor ? partes.shift() !== servidor : !/^(spf|dkim|dmarc|compauth)=/.test(partes[0] ?? '')) return false
  if (partes.some((p) => !/^[a-z0-9-]+=/.test(p))) return false
  const dmarc = partes.find((p) => p.startsWith('dmarc=')) ?? ''
  const dominios = [...dmarc.matchAll(/\bheader\.from=([^\s;]+)/g)].map((m) => m[1])
  return /^dmarc=pass(\s|$)/.test(dmarc) && dominios.length === 1 && dominios[0] === remetente.split('@').at(-1)!.toLowerCase()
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

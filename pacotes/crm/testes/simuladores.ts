import { createHmac, randomUUID } from 'node:crypto'
import type { Buscar } from '../src/externo.ts'

/**
 * Os fornecedores de fora, simulados no formato da documentação deles: WAHA (motor GOWS), WhatsApp
 * Cloud API, Gmail e Microsoft Graph. Entram pelo `buscar` do conector, então o HTTP, a autenticação e
 * a validação por esquema são os de verdade.
 */
export interface Chamada { metodo: string; url: URL; cabecalhos: Headers; corpo: any }
type Falha = { status: number; corpo: unknown; cabecalhos?: Record<string, string>; depois?: boolean } | 'cai_antes' | 'cai_depois'

const json = (corpo: unknown, status = 200, cabecalhos: Record<string, string> = {}) => new Response(status === 202 || status === 204 ? null : JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...cabecalhos } })

export const SEGREDOS: Record<string, string> = {
  HEILD_SEGREDO_WHATSAPP_WEB_API_KEY: 'chave-do-gateway-de-teste',
  HEILD_SEGREDO_WHATSAPP_WEB_WEBHOOK_HMAC: 'hmac-do-gateway-de-teste',
  HEILD_SEGREDO_WHATSAPP_CLOUD_APP_SECRET: 'app-secret-de-teste',
  HEILD_SEGREDO_WHATSAPP_CLOUD_VERIFY_TOKEN: 'verificacao-de-teste',
  HEILD_SEGREDO_GMAIL_CLIENT_ID: 'cliente-gmail', HEILD_SEGREDO_GMAIL_CLIENT_SECRET: 'segredo-gmail',
  HEILD_SEGREDO_GRAPH_CLIENT_ID: 'cliente-graph', HEILD_SEGREDO_GRAPH_CLIENT_SECRET: 'segredo-graph',
}

export class Simulador {
  chamadas: Chamada[] = []
  /** Mensagens que saíram pelo WAHA, na ordem. */
  waha: { sessao: string; chat: string; texto: string; id: string; tipo: 'texto' | 'arquivo'; arquivo?: { nome: string; mime: string; bytes: Buffer }; responde_a?: string }[] = []
  sessoes = new Map<string, { status: string; me: { id: string; pushName: string } | null; config: any }>()
  semWhatsapp = new Set<string>()
  lids = new Map<string, string>()
  arquivos = new Map<string, Buffer>()
  meta: { numero: string; corpo: any; id: string }[] = []
  numerosMeta = new Map<string, string>()
  midiasMeta = new Map<string, Buffer>()
  gmail = { caixa: '', historico: 1000, mensagens: new Map<string, any>(), novas: [] as { historico: number; id: string }[], enviadas: [] as { raw: string; threadId?: string }[], vencido: false }
  graph = { caixa: '', entrada: [] as any[], enviados: [] as any[], anexos: new Map<string, any[]>(), rascunhos: [] as any[], enviadas: [] as string[], responder_a: null as string[] | null, vencido: false }
  private falhas: { casa: RegExp; falha: Falha }[] = []

  /** A próxima chamada que casar falha assim. `cai_depois`: o fornecedor fez, a resposta se perdeu; `depois`: fez e respondeu erro. */
  falhar(casa: RegExp, falha: Falha) {
    this.falhas.push({ casa, falha })
  }

  readonly buscar: Buscar = async (endereco, init) => {
    const url = new URL(endereco)
    const metodo = init.method ?? 'GET'
    const cabecalhos = new Headers(init.headers)
    const cru = init.body == null ? '' : typeof init.body === 'string' ? init.body : Buffer.from(init.body as Uint8Array).toString('latin1')
    const tipo = cabecalhos.get('content-type') ?? ''
    const corpo = tipo.includes('json') && cru ? JSON.parse(cru) : tipo.includes('x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(cru)) : cru
    const c: Chamada = { metodo, url, cabecalhos, corpo }
    this.chamadas.push(c)
    const i = this.falhas.findIndex((f) => f.casa.test(`${metodo} ${url.pathname}${url.search}`))
    const falha = i >= 0 ? this.falhas.splice(i, 1)[0]!.falha : null
    if (falha === 'cai_antes') throw new TypeError('fetch failed')
    if (falha && falha !== 'cai_depois' && falha.depois) this.responder(c)
    if (falha && falha !== 'cai_depois') return json(falha.corpo, falha.status, falha.cabecalhos)
    const r = this.responder(c)
    if (falha === 'cai_depois') throw new TypeError('fetch failed')
    return r
  }

  private responder(c: Chamada): Response {
    switch (c.url.host) {
      case 'wa-gateway:3000': return this.doWaha(c)
      case 'graph.facebook.com': case 'lookaside.fbsbx.com': return this.daMeta(c)
      case 'oauth2.googleapis.com': case 'login.microsoftonline.com':
        return c.corpo.grant_type === 'refresh_token' && c.corpo.refresh_token === 'renovacao-boa' ? json({ access_token: `acesso-${c.url.host}`, expires_in: 3599, token_type: 'Bearer' }) : json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400)
      case 'gmail.googleapis.com': return this.doGmail(c)
      case 'graph.microsoft.com': return this.doGraph(c)
      default: throw new Error(`Chamada a um host que não devia: ${c.url.host}`)
    }
  }

  /* ---------- WAHA ---------- */

  private doWaha(c: Chamada): Response {
    if (c.cabecalhos.get('x-api-key') !== SEGREDOS.HEILD_SEGREDO_WHATSAPP_WEB_API_KEY) return json({ message: 'Unauthorized', statusCode: 401 }, 401)
    const p = c.url.pathname
    const rota = `${c.metodo} ${p}`
    const sessao = (nome: string) => ({ name: nome, status: this.sessoes.get(nome)!.status, config: this.sessoes.get(nome)!.config, me: this.sessoes.get(nome)!.me, engine: { engine: 'GOWS' } })
    let m: RegExpExecArray | null
    if (rota === 'POST /api/sessions') {
      this.sessoes.set(c.corpo.name, { status: 'STARTING', me: null, config: c.corpo.config })
      return json(sessao(c.corpo.name), 201)
    }
    if ((m = /^\/api\/sessions\/([^/]+)(\/start|\/logout)?$/.exec(p))) {
      const s = this.sessoes.get(m[1]!)
      if (!s) return json({ message: 'Session not found', error: 'Not Found', statusCode: 404 }, 404)
      if (m[2] === '/start') s.status = s.me ? 'WORKING' : 'SCAN_QR_CODE'
      if (m[2] === '/logout') Object.assign(s, { status: 'STOPPED', me: null })
      const r = json(sessao(m[1]!), c.metodo === 'POST' ? 201 : 200)
      if (c.metodo === 'DELETE') this.sessoes.delete(m[1]!)
      return r
    }
    if ((m = /^\/api\/([^/]+)\/auth\/qr$/.exec(p))) return this.sessoes.get(m[1]!)?.status === 'SCAN_QR_CODE' ? json({ mimetype: 'image/png', data: Buffer.from('imagem do qr').toString('base64') }) : json({ error: 'Session status is not as expected', status: this.sessoes.get(m[1]!)?.status, expected: ['SCAN_QR_CODE'] }, 422)
    if (rota === 'POST /api/sendText' || rota === 'POST /api/sendFile') {
      const s = this.sessoes.get(c.corpo.session)
      if (s?.status !== 'WORKING') return json({ error: 'Session status is not as expected. Try again later or restart the session', session: c.corpo.session, status: s?.status ?? 'STOPPED', expected: ['WORKING'] }, 422)
      const texto = rota.endsWith('Text')
      const id = c.corpo.id ?? `3EB0${randomUUID().replaceAll('-', '').slice(0, 18).toUpperCase()}`
      this.waha.push({ sessao: c.corpo.session, chat: c.corpo.chatId, texto: texto ? c.corpo.text : c.corpo.caption, id, tipo: texto ? 'texto' : 'arquivo', ...(texto ? {} : { arquivo: { nome: c.corpo.file.filename, mime: c.corpo.file.mimetype, bytes: Buffer.from(c.corpo.file.data, 'base64') } }), ...(c.corpo.reply_to ? { responde_a: c.corpo.reply_to } : {}) })
      return json({ id: `true_${c.corpo.chatId}_${id}`, timestamp: Math.floor(Date.now() / 1000), from: s.me?.id, fromMe: true, source: 'api', to: c.corpo.chatId, body: texto ? c.corpo.text : c.corpo.caption, hasMedia: !texto, ack: 0, ackName: 'PENDING', _data: {} }, 201)
    }
    if (/^POST \/api\/(sendSeen|startTyping|stopTyping)$/.test(rota)) return json({ result: true }, 201)
    if (rota === 'GET /api/contacts/check-exists') {
      const fone = c.url.searchParams.get('phone')!
      return this.semWhatsapp.has(fone) ? json({ numberExists: false }) : json({ numberExists: true, chatId: `${fone}@c.us` })
    }
    if ((m = /^\/api\/[^/]+\/lids\/(.+)$/.exec(p))) {
      const lid = decodeURIComponent(m[1]!)
      return json({ lid, pn: this.lids.get(lid) ?? null })
    }
    if ((m = /^\/api\/[^/]+\/chats\/[^/]+\/messages\/(.+)$/.exec(p))) {
      const id = decodeURIComponent(m[1]!)
      const foi = this.waha.find((x) => id === `true_${x.chat}_${x.id}`)
      return foi ? json({ id, timestamp: 1, fromMe: true, body: foi.texto }) : json({ message: 'Message not found', statusCode: 404 }, 404)
    }
    if ((m = /^\/api\/files\/(.+)$/.exec(p))) {
      const b = this.arquivos.get(m[1]!)
      return b ? new Response(new Uint8Array(b), { headers: { 'content-type': 'application/octet-stream' } }) : json({ statusCode: 404 }, 404)
    }
    throw new Error(`Rota do WAHA não simulada: ${rota}`)
  }

  /** O celular leu o QR (ou voltou): a sessão funciona. */
  parear(sessao: string, numero: string) {
    numeros.set(sessao, numero)
    Object.assign(this.sessoes.get(sessao)!, { status: 'WORKING', me: { id: `${numero}@c.us`, pushName: 'Escritório' } })
  }

  /* ---------- Meta ---------- */

  private daMeta(c: Chamada): Response {
    if (!/^Bearer token-meta-/.test(c.cabecalhos.get('authorization') ?? '')) return json({ error: { message: 'Error validating access token', type: 'OAuthException', code: 190, fbtrace_id: 'A' } }, 401)
    if (c.url.host === 'lookaside.fbsbx.com') return new Response(new Uint8Array(this.midiasMeta.get(c.url.searchParams.get('mid')!)!), { headers: { 'content-type': 'image/jpeg' } })
    const [, versao, id, acao] = c.url.pathname.split('/')
    if (versao !== 'v27.0') throw new Error(`Versão inesperada: ${versao}`)
    if (acao === 'messages') {
      const wamid = `wamid.${Buffer.from(randomUUID()).toString('base64')}`
      this.meta.push({ numero: id!, corpo: c.corpo, id: wamid })
      return json({ messaging_product: 'whatsapp', contacts: [{ input: c.corpo.to, wa_id: c.corpo.to }], messages: [{ id: wamid, message_status: 'accepted' }] })
    }
    if (acao === 'media') return json({ id: '9001' })
    if (this.midiasMeta.has(id!)) return json({ messaging_product: 'whatsapp', url: `https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=${id}`, mime_type: 'image/jpeg', sha256: 'x', file_size: 10, id })
    const numero = this.numerosMeta.get(id!)
    return numero ? json({ id, display_phone_number: numero, quality_rating: 'GREEN' }) : json({ error: { message: 'Unsupported get request.', type: 'GraphMethodException', code: 100, fbtrace_id: 'A' } }, 400)
  }

  /* ---------- Gmail ---------- */

  chegarNoGmail(o: { id: string; fio: string; de: string; assunto: string; texto: string; html?: boolean; anexo?: { nome: string; mime: string; bytes: Buffer }; marcadores?: string[]; em?: Date; cabecalhos?: Record<string, string>; para?: string; autenticacao?: string | null }) {
    const dominio = /@([^>\s]+)/.exec(o.de)?.[1]?.toLowerCase()
    const prova = o.autenticacao === undefined ? `mx.google.com;\r\n       dkim=pass header.i=@${dominio} header.s=s1 header.b=abc;\r\n       spf=pass (google.com: domain of x@${dominio} designates 1.2.3.4 as permitted sender) smtp.mailfrom=x@${dominio};\r\n       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${dominio}` : o.autenticacao
    const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url')
    const cabecalhos = { ...(prova ? { 'Authentication-Results': prova } : {}), From: o.de, To: o.para ?? this.gmail.caixa, Subject: o.assunto, 'Message-ID': `<${o.id}@exemplo.test>`, ...o.cabecalhos }
    const corpo = { partId: '0', mimeType: o.html ? 'text/html' : 'text/plain', filename: '', headers: [], body: { size: o.texto.length, data: b64(o.texto) } }
    const parts = [corpo, ...(o.anexo ? [{ partId: '1', mimeType: o.anexo.mime, filename: o.anexo.nome, headers: [], body: { attachmentId: `anexo-${o.id}`, size: o.anexo.bytes.length } }] : [])]
    this.gmail.mensagens.set(o.id, { id: o.id, threadId: o.fio, labelIds: o.marcadores ?? ['INBOX', 'UNREAD'], snippet: '', historyId: String(++this.gmail.historico), internalDate: String((o.em ?? new Date()).getTime()), payload: { partId: '', mimeType: 'multipart/mixed', filename: '', headers: Object.entries(cabecalhos).map(([name, value]) => ({ name, value })), body: { size: 0 }, parts }, sizeEstimate: 1, anexo: o.anexo?.bytes })
    this.gmail.novas.push({ historico: this.gmail.historico, id: o.id })
  }
  private doGmail(c: Chamada): Response {
    if (c.cabecalhos.get('authorization') !== 'Bearer acesso-oauth2.googleapis.com') return json({ error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } }, 401)
    const p = c.url.pathname.replace('/gmail/v1/users/me', '')
    let m: RegExpExecArray | null
    if (p === '/profile') return json({ emailAddress: this.gmail.caixa, messagesTotal: 1, threadsTotal: 1, historyId: String(this.gmail.historico) })
    if (p === '/history') {
      if (this.gmail.vencido) { this.gmail.vencido = false; return json({ error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND' } }, 404) }
      const desde = Number(c.url.searchParams.get('startHistoryId'))
      const novas = this.gmail.novas.filter((n) => n.historico > desde)
      return json({ ...(novas.length ? { history: novas.map((n) => ({ id: String(n.historico), messages: [{ id: n.id }], messagesAdded: [{ message: { id: n.id, threadId: 't', labelIds: this.gmail.mensagens.get(n.id).labelIds } }] })) } : {}), historyId: String(this.gmail.historico) })
    }
    if (p === '/messages') return json({ messages: [...this.gmail.mensagens.values()].map((x) => ({ id: x.id, threadId: x.threadId })), resultSizeEstimate: 1 })
    if (p === '/messages/send') {
      this.gmail.enviadas.push(c.corpo)
      return json({ id: `env-${this.gmail.enviadas.length}`, threadId: c.corpo.threadId ?? `fio-env-${this.gmail.enviadas.length}`, labelIds: ['SENT'] })
    }
    if ((m = /^\/messages\/([^/]+)\/attachments\/.+$/.exec(p))) { const b = this.gmail.mensagens.get(m[1]!).anexo as Buffer; return json({ size: b.length, data: b.toString('base64url') }) }
    if ((m = /^\/messages\/([^/]+)$/.exec(p))) { const { anexo: _a, ...x } = this.gmail.mensagens.get(m[1]!) ?? {}; return x.id ? json(x) : json({ error: { code: 404 } }, 404) }
    throw new Error(`Rota do Gmail não simulada: ${p}`)
  }

  /* ---------- Microsoft Graph ---------- */

  chegarNoGraph(o: { id: string; fio: string; de: string; nome?: string; assunto: string; texto: string; anexo?: { nome: string; mime: string; bytes: Buffer }; em?: Date; autenticacao?: string | null }) {
    const dominio = o.de.split('@')[1]!.toLowerCase()
    const prova = o.autenticacao === undefined ? `spf=pass (sender IP is 1.2.3.4) smtp.mailfrom=${dominio}; dkim=pass (signature was verified) header.d=${dominio};dmarc=pass action=none header.from=${dominio};compauth=pass reason=100` : o.autenticacao
    this.graph.entrada.push({ internetMessageHeaders: [...(prova ? [{ name: 'Authentication-Results', value: prova }] : []), { name: 'From', value: o.de }], '@odata.etag': 'W/"1"', id: o.id, conversationId: o.fio, subject: o.assunto, isDraft: false, hasAttachments: Boolean(o.anexo), receivedDateTime: (o.em ?? new Date()).toISOString(), sentDateTime: new Date().toISOString(), body: { contentType: 'text', content: o.texto }, from: { emailAddress: { name: o.nome ?? '', address: o.de } }, toRecipients: [{ emailAddress: { address: this.graph.caixa } }] })
    if (o.anexo) this.graph.anexos.set(o.id, [{ '@odata.type': '#microsoft.graph.fileAttachment', id: `anexo-${o.id}`, name: o.anexo.nome, contentType: o.anexo.mime, size: o.anexo.bytes.length, isInline: false, bytes: o.anexo.bytes }])
  }
  private doGraph(c: Chamada): Response {
    if (c.cabecalhos.get('authorization') !== 'Bearer acesso-login.microsoftonline.com') return json({ error: { code: 'InvalidAuthenticationToken', message: 'Access token has expired.' } }, 401)
    const p = c.url.pathname.replace('/v1.0/me', '')
    let m: RegExpExecArray | null
    if (p === '') return json({ mail: this.graph.caixa, userPrincipalName: this.graph.caixa })
    if ((m = /^\/mailFolders\/(inbox|sentitems)\/messages\/delta$/.exec(p))) {
      const lista = m[1] === 'inbox' ? this.graph.entrada : this.graph.enviados
      const marca = c.url.searchParams.get('$deltatoken')
      if (marca && this.graph.vencido) { this.graph.vencido = false; return json({ error: { code: 'syncStateNotFound', message: 'The sync state generation is not found.' } }, 410) }
      return json({ '@odata.context': 'x', value: lista.slice(Number(marca ?? (c.url.searchParams.get('$filter') ? 0 : 0))), '@odata.deltaLink': `https://graph.microsoft.com/v1.0/me/mailFolders/${m[1]}/messages/delta?$deltatoken=${lista.length}` })
    }
    if ((m = /^\/messages\/([^/]+)\/attachments\/[^/]+\/\$value$/.exec(p))) return new Response(new Uint8Array(this.graph.anexos.get(decodeURIComponent(m[1]!))![0].bytes))
    if ((m = /^\/messages\/([^/]+)\/attachments$/.exec(p))) return json({ value: (this.graph.anexos.get(decodeURIComponent(m[1]!)) ?? []).map(({ bytes: _b, ...a }) => a) })
    if (c.metodo === 'DELETE' && /^\/messages\/rascunho-\d+$/.test(p)) { this.graph.rascunhos.at(-1)!.apagado = true; return new Response(null, { status: 204 }) }
    if ((m = /^\/messages\/([^/]+)\/send$/.exec(p))) { this.graph.enviadas.push(decodeURIComponent(m[1]!)); return json(null, 202) }
    if (p === '/messages' || /\/createReply$/.test(p)) {
      const id = `rascunho-${this.graph.rascunhos.length + 1}`
      this.graph.rascunhos.push({ id, resposta_a: p === '/messages' ? null : decodeURIComponent(p.split('/')[2]!), corpo: c.corpo })
      // `responder_a`: o e-mail recebido trazia Reply-To, e o rascunho nasce para esses endereços.
      const para = p !== '/messages' && this.graph.responder_a ? this.graph.responder_a.map((address) => ({ emailAddress: { address } })) : (c.corpo.message ?? c.corpo).toRecipients
      return json({ id, conversationId: p === '/messages' ? `fio-${id}` : 'fio-resposta', isDraft: true, toRecipients: para, ccRecipients: [], bccRecipients: [] }, 201)
    }
    throw new Error(`Rota da Graph não simulada: ${c.metodo} ${p}`)
  }
}

/* ---------- Webhooks no formato de cada fornecedor ---------- */

let serie = 0
/** O número de cada sessão pareada: o WAHA o repete em `me` a cada aviso. */
const numeros = new Map<string, string>()
const evento = (sessao: string, tipo: string, payload: unknown, em = Date.now()) => ({ id: `evt_${(++serie).toString().padStart(6, '0')}${randomUUID().slice(0, 8)}`, timestamp: em, session: sessao, metadata: {}, me: numeros.has(sessao) ? { id: `${numeros.get(sessao)}@c.us`, pushName: 'Escritório' } : null, event: tipo, payload, engine: 'GOWS', environment: { version: '2026.11.1', engine: 'GOWS', tier: 'PLUS' } })

export function mensagemWaha(sessao: string, o: { de: string; texto?: string; id?: string; em?: Date; nome?: string; de_mim?: boolean; source?: 'api' | 'app'; midia?: { url: string; mimetype: string; filename: string | null }; responde_a?: string; alt?: string; tipo?: 'message' | 'message.any' }) {
  const id = o.id ?? `3A${randomUUID().replaceAll('-', '').slice(0, 18).toUpperCase()}`
  const em = o.em ?? new Date()
  return evento(sessao, o.tipo ?? 'message.any', {
    id: `${o.de_mim ? 'true' : 'false'}_${o.de}_${id}`, timestamp: Math.floor(em.getTime() / 1000), from: o.de_mim ? '554133334444@c.us' : o.de, fromMe: Boolean(o.de_mim), source: o.source ?? 'app', to: o.de_mim ? o.de : '554133334444@c.us', participant: null,
    body: o.texto ?? '', hasMedia: Boolean(o.midia), media: o.midia ? { ...o.midia, s3: null, error: null } : null, ack: 1, ackName: 'SERVER', vCards: [], replyTo: o.responde_a ? { id: o.responde_a, participant: null, body: '' } : null, _data: { Info: { PushName: o.nome ?? 'Marina Souza', SenderAlt: o.alt ?? '' } },
  }, em.getTime())
}
export const ackWaha = (sessao: string, chat: string, id: string, ack: number) => evento(sessao, 'message.ack', { id: `true_${chat}_${id}`, from: chat, to: chat, participant: null, fromMe: true, ack, ackName: ({ [-1]: 'ERROR', 0: 'PENDING', 1: 'SERVER', 2: 'DEVICE', 3: 'READ' } as Record<number, string>)[ack], _data: {} })
export const apagadaWaha = (sessao: string, chat: string, id: string) => evento(sessao, 'message.revoked', { after: { id: `false_${chat}_REV${id}` }, before: { id: `false_${chat}_${id}`, body: 'x' }, revokedMessageId: `false_${chat}_${id}` })
export const editadaWaha = (sessao: string, chat: string, id: string, body: string) => evento(sessao, 'message.edited', { id: `false_${chat}_ED${id}`, editedMessageId: `false_${chat}_${id}`, body, _data: {} })
export const estadoWaha = (sessao: string, status: string, data: unknown = null) => evento(sessao, 'session.status', { name: sessao, status, statuses: [{ status, timestamp: Date.now() }], data })

export function pedidoWaha(corpo: unknown, chave = SEGREDOS.HEILD_SEGREDO_WHATSAPP_WEB_WEBHOOK_HMAC!) {
  const bruto = Buffer.from(JSON.stringify(corpo))
  return { cabecalhos: { 'content-type': 'application/json', 'x-webhook-request-id': randomUUID(), 'x-webhook-timestamp': String(Date.now()), 'x-webhook-hmac-algorithm': 'sha512', 'x-webhook-hmac': createHmac('sha512', chave).update(bruto).digest('hex') }, corpo: new Uint8Array(bruto), recebido_em: new Date() }
}

export function avisoMeta(numero: string, o: { mensagens?: { de: string; texto?: string; id?: string; em?: Date; imagem?: { id: string; caption?: string } }[]; situacoes?: { id: string; status: string; ref?: string; erro?: number }[]; nome?: string }) {
  const ts = (d?: Date) => String(Math.floor((d ?? new Date()).getTime() / 1000))
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: '1000', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { display_phone_number: '15550001111', phone_number_id: numero },
      ...(o.mensagens ? { contacts: o.mensagens.map((m) => ({ profile: { name: o.nome ?? 'Marina Souza' }, wa_id: m.de, user_id: `BR.${m.de}` })), messages: o.mensagens.map((m) => ({ from: m.de, from_user_id: `BR.${m.de}`, id: m.id ?? `wamid.${randomUUID()}`, timestamp: ts(m.em), ...(m.imagem ? { type: 'image', image: { id: m.imagem.id, mime_type: 'image/jpeg', sha256: 'x', caption: m.imagem.caption } } : { type: 'text', text: { body: m.texto } }) })) } : {}),
      ...(o.situacoes ? { statuses: o.situacoes.map((s) => ({ id: s.id, status: s.status, timestamp: ts(), recipient_id: '5541988887777', ...(s.ref ? { biz_opaque_callback_data: s.ref } : {}), ...(s.erro ? { errors: [{ code: s.erro, title: 'Erro', message: 'Erro', error_data: { details: 'x' } }] } : {}) })) } : {}),
    } }] }],
  }
}
export function pedidoMeta(corpo: unknown, chave = SEGREDOS.HEILD_SEGREDO_WHATSAPP_CLOUD_APP_SECRET!) {
  const bruto = Buffer.from(JSON.stringify(corpo))
  return { cabecalhos: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', chave).update(bruto).digest('hex')}` }, corpo: new Uint8Array(bruto), recebido_em: new Date() }
}

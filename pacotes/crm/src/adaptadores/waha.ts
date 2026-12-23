import { z } from 'zod'
import { corpoJson, duvidaNoEnvio, ErroConector, esperaDe, lerJson, type Autenticacao, type ContextoCanal, type RespostaHttps } from '../externo.ts'
import type { AdaptadorCanal, EventoCanal, ItemEntrada, Restricao, SituacaoSessao } from './contrato.ts'

/**
 * `whatsapp_web`: WhatsApp não oficial pelo WAHA (serviço `wa-gateway`, engine GOWS). Formatos da
 * documentação do WAHA 2026.11.1 (OpenAPI e páginas de eventos e segurança). O número é uma sessão;
 * o roteamento é do CRM, não do WAHA.
 */
const AUT: Autenticacao[] = [{ forma: 'cabecalho', nome: 'X-Api-Key', campo: 'api_key' }]
const JSON_ = { 'content-type': 'application/json', accept: 'application/json' }
export const EVENTOS_WAHA = ['message.any', 'message.ack', 'message.revoked', 'message.edited', 'session.status']

const Status = z.enum(['STOPPED', 'STARTING', 'SCAN_QR_CODE', 'PASSKEY_REQUIRED', 'PASSKEY_CONFIRMATION_REQUIRED', 'WORKING', 'FAILED'])
/** De quem é a sessão. O `id` pode vir como LID; o `jid` traz o número. */
const Eu = z.looseObject({ id: z.string(), jid: z.string().nullish() })
const Sessao = z.looseObject({ name: z.string(), status: Status, me: Eu.nullish() })
const Midia = z.looseObject({ url: z.string().nullish(), mimetype: z.string().nullish(), filename: z.string().nullish(), error: z.unknown().optional() })
const Mensagem = z.looseObject({
  id: z.string().min(1),
  timestamp: z.number(),
  from: z.string(),
  to: z.string().nullish(),
  fromMe: z.boolean(),
  source: z.enum(['api', 'app']).nullish(),
  body: z.string().nullish(),
  hasMedia: z.boolean().nullish(),
  media: Midia.nullish(),
  replyTo: z.looseObject({ id: z.string() }).nullish(),
  _data: z.unknown().optional(),
})
const Evento = z.looseObject({ id: z.string().min(1), timestamp: z.number(), session: z.string().min(1), event: z.string().min(1), me: Eu.nullish(), payload: z.looseObject({}) })
const Bloqueio = z.looseObject({ isActive: z.boolean(), enforcementType: z.string().nullish(), timeEnforcementEnds: z.number().nullish() })
const EstadoSessao = z.looseObject({
  status: Status,
  data: z.looseObject({ reachoutTimelock: Bloqueio.nullish(), messageCapping: z.looseObject({ cappingStatus: z.string().nullish() }).nullish() }).nullish(),
})

/** `true_5511...@c.us_3EB0...` → `3EB0...`: o mesmo contato aparece como @c.us e como @lid; o fim não muda. */
const curto = (id: string) => (/_(?:out|in)$/.test(id) ? id.split('_').at(-2)! : id.split('_').at(-1)!)
const semGente = (chat: string) => /@(g\.us|newsletter|broadcast)$/.test(chat)
const numeroDe = (chat: string) => (/@(c\.us|s\.whatsapp\.net)$/.test(chat) ? chat.split('@')[0]!.split(':')[0]! : null)
const numeroDaSessao = (me: z.infer<typeof Eu> | null | undefined) => (me ? (numeroDe(me.id) ?? numeroDe(me.jid ?? '')) : null)
const chatDaMensagem = (m: z.infer<typeof Mensagem>) => (m.fromMe ? (m.to ?? m.from) : m.from)

const SITUACAO: Record<z.infer<typeof Status>, SituacaoSessao> = {
  STOPPED: 'caido', STARTING: 'conectando', SCAN_QR_CODE: 'aguardando_qr', PASSKEY_REQUIRED: 'aguardando_qr', PASSKEY_CONFIRMATION_REQUIRED: 'aguardando_qr', WORKING: 'conectado', FAILED: 'caido',
}
const MOTIVO: Partial<Record<z.infer<typeof Status>, string>> = {
  STOPPED: 'A sessão está parada.', FAILED: 'A sessão caiu e precisa de atenção.', PASSKEY_REQUIRED: 'O WhatsApp pediu a chave de acesso (passkey) no celular.', PASSKEY_CONFIRMATION_REQUIRED: 'Confirme o código no celular do escritório.',
}

function nomeDe(m: z.infer<typeof Mensagem>): string | null {
  const d = m._data as { Info?: { PushName?: unknown }; pushName?: unknown; notifyName?: unknown } | null | undefined
  const n = d?.Info?.PushName ?? d?.pushName ?? d?.notifyName
  return typeof n === 'string' && n.trim() ? n.trim().slice(0, 120) : null
}
/** GOWS e NOWEB trazem o número do contato ao lado do LID (`SenderAlt`, `remoteJidAlt`). */
function numeroAoLado(m: z.infer<typeof Mensagem>): string | null {
  const d = m._data as { Info?: { SenderAlt?: unknown; RecipientAlt?: unknown }; key?: { remoteJidAlt?: unknown } } | null | undefined
  const alt = (m.fromMe ? d?.Info?.RecipientAlt : d?.Info?.SenderAlt) ?? d?.key?.remoteJidAlt
  return typeof alt === 'string' ? numeroDe(alt) : null
}

export function restricaoDo(erro: string): Restricao | null {
  const c = /\b(463|475)\b/.exec(erro)
  return c ? { codigo: c[1]!, ate: null } : null
}

function conferirEnvio(r: RespostaHttps): { id: string } {
  if (r.status >= 400) {
    const texto = JSON.stringify(corpoJson(r) ?? '')
    const restrito = restricaoDo(texto)
    if (restrito) throw new ErroConector('LIMITE_EXTERNO', `O WhatsApp restringiu o número (${restrito.codigo}).`, { codigo_externo: restrito.codigo })
    if (r.status === 429) throw new ErroConector('LIMITE_EXTERNO', 'O gateway pediu para esperar.', { codigo_externo: '429', tentar_de_novo_em: esperaDe(r) })
    // 422: a sessão não está em WORKING. A mensagem espera na fila; não é culpa dela.
    if (r.status === 422) throw new ErroConector('CONEXAO_INATIVA', 'A sessão do número não está conectada.', { codigo_externo: '422' })
    duvidaNoEnvio(r)
  }
  return lerJson(r, z.looseObject({ id: z.string().min(1) }))
}

export function adaptadorWaha(base = process.env.HEILD_WAHA_URL ?? 'http://wa-gateway:3000'): AdaptadorCanal {
  const url = (caminho: string) => `${base.replace(/\/$/, '')}${caminho}`
  const sessao = (x: ContextoCanal) => encodeURIComponent(String(x.configuracao.sessao))
  const nome = (x: ContextoCanal) => String(x.configuracao.sessao)
  const post = (x: ContextoCanal, caminho: string, corpo: unknown, tempo_ms = 30_000) => x.http({ metodo: 'POST', url: url(caminho), cabecalhos: JSON_, corpo: JSON.stringify(corpo), autenticacao: AUT, tempo_ms })
  const get = (x: ContextoCanal, caminho: string, max_bytes?: number) => x.http({ metodo: 'GET', url: url(caminho), cabecalhos: { accept: 'application/json' }, autenticacao: AUT, tempo_ms: 20_000, max_bytes })
  const estado = async (x: ContextoCanal) => {
    const r = await get(x, `/api/sessions/${sessao(x)}`)
    return r.status === 404 ? null : lerJson(r, Sessao)
  }

  return {
    conector: 'whatsapp_web',
    midia: 'whatsapp',
    hosts: () => [new URL(base).host],
    segredo_da_plataforma: true,
    configuracao: (c) => ({ sessao: c.ref_externa }),

    async enviar(x, s) {
      const alvo = { session: nome(x), chatId: s.chat_id, ...(s.responde_a ? { reply_to: `false_${s.chat_id}_${s.responde_a}` } : {}) }
      if (!s.anexos.length) {
        const r = await post(x, '/api/sendText', { ...alvo, text: s.texto, linkPreview: false, id: s.id_proprio })
        return { id_externo: curto(conferirEnvio(r).id) }
      }
      // Um arquivo por mensagem, como no WhatsApp; a ferramenta já separa vários em várias mensagens.
      const a = s.anexos[0]!
      const r = await post(x, '/api/sendFile', { ...alvo, caption: s.texto, file: { mimetype: a.mime, filename: a.nome, data: Buffer.from(a.bytes).toString('base64') } }, 90_000)
      return { id_externo: curto(conferirEnvio(r).id) }
    },

    async conferir(x, s) {
      if (s.tem_anexo) return 'nao_sei'
      const r = await get(x, `/api/${sessao(x)}/chats/${encodeURIComponent(s.chat_id)}/messages/${encodeURIComponent(`true_${s.chat_id}_${s.id_proprio}`)}?downloadMedia=false`)
      if (r.status === 404) return null
      if (r.status === 200 && corpoJson(r) === null) return null
      return { id_externo: curto(lerJson(r, z.looseObject({ id: z.string().min(1) })).id) }
    },

    async preparar(x, chat_id, visto, esperar) {
      // Marca como lida e digita antes de falar. Falhar aqui não impede a mensagem.
      if (visto) await post(x, '/api/sendSeen', { session: nome(x), chatId: chat_id }, 10_000).catch(() => null)
      await post(x, '/api/startTyping', { session: nome(x), chatId: chat_id }, 10_000).catch(() => null)
      await esperar()
      await post(x, '/api/stopTyping', { session: nome(x), chatId: chat_id }, 10_000).catch(() => null)
    },

    normalizar({ tipo, conteudo }): EventoCanal | null {
      const e = Evento.parse(conteudo)
      const em = new Date(e.timestamp)
      const numero = numeroDaSessao(e.me)
      if (tipo === 'message' || tipo === 'message.any') {
        const m = Mensagem.parse(e.payload)
        const chat = chatDaMensagem(m)
        if (semGente(chat)) return null
        const midia = m.hasMedia ? [{ ref: m.media?.url ?? '', nome: m.media?.filename ?? null, mime: m.media?.mimetype ?? null, tamanho: null }] : []
        if (!m.body?.trim() && !midia.length) return null
        return {
          tipo: 'mensagem', id: curto(m.id), chat_id: chat, de_mim: m.fromMe, pela_api: m.fromMe && m.source === 'api', referencia: null, texto: m.body ?? '', midias: midia,
          responde_a: m.replyTo ? curto(m.replyTo.id) : null, em: new Date(m.timestamp * 1000), nome: m.fromMe ? null : nomeDe(m), telefone: numeroDe(chat) ?? numeroAoLado(m), numero,
        }
      }
      if (tipo === 'message.ack') {
        const a = z.looseObject({ id: z.string().min(1), ack: z.number(), fromMe: z.boolean().nullish() }).parse(e.payload)
        const situacao = a.ack < 0 ? 'falhou' : a.ack === 0 ? null : a.ack === 1 ? 'enviada' : a.ack === 2 ? 'entregue' : 'lida'
        if (!situacao || a.fromMe === false) return null
        return { tipo: 'entrega', id: curto(a.id), situacao, referencia: null, erro: situacao === 'falhou' ? { codigo: 'ACK_ERRO', mensagem: 'O WhatsApp recusou a mensagem.' } : null, em }
      }
      if (tipo === 'message.revoked') {
        const r = z.looseObject({ revokedMessageId: z.string().nullish(), before: z.looseObject({ id: z.string() }).nullish() }).parse(e.payload)
        const id = r.revokedMessageId ?? r.before?.id
        return id ? { tipo: 'apagada', id: curto(id), em } : null
      }
      if (tipo === 'message.edited') {
        const r = z.looseObject({ editedMessageId: z.string().min(1), body: z.string().nullish() }).parse(e.payload)
        return { tipo: 'editada', id: curto(r.editedMessageId), texto: r.body ?? '', em }
      }
      if (tipo === 'session.status') {
        const s = EstadoSessao.parse(e.payload)
        const trava = s.data?.reachoutTimelock
        const teto = s.data?.messageCapping?.cappingStatus
        const restricao: Restricao | null = trava?.isActive ? { codigo: '463', ate: trava.timeEnforcementEnds ? new Date(trava.timeEnforcementEnds * 1000) : null } : teto === 'CAPPED' ? { codigo: '475', ate: null } : null
        return { tipo: 'sessao', situacao: SITUACAO[s.status], motivo: MOTIVO[s.status] ?? null, restricao, em, numero: s.status === 'WORKING' ? numero : null }
      }
      return null
    },

    webhook: {
      verificar: async (p, f) => {
        const assinatura = p.cabecalhos['x-webhook-hmac'] ?? ''
        if ((p.cabecalhos['x-webhook-hmac-algorithm'] ?? 'sha512').toLowerCase() !== 'sha512' || !/^[0-9a-f]{128}$/i.test(assinatura)) return false
        return f.hmac({ algoritmo: 'sha512', mensagem: p.corpo, assinatura, codificacao: 'hex', campo: 'webhook_hmac' })
      },
      extrair: (p): ItemEntrada[] => {
        const e = Evento.parse(JSON.parse(Buffer.from(p.corpo).toString('utf8')))
        const base = { ref_canal: e.session, tipo: e.event, conteudo: JSON.stringify(e), ocorrido_em: new Date(e.timestamp) }
        if (e.event === 'message' || e.event === 'message.any') {
          const lida = Mensagem.safeParse(e.payload)
          // Fora do formato: entra bruto e falha no processamento, que avisa a equipe. Recusar aqui a perderia.
          if (!lida.success) return [{ ...base, tipo: 'message', id_externo: `bruto:${e.id}`, chave_ordem: `bruto:${e.id}` }]
          const m = lida.data
          // `message` e `message.any` trazem a mesma mensagem: uma chave só para as duas.
          return semGente(chatDaMensagem(m)) ? [] : [{ ...base, tipo: 'message', id_externo: `msg:${curto(m.id)}`, chave_ordem: `chat:${chatDaMensagem(m)}`, ocorrido_em: new Date(m.timestamp * 1000) }]
        }
        if (!EVENTOS_WAHA.includes(e.event)) return []
        const p2 = e.payload as { id?: unknown; ack?: unknown }
        if (e.event === 'message.ack') return [{ ...base, id_externo: `ack:${curto(String(p2.id))}:${String(p2.ack)}`, chave_ordem: `ack:${curto(String(p2.id))}` }]
        return [{ ...base, id_externo: `evt:${e.id}`, chave_ordem: e.event === 'session.status' ? 'sessao' : `muda:${e.id}` }]
      },
    },

    async telefoneDe(x, chat) {
      const direto = numeroDe(chat)
      if (direto) return direto
      if (!chat.endsWith('@lid')) return null
      const r = await get(x, `/api/${sessao(x)}/lids/${encodeURIComponent(chat)}`)
      if (r.status === 404) return null
      const l = lerJson(r, z.looseObject({ pn: z.string().nullish() }))
      return l.pn ? numeroDe(l.pn) : null
    },
    async chatDe(x, telefone) {
      const r = lerJson(await get(x, `/api/contacts/check-exists?phone=${encodeURIComponent(telefone)}&session=${sessao(x)}`), z.looseObject({ numberExists: z.boolean(), chatId: z.string().nullish() }))
      return r.numberExists ? (r.chatId ?? `${telefone}@c.us`) : null
    },

    async baixar(x, m, id) {
      let ref = m.ref
      if (!ref) throw new ErroConector('RECUSADO', `A mídia da mensagem ${id} não veio no aviso.`)
      // A URL vem do próprio gateway; só o caminho vale (o host é o da configuração, nunca o do evento).
      const u = new URL(ref, base)
      ref = url(`${u.pathname}${u.search}`)
      const r = await x.http({ metodo: 'GET', url: ref, autenticacao: AUT, tempo_ms: 60_000, max_bytes: 50 * 1024 * 1024 })
      if (r.status !== 200) throw new ErroConector(r.status >= 500 ? 'INDISPONIVEL' : 'RECUSADO', `A mídia não veio (${r.status}).`, { codigo_externo: String(r.status) })
      return { bytes: r.corpo, mime: m.mime ?? r.cabecalhos['content-type'] ?? null }
    },

    async conectar(x) {
      // Os avisos saem do webhook global do gateway (compose), que tem o endereço, os eventos e a chave do
      // HMAC. Um webhook na sessão precisaria da própria chave: sem ela, sairia sem assinatura.
      const config = {
        metadata: { canal_id: x.conexao_id },
        ignore: { status: true, groups: true, channels: true, broadcast: true },
      }
      const ja = await estado(x)
      if (!ja) return { situacao: SITUACAO[lerJson(await post(x, '/api/sessions', { name: nome(x), start: true, config }), Sessao).status] }
      // Sessão que já existe só liga se estiver parada: nunca reiniciar nem parear de novo (WHATSAPP.md, 3).
      if (ja.status !== 'STOPPED') return { situacao: SITUACAO[ja.status], endereco: numeroDaSessao(ja.me) ?? undefined }
      return { situacao: SITUACAO[lerJson(await post(x, `/api/sessions/${sessao(x)}/start`, {}), Sessao).status] }
    },
    async qr(x) {
      const r = await get(x, `/api/${sessao(x)}/auth/qr?format=image`)
      if (r.status === 422 || r.status === 404) return null
      const q = lerJson(r, z.looseObject({ mimetype: z.string().regex(/^image\//), data: z.string().min(10) }))
      return { mime: q.mimetype, base64: q.data }
    },
    async desconectar(x) {
      for (const [metodo, caminho] of [['POST', '/logout'], ['DELETE', '']] as const) {
        const r = await x.http({ metodo, url: url(`/api/sessions/${sessao(x)}${caminho}`), cabecalhos: JSON_, ...(metodo === 'POST' ? { corpo: '{}' } : {}), autenticacao: AUT })
        if (r.status >= 400 && r.status !== 404) throw new ErroConector('INDISPONIVEL', `O gateway não desligou a sessão (${r.status}).`)
      }
    },
    async saude(x) {
      const s = await estado(x)
      if (!s) return { situacao: 'caido', motivo: 'A sessão não existe no gateway.', restricao: null }
      return { situacao: SITUACAO[s.status], motivo: MOTIVO[s.status] ?? null, restricao: null, numero: numeroDaSessao(s.me) }
    },
  }
}

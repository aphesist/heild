import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { antesDeEnviar, corpoJson, ErroConector, ErroEmDuvida, esperaDe, lerJson, type Autenticacao, type ContextoCanal, type RespostaHttps } from '../externo.ts'
import type { AdaptadorCanal, EventoCanal, ItemEntrada, MidiaExterna } from './contrato.ts'

/** `whatsapp_cloud`: a API oficial da Meta (Cloud API v27.0), pronta para o número de teste. */
const GRAPH = 'https://graph.facebook.com/v27.0'
const AUT: Autenticacao[] = [{ forma: 'bearer', campo: 'token' }]

const Arquivo = z.looseObject({ id: z.string(), mime_type: z.string().nullish(), caption: z.string().nullish(), filename: z.string().nullish() })
const Mensagem = z.looseObject({
  // `from` some quando o cliente esconde o número: vale o id do usuário na empresa (BSUID).
  from: z.string().nullish(),
  from_user_id: z.string().nullish(),
  id: z.string().min(1),
  timestamp: z.string().regex(/^\d+$/),
  type: z.string(),
  text: z.looseObject({ body: z.string() }).nullish(),
  image: Arquivo.nullish(), document: Arquivo.nullish(), audio: Arquivo.nullish(), video: Arquivo.nullish(), sticker: Arquivo.nullish(),
  button: z.looseObject({ text: z.string().nullish() }).nullish(),
  interactive: z.looseObject({ button_reply: z.looseObject({ title: z.string() }).nullish(), list_reply: z.looseObject({ title: z.string() }).nullish() }).nullish(),
  context: z.looseObject({ id: z.string().nullish() }).nullish(),
})
const Situacao = z.looseObject({
  id: z.string().min(1),
  status: z.string(),
  timestamp: z.string().regex(/^\d+$/),
  biz_opaque_callback_data: z.string().nullish(),
  errors: z.array(z.looseObject({ code: z.number(), title: z.string().nullish(), message: z.string().nullish() })).nullish(),
})
const Contato = z.looseObject({ profile: z.looseObject({ name: z.string().nullish() }).nullish(), wa_id: z.string().nullish(), user_id: z.string().nullish() })
const Aviso = z.looseObject({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.looseObject({
      changes: z.array(
        z.looseObject({
          field: z.string(),
          value: z.looseObject({ metadata: z.looseObject({ phone_number_id: z.string() }).nullish(), contacts: z.array(z.unknown()).nullish(), messages: z.array(z.unknown()).nullish(), statuses: z.array(z.unknown()).nullish() }),
        }),
      ),
    }),
  ),
})
const ErroMeta = z.looseObject({ error: z.looseObject({ code: z.number(), message: z.string().nullish() }) })

function erroDaMeta(r: RespostaHttps): ErroConector | null {
  if (r.status < 400) return null
  const e = ErroMeta.safeParse(corpoJson(r))
  const c = e.success ? e.data.error.code : r.status
  const o = { codigo_externo: String(c) }
  if (c === 190 || c === 10 || (c >= 200 && c < 300) || r.status === 401) return new ErroConector('CREDENCIAL', 'A Meta recusou a credencial do número.', o)
  if ([130429, 131048, 131056, 80007, 4].includes(c)) return new ErroConector('LIMITE_EXTERNO', 'A Meta pediu para esperar.', { ...o, tentar_de_novo_em: esperaDe(r, c === 131048 ? 3600 : 60) })
  if (r.status >= 500 || c === 131000 || c === 131016) return new ErroConector('INDISPONIVEL', 'A Meta está fora do ar.', o)
  return new ErroConector('RECUSADO', MOTIVOS[c] ?? 'A Meta recusou a mensagem.', o)
}
const MOTIVOS: Record<number, string> = {
  131047: 'Passaram mais de 24 h da última mensagem do cliente: só com modelo aprovado.',
  131026: 'O número não recebe mensagens desta conta.',
  131049: 'A Meta segurou a mensagem para não saturar o cliente.',
  131031: 'A conta do WhatsApp Business está bloqueada.',
  368: 'A conta do WhatsApp Business está restrita.',
  131051: 'Tipo de mensagem não aceito.',
  132001: 'O modelo não existe ou não foi aprovado nesse idioma.',
}

function foraDoFormato(ref_canal: string, tipo: string, bruto: unknown): ItemEntrada {
  const conteudo = JSON.stringify({ item: bruto })
  const id = `bruto:${createHash('sha256').update(conteudo).digest('hex')}`
  return { ref_canal, tipo, id_externo: id, chave_ordem: id, ocorrido_em: new Date(), conteudo }
}

export function adaptadorMeta(): AdaptadorCanal {
  const id = (x: ContextoCanal) => encodeURIComponent(String(x.configuracao.phone_number_id))
  const post = async <S extends z.ZodType>(x: ContextoCanal, url: string, corpo: string | Uint8Array, tipo: string, esquema: S, final = false) => {
    const r = await x.http({ metodo: 'POST', url, cabecalhos: { 'content-type': tipo }, corpo, autenticacao: AUT })
    const e = erroDaMeta(r)
    // Fora do ar no passo final (500, 131000, 131016): a mensagem pode ter saído. Limite e recusa têm código próprio.
    if (e && final && e.codigo === 'INDISPONIVEL') throw new ErroEmDuvida('A Meta falhou ao responder o envio: não dá para saber se a mensagem saiu.')
    if (e) throw e
    return lerJson(r, esquema)
  }
  const perfil = async (x: ContextoCanal) => {
    const r = await x.http({ metodo: 'GET', url: `${GRAPH}/${id(x)}?fields=id,display_phone_number,quality_rating`, autenticacao: AUT })
    const e = erroDaMeta(r)
    if (e) throw e
    return lerJson(r, z.looseObject({ id: z.string(), display_phone_number: z.string() }))
  }

  return {
    conector: 'whatsapp_cloud',
    midia: 'whatsapp',
    hosts: () => ['graph.facebook.com', 'lookaside.fbsbx.com'],
    // O token é de cada número: sem ele o canal não liga (não herda o da plataforma).
    segredo_da_plataforma: false,
    configuracao: (c) => ({ phone_number_id: c.ref_externa }),

    async enviar(x, s) {
      let conteudo: Record<string, unknown>
      if (s.modelo) {
        conteudo = { type: 'template', template: { name: s.modelo.nome, language: { code: s.modelo.idioma }, ...(s.modelo.variaveis.length ? { components: [{ type: 'body', parameters: s.modelo.variaveis.map((text) => ({ type: 'text', text })) }] } : {}) } }
      } else if (s.anexos.length) {
        const a = s.anexos[0]!
        const divisa = `heild-${randomUUID()}`
        const campo = (nome: string, valor: string) => `--${divisa}\r\ncontent-disposition: form-data; name="${nome}"\r\n\r\n${valor}\r\n`
        const corpo = Buffer.concat([
          Buffer.from(`${campo('messaging_product', 'whatsapp')}${campo('type', a.mime)}--${divisa}\r\ncontent-disposition: form-data; name="file"; filename="${a.nome.replace(/["\r\n]/g, '_')}"\r\ncontent-type: ${a.mime}\r\n\r\n`),
          a.bytes,
          Buffer.from(`\r\n--${divisa}--\r\n`),
        ])
        const m = await antesDeEnviar(() => post(x, `${GRAPH}/${id(x)}/media`, corpo, `multipart/form-data; boundary=${divisa}`, z.looseObject({ id: z.string().min(1) })))
        const tipo = /^image\/(jpeg|png)$/.test(a.mime) ? 'image' : 'document'
        conteudo = { type: tipo, [tipo]: { id: m.id, ...(s.texto ? { caption: s.texto } : {}), ...(tipo === 'document' ? { filename: a.nome } : {}) } }
      } else conteudo = { type: 'text', text: { preview_url: false, body: s.texto } }
      const r = await post(
        x,
        `${GRAPH}/${id(x)}/messages`,
        JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: s.chat_id, ...(s.responde_a ? { context: { message_id: s.responde_a } } : {}), ...conteudo, biz_opaque_callback_data: s.mensagem_id }),
        'application/json',
        z.looseObject({ messages: z.array(z.looseObject({ id: z.string().min(1) })).min(1) }),
        true,
      )
      return { id_externo: r.messages[0]!.id }
    },
    // Sem `conferir`: a Meta não tem consulta por referência; a dúvida se resolve pelo aviso de
    // situação, que devolve `biz_opaque_callback_data` com o id da nossa mensagem.

    normalizar({ tipo, conteudo }): EventoCanal | null {
      const c = z.looseObject({ item: z.unknown(), contato: Contato.nullish() }).parse(conteudo)
      if (tipo === 'status') {
        const s = Situacao.parse(c.item)
        const situacao = ({ sent: 'enviada', delivered: 'entregue', read: 'lida', played: 'lida', failed: 'falhou' } as const)[s.status as 'sent']
        if (!situacao) return null
        const erro = s.errors?.[0]
        return { tipo: 'entrega', id: s.id, situacao, referencia: s.biz_opaque_callback_data ?? null, erro: erro ? { codigo: String(erro.code), mensagem: MOTIVOS[erro.code] ?? erro.title ?? 'A Meta não entregou.' } : null, em: new Date(Number(s.timestamp) * 1000) }
      }
      const m = Mensagem.parse(c.item)
      const arquivo = m.image ?? m.document ?? m.audio ?? m.video ?? m.sticker
      const texto = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? arquivo?.caption ?? ''
      const midias: MidiaExterna[] = arquivo ? [{ ref: arquivo.id, nome: arquivo.filename ?? null, mime: arquivo.mime_type ?? null, tamanho: null }] : []
      const chat = m.from ?? m.from_user_id ?? c.contato?.wa_id ?? c.contato?.user_id
      if (!chat || (!texto.trim() && !midias.length)) return null
      return { tipo: 'mensagem', id: m.id, chat_id: chat, de_mim: false, pela_api: false, referencia: null, texto, midias, responde_a: m.context?.id ?? null, em: new Date(Number(m.timestamp) * 1000), nome: c.contato?.profile?.name?.slice(0, 120) ?? null, telefone: m.from ?? c.contato?.wa_id ?? null }
    },

    webhook: {
      verificar: async (p, f) => {
        const m = /^sha256=([0-9a-f]{64})$/i.exec(p.cabecalhos['x-hub-signature-256'] ?? '')
        return m ? f.hmac({ algoritmo: 'sha256', mensagem: p.corpo, assinatura: m[1]!, codificacao: 'hex', campo: 'app_secret' }) : false
      },
      extrair: (p): ItemEntrada[] => {
        const itens: ItemEntrada[] = []
        for (const e of Aviso.parse(JSON.parse(Buffer.from(p.corpo).toString('utf8'))).entry)
          for (const { field, value } of e.changes) {
            if (field !== 'messages' || !value.metadata) continue
            const ref_canal = value.metadata.phone_number_id
            for (const bruto of value.messages ?? []) {
              const lida = Mensagem.safeParse(bruto)
              if (!lida.success) {
                // Uma fora do formato não derruba o lote: entra bruta e falha no processamento, que avisa a equipe.
                itens.push(foraDoFormato(ref_canal, 'message', bruto))
                continue
              }
              const m = lida.data
              const contatos = (value.contacts ?? []).map((c) => Contato.safeParse(c).data).filter((c) => c !== undefined)
              const contato = contatos.find((c) => (c.wa_id && c.wa_id === m.from) || (c.user_id && c.user_id === m.from_user_id)) ?? contatos[0] ?? null
              itens.push({ ref_canal, tipo: 'message', id_externo: `msg:${m.id}`, chave_ordem: `chat:${m.from ?? m.from_user_id ?? ''}`, ocorrido_em: new Date(Number(m.timestamp) * 1000), conteudo: JSON.stringify({ item: bruto, contato }) })
            }
            for (const bruto of value.statuses ?? []) {
              const lida = Situacao.safeParse(bruto)
              if (!lida.success) {
                itens.push(foraDoFormato(ref_canal, 'status', bruto))
                continue
              }
              const s = lida.data
              itens.push({ ref_canal, tipo: 'status', id_externo: `ack:${s.id}:${s.status}`, chave_ordem: `ack:${s.id}`, ocorrido_em: new Date(Number(s.timestamp) * 1000), conteudo: JSON.stringify({ item: bruto }) })
            }
          }
        return itens
      },
      desafio: (q, token) => {
        const veio = Buffer.from(q['hub.verify_token'] ?? '')
        const certo = Buffer.from(token ?? '')
        return q['hub.mode'] === 'subscribe' && certo.length > 0 && veio.length === certo.length && timingSafeEqual(veio, certo) && /^[\w.-]{1,200}$/.test(q['hub.challenge'] ?? '') ? q['hub.challenge']! : null
      },
    },

    chatDe: async (_x, telefone) => telefone,
    async baixar(x, m) {
      const r = await x.http({ metodo: 'GET', url: `${GRAPH}/${encodeURIComponent(m.ref)}`, autenticacao: AUT })
      const e = erroDaMeta(r)
      if (e) throw e
      const info = lerJson(r, z.looseObject({ url: z.url(), mime_type: z.string().nullish() }))
      const b = await x.http({ metodo: 'GET', url: info.url, autenticacao: AUT, tempo_ms: 60_000, max_bytes: 100 * 1024 * 1024 })
      if (b.status !== 200) throw new ErroConector(b.status >= 500 ? 'INDISPONIVEL' : 'RECUSADO', `A mídia não veio (${b.status}).`)
      return { bytes: b.corpo, mime: info.mime_type ?? m.mime }
    },
    async conectar(x) {
      const p = await perfil(x)
      if (p.id !== String(x.configuracao.phone_number_id)) throw new ErroConector('CREDENCIAL', 'O token é de outro número.')
      return { situacao: 'conectado', endereco: p.display_phone_number.replace(/\D/g, '') }
    },
    async saude(x) {
      await perfil(x)
      return { situacao: 'conectado', motivo: null, restricao: null }
    },
  }
}

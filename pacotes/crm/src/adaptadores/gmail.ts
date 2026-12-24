import { z } from 'zod'
import { duvidaNoEnvio, ErroConector, lerJson, type Autenticacao, type ContextoCanal } from '../externo.ts'
import type { AdaptadorCanal, EventoCanal, ItemEntrada, MidiaExterna } from './contrato.ts'
import { CABECALHO_HEILD, lerEnderecos, lerRemetente, MAX_CORPO, montarMime, remetenteAutenticado, textoDeHtml } from './mime.ts'

/** `gmail`: API do Gmail v1. O OAuth do escritório ainda não existe; o adaptador lê `refresh_token` do segredo. */
const API = 'https://gmail.googleapis.com/gmail/v1/users/me'
const AUT: Autenticacao[] = [{ forma: 'oauth2_renovacao', url_token: 'https://oauth2.googleapis.com/token' }]

interface ParteT { mimeType?: string | null; filename?: string | null; headers?: { name: string; value: string }[] | null; body?: { attachmentId?: string | null; size?: number | null; data?: string | null } | null; parts?: ParteT[] | null }
const Parte: z.ZodType<ParteT> = z.lazy(() =>
  z.looseObject({
    mimeType: z.string().nullish(),
    filename: z.string().nullish(),
    headers: z.array(z.looseObject({ name: z.string(), value: z.string() })).nullish(),
    body: z.looseObject({ attachmentId: z.string().nullish(), size: z.number().nullish(), data: z.string().nullish() }).nullish(),
    parts: z.array(Parte).nullish(),
  }),
)
const Mensagem = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), labelIds: z.array(z.string()).nullish(), internalDate: z.string().regex(/^\d+$/), payload: Parte })
const FORA = ['DRAFT', 'SPAM', 'TRASH', 'CHAT']

const todas = (p: ParteT): ParteT[] => [p, ...(p.parts ?? []).flatMap(todas)]
const cabecalho = (p: ParteT, nome: string) => p.headers?.find((h) => h.name.toLowerCase() === nome.toLowerCase())?.value ?? null
const abrir = (d: string) => Buffer.from(d, 'base64url').toString('utf8')

export function adaptadorGmail(): AdaptadorCanal {
  const get = (x: ContextoCanal, caminho: string, max_bytes?: number) => x.http({ metodo: 'GET', url: `${API}${caminho}`, autenticacao: AUT, max_bytes })
  const perfil = async (x: ContextoCanal) => lerJson(await get(x, '/profile'), z.looseObject({ emailAddress: z.string(), historyId: z.string() }))
  const obter = async (x: ContextoCanal, id: string) => {
    const r = await get(x, `/messages/${encodeURIComponent(id)}?format=full`, 30 * 1024 * 1024)
    if (r.status === 404) return null
    // Fora do formato: entra bruta e falha no processamento, com aviso. Parar aqui prenderia a caixa nela para sempre.
    const bruta = lerJson(r, z.unknown())
    const m = Mensagem.safeParse(bruta)
    return m.success ? m.data : { fora_do_formato: { id, bruta } }
  }
  const conferir = async (x: ContextoCanal) => {
    const p = await perfil(x)
    if (p.emailAddress.toLowerCase() !== String(x.configuracao.caixa).toLowerCase()) throw new ErroConector('CREDENCIAL', 'A autorização é de outra caixa de e-mail.')
    return p
  }

  return {
    conector: 'gmail',
    midia: 'email',
    hosts: () => ['gmail.googleapis.com', 'oauth2.googleapis.com'],
    segredo_da_plataforma: true,
    configuracao: (c) => ({ caixa: c.endereco }),

    async enviar(x, s) {
      const raw = Buffer.from(montarMime(String(x.configuracao.caixa), s)).toString('base64url')
      const e = await x.http({ metodo: 'POST', url: `${API}/messages/send`, cabecalhos: { 'content-type': 'application/json' }, corpo: JSON.stringify({ raw, ...(s.email?.fio ? { threadId: s.email.fio } : {}) }), autenticacao: AUT, tempo_ms: 60_000 })
      duvidaNoEnvio(e)
      const r = lerJson(e, z.looseObject({ id: z.string().min(1), threadId: z.string().min(1) }))
      return { id_externo: r.id, fio: r.threadId }
    },

    async buscar(x, cursor) {
      const inicio = typeof cursor?.history_id === 'string' ? cursor.history_id : null
      if (!inicio) return { itens: [], cursor: { history_id: (await perfil(x)).historyId }, ha_mais: false }
      const pagina = typeof cursor?.pagina === 'string' ? cursor.pagina : null
      let ids: string[]
      let novo: Record<string, unknown>
      let ha_mais: boolean
      const r = await get(x, `/history?startHistoryId=${encodeURIComponent(inicio)}&historyTypes=messageAdded&maxResults=100${pagina ? `&pageToken=${encodeURIComponent(pagina)}` : ''}`)
      if (r.status === 404) {
        // O Gmail guarda o histórico por cerca de uma semana: vencido, relê os últimos dias (a deduplicação cuida do resto).
        const l = lerJson(await get(x, '/messages?q=newer_than%3A7d&maxResults=100'), z.looseObject({ messages: z.array(z.looseObject({ id: z.string() })).nullish() }))
        ids = (l.messages ?? []).map((m) => m.id)
        novo = { history_id: (await perfil(x)).historyId }
        ha_mais = false
      } else {
        const h = lerJson(r, z.looseObject({ history: z.array(z.looseObject({ messagesAdded: z.array(z.looseObject({ message: z.looseObject({ id: z.string(), labelIds: z.array(z.string()).nullish() }) })).nullish() })).nullish(), nextPageToken: z.string().nullish(), historyId: z.string() }))
        ids = (h.history ?? []).flatMap((i) => (i.messagesAdded ?? []).filter((m) => !m.message.labelIds?.some((l) => FORA.includes(l))).map((m) => m.message.id))
        ha_mais = Boolean(h.nextPageToken)
        novo = h.nextPageToken ? { history_id: inicio, pagina: h.nextPageToken } : { history_id: h.historyId }
      }
      const unicos = [...new Set(ids)]
      const itens: ItemEntrada[] = []
      for (let i = 0; i < unicos.length; i += 5)
        for (const m of await Promise.all(unicos.slice(i, i + 5).map((id) => obter(x, id)))) {
          if (m && 'fora_do_formato' in m) {
            const { id, bruta } = m.fora_do_formato as { id: string; bruta: unknown }
            itens.push({ ref_canal: String(x.configuracao.caixa), tipo: 'email', id_externo: `bruto:${id}`, chave_ordem: `bruto:${id}`, ocorrido_em: x.agora(), conteudo: JSON.stringify(bruta ?? null) })
            continue
          }
          if (!m || m.labelIds?.some((l) => FORA.includes(l))) continue
          itens.push({ ref_canal: String(x.configuracao.caixa), tipo: 'email', id_externo: `msg:${m.id}`, chave_ordem: `fio:${m.threadId}`, ocorrido_em: new Date(Number(m.internalDate)), conteudo: JSON.stringify(m) })
        }
      return { itens, cursor: novo, ha_mais }
    },

    normalizar({ conteudo }): EventoCanal | null {
      const m = Mensagem.parse(conteudo)
      const enviado = Boolean(m.labelIds?.includes('SENT'))
      const quem = enviado ? lerEnderecos(cabecalho(m.payload, 'To') ?? '').lista[0] : lerRemetente(cabecalho(m.payload, 'From') ?? '')
      if (!quem) return null
      const partes = todas(m.payload)
      const corpo = (tipo: string) => partes.find((p) => p.mimeType === tipo && !p.filename && p.body?.data)?.body?.data
      const texto = corpo('text/plain')
      const html = corpo('text/html')
      const midias: MidiaExterna[] = partes.filter((p) => p.filename && p.body?.attachmentId).map((p) => ({ ref: p.body!.attachmentId!, nome: p.filename!, mime: p.mimeType ?? null, tamanho: p.body!.size ?? null }))
      const referencia = cabecalho(m.payload, CABECALHO_HEILD)
      return {
        tipo: 'mensagem', id: m.id, chat_id: quem.email, de_mim: enviado, pela_api: enviado && Boolean(referencia), referencia: enviado ? referencia : null,
        texto: (texto ? abrir(texto) : html ? textoDeHtml(abrir(html)) : '').slice(0, MAX_CORPO).trim(), midias, responde_a: null, em: new Date(Number(m.internalDate)), nome: enviado ? null : quem.nome, telefone: null,
        email: { assunto: (cabecalho(m.payload, 'Subject') ?? '').slice(0, 300), fio: m.threadId, rfc_id: cabecalho(m.payload, 'Message-ID'), autenticado: enviado || remetenteAutenticado(m.payload.headers ?? [], quem.email, 'mx.google.com') },
      }
    },

    async baixar(x, m, mensagem) {
      const a = lerJson(await get(x, `/messages/${encodeURIComponent(mensagem)}/attachments/${encodeURIComponent(m.ref)}`, 40 * 1024 * 1024), z.looseObject({ data: z.string() }))
      return { bytes: Buffer.from(a.data, 'base64url'), mime: m.mime }
    },
    async conectar(x) {
      await conferir(x)
      return { situacao: 'conectado' }
    },
    async saude(x) {
      await conferir(x)
      return { situacao: 'conectado', motivo: null, restricao: null }
    },
  }
}

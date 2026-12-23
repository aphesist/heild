import { z } from 'zod'
import { antesDeEnviar, duvidaNoEnvio, ErroConector, lerJson, type Autenticacao, type ContextoCanal } from '../externo.ts'
import type { AdaptadorCanal, EventoCanal, ItemEntrada, MidiaExterna } from './contrato.ts'
import { CABECALHO_HEILD, MAX_CORPO, remetenteAutenticado, textoDeHtml } from './mime.ts'

/** `graph`: caixas do Microsoft 365 pela Microsoft Graph v1.0, por `delta` em Entrada e Enviados. */
const API = 'https://graph.microsoft.com/v1.0/me'
const AUT: Autenticacao[] = [{ forma: 'oauth2_renovacao', url_token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token' }]
const PREFERE = 'IdType="ImmutableId", outlook.body-content-type="text"'
const CAMPOS = 'id,conversationId,subject,from,toRecipients,receivedDateTime,sentDateTime,isDraft,hasAttachments,body,internetMessageHeaders'

const Pessoa = z.looseObject({ emailAddress: z.looseObject({ name: z.string().nullish(), address: z.string() }) })
const Destino = z.looseObject({ emailAddress: z.looseObject({ address: z.string().nullish() }) })
const Anexo = z.looseObject({ '@odata.type': z.string().nullish(), id: z.string(), name: z.string().nullish(), contentType: z.string().nullish(), size: z.number().nullish(), isInline: z.boolean().nullish() })
const Mensagem = z.looseObject({
  id: z.string().min(1),
  conversationId: z.string().min(1),
  subject: z.string().nullish(),
  from: Pessoa.nullish(),
  toRecipients: z.array(Pessoa).nullish(),
  receivedDateTime: z.string(),
  isDraft: z.boolean().nullish(),
  hasAttachments: z.boolean().nullish(),
  body: z.looseObject({ contentType: z.string(), content: z.string() }).nullish(),
  internetMessageHeaders: z.array(z.looseObject({ name: z.string(), value: z.string() })).nullish(),
})
const Rascunho = z.looseObject({ id: z.string().min(1), conversationId: z.string().min(1), toRecipients: z.array(Destino).nullish(), ccRecipients: z.array(Destino).nullish(), bccRecipients: z.array(Destino).nullish() })
const Guardada = z.looseObject({ mensagem: Mensagem, anexos: z.array(Anexo), enviada: z.boolean() })
const Pagina = z.looseObject({ value: z.array(z.looseObject({ id: z.string() })), '@odata.nextLink': z.url().nullish(), '@odata.deltaLink': z.url().nullish() })
const PASTAS = [['entrada', 'inbox'], ['enviados', 'sentitems']] as const

export function adaptadorGraph(): AdaptadorCanal {
  const pedir = (x: ContextoCanal, metodo: 'GET' | 'POST' | 'DELETE', url: string, corpo?: unknown, max_bytes?: number) =>
    x.http({ metodo, url, cabecalhos: { prefer: PREFERE, ...(corpo === undefined ? {} : { 'content-type': 'application/json' }) }, ...(corpo === undefined ? {} : { corpo: JSON.stringify(corpo) }), autenticacao: AUT, max_bytes, tempo_ms: 60_000 })
  const conferir = async (x: ContextoCanal) => {
    const p = lerJson(await pedir(x, 'GET', `${API}?$select=mail,userPrincipalName`), z.looseObject({ mail: z.string().nullish(), userPrincipalName: z.string().nullish() }))
    const caixa = String(x.configuracao.caixa).toLowerCase()
    if (p.mail?.toLowerCase() !== caixa && p.userPrincipalName?.toLowerCase() !== caixa) throw new ErroConector('CREDENCIAL', 'A autorização é de outra caixa de e-mail.')
  }

  return {
    conector: 'graph',
    midia: 'email',
    hosts: () => ['graph.microsoft.com', 'login.microsoftonline.com'],
    segredo_da_plataforma: true,
    configuracao: (c) => ({ caixa: c.endereco }),

    async enviar(x, s) {
      const mensagem = {
        body: { contentType: 'text', content: s.texto },
        internetMessageHeaders: [{ name: CABECALHO_HEILD, value: s.mensagem_id }],
        // Também na resposta: sem ele, iria o do e-mail recebido, que pode não ser o que a pessoa aprovou.
        subject: s.email?.assunto ?? '',
        toRecipients: [{ emailAddress: { address: s.chat_id } }],
        ...(s.anexos.length ? { attachments: s.anexos.map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.nome, contentType: a.mime, contentBytes: Buffer.from(a.bytes).toString('base64') })) } : {}),
      }
      // Rascunho e envio em dois passos: o `sendMail` direto não devolve o id da mensagem.
      const rascunho = await antesDeEnviar(async () => lerJson(await pedir(x, 'POST', s.responde_a ? `${API}/messages/${encodeURIComponent(s.responde_a)}/createReply` : `${API}/messages`, s.responde_a ? { message: mensagem } : mensagem), Rascunho))
      // A resposta nasce do e-mail recebido, e o Reply-To dele quem escreve é quem mandou: só sai para o contato.
      const para = [rascunho.toRecipients, rascunho.ccRecipients, rascunho.bccRecipients].flatMap((l) => l ?? []).map((r) => r.emailAddress.address?.toLowerCase())
      if (para.length !== 1 || para[0] !== s.chat_id.toLowerCase()) {
        await pedir(x, 'DELETE', `${API}/messages/${encodeURIComponent(rascunho.id)}`).catch(() => null)
        throw new ErroConector('RECUSADO', 'O provedor preparou a resposta para outro endereço. Ela não saiu.', { codigo_externo: 'OUTRO_DESTINATARIO' })
      }
      const e = await pedir(x, 'POST', `${API}/messages/${encodeURIComponent(rascunho.id)}/send`)
      duvidaNoEnvio(e)
      if (e.status !== 202) lerJson(e, z.never())
      return { id_externo: rascunho.id, fio: rascunho.conversationId }
    },

    async buscar(x, cursor) {
      const novo: Record<string, unknown> = { ...cursor }
      const itens: ItemEntrada[] = []
      let ha_mais = false
      for (const [chave, pasta] of PASTAS) {
        const link = typeof novo[chave] === 'string' ? (novo[chave] as string) : `${API}/mailFolders/${pasta}/messages/delta?$select=${CAMPOS}&$filter=${encodeURIComponent(`receivedDateTime ge ${x.agora().toISOString()}`)}`
        const r = await pedir(x, 'GET', link, undefined, 30 * 1024 * 1024)
        if (r.status === 410) {
          // O estado da sincronização venceu: recomeça de sete dias atrás (a deduplicação cuida do resto).
          novo[chave] = `${API}/mailFolders/${pasta}/messages/delta?$select=${CAMPOS}&$filter=${encodeURIComponent(`receivedDateTime ge ${new Date(x.agora().getTime() - 7 * 86_400_000).toISOString()}`)}`
          ha_mais = true
          continue
        }
        const p = lerJson(r, Pagina)
        for (const bruto of p.value) {
          // Removidas (`@removed`) e mudanças parciais (lida, categoria) não são mensagem nova.
          const m = Mensagem.safeParse(bruto)
          if (!m.success || m.data.isDraft) continue
          const anexos = m.data.hasAttachments ? lerJson(await pedir(x, 'GET', `${API}/messages/${encodeURIComponent(m.data.id)}/attachments?$select=id,name,contentType,size,isInline`), z.looseObject({ value: z.array(Anexo) })).value : []
          itens.push({ ref_canal: String(x.configuracao.caixa), tipo: 'email', id_externo: `msg:${m.data.id}`, chave_ordem: `fio:${m.data.conversationId}`, ocorrido_em: new Date(m.data.receivedDateTime), conteudo: JSON.stringify({ mensagem: m.data, anexos, enviada: chave === 'enviados' }) })
        }
        if (p['@odata.nextLink']) ha_mais = true
        novo[chave] = p['@odata.nextLink'] ?? p['@odata.deltaLink'] ?? link
      }
      return { itens, cursor: novo, ha_mais }
    },

    normalizar({ conteudo }): EventoCanal | null {
      const { mensagem: m, anexos, enviada } = Guardada.parse(conteudo)
      const quem = enviada ? m.toRecipients?.[0]?.emailAddress : m.from?.emailAddress
      if (!quem) return null
      const referencia = m.internetMessageHeaders?.find((h) => h.name.toLowerCase() === CABECALHO_HEILD.toLowerCase())?.value ?? null
      const midias: MidiaExterna[] = anexos.filter((a) => !a.isInline && (a['@odata.type'] ?? '#microsoft.graph.fileAttachment') === '#microsoft.graph.fileAttachment').map((a) => ({ ref: a.id, nome: a.name ?? null, mime: a.contentType ?? null, tamanho: a.size ?? null }))
      const corpo = m.body?.content ?? ''
      return {
        tipo: 'mensagem', id: m.id, chat_id: quem.address.toLowerCase(), de_mim: enviada, pela_api: enviada && Boolean(referencia), referencia: enviada ? referencia : null,
        texto: (m.body?.contentType.toLowerCase() === 'html' ? textoDeHtml(corpo) : corpo).slice(0, MAX_CORPO).trim(), midias, responde_a: null, em: new Date(m.receivedDateTime), nome: enviada ? null : (quem.name?.slice(0, 120) ?? null), telefone: null,
        email: { assunto: (m.subject ?? '').slice(0, 300), fio: m.conversationId, rfc_id: null, autenticado: enviada || remetenteAutenticado(m.internetMessageHeaders ?? [], quem.address, null) },
      }
    },

    async baixar(x, m, mensagem) {
      const r = await pedir(x, 'GET', `${API}/messages/${encodeURIComponent(mensagem)}/attachments/${encodeURIComponent(m.ref)}/$value`, undefined, 40 * 1024 * 1024)
      if (r.status !== 200) throw new ErroConector(r.status >= 500 ? 'INDISPONIVEL' : 'RECUSADO', `O anexo não veio (${r.status}).`)
      return { bytes: r.corpo, mime: m.mime }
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

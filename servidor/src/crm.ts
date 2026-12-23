import type { FastifyInstance, FastifyRequest } from 'fastify'
import { CONECTORES, receberWebhook, type Conector, type ExtensaoCrm } from '@heild/crm'
import { comEscritorio, ErroEntrada, ErroHeild, ErroPermissao, type ContextoExec, type Envelope, type Processos } from '@heild/processos'

/**
 * As portas do CRM (E6) fora da rota de ferramentas: o que os canais mandam sem sessão.
 *
 *  - `POST /v1/webhooks/{conector}`: confere a assinatura sobre o corpo bruto, grava e responde. Quem
 *    processa é o worker, para o provedor nunca esperar (nem reenviar) por causa do nosso trabalho.
 *  - `GET  /v1/webhooks/{conector}`: o desafio da Meta ao cadastrar a URL.
 *
 * Plugin próprio porque o corpo aqui é lido como bytes: reserializar o JSON muda a assinatura.
 */
const LIMITE_CORPO = 1024 * 1024
const doConector = (req: FastifyRequest): Conector | null => {
  const { conector } = req.params as { conector: string }
  return (CONECTORES as readonly string[]).includes(conector) ? (conector as Conector) : null
}

/** Decide um cartão do CRM e devolve o mesmo envelope das outras ferramentas do motor (a negação vira evento). */
export async function decidirNoCrm(p: Processos, crm: ExtensaoCrm, ctx: ContextoExec, entrada: unknown): Promise<Envelope> {
  try {
    return await crm.decidirCartao(ctx, entrada)
  } catch (e) {
    if (e instanceof ErroPermissao) {
      await comEscritorio(p.sql, ctx.escritorio_id, (tx) => p.eventos.gravar(tx, ctx, { nome: 'aprovacao.decidir', ferramenta: 'aprovacao.decidir', nivel: 'executar', resultado: 'negado', texto: `Negado: ${e.message}` }))
      return { resultado: 'negado', codigo: e.codigo, motivo: e.message }
    }
    if (e instanceof ErroEntrada) return { resultado: 'erro', codigo: e.codigo, campo: e.campo, mensagem: e.message, acao_sugerida: null, erros: e.erros }
    if (e instanceof ErroHeild) return { resultado: 'erro', codigo: e.codigo, campo: e.campo, mensagem: e.message, acao_sugerida: e.acao_sugerida }
    throw e
  }
}

export function rotasDoCrm(app: FastifyInstance, crm: ExtensaoCrm | null) {
  void app.register(async (rotas) => {
    rotas.removeAllContentTypeParsers()
    rotas.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: LIMITE_CORPO }, (_req, corpo, pronto) => pronto(null, corpo))

    rotas.post('/v1/webhooks/:conector', { bodyLimit: LIMITE_CORPO }, async (req, rep) => {
      const conector = doConector(req)
      if (!conector) return rep.code(404).send()
      // Sem a fila no ar: 503, e o provedor tenta de novo. Nada se perde.
      if (!crm?.deps) return rep.code(503).send()
      const cabecalhos = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : (v ?? '')]))
      const r = await receberWebhook(crm.deps, conector, { cabecalhos, corpo: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), recebido_em: new Date() })
      // Resposta sem detalhe: quem erra a assinatura não descobre o porquê.
      if (r.situacao === 'ok') return rep.code(200).send({ ok: true })
      return rep.code(r.situacao === 'assinatura' ? 401 : r.situacao === 'formato' ? 400 : 404).send()
    })

    rotas.get('/v1/webhooks/:conector', async (req, rep) => {
      const conector = doConector(req)
      if (!crm?.deps) return rep.code(503).send()
      const d = crm.deps
      const desafio = conector && d.adaptadores.get(conector)?.webhook?.desafio
      if (!conector || !desafio) return rep.code(404).send()
      const consulta = Object.fromEntries(Object.entries(req.query as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
      const resposta = desafio(consulta, await d.segredos.obter(conector, 'verify_token'))
      return resposta === null ? rep.code(403).send() : rep.code(200).type('text/plain').send(resposta)
    })
  })
}

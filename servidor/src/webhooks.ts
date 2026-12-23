import type { FastifyInstance } from 'fastify'
import type { Conectores } from '@heild/conectores'
import { ErroApi } from './executor/erro.ts'
import { consumir, LIMITES } from './limites.ts'

/**
 * Entrada dos webhooks dos conectores: `POST /v1/webhooks/{conector}/{chave}`. Sem sessão: a chave
 * da URL acha a conexão e a assinatura do fornecedor, conferida no cofre, autentica. O corpo chega
 * cru (a assinatura é sobre os bytes) e só entra na fila; nada é processado no pedido.
 */
export const rotasDeWebhook = (conectores: Conectores | null) => async (app: FastifyInstance) => {
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, corpo, pronto) => pronto(null, corpo))
  app.post('/v1/webhooks/:conector/:chave', { bodyLimit: 1024 * 1024 }, async (req, rep) => {
    const espera = consumir(`webhook:${req.ip}`, LIMITES.webhook)
    if (espera) throw new ErroApi('LIMITE_TAXA', { detalhes: { tentar_de_novo_em: espera } })
    const { conector, chave } = req.params as { conector: string; chave: string }
    const cabecalhos = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : (v ?? '')]))
    const corpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    // Sem a fila, 503: o fornecedor tenta de novo depois.
    const r = conectores ? await conectores.webhook(conector, chave, { cabecalhos, corpo, recebido_em: new Date() }) : { status: 503 }
    return rep.code(r.status).send()
  })
}

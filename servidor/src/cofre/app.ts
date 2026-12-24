import Fastify, { type FastifyInstance } from 'fastify'
import { z } from 'zod'
import { atenderConfirmacao, atenderUso, ErroCofre, chamadorDoToken, conferirTokens, type Chamador, type Cofre, type Deposito } from '@heild/cofre'
import { envelopeParaHttp, ErroHeild, ErroPermissao, type ContextoExec } from '@heild/processos'
import { abrirSessao, verificarToken } from '../auth/sessao.ts'
import { config } from '../config.ts'
import type { Sql } from '../banco/pg.ts'
import { ErroApi, erroDeEntrada } from '../executor/erro.ts'
import { consumir, LIMITES } from '../limites.ts'

/**
 * O processo do cofre (STACK 9; ARQUITETURA 3), com duas portas,
 * que na nuvem são dois processos:
 *  - a pública só RECEBE: o app manda o certificado e a senha direto aqui, sem passar pela API;
 *  - a interna só USA: o worker pede uma operação, com o token do processo dele, que diz o que ele pode pedir. Nunca é publicada.
 * Nenhuma das duas devolve segredo, e nenhum corpo vai para o log.
 */
const b64 = (max: number) => z.base64().min(4).max(max)
const id = z.string().min(1).max(80)
/** O que o fornecedor emite para a conta: o arquivo único (Efí, quase sempre sem senha) ou o par de textos (Inter). */
const CertificadoDoFornecedor = z.union([z.object({ pfx_b64: b64(60_000), senha: z.string().max(200) }).strict(), z.object({ certificado_b64: b64(56_000), chave_b64: b64(56_000) }).strict()])
const EntradaDeposito = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('a1_cliente'), cliente_id: id.optional(), pfx_b64: b64(120_000), senha: z.string().max(200) }).strict(),
  z.object({ tipo: z.literal('ecnpj_escritorio'), pfx_b64: b64(120_000), senha: z.string().max(200) }).strict(),
  z.object({ tipo: z.enum(['token_api', 'oauth', 'chave_nuvem']), destino: z.string().min(1).max(40), campos: z.record(z.string().max(40), z.string().min(1).max(20_000)), ambiente: z.enum(['producao', 'teste']).optional(), valido_ate: z.iso.datetime({ offset: true }).optional(), certificado: CertificadoDoFornecedor.optional() }).strict(),
])

/** `true` (padrão) escreve na saída do processo; os testes passam um destino para ler tudo o que sairia. */
export type Logs = boolean | { write: (linha: string) => void }
/** O log guarda o caminho, nunca a consulta do endereço: há quem mande a senha ali por engano. */
const caminho = (url: string) => url.split('?')[0]!
const LOG = { level: config.logs, redact: ['req.headers.authorization'], serializers: { req: (r: { method: string; url: string; ip?: string }) => ({ method: r.method, url: caminho(r.url), remoteAddress: r.ip }) } }
const semRota = (app: FastifyInstance) => app.setNotFoundHandler((_req, rep) => rep.code(404).send({ codigo: 'NAO_ENCONTRADO', mensagem: 'Este endereço não existe.' }))
const registro = (logs: Logs | undefined) => (logs === false ? false : typeof logs === 'object' ? { ...LOG, level: 'trace', stream: logs } : LOG)

export function criarCofrePublico(o: { cofre: Cofre; sql: Sql; logs?: Logs }): FastifyInstance {
  const app = Fastify({ logger: registro(o.logs), bodyLimit: 256 * 1024, requestTimeout: config.tempoPedidoMs, connectionTimeout: config.tempoPedidoMs })
  semRota(app)
  app.addHook('onRequest', async (req, rep) => {
    rep.header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'no-store')
    const origem = req.headers.origin
    if (origem && config.origens.includes(origem)) rep.header('Access-Control-Allow-Origin', origem).header('Vary', 'Origin').header('Access-Control-Allow-Headers', 'Authorization, Content-Type').header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    if (req.method === 'OPTIONS') return rep.code(204).send()
  })
  app.setErrorHandler((e: Error & { statusCode?: number }, req, rep) => {
    const erro = (codigo: string, mensagem: string, campo: string | null = null) => ({ resultado: 'erro' as const, codigo, campo, mensagem, acao_sugerida: null })
    if (e instanceof ErroApi) return rep.code(e.status).send(e.corpo())
    if (e instanceof ErroPermissao) return rep.code(403).send({ ...erro('NEGADO', e.message), resultado: 'negado' })
    if (e instanceof ErroHeild || e instanceof ErroCofre) {
      const r = envelopeParaHttp(erro(e.codigo, e.message, e instanceof ErroHeild ? e.campo : null) as never)
      return rep.code(e.codigo === 'COFRE_INDISPONIVEL' ? 503 : r.status).send(r.corpo)
    }
    // Erro do próprio Fastify (corpo grande, JSON torto): a mensagem dele pode citar o corpo.
    if (e.statusCode && e.statusCode < 500) return rep.code(e.statusCode).send(erro('ENTRADA_INVALIDA', e.statusCode === 413 ? 'O arquivo é grande demais para ser um certificado.' : 'O pedido não veio no formato esperado.'))
    req.log.error({ erro: e.name }, 'erro interno do cofre')
    return rep.code(500).send(new ErroApi('ERRO_INTERNO').corpo())
  })

  app.get('/cofre/v1/saude', async () => ({ ok: true }))
  app.post('/cofre/v1/credenciais', async (req, rep) => {
    const claims = await verificarToken(req.headers.authorization)
    const espera = consumir(`deposito:${claims.tipo}:${claims.escritorio_id}:${claims.sub}`, LIMITES.deposito)
    if (espera) throw new ErroApi('LIMITE_TAXA', { detalhes: { tentar_de_novo_em: espera } })
    // Quem nunca entrou no app ainda não tem conta ativa, e o cofre não ativa conta: o banco recusa.
    const s = await abrirSessao(o.sql, claims).catch((e: Error & { code?: string }) => {
      throw e.code === '42501' ? new ErroApi('CONTA_INATIVA') : e
    })
    const v = EntradaDeposito.safeParse(req.body)
    if (!v.success) throw erroDeEntrada(v.error.issues)
    const ctx: ContextoExec = { escritorio_id: claims.escritorio_id, ator: s.ctx.ator, origem: 'tela' }
    const e = v.data
    const abertos: Buffer[] = []
    const ler = (x: string) => {
      const b = Buffer.from(x, 'base64')
      abertos.push(b)
      return b
    }
    const doFornecedor = (c: z.output<typeof CertificadoDoFornecedor>) => ('pfx_b64' in c ? { pfx: ler(c.pfx_b64), senha: c.senha } : { certificado: ler(c.certificado_b64), chave: ler(c.chave_b64) })
    try {
      const deposito: Deposito =
        'pfx_b64' in e
          ? { tipo: e.tipo, ...('cliente_id' in e ? { cliente_id: e.cliente_id } : {}), pfx: ler(e.pfx_b64), senha: e.senha }
          : { tipo: e.tipo, destino: e.destino, campos: e.campos, ambiente: e.ambiente, valido_ate: e.valido_ate ? new Date(e.valido_ate) : null, ...(e.certificado ? { certificado: doFornecedor(e.certificado) } : {}) }
      // 201: guardada e ainda sem uso. Só vale depois do termo (`credencial.vincular`, na API).
      return rep.code(201).send({ resultado: 'ok', dados: await o.cofre.depositar(ctx, deposito) })
    } finally {
      for (const b of abertos) b.fill(0)
    }
  })
  return app
}

export function criarCofreInterno(o: { cofre: Pick<Cofre, 'usar' | 'confirmar'>; tokens: Partial<Record<Chamador['nome'], string>>; logs?: Logs }): FastifyInstance {
  conferirTokens(o.tokens)
  // O pedido mais longo é o de um órgão lento (120 s); o corpo maior, o de um XML assinado em base64.
  const app = Fastify({ logger: registro(o.logs), bodyLimit: 8 * 1024 * 1024, requestTimeout: 135_000 })
  semRota(app)
  app.setErrorHandler((e: Error & { statusCode?: number }, req, rep) => {
    req.log.warn({ erro: e.name }, 'pedido interno recusado')
    return rep.code(e.statusCode && e.statusCode < 500 ? e.statusCode : 500).send({ codigo: 'COFRE_INDISPONIVEL', mensagem: 'O cofre não conseguiu atender o pedido.' })
  })
  app.get('/interno/v1/saude', async () => ({ ok: true }))
  for (const [rota, atender] of [['usar', atenderUso], ['confirmar', atenderConfirmacao]] as const) {
    app.post(`/interno/v1/${rota}`, {
      // Antes de ler o corpo: sem o token, nada é lido.
      onRequest: async (req, rep) => {
        if (!chamadorDoToken(req.headers.authorization, o.tokens)) return rep.code(401).send({ codigo: 'SERVICO_NAO_AUTORIZADO', mensagem: 'Token de serviço inválido.' })
      },
    }, async (req, rep) => {
      const r = await atender(o.cofre as Cofre, req.body, chamadorDoToken(req.headers.authorization, o.tokens)!)
      return rep.code(r.status).send(r.corpo)
    })
  }
  return app
}

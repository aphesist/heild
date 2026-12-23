import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose'
import { canonizar, corpoDaFerramenta, traduzirOperacao, type NomeTabela, type Registro } from '@heild/dominio'
import { config } from '../../src/config.ts'
import { esquecerTokens } from '../../src/auth/sessao.ts'
import { banco, chave } from '../ajuda.ts'

/**
 * A bancada das telas dos módulos (BE-SYNC, "Como ligar a tela de um módulo"): cada chamada que a tela
 * faz vira o corpo que o adaptador manda, vai a uma API fora da demonstração, com um login de produção
 * de mentira, e o que se confere é a linha gravada. Conferir só o esquema não pega campo trocado.
 */
export interface CasoDaTela {
  /** `'sessoes.confirmar'`, como em `MODULOS`. */
  operacao: string
  /** A conta de esc-andrade que está na tela. */
  quem: string
  argumentos: unknown[]
  /** O que o caso precisa no banco. */
  preparar?: () => Promise<unknown>
  /** O que a tela já tinha no cache e a tradução lê. */
  cache?: Record<string, Record<string, unknown>>
  /** Os ids que a tela gerou para as linhas novas. */
  ids?: { p: string; id: string }[]
  /**
   * A linha depois: só os campos citados (no campo JSON que é objeto, só as chaves citadas). `null`: ela
   * não existe. Sem `id` (a linha nasce no servidor), acha por `onde`: colunas iguais, `null` é `is null`.
   */
  confere: { tabela: string; id?: string; onde?: Record<string, unknown>; linha: Record<string, unknown> | null }[]
}

const ESC = 'esc-andrade'

/** O que veio do banco, recortado nas chaves que o caso citou (objeto dentro de objeto também). */
function recorte(veio: unknown, citado: unknown): unknown {
  if (!citado || typeof citado !== 'object' || Array.isArray(citado) || !veio || typeof veio !== 'object') return veio
  return Object.fromEntries(Object.keys(citado).map((k) => [k, recorte((veio as Record<string, unknown>)[k], (citado as Record<string, unknown>)[k])]))
}

async function achar(tabela: string, id: string | undefined, onde: Record<string, unknown> = {}) {
  const sql = banco()
  const condicoes = Object.entries({ ...onde, ...(id === undefined ? {} : { id }) }).map(([coluna, v]) => (v === null ? sql`and ${sql(coluna)} is null` : sql`and ${sql(coluna)} = ${v as string}`))
  return (await sql`select * from ${sql(tabela)} where escritorio_id = ${ESC} ${condicoes as never}`)[0]
}

export async function abrirBancada(app: FastifyInstance) {
  const antes = { supabaseUrl: config.supabaseUrl, supabaseJwksUrl: config.supabaseJwksUrl, demonstracao: config.demonstracao }
  const par = await generateKeyPair('ES256')
  const publica = { ...(await exportJWK(par.publicKey)), kid: 'bancada', alg: 'ES256', use: 'sig' }
  const emissor: Server = createServer((_, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [publica] })))
  await new Promise<void>((ok) => emissor.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${(emissor.address() as { port: number }).port}`
  Object.assign(config, { supabaseUrl: base, supabaseJwksUrl: null, demonstracao: false })

  const entrar = (usuario: string, com: CryptoKey = par.privateKey) =>
    new SignJWT({ role: 'authenticated', aal: 'aal2', session_id: randomUUID(), app_metadata: { escritorio_id: ESC, tipo: 'equipe', usuario_id: usuario } })
      .setProtectedHeader({ alg: 'ES256', kid: 'bancada' })
      .setSubject(randomUUID())
      .setIssuer(`${base}/auth/v1`)
      .setAudience('authenticated')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(com)

  return {
    entrar,
    /** O que deu errado no caso; vazio, a linha ficou como a tela mostrou. */
    async problemasDe(caso: CasoDaTela): Promise<string[]> {
      await caso.preparar?.()
      const obter = (tabela: NomeTabela, id: string) => caso.cache?.[`${tabela} ${id}`] as Registro | undefined
      const chamadas = traduzirOperacao(caso.operacao, caso.argumentos, obter)
      if (!chamadas) return [`${caso.operacao}: sem tradução, e fora da demonstração a porta genérica recusa`]
      const problemas: string[] = []
      const token = await entrar(caso.quem)
      for (const [i, c] of chamadas.entries()) {
        const r = await app.inject({
          method: 'POST',
          url: `/v1/ferramentas/${c.ferramenta}`,
          payload: JSON.parse(JSON.stringify(corpoDaFerramenta({ entrada: c.entrada, ids: i === 0 ? (caso.ids ?? []) : [], texto: c.texto }))),
          headers: { authorization: `Bearer ${token}`, 'idempotency-key': chave('tela') },
        })
        if (r.statusCode !== 200 && r.statusCode !== 202) problemas.push(`${caso.operacao}: ${c.ferramenta} recusou (${r.statusCode} ${r.json().codigo}): ${r.json().mensagem}`)
      }
      for (const { tabela, id: ident, onde, linha } of caso.confere) {
        const ficou = await achar(tabela, ident, onde)
        const id = ident ?? JSON.stringify(onde)
        if (!ficou || !linha) {
          if (!ficou !== !linha) problemas.push(`${caso.operacao}: ${tabela} ${id} ${ficou ? 'ainda existe' : 'não foi gravada'}`)
          continue
        }
        const json = JSON.parse(JSON.stringify(ficou)) as Record<string, unknown>
        for (const [campo, valor] of Object.entries(linha))
          if (!(campo in json)) problemas.push(`${caso.operacao}: a tabela ${tabela} não tem o campo ${campo}`)
          else if (canonizar(recorte(json[campo] ?? null, valor) ?? null) !== canonizar(valor ?? null)) problemas.push(`${caso.operacao}: ${tabela}.${campo} ficou ${JSON.stringify(json[campo])}, a tela esperava ${JSON.stringify(valor)}`)
      }
      return problemas
    },
    async fechar() {
      Object.assign(config, antes)
      esquecerTokens()
      await new Promise((ok) => emissor.close(ok))
    },
  }
}

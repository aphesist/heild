import type { FastifyRequest } from 'fastify'
import type { Sessao } from './auth/sessao.ts'
import { noEscritorio, type Sql, type Tx } from './banco/pg.ts'
import { ErroApi } from './executor/erro.ts'

/**
 * O token de dispositivo da extensão de navegador nas duas ferramentas da captura de downloads
 * (EXTENSAO.md, 2.1 e 3.2). O token, a revogação e a ciência são do Timesheet, que se liga aqui com
 * `ligarDispositivos`; sem ele, o token é recusado como qualquer outro que a API não conhece.
 */
export interface Dispositivo {
  dispositivo_id: string
  usuario_id: string
  escritorio_id: string
}
export interface PortaDosDispositivos {
  /** A sessão da pessoa dona do dispositivo, ou a comum quando o token não é de dispositivo. */
  sessao(sql: Sql, req: FastifyRequest, nome: string, comum: (req: FastifyRequest) => Promise<Sessao>): Promise<{ s: Sessao; dispositivo?: Dispositivo }>
  /** O escritório ligou a captura e a pessoa aceitou o termo em vigor? */
  captura(tx: Tx, d: Dispositivo): Promise<{ ligada: boolean; ciencia_aceita_em: string | null }>
}

let porta: PortaDosDispositivos | null = null
export const ligarDispositivos = (p: PortaDosDispositivos | null) => void (porta = p)

/** Só estas: a lista é conferida aqui, além da do escopo do token. */
const DO_DISPOSITIVO = new Set(['documento.preparar_envio', 'documento.registrar'])

export async function sessaoDaFerramenta(sql: Sql, req: FastifyRequest, nome: string, comum: (req: FastifyRequest) => Promise<Sessao>): Promise<Sessao> {
  if (!porta || !DO_DISPOSITIVO.has(nome)) return comum(req)
  const { s, dispositivo } = await porta.sessao(sql, req, nome, comum)
  if (!dispositivo) return s
  if (s.ctx.ator.tipo !== 'pessoa' || s.claims.sub !== dispositivo.usuario_id || s.claims.escritorio_id !== dispositivo.escritorio_id) throw new ErroApi('SESSAO_INVALIDA')
  const c = await noEscritorio(sql, { sub: s.claims.sub, escritorio_id: s.claims.escritorio_id }, (tx) => porta!.captura(tx, dispositivo))
  if (!c.ligada || !c.ciencia_aceita_em) throw new ErroApi('NEGADO', { mensagem: c.ligada ? 'Aceite o termo da captura de downloads antes de guardar arquivos pela extensão.' : 'A captura de downloads está desligada no escritório.' })
  // O banco não tem `extensao` entre as origens do evento: vai como API externa, com a extensão e o dispositivo no resumo.
  return { ...s, ctx: { ...s.ctx, origem: 'api_externa', dispositivo_id: dispositivo.dispositivo_id } as Sessao['ctx'] }
}

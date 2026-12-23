import type { FastifyInstance } from 'fastify'
import { buscadorSeguro, type Buscador } from './busca-segura.ts'
import type { Configuracao } from './config.ts'
import { rotasDeGestao } from './gestao.ts'
import { rotaDoMcp } from './mcp.ts'
import { rotasOAuth } from './oauth.ts'
import type { Portas } from './portas.ts'

/**
 * O MCP aberto (E8): um servidor MCP remoto, só de leitura e proposta, para o assistente de IA que
 * o escritório já usa. Desenho, operação e roteiro por assistente: docs/backend/entregas/BE-MCP.md.
 */
export function montarMcpAberto(app: FastifyInstance, p: Portas, c: Configuracao, o: { buscar?: Buscador } = {}): void {
  // O log do pedido sai sem a query (`state`, `code_challenge`) em todas as rotas daqui.
  const semQuery = { req: (r: { method: string; url: string }) => `${r.method} ${r.url.split('?')[0]}` }
  app.register(async (a) => rotasOAuth(a, p, c, o.buscar ?? buscadorSeguro()), { logSerializers: semQuery })
  app.register(async (a) => {
    rotaDoMcp(a, p, c)
    rotasDeGestao(a, p, c)
  }, { logSerializers: semQuery })
}

export { configuracaoDoAmbiente, CAMINHO_MCP, type Configuracao } from './config.ts'
export { EntradaCadastrarConector, EntradaDesligar, EntradaLigar, EntradaRemoverConector, EntradaRevogarConexao, EntradaRevogarMinhas } from './gestao.ts'
export { catalogoAberto } from './ferramentas.ts'
export type { Buscador } from './busca-segura.ts'
export type { OrigemExterna, PedidoDeProposta, Pessoa, Portas, Recorte, Resultado, SessaoExterna } from './portas.ts'

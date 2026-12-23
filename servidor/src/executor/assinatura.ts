import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonizar } from '@heild/dominio'
import { config } from '../config.ts'

type Linha = Record<string, unknown>

/**
 * A assinatura (coluna `argumentos_hash`): HMAC-SHA256 de tudo que decide o que roda, em nome de quem e
 * quem aprova, com a conexão do assistente se veio de um, preso ao escritório e ao id. Copiar a de um cartão verdadeiro para outro não serve.
 */
export function assinarCartao(escritorio_id: string, c: Linha): string {
  const texto = canonizar({
    versao: 1,
    escritorio_id,
    id: c.id,
    ferramenta: c.ferramenta,
    argumentos: c.argumentos,
    pedido_por_tipo: c.pedido_por_tipo,
    pedido_por_id: c.pedido_por_id ?? null,
    usuario_dono_id: c.usuario_dono_id ?? null,
    pode_aprovar: c.pode_aprovar,
    conexao_mcp: ((c.extras as { mcp_aberto?: { conexao_id?: unknown } } | null | undefined)?.mcp_aberto?.conexao_id ?? null) as string | null,
    expira_em: c.expira_em ? new Date(String(c.expira_em)).toISOString() : null,
  })
  return createHmac('sha256', config.segredoCartao).update(texto).digest('hex')
}

export function assinaturaConfere(escritorio_id: string, c: Linha): boolean {
  const [certa, veio] = [Buffer.from(assinarCartao(escritorio_id, c)), Buffer.from(String(c.argumentos_hash ?? ''))]
  return certa.length === veio.length && timingSafeEqual(certa, veio)
}

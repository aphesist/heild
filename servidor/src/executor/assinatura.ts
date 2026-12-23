import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonizar } from '@heild/dominio'
import { config } from '../config.ts'

type Linha = Record<string, unknown>

/**
 * A assinatura (coluna `argumentos_hash`): HMAC-SHA256 de tudo que decide o que roda, em nome de quem e
 * quem aprova, com a conexão do assistente se veio de um, preso ao escritório e ao id. Copiar a de um cartão verdadeiro para outro não serve.
 */
const textoDoPedido = (escritorio_id: string, c: Linha) =>
  canonizar({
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
export const assinarCartao = (escritorio_id: string, c: Linha): string => createHmac('sha256', config.segredoCartao).update(textoDoPedido(escritorio_id, c)).digest('hex')

/**
 * O cartão que o próprio sistema pede num worker (a mensagem automática que perdeu a certeza e espera uma
 * pessoa) tem chave separada: o worker não recebe a dos outros cartões. Com ela só se pede, como `sistema`,
 * o que está nesta lista. Quem precisar de outra operação a acrescenta aqui.
 */
export const OPERACOES_DO_SISTEMA: readonly string[] = ['conversa.responder', 'mensagem.enviar_modelo']
const DO_SISTEMA = 'sistema:'
const doSistema = (c: Linha) => c.pedido_por_tipo === 'sistema' && OPERACOES_DO_SISTEMA.includes(String(c.ferramenta))
export function assinarCartaoDoSistema(escritorio_id: string, c: Linha): string {
  if (!doSistema(c)) throw new Error('Esta chave só assina o que o sistema pede, e só as operações da lista.')
  return DO_SISTEMA + createHmac('sha256', config.segredoCartaoSistema).update(`heild.cartao.sistema.v1\n${textoDoPedido(escritorio_id, c)}`).digest('hex')
}

export function assinaturaConfere(escritorio_id: string, c: Linha): boolean {
  const assinatura = String(c.argumentos_hash ?? '')
  if (assinatura.startsWith(DO_SISTEMA) && !doSistema(c)) return false
  const [certa, veio] = [Buffer.from((assinatura.startsWith(DO_SISTEMA) ? assinarCartaoDoSistema : assinarCartao)(escritorio_id, c)), Buffer.from(assinatura)]
  return certa.length === veio.length && timingSafeEqual(certa, veio)
}

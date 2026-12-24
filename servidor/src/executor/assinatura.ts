import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonizar } from '@heild/dominio'
import { config } from '../config.ts'

type Linha = Record<string, unknown>

/** O que o sistema pode pedir por cartão, e mais nada: os dois passos da régua que esperam uma pessoa (BE-E7B). */
export const OPERACOES_DO_SISTEMA: ReadonlySet<string> = new Set(['financeiro.cobranca.enviar_lembrete', 'financeiro.suspensao.aplicar'])
const doSistema = (c: Linha) => c.pedido_por_tipo === 'sistema'
/** Cartão do sistema: sem pessoa, integrante nem assistente por trás, e de uma operação da lista. */
function cabeAoSistema(c: Linha): boolean {
  const comando = (c.argumentos as { comando?: { tipo?: unknown; operacao?: unknown } } | null)?.comando
  return !c.pedido_por_id && !c.usuario_dono_id && !(c.extras as { mcp_aberto?: unknown } | null | undefined)?.mcp_aberto && comando?.tipo === 'operacao' && OPERACOES_DO_SISTEMA.has(String(comando.operacao))
}

/**
 * Duas chaves: a do sistema, que vai ao worker, só assina e só confere cartão do sistema da lista; todo o resto, a da API.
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
    // No do sistema não há pessoa que conheça o pedido: o que quem decide lê é só o resumo, e ele não muda depois de assinado.
    ...(doSistema(c) ? { resumo_humano: c.resumo_humano } : {}),
  })
  if (doSistema(c) && !cabeAoSistema(c)) throw new Error(`O sistema não pede cartão desta operação: ${String((c.argumentos as { rotulo?: unknown } | null)?.rotulo)}.`)
  return createHmac('sha256', doSistema(c) ? config.segredoCartaoSistema : config.segredoCartao).update(texto).digest('hex')
}

export function assinaturaConfere(escritorio_id: string, c: Linha): boolean {
  if (doSistema(c) && !cabeAoSistema(c)) return false
  const [certa, veio] = [Buffer.from(assinarCartao(escritorio_id, c)), Buffer.from(String(c.argumentos_hash ?? ''))]
  return certa.length === veio.length && timingSafeEqual(certa, veio)
}

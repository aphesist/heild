import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonizar } from '@heild/dominio'
import { config } from '../config.ts'

type Linha = Record<string, unknown>

/** O que o sistema pode pedir por cartão, e mais nada: a mensagem automática que perdeu a certeza e espera uma pessoa (BE-E6), e os dois passos da régua que esperam uma (BE-E7B). */
export const OPERACOES_DO_SISTEMA: ReadonlySet<string> = new Set(['crm.conversa.responder', 'crm.mensagem.enviar_modelo', 'financeiro.cobranca.enviar_lembrete', 'financeiro.suspensao.aplicar'])
const doSistema = (c: Linha) => c.pedido_por_tipo === 'sistema'
/** O que o cartão roda: a operação do executor ou, com `crm.` na frente, a ferramenta do CRM. Com as duas, nenhuma. */
function operacaoDe(c: Linha): string | null {
  const a = c.argumentos as { comando?: { tipo?: unknown; operacao?: unknown }; crm?: unknown } | null
  if (a?.crm !== undefined) return a.comando === undefined && a.crm === c.ferramenta ? `crm.${String(a.crm)}` : null
  return a?.comando?.tipo === 'operacao' ? String(a.comando.operacao) : null
}
/** Cartão do sistema: sem pessoa, integrante nem assistente por trás, e de uma operação da lista. */
function cabeAoSistema(c: Linha): boolean {
  const operacao = operacaoDe(c)
  return !c.pedido_por_id && !c.usuario_dono_id && !(c.extras as { mcp_aberto?: unknown } | null | undefined)?.mcp_aberto && operacao !== null && OPERACOES_DO_SISTEMA.has(operacao)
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
  if (doSistema(c) && !cabeAoSistema(c)) throw new Error(`O sistema não pede cartão desta operação: ${operacaoDe(c) ?? String(c.ferramenta)}.`)
  return createHmac('sha256', doSistema(c) ? config.segredoCartaoSistema : config.segredoCartao).update(texto).digest('hex')
}

export function assinaturaConfere(escritorio_id: string, c: Linha): boolean {
  if (doSistema(c) && !cabeAoSistema(c)) return false
  const [certa, veio] = [Buffer.from(assinarCartao(escritorio_id, c)), Buffer.from(String(c.argumentos_hash ?? ''))]
  return certa.length === veio.length && timingSafeEqual(certa, veio)
}

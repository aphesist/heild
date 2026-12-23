import { canonizar } from '@heild/dominio'
import { ErroApi } from './erro.ts'

/**
 * O cartão que guarda uma ação é o que autoriza a execução: aprovar roda o comando dele, com o poder
 * de quem ele diz que pediu. Três defesas, cada uma suficiente para o cartão falso não executar:
 *
 *  1. aqui, na gravação (`protegerCartao`): só o executor cria o cartão, e só a decisão o muda;
 *  2. na decisão, a assinatura (assinatura.ts): cobre o comando, quem pediu e quem decide, com
 *     um segredo do servidor, e por isso uma linha plantada no banco também não executa;
 *  3. na decisão, quem decide precisa poder fazer aquilo agora (`exigirPoderDeQuemDecide`, em aprovacao.ts).
 */
type Linha = Record<string, unknown>

/** Quem grava: o executor ao criar o cartão, o executor ao gravar a decisão, ou um pedido qualquer (`null`). */
export type EscritaDoCartao = 'nasce' | 'decide' | null

/** O que nunca conta como mudança: o banco cuida, ou não entra no `update`. */
const DO_BANCO = new Set(['id', 'escritorio_id', 'criado_em', 'atualizado_em', 'versao_linha'])
/** A lista é do que pode mudar. O resto, inclusive coluna nova, não muda. */
const DA_DECISAO = new Set(['status', 'decidido_por', 'decidido_em', 'comentario', 'extras.decidido_por_nome'])
/** O rascunho da edição, que a tela guarda antes de decidir. Não muda o que roda. Só de quem decide. */
const DO_RASCUNHO = new Set(['extras.argumentos_editados'])
const NADA = new Set<string>()

/** Comando do executor, execução ou memória do setor (motor), ou proposta de assistente (MCP). */
const guardaAcao = (l: Linha | undefined) => !!l && (!!l.argumentos_hash || !!l.execucao_id || (!!l.tipo && l.tipo !== 'aprovacao') || !!(l.extras as Linha | null | undefined)?.mcp_aberto)

/** O cartão comum da tela, que não guarda ação, não passa por aqui. */
export function protegerCartao(antes: Linha | undefined, linha: Linha, escrita: EscritaDoCartao, quem: string | null): void {
  if (escrita === 'nasce' && !antes) return
  if (!guardaAcao(antes) && !guardaAcao(linha)) return
  const recusar = (campo: string) => {
    throw new ErroApi('IMUTAVEL', { campo: `cartao_aprovacao.${campo}`, mensagem: 'O cartão que guarda uma ação não se cria nem se edita à mão: só se decide, em aprovacao.decidir.' })
  }
  if (!antes) return recusar('id')
  const decide = quem !== null && antes.status === 'pendente' && Array.isArray(antes.pode_aprovar) && antes.pode_aprovar.includes(quem)
  const podem = escrita === 'decide' ? DA_DECISAO : decide ? DO_RASCUNHO : NADA
  const fora = mudancas(antes, linha).find((c) => !podem.has(c))
  if (fora) recusar(fora)
}

/** Os campos que mudaram; em `extras`, um a um. */
function mudancas(antes: Linha, linha: Linha): string[] {
  const diferentes = (a: Linha, b: Linha) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => canonizar(a[k] ?? null) !== canonizar(b[k] ?? null))
  return diferentes(antes, linha).flatMap((k) => (DO_BANCO.has(k) ? [] : k === 'extras' ? diferentes((antes.extras ?? {}) as Linha, (linha.extras ?? {}) as Linha).map((x) => `extras.${x}`) : [k]))
}

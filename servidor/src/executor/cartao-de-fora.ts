import { canonizar } from '@heild/dominio'
import { ErroApi } from './erro.ts'

/** Quem grava: o executor ao criar o cartão, o executor ao gravar a decisão, ou um pedido qualquer (`null`). */
export type EscritaDoCartao = 'nasce' | 'decide' | null
type Linha = Record<string, unknown>

/** O que nunca conta como mudança: o banco cuida, ou não entra no `update`. */
const DO_BANCO = new Set(['id', 'escritorio_id', 'criado_em', 'atualizado_em', 'versao_linha'])
/** Proposta de assistente: a lista é do que pode mudar. O resto, inclusive coluna nova, não muda. */
const DA_DECISAO = new Set(['status', 'decidido_por', 'decidido_em', 'comentario', 'extras.decidido_por_nome'])
/** O rascunho da edição, que a tela guarda antes de decidir. Só de quem decide. */
const DO_RASCUNHO = new Set(['extras.argumentos_editados'])
/** Nos demais cartões que guardam uma ação: o que diz o que roda, em nome de quem e quem decide. */
const DA_ACAO = new Set(['ferramenta', 'argumentos', 'argumentos_hash', 'execucao_id', 'tipo', 'opcoes', 'pedido_por_tipo', 'pedido_por_id', 'usuario_dono_id', 'pode_aprovar', 'expira_em', 'status', 'decidido_por', 'decidido_em', 'argumentos_editados', 'resposta'])

const deFora = (l: Linha | undefined) => !!(l?.extras as Linha | null | undefined)?.mcp_aberto
const guardaAcao = (l: Linha | undefined) => !!l && (!!l.argumentos_hash || !!l.execucao_id || (!!l.tipo && l.tipo !== 'aprovacao') || deFora(l))

/**
 * O cartão que guarda uma ação é o que autoriza a execução: aprovar roda o comando dele, como quem
 * ele diz que pediu. Por isso só o executor (e o motor) o cria e o decide. Pela porta genérica,
 * qualquer conta criaria um cartão em nome do Administrador e o aprovaria sozinha.
 *
 * Na proposta de assistente a trava é mais apertada: a pessoa aprova o que lê, então nada do que ela
 * lê muda, e o rascunho é só dela.
 */
export function protegerCartao(antes: Linha | undefined, linha: Linha, escrita: EscritaDoCartao, quem: string | null): void {
  if (escrita === 'nasce' && !antes) return
  if (!guardaAcao(antes) && !guardaAcao(linha)) return
  const recusar = (campo: string) => {
    throw new ErroApi('IMUTAVEL', { campo: `cartao_aprovacao.${campo}`, mensagem: 'O cartão que guarda uma ação não se cria nem se edita à mão: só se decide, em aprovacao.decidir.' })
  }
  if (!antes) return recusar('id')
  const campos = mudancas(antes, linha)
  if (!deFora(antes) && !deFora(linha)) {
    const fixo = escrita === 'decide' ? undefined : campos.find((c) => DA_ACAO.has(c))
    return fixo ? recusar(fixo) : undefined
  }
  const podem = escrita === 'decide' ? DA_DECISAO : quem !== null && quem === antes.usuario_dono_id && antes.status === 'pendente' ? DO_RASCUNHO : new Set<string>()
  const fora = campos.find((c) => !podem.has(c))
  if (fora) recusar(fora)
}

/** Os campos que mudaram; em `extras`, um a um. */
function mudancas(antes: Linha, linha: Linha): string[] {
  const diferentes = (a: Linha, b: Linha) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => canonizar(a[k] ?? null) !== canonizar(b[k] ?? null))
  return diferentes(antes, linha).flatMap((k) => (DO_BANCO.has(k) ? [] : k === 'extras' ? diferentes((antes.extras ?? {}) as Linha, (linha.extras ?? {}) as Linha).map((x) => `extras.${x}`) : [k]))
}

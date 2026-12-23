import { canonizar, idDoAtor, nomeDoAtor, type Contexto } from '@heild/dominio'
import { ErroApi } from './erro.ts'
import { portaFechada } from './porta-generica.ts'

/**
 * Uma regra só para todo cartão de aprovação (BE-SYNC), em qualquer porta (`/v1/operacoes`, `linhas` e
 * ferramenta tipada), na demonstração também:
 *  - quem pediu, a ferramenta, o hash, a execução e o tipo não mudam depois de criado;
 *  - o cartão que guarda uma ação não muda em nada do que a pessoa lê e aprova;
 *  - o estado só muda pela decisão, em nome de quem está na sessão;
 *  - o cartão que guarda uma ação só nasce pelo servidor (`interno`), e nenhum se apaga;
 *  - fora da demonstração, todo cartão nasce pelo servidor, e sem decisão só o comentário muda.
 * O banco repete a parte dele em `cartao_so_pela_decisao` (migração 20261222090000).
 */
const NUNCA = ['ferramenta', 'argumentos_hash', 'pedido_por_tipo', 'pedido_por_id', 'usuario_dono_id', 'execucao_id', 'tipo', 'argumentos_editados', 'resposta']
const DA_ACAO = ['argumentos', 'resumo_humano', 'expira_em', 'opcoes']
const DA_DECISAO = ['status', 'decidido_por', 'decidido_em']
/** As operações que decidem um cartão. As do lote do BPO decidem o cartão dele. */
const DECIDEM = new Set(['cartoes.decidir', 'bpo.lotes.aprovar', 'bpo.lotes.recusar', 'bpo.lotes.expirar'])
export const decideCartao = (operacao: string) => DECIDEM.has(operacao)

type Linha = Record<string, unknown>
const objeto = (v: unknown) => (v ?? {}) as Linha

export function protegerCartao(antes: Linha | undefined, linha: Linha, o: { ctx: Contexto; decide: boolean; interno: boolean }): void {
  if (o.interno) return
  const recusa = (campo: string, mensagem: string): never => {
    throw new ErroApi('IMUTAVEL', { campo: `cartao_aprovacao.${campo}`, mensagem })
  }
  const fechada = portaFechada()
  if (!antes) {
    if (fechada) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: 'cartao_aprovacao', mensagem: 'O cartão nasce no servidor, quando uma ferramenta pede aprovação: não se cria à mão.' })
    // `mcp_aberto` marca a proposta que veio de um assistente de fora: também é só do servidor.
    const c = ['argumentos_hash', 'execucao_id', 'argumentos_editados', 'resposta'].find((k) => linha[k] != null) ?? ((linha.tipo ?? 'aprovacao') !== 'aprovacao' ? 'tipo' : objeto(linha.extras).mcp_aberto ? 'extras.mcp_aberto' : null)
    if (c) recusa(c, 'O cartão que guarda uma ação só nasce pelo servidor.')
    if (linha.status !== 'pendente' && !o.decide) recusa('status', 'O cartão nasce pendente: quem o decide é uma pessoa.')
    return
  }
  const mudou = (k: string) => canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null)
  const guardaAcao = !!(antes.argumentos_hash || antes.execucao_id || antes.tipo === 'memoria')
  const fixo = [...NUNCA, ...(guardaAcao ? DA_ACAO : [])].find(mudou)
  if (fixo) recusa(fixo, 'O que foi pedido no cartão não muda depois de criado.')
  // A lista de quem decide só cresce no lote do BPO, com o substituto do cliente (S08c), que aprova no app dele.
  if (mudou('pode_aprovar') && antes.ferramenta !== 'pagamento_lote.aprovar') recusa('pode_aprovar', 'Quem decide o cartão não muda depois de criado.')
  if (o.decide) {
    const eu = [idDoAtor(o.ctx.ator), nomeDoAtor(o.ctx.ator)]
    if (mudou('decidido_por') && !eu.includes(linha.decidido_por as string)) recusa('decidido_por', 'A decisão é de quem está na sessão.')
    return
  }
  const outro = fechada ? ['argumentos', 'resumo_humano', 'expira_em', 'opcoes', 'pode_aprovar', 'extras', 'ordem', 'arquivado_em'].find(mudou) : undefined
  if (outro) recusa(outro, 'O cartão só muda pela decisão: use aprovacao.decidir.')
  if (guardaAcao && mudou('extras')) recusa('extras', 'A prévia do cartão que guarda uma ação não muda.')
  const decisao = DA_DECISAO.find(mudou)
  if (decisao) recusa(decisao, 'O cartão só muda de estado pela decisão: use aprovacao.decidir.')
  if (canonizar(objeto(antes.extras).decidido_por_nome ?? null) !== canonizar(objeto(linha.extras).decidido_por_nome ?? null)) recusa('extras.decidido_por_nome', 'Quem decidiu é o servidor que grava.')
}

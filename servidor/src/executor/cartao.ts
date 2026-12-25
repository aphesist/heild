import { canonizar, idDoAtor, motivoParaNaoDecidir, nomeDoAtor, type CartaoADecidir, type Contexto } from '@heild/dominio'
import { ErroApi } from './erro.ts'
import { portaFechada } from './porta-generica.ts'

/**
 * Uma regra só para todo cartão de aprovação (BE-SYNC), em qualquer porta (`/v1/operacoes`, `linhas` e
 * ferramenta tipada), na demonstração também:
 *  - quem pediu, a ferramenta, o hash, a execução e o tipo não mudam depois de criado;
 *  - o cartão que guarda uma ação não muda em nada do que a pessoa lê e aprova, e só o decide a
 *    ferramenta que confere o hash e executa (`daAcao`);
 *  - o estado só muda pela decisão, uma vez, num cartão pendente, por quem pode decidir e em nome dele;
 *  - o cartão que guarda uma ação só nasce pelo servidor (`interno`), e nenhum se apaga;
 *  - fora da demonstração, todo cartão nasce pelo servidor, sem decisão só o comentário muda, e vencido
 *    ninguém decide (na demonstração os prazos são os do cenário, de novembro).
 * O banco repete a parte dele em `cartao_so_pela_decisao` (migração 20261222090000).
 */
export { cancelarCartao, naDecisaoDoCartao } from '@heild/processos'

const NUNCA = ['ferramenta', 'argumentos_hash', 'pedido_por_tipo', 'pedido_por_id', 'usuario_dono_id', 'execucao_id', 'tipo', 'argumentos_editados', 'resposta']
const DA_ACAO = ['argumentos', 'resumo_humano', 'expira_em', 'opcoes', 'arquivado_em']
const DA_DECISAO = ['status', 'decidido_por', 'decidido_em']
const LOTE_DO_BPO = 'pagamento_lote.aprovar'
/** As operações que mudam o estado de um cartão. As do lote do BPO decidem, ou deixam vencer, o cartão dele. */
const DECIDEM = new Set(['cartoes.decidir', 'bpo.lotes.aprovar', 'bpo.lotes.recusar', 'bpo.lotes.expirar', 'arquivos.pagamentoLoteAprovar', 'arquivos.pagamentoLoteRecusar'])
export const decideCartao = (operacao: string) => DECIDEM.has(operacao)

type Linha = Record<string, unknown>
const objeto = (v: unknown) => (v ?? {}) as Linha

export interface PedidoDoCartao {
  ctx: Contexto
  /** A operação que decide, quando a escrita é de uma delas. */
  decide: string | null
  /** O cartão nasce ou muda por dentro do servidor (o executor pediu aprovação). */
  interno: boolean
  /** O cartão com ação que `aprovacao.decidir` está decidindo agora, com o hash já conferido. */
  daAcao: string | null
}

export function protegerCartao(antes: Linha | undefined, linha: Linha, o: PedidoDoCartao): void {
  if (o.interno) return
  const recusa = (campo: string, mensagem: string): never => {
    throw new ErroApi('IMUTAVEL', { campo: `cartao_aprovacao.${campo}`, mensagem })
  }
  const fechada = portaFechada()
  const eu = [idDoAtor(o.ctx.ator), nomeDoAtor(o.ctx.ator)]
  if (!antes) {
    if (fechada) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: 'cartao_aprovacao', mensagem: 'O cartão nasce no servidor, quando uma ferramenta pede aprovação: não se cria à mão.' })
    // `mcp_aberto` marca a proposta que veio de um assistente de fora: também é só do servidor.
    const c = ['argumentos_hash', 'execucao_id', 'argumentos_editados', 'resposta'].find((k) => linha[k] != null) ?? ((linha.tipo ?? 'aprovacao') !== 'aprovacao' ? 'tipo' : objeto(linha.extras).mcp_aberto ? 'extras.mcp_aberto' : null)
    if (c) recusa(c, 'O cartão que guarda uma ação só nasce pelo servidor.')
    if (!o.decide) {
      if (linha.status !== 'pendente') recusa('status', 'O cartão nasce pendente: quem o decide é uma pessoa.')
      const decidido = ['decidido_por', 'decidido_em'].find((k) => linha[k] != null)
      if (decidido) recusa(decidido, 'O cartão nasce sem decisão: quem o decide é uma pessoa.')
    } else if (!eu.includes(linha.decidido_por as string)) recusa('decidido_por', 'A decisão é de quem está na sessão.')
    return
  }
  const mudou = (k: string) => canonizar(antes[k] ?? null) !== canonizar(linha[k] ?? null)
  const extraMudou = (k: string) => canonizar(objeto(antes.extras)[k] ?? null) !== canonizar(objeto(linha.extras)[k] ?? null)
  const guardaAcao = !!(antes.argumentos_hash || antes.execucao_id || antes.tipo === 'memoria')
  const fixo = [...NUNCA, ...(guardaAcao ? DA_ACAO : [])].find(mudou)
  if (fixo) recusa(fixo, 'O que foi pedido no cartão não muda depois de criado.')
  if (extraMudou('mcp_aberto')) recusa('extras.mcp_aberto', 'A origem do cartão não muda depois de criado.')
  if (mudou('pode_aprovar')) conferirSubstituto(antes, linha, guardaAcao, o.ctx, recusa)
  if (o.decide) return conferirDecisao(antes, linha, { ...o, decide: o.decide }, { guardaAcao, fechada, eu, mudou, recusa })
  const outro = fechada ? ['argumentos', 'resumo_humano', 'expira_em', 'opcoes', 'pode_aprovar', 'extras', 'ordem', 'arquivado_em'].find(mudou) : undefined
  if (outro) recusa(outro, 'O cartão só muda pela decisão: use aprovacao.decidir.')
  if (guardaAcao && mudou('extras')) recusa('extras', 'A prévia do cartão que guarda uma ação não muda.')
  const decisao = DA_DECISAO.find(mudou)
  if (decisao) recusa(decisao, 'O cartão só muda de estado pela decisão: use aprovacao.decidir.')
  if (extraMudou('decidido_por_nome')) recusa('extras.decidido_por_nome', 'Quem decidiu é o servidor que grava.')
}

/**
 * A lista de quem decide só cresce no lote do BPO pendente, com o substituto do cliente (S08c), que aprova
 * no app dele. Quem acrescenta é a equipe do BPO, nunca o cliente nem um integrante.
 */
function conferirSubstituto(antes: Linha, linha: Linha, guardaAcao: boolean, ctx: Contexto, recusa: (campo: string, mensagem: string) => never) {
  const lista = (l: Linha) => (Array.isArray(l.pode_aprovar) ? (l.pode_aprovar as string[]) : [])
  const cresce = lista(antes).every((x) => lista(linha).includes(x))
  if (guardaAcao || antes.ferramenta !== LOTE_DO_BPO || antes.status !== 'pendente' || !cresce || ctx.ator.tipo !== 'pessoa') recusa('pode_aprovar', 'Quem decide o cartão não muda depois de criado.')
}

function conferirDecisao(
  antes: Linha,
  linha: Linha,
  o: PedidoDoCartao & { decide: string },
  x: { guardaAcao: boolean; fechada: boolean; eu: (string | null)[]; mudou: (k: string) => boolean; recusa: (campo: string, mensagem: string) => never },
) {
  if (![...DA_DECISAO, 'comentario', 'extras'].some(x.mudou)) return
  if (antes.status !== 'pendente') throw new ErroApi('JA_DECIDIDO', { campo: 'cartao_aprovacao.status', mensagem: `Este cartão já está ${String(antes.status).replaceAll('_', ' ')}.` })
  if (o.decide !== 'cartoes.decidir' && antes.ferramenta !== LOTE_DO_BPO) x.recusa('status', 'O lote de pagamento só decide o cartão dele.')
  if (x.guardaAcao && o.daAcao !== antes.id) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: 'cartao_aprovacao.status', mensagem: 'Este cartão guarda uma ação: decida por aprovacao.decidir.' })
  if (o.decide === 'bpo.lotes.expirar') {
    if (linha.status !== 'expirado' || x.mudou('decidido_por') || x.mudou('decidido_em')) x.recusa('status', 'O lote que vence só expira o cartão dele.')
    return
  }
  if (!x.eu.includes(linha.decidido_por as string)) x.recusa('decidido_por', 'A decisão é de quem está na sessão.')
  const motivo = motivoParaNaoDecidir(o.ctx, antes as CartaoADecidir)
  if (motivo) throw new ErroApi('NEGADO', { mensagem: motivo })
  if (x.fechada && antes.expira_em && Date.parse(String(antes.expira_em)) < Date.now()) throw new ErroApi('REGRA_DE_NEGOCIO', { campo: 'cartao_aprovacao.expira_em', mensagem: 'Este cartão venceu: é preciso pedir de novo.' })
}

import type { Cliente } from '@/dados/tipos'
import type { Cliente as ClienteDoBanco } from '@/nucleo/modelo/entidades'

/** O estado do ciclo de vida e a situação que as telas mostram; sem linha aqui, é ativo. */
export const SITUACAO_NA_TELA: Partial<Record<ClienteDoBanco['estado_ciclo'], Cliente['situacao']>> = {
  prospect: 'proposta',
  proposta: 'proposta',
  aceito: 'proposta',
  em_implantacao: 'implantacao',
  em_saida: 'saida',
  em_baixa: 'saida',
  inativo: 'encerrado',
  encerrado: 'encerrado',
  arquivado: 'encerrado',
  eliminado: 'encerrado',
}
type NoBanco = Pick<ClienteDoBanco, 'estado_ciclo' | 'arquivado_em'>

/** A rotina do mês já corre para este cliente? Não para quem encerrou, nem para quem ainda não começou (prospect, proposta e aceito). */
export const emAtendimento = (c: Pick<Cliente, 'situacao'>) => c.situacao !== 'encerrado' && c.situacao !== 'proposta'
/** Atendido e com o serviço contábil contratado (sem o campo, só o contábil). */
export const doContabil = (c: Pick<Cliente, 'situacao' | 'servicos'>) => emAtendimento(c) && (!c.servicos || c.servicos.includes('contabil'))
/**
 * O cliente como o banco o guarda. “Encerrou” e “ainda não começou” são coisas diferentes: lote e cobrança perguntam só se ele
 * continua no escritório, ao montar a lista e de novo ao aprovar o cartão. Quem acabou de entrar (“aceito”) aparece onde se
 * cuida da entrada dele, no contrato e nos acessos, e é faturado se tem contrato ativo.
 */
export const encerrou = (c: NoBanco) => !!c.arquivado_em || SITUACAO_NA_TELA[c.estado_ciclo] === 'encerrado'
export const continua = (c?: NoBanco | null) => !!c && !encerrou(c)
/** Já fechou com o escritório: de “aceito” em diante. */
export const jaECliente = (c?: NoBanco | null) => continua(c) && c!.estado_ciclo !== 'prospect' && c!.estado_ciclo !== 'proposta'

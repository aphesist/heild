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

/** O escritório atende este cliente hoje? Quem encerrou e quem ainda é proposta aparecem no cadastro, mas não recebem cobrança, lote nem campanha. */
export const emAtendimento = (c: Pick<Cliente, 'situacao'>) => c.situacao !== 'encerrado' && c.situacao !== 'proposta'
/** Atendido e com o serviço contábil contratado (sem o campo, só o contábil). */
export const doContabil = (c: Pick<Cliente, 'situacao' | 'servicos'>) => emAtendimento(c) && (!c.servicos || c.servicos.includes('contabil'))
/** As mesmas perguntas para o cliente como o banco o guarda. Todo lote pergunta ao montar a lista e de novo ao aprovar o cartão. */
export const encerrou = (c: NoBanco) => !!c.arquivado_em || SITUACAO_NA_TELA[c.estado_ciclo] === 'encerrado'
export const atendido = (c?: NoBanco | null) => !!c && !encerrou(c) && SITUACAO_NA_TELA[c.estado_ciclo] !== 'proposta'

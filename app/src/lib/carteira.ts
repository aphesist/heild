import type { Cliente } from '@/dados/tipos'

/** O escritório atende este cliente hoje? Quem encerrou e quem ainda é proposta aparecem no cadastro, mas não recebem cobrança, lote nem campanha. */
export const emAtendimento = (c: Pick<Cliente, 'situacao'>) => c.situacao !== 'encerrado' && c.situacao !== 'proposta'
/** Atendido e com o serviço contábil contratado (sem o campo, só o contábil). */
export const doContabil = (c: Pick<Cliente, 'situacao' | 'servicos'>) => emAtendimento(c) && (!c.servicos || c.servicos.includes('contabil'))

import { OBJETOS_DE_OPERACAO, recusaDaOperacao, REGRAS_DE_ESCRITA, Repositorio, type NomeTabela } from '@heild/dominio'
import { config } from '../config.ts'
import { ErroApi } from './erro.ts'
import { operacoes } from './operacoes.ts'

/**
 * A porta genérica (`POST /v1/operacoes`) fora da demonstração: padrão fechado (BE-SYNC). O que se aceita
 * de cada tabela está em `app/src/nucleo/permissoes/regras-escrita.ts`; o resto só por ferramenta tipada.
 */
export const portaFechada = () => !config.demonstracao || config.portaGenericaFechada

/** Recusa a tabela inteira (`campo` vazio) ou o campo que a declaração não aceita. */
export function recusar(onde: string, campo: string): never {
  const por = (REGRAS_DE_ESCRITA[onde as NomeTabela] ?? OBJETOS_DE_OPERACAO[onde])?.por
  throw new ErroApi('USE_FERRAMENTA_TIPADA', {
    campo: campo ? `${onde}.${campo}` : onde,
    mensagem: `${campo ? `${onde}.${campo}` : onde} não se grava pela porta genérica${por ? `: use ${por}` : ''}.`,
  })
}

/** Confere a operação de repositório antes de ela rodar. Operação que não existe segue: o executor responde. */
export function conferirOperacao(nome: string, argumentos: unknown[]): void {
  const op = operacoes.get(nome)
  if (!portaFechada() || !op) return
  const onde = op.repositorio instanceof Repositorio ? op.repositorio.tabela : nome.slice(0, nome.lastIndexOf('.'))
  const regra = op.repositorio instanceof Repositorio ? REGRAS_DE_ESCRITA[op.repositorio.tabela] : OBJETOS_DE_OPERACAO[onde]
  const recusa = recusaDaOperacao(regra, op.metodo, argumentos)
  if (recusa !== null) recusar(onde, recusa)
}

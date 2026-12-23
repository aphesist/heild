import type { Obter, Traducao } from '../traducao'
import { timesheet } from './timesheet'

/**
 * As telas dos módulos (Timesheet, Financeiro, CRM, Arquivos...) no tradutor: um arquivo por módulo
 * nesta pasta, uma linha na lista abaixo. Como fazer: "Como ligar a tela de um módulo", em
 * docs/backend/entregas/BE-SYNC.md. `servidor/test/traducao-modulos.test.ts` confere todos.
 */
export interface OperacaoDoModulo {
  /** Os argumentos que a tela passou viram a ferramenta e a entrada. `null`: segue como operação (só na demonstração). */
  traduzir: (argumentos: unknown[], obter?: Obter) => Traducao[] | null
  /** Quando a tradução pode sair vazia (`[]`), por que nada vai ao servidor. A tela não pode dizer que gravou. */
  semEnvio?: string
  /** Com a tradução vazia, o que a tela criou não vai existir no servidor: sai do cache na hora. */
  semLinha?: boolean
  /** As linhas que a tradução do exemplo lê do cache (`'tabela id'`). */
  cache?: Record<string, Record<string, unknown>>
  /** Uma chamada como a tela faz: o teste comum traduz e confere no esquema da ferramenta. */
  exemplo: unknown[]
}
/** `'sessoes.confirmar'` (o caminho em `repos` e o método) e como traduzir. */
export type TraducaoDoModulo = Record<string, OperacaoDoModulo>

export const MODULOS: TraducaoDoModulo[] = [timesheet]

export const operacaoDoModulo = (operacao: string): OperacaoDoModulo | undefined => MODULOS.find((m) => Object.hasOwn(m, operacao))?.[operacao]

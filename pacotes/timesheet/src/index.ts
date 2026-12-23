/**
 * @heild/timesheet: o Timesheet no servidor (subplano 05). Deriva as sessões dos eventos,
 * recebe a extensão, e põe no catálogo as ferramentas e os relatórios do módulo. O registro
 * acontece na carga deste módulo (mesma fonte dos contratos); o servidor só liga as pontas.
 */
import './ferramentas.ts'
import { operacoesDaCiencia, operacoesDaExtensao } from './extensao.ts'
import { operacoesTimesheet, type OperacaoTimesheet } from './operacoes.ts'

export * from './base.ts'
export * from './derivacao.ts'
export * from './derivar.ts'
export * from './diretas.ts'
export * from './extensao.ts'
export * from './ferramentas.ts'
export * from './operacoes.ts'
export * from './relatorios.ts'
export * from './tempo.ts'

/** Todas as operações `ts.*` que o executor precisa conhecer. */
export const operacoesDoTimesheet: OperacaoTimesheet[] = [...operacoesTimesheet, ...operacoesDaExtensao, ...operacoesDaCiencia]

/** As tabelas do módulo: a API genérica (`/v1/operacoes`) só escreve nelas com as travas do timesheet. */
export const TABELAS_DO_TIMESHEET = new Set(['sessao_trabalho', 'item_confirmacao', 'ausencia', 'custo_hora', 'fechamento_timesheet', 'vinculo_extensao', 'pulso_portal', 'portal_extensao', 'conector_core', 'equivalencia_core', 'duracao_padrao'])

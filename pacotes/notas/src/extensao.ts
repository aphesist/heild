import type { Conectores, DefinicaoConector } from '@heild/conectores'
import type { BaseExtensao, ExtensaoProcessos, Sql } from '@heild/processos'
import { conectorADN } from './conectores/adn.ts'
import { conectorCTe } from './conectores/cte.ts'
import { conectorNFe } from './conectores/nfe.ts'
import { conectorSerproCnpj } from './conectores/serpro.ts'
import { ferramentasDeNotas, type DependenciasNotas } from './ferramentas.ts'
import type { DepositarOriginal } from './gravar.ts'
import { metasNotas } from './metas.ts'

/** Os conectores da F4, para somar aos das outras frentes em `extensaoConectores({ conectores })`. */
export const conectoresDeNotas = (o: { depositar?: DepositarOriginal } = {}): DefinicaoConector[] => [conectorNFe(o), conectorCTe(o), conectorADN(o), conectorSerproCnpj]

/** As ferramentas de Notas. A captura em si é dos conectores: esta extensão não tem fila nem relógio. */
export function extensaoNotas(o: { conectores: () => Conectores; /** Como em `extensaoConectores`. */ sql?: Sql; fonte_aberta?: DependenciasNotas['fonte_aberta'] }): ExtensaoProcessos {
  return {
    nome: 'notas',
    metas: metasNotas,
    ferramentas: (b: BaseExtensao) => ferramentasDeNotas(() => ({ sql: o.sql ?? b.sql, eventos: b.eventos, conectores: o.conectores, fonte_aberta: o.fonte_aberta })),
  }
}

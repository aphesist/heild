import { extensaoConectores } from '@heild/conectores'
import { extensaoConectoresAbertos, portaCnpjAberto } from '@heild/conectores-abertos'
import { extensaoIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { conectoresDeNotas, extensaoNotas, procedimentosDeNotas } from '@heild/notas'
import type { Sql } from '@heild/processos'
import { extensaoCrm, gesEmailTriar, type AssinaturaDeCartao } from '../src/index.ts'

/**
 * O que se publica e o que o worker roda têm de ser a mesma lista, e a mesma da API (servidor/src/b2.ts):
 * o que faltar aqui some do trabalho em segundo plano sem erro nenhum.
 */
export function composicao(o: { assinatura: AssinaturaDeCartao; sql?: Sql; registrar?: (d: Record<string, unknown>) => void }) {
  const crm = extensaoCrm({ assinatura: o.assinatura })
  const conectores = extensaoConectores({ conectores: conectoresDeNotas(), registrar: o.registrar })
  const notas = extensaoNotas({ conectores: () => conectores.conectores, ...(o.sql ? { fonte_aberta: portaCnpjAberto({ sql: o.sql }).fonteAberta } : {}) })
  return {
    crm,
    procedimentos: [...procedimentosDosIntegrantes, ...procedimentosDeNotas, gesEmailTriar],
    extensoes: [extensaoIntegrantes(), crm, extensaoConectoresAbertos(), conectores, notas],
    conectores: conectores.paraOMotor,
  }
}

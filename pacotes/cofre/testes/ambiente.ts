import { conectar, PortaEventos, type ContextoExec, type Sql } from '@heild/processos'
import { pessoa, semear, type Semente } from '../../processos/testes/ambiente.ts'
import { Cofre, Credenciais, GuardaMemoria, KmsLocal, type OpcoesCofre } from '../src/index.ts'
import { AC_TESTE_PEM } from './a1.ts'

export const URL_COFRE = process.env.DATABASE_URL!

export function montarCofre(sql: Sql, o: Partial<OpcoesCofre> = {}) {
  // Sem fila neste pacote: os eventos do cofre que acordam alguém são conferidos na estrutura de conectores.
  const boss = { send: () => Promise.resolve('job') } as never
  const eventos = new PortaEventos(boss)
  const guarda = o.guarda ?? new GuardaMemoria()
  const politicas = o.politicas ?? new Map([
    ['dfe', { hosts: ['www1.nfe.fazenda.gov.br'], tipos: ['a1_cliente' as const, 'ecnpj_escritorio' as const] }],
    ['asaas', { hosts: ['api.asaas.com', 'auth.asaas.com'], tipos: ['token_api' as const, 'oauth' as const] }],
  ])
  const cofre = new Cofre({ sql, eventos, kms: new KmsLocal(), guarda, politicas, ...o, rede: { ca: [AC_TESTE_PEM], ...o.rede } })
  return { cofre, credenciais: new Credenciais({ sql, eventos, agora: o.agora }), guarda: guarda as GuardaMemoria }
}

export const conectarTeste = () => conectar(URL_COFRE, 6)
export { pessoa, semear, type Semente }
export const doCliente = (s: Semente, cliente_id = s.cliente): ContextoExec => ({ escritorio_id: s.esc, origem: 'tela', ator: { tipo: 'pessoa_cliente', cliente_id, nome: 'Dona da Padaria' } })

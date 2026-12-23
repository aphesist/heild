import { conectar, hashDe, PortaEventos, type ContextoExec, type Sql } from '@heild/processos'
import { pessoa, semear, type Semente } from '../../processos/testes/ambiente.ts'
import { Cofre, Credenciais, GuardaMemoria, KmsLocal, type Autenticacao, type OpcoesCofre, type PoliticaCapacidade, type PoliticaConector, type TipoCredencial } from '../src/index.ts'
import { AC_TESTE_PEM } from './a1.ts'

export const URL_COFRE = process.env.DATABASE_URL!

const certificado: TipoCredencial[] = ['a1_cliente', 'ecnpj_escritorio']
const token: TipoCredencial[] = ['token_api', 'oauth']
const asaas = (autenticacao: Autenticacao[], metodo: 'GET' | 'POST' = 'POST'): PoliticaCapacidade => ({ servico: 'cobranca', tipos: token, pedidos: ['eco', 'longe', 'lento', 'grande', 'recusa'].map((c) => ({ metodo, url: `https://api.asaas.com/${c}`, autenticacao })) })
const naSefaz = [{ metodo: 'GET' as const, url: 'https://www1.nfe.fazenda.gov.br/ws', autenticacao: [{ forma: 'mtls' as const }] }]

/** Dois conectores de mentira: um de certificado, outro de chave, com uma capacidade para cada forma de autenticar. */
export const POLITICAS = new Map<string, PoliticaConector>([
  ['dfe', {
    hosts: ['www1.nfe.fazenda.gov.br'],
    capacidades: {
      'nfe.distribuir': { servico: 'captura', tipos: certificado, pedidos: naSefaz },
      'nfe.emitir': { servico: 'emissao', tipos: certificado, pedidos: naSefaz },
      'nfe.item': { servico: 'captura', tipos: certificado, pedidos: [{ metodo: 'GET', url: 'https://www1.nfe.fazenda.gov.br/item/{n}/xml', consulta: ['lote'], autenticacao: [{ forma: 'mtls' }] }] },
      'nfe.ciencia': { servico: 'manifestacao_ciencia', tipos: certificado, pedidos: naSefaz, assina: { evento_nfe: ['ciencia'] } },
      'nfe.manifestar': { servico: 'manifestacao_conclusiva', tipos: certificado, pedidos: naSefaz, assina: { evento_nfe: ['confirmada', 'desconhecida', 'nao_realizada'] }, cartao: { ferramenta: 'notas.manifestar' } },
    },
  }],
  ['asaas', {
    hosts: ['api.asaas.com', 'auth.asaas.com'],
    capacidades: {
      bearer: asaas([{ forma: 'bearer' }]),
      cabecalho: asaas([{ forma: 'cabecalho', nome: 'X-Api-Key' }]),
      query: asaas([{ forma: 'parametro', onde: 'query', nome: 'k' }]),
      formulario: asaas([{ forma: 'parametro', onde: 'formulario', nome: 'k' }]),
      dois: asaas([{ forma: 'bearer' }, { forma: 'parametro', onde: 'query', nome: 'k' }], 'GET'),
      renovacao: asaas([{ forma: 'oauth2_renovacao', url_token: 'https://auth.asaas.com/token' }]),
      renovacao_recusada: asaas([{ forma: 'oauth2_renovacao', url_token: 'https://auth.asaas.com/token-recusado' }]),
      webhook: { servico: 'cobranca', tipos: token, pedidos: [], hmac: { algoritmo: 'sha256', codificacao: 'hex', campo: 'segredo' } },
    },
  }],
  ['outro', { hosts: ['api.asaas.com'], capacidades: { bearer: asaas([{ forma: 'bearer' }]) } }],
])

/** Um cartão como o motor deixa: com o hash dos argumentos e quem decidiu. */
export async function cartao(sql: Sql, esc: string, o: { ferramenta: string; argumentos: Record<string, unknown>; status?: string; decidido_por?: string | null; hash?: string }): Promise<string> {
  const status = o.status ?? 'aprovado'
  const decidido = status === 'pendente' ? null : o.decidido_por === undefined ? 'u-admin' : o.decidido_por
  const [c] = await sql`
    insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, decidido_por, decidido_em)
    values (${esc}, ${o.ferramenta}, ${sql.json(o.argumentos as never)}, ${o.hash ?? hashDe(o.argumentos)}, 'x', 'integrante', 'i-contabil', '{}', ${status}, ${decidido}, ${status === 'pendente' ? null : new Date()}) returning id`
  return c!.id as string
}

export function montarCofre(sql: Sql, o: Partial<OpcoesCofre> = {}) {
  // Sem fila neste pacote: os eventos do cofre que acordam alguém são conferidos na estrutura de conectores.
  const boss = { send: () => Promise.resolve('job') } as never
  const eventos = new PortaEventos(boss)
  const guarda = o.guarda ?? new GuardaMemoria()
  const politicas = o.politicas ?? POLITICAS
  const cofre = new Cofre({ sql, eventos, kms: new KmsLocal(), guarda, politicas, autoridades: [AC_TESTE_PEM], ...o, rede: { ca: [AC_TESTE_PEM], ...o.rede } })
  return { cofre, credenciais: new Credenciais({ sql, eventos, agora: o.agora }), guarda: guarda as GuardaMemoria }
}

export const conectarTeste = () => conectar(URL_COFRE, 6)
export { pessoa, semear, type Semente }
export const doCliente = (s: Semente, cliente_id = s.cliente): ContextoExec => ({ escritorio_id: s.esc, origem: 'tela', ator: { tipo: 'pessoa_cliente', cliente_id, nome: 'Dona da Padaria' } })

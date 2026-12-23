import { comPapel, conectar, hashDe, PAPEL_ESCRITA, PAPEL_WORKER, PortaEventos, type ContextoExec, type Sql } from '@heild/processos'
import { pessoa, semear as semearEscritorio, type Semente } from '../../processos/testes/ambiente.ts'
import { CHAMADORES, Cofre, Credenciais, GuardaMemoria, KmsLocal, type Autenticacao, type OpcoesCofre, type PoliticaCapacidade, type PedidoUso, type PoliticaConector, type TipoCredencial, type UsoCofre } from '../src/index.ts'
import { AC_TESTE_PEM } from './a1.ts'

export const URL_COFRE = process.env.DATABASE_URL!

const certificado: TipoCredencial[] = ['a1_cliente', 'ecnpj_escritorio']
const token: TipoCredencial[] = ['token_api', 'oauth']
const asaas = (autenticacao: Autenticacao[], metodo: 'GET' | 'POST' = 'POST'): PoliticaCapacidade => ({ servico: 'cobranca', tipos: token, pedidos: ['eco', 'longe', 'lento', 'grande', 'recusa'].map((c) => ({ metodo, url: `https://api.asaas.com/${c}`, autenticacao })) })
const naSefaz = [{ metodo: 'GET' as const, url: 'https://www1.nfe.fazenda.gov.br/ws', autenticacao: [{ forma: 'mtls' as const }] }]

/** Dois conectores de mentira: um de certificado, outro de chave, com uma capacidade para cada forma de autenticar. */
export const POLITICAS = new Map<string, PoliticaConector>([
  ['dfe', {
    hosts: ['www1.nfe.fazenda.gov.br'], hosts_teste: ['hom1.nfe.fazenda.gov.br'],
    capacidades: {
      'nfe.de_teste': { servico: 'captura', tipos: certificado, pedidos: [...naSefaz, { metodo: 'GET', url: 'https://hom1.nfe.fazenda.gov.br/ws', autenticacao: [{ forma: 'mtls' }] }] },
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
  ['sem_ensaio', { hosts: ['www1.nfe.fazenda.gov.br'], a_confirmar: true, capacidades: { 'nfe.distribuir': { servico: 'captura', tipos: certificado, pedidos: naSefaz } } }],
])

/** O escritório da semente com uma conexão de cada conector: `cx-<conector>`. */
export async function semear(sql: Sql, o: Parameters<typeof semearEscritorio>[1] = {}): Promise<Semente> {
  const s = await semearEscritorio(sql, o)
  for (const id of POLITICAS.keys()) {
    await sql`insert into conector (id, nome, familia, perfil, setor, versao_adaptador, versao_api_externa, risco_mudanca, modo_teste, credenciais_aceitas, capacidades) values (${id}, ${id}, 'mercado', 'nacional', 'fiscal', '1', '1', 'baixo', 'nenhum', '{}', '{}') on conflict do nothing`
    await sql`insert into conexao (escritorio_id, id, conector_id, situacao) values (${s.esc}, ${`cx-${id}`}, ${id}, 'ativa')`
  }
  return s
}

/** Um cartão como o motor deixa: de uma execução, com o hash dos argumentos, quem podia decidir e quem decidiu. */
export async function cartao(sql: Sql, esc: string, o: { ferramenta: string; argumentos: Record<string, unknown>; status?: string; decidido_por?: string | null; hash?: string; pode_aprovar?: string[]; expira_em?: Date; tipo?: string; execucao?: string | null }): Promise<string> {
  const status = o.status ?? 'aprovado'
  const decidido = status === 'pendente' ? null : o.decidido_por === undefined ? 'u-admin' : o.decidido_por
  const [ex] = o.execucao === null ? [] : await sql`
    insert into execucao (escritorio_id, procedimento_id, versao, setor, entrada, hash_entrada, estado, ator_tipo, origem, prioridade, pagador_tipo, orcamento_centavos, orcamento_tokens, chave_idempotencia)
    values (${esc}, 'teste', 1, 'fiscal', '{}', 'x', ${o.execucao ?? 'aguardando_externo'}, 'pessoa', 'tela', 1, 'bolsa_setor', 0, 0, gen_random_uuid()::text) returning id`
  const [c] = await sql`
    insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, decidido_por, decidido_em, expira_em, execucao_id, tipo)
    values (${esc}, ${o.ferramenta}, ${sql.json(o.argumentos as never)}, ${o.hash ?? hashDe(o.argumentos)}, 'x', 'integrante', 'i-contabil', ${o.pode_aprovar ?? ['u-admin', 'u-gestora']}, ${status}, ${decidido}, ${status === 'pendente' ? null : new Date()}, ${o.expira_em ?? new Date(Date.now() + 48 * 3_600_000)}, ${ex?.id ?? null}, ${o.tipo ?? 'aprovacao'}) returning id`
  return c!.id as string
}

export function montarCofre(sql: Sql, o: Partial<OpcoesCofre> = {}) {
  // Sem fila neste pacote: os eventos do cofre que acordam alguém são conferidos na estrutura de conectores.
  const boss = { send: () => Promise.resolve('job') } as never
  const eventos = new PortaEventos(boss)
  const guarda = o.guarda ?? new GuardaMemoria()
  const politicas = o.politicas ?? POLITICAS
  const cofre = new Cofre({ sql, eventos, kms: new KmsLocal(), guarda, politicas, autoridades: [AC_TESTE_PEM], ...o, rede: { ca: [AC_TESTE_PEM], ...o.rede } })
  /** Como o worker pede. */
  const usar = <U extends UsoCofre>(p: PedidoUso<U>) => cofre.usar(p, CHAMADORES.worker)
  // A equipe e o cliente passam pela API; a ronda diária é do worker, com o papel dele.
  const [credenciais, rotina] = [PAPEL_ESCRITA, PAPEL_WORKER].map((papel) => new Credenciais({ sql: comPapel(sql, papel), eventos, agora: o.agora })) as [Credenciais, Credenciais]
  return { cofre, usar, credenciais, rotina, guarda: guarda as GuardaMemoria }
}

export const conectarTeste = () => conectar(URL_COFRE, 6)
export { pessoa, type Semente }
export const doCliente = (s: Semente, cliente_id = s.cliente): ContextoExec => ({ escritorio_id: s.esc, origem: 'tela', ator: { tipo: 'pessoa_cliente', cliente_id, nome: 'Dona da Padaria' } })

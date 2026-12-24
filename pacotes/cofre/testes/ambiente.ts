import type { KeyObject } from 'node:crypto'
import { comPapel, conectar, hashDe, naDecisaoDoCartao, PAPEL_ESCRITA, PAPEL_WORKER, PortaEventos, selarCartao, type ContextoExec, type Motor, type Sql, type Tx } from '@heild/processos'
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
      'nfe.manifestar': { servico: 'manifestacao_conclusiva', tipos: certificado, pedidos: [...naSefaz, { metodo: 'POST', url: 'https://www1.nfe.fazenda.gov.br/consulta', autenticacao: [{ forma: 'mtls' }], so_pergunta: { elemento: 'chNFe', campo: 'chave' } }], assina: { evento_nfe: ['confirmada', 'desconhecida', 'nao_realizada'] }, cartao: { ferramenta: 'notas.manifestar' } },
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
  // Um banco como a Efí: o certificado que ele emite só vale numa das APIs, e o token se pede em JSON.
  ['banco_a', {
    hosts: ['pix.banco-a.com.br', 'boleto.banco-a.com.br'],
    capacidades: {
      pix: { servico: 'cobranca', tipos: ['oauth'], pedidos: [{ metodo: 'POST', url: 'https://pix.banco-a.com.br/cob', autenticacao: [{ forma: 'mtls', emissor: 'fornecedor' }, { forma: 'oauth2_cliente', url_token: 'https://pix.banco-a.com.br/oauth/token', pedido_do_token: 'basic_json' }] }] },
      // O mesmo pedido num ato que só sai com cartão.
      pix_com_cartao: { servico: 'cobranca', tipos: ['oauth'], cartao: { ferramenta: 'cobranca.criar' }, pedidos: [{ metodo: 'POST', url: 'https://pix.banco-a.com.br/cob', autenticacao: [{ forma: 'mtls', emissor: 'fornecedor' }, { forma: 'oauth2_cliente', url_token: 'https://pix.banco-a.com.br/oauth/token', pedido_do_token: 'basic_json' }] }] },
      boleto: { servico: 'cobranca', tipos: ['oauth'], pedidos: [{ metodo: 'POST', url: 'https://boleto.banco-a.com.br/cob', autenticacao: [{ forma: 'oauth2_cliente', url_token: 'https://boleto.banco-a.com.br/token', pedido_do_token: 'basic_json' }] }] },
    },
  }],
  // Com ambiente de teste, e a chave num cabeçalho com `_`, como o Asaas.
  ['com_teste', { hosts: ['api.cobra.com.br'], hosts_teste: ['teste.cobra.com.br'], capacidades: { cobrar: { servico: 'cobranca', tipos: ['token_api'], pedidos: ['api', 'teste'].map((h) => ({ metodo: 'POST' as const, url: `https://${h}.cobra.com.br/cob`, autenticacao: [{ forma: 'cabecalho' as const, nome: 'access_token', campo: 'token' }] })) } } }],
  // Um banco como o Inter: nada anda sem o certificado, e o id e o segredo vão no formulário.
  ['banco_b', {
    hosts: ['api.banco-b.com.br'],
    capacidades: { cobrar: { servico: 'cobranca', tipos: ['oauth'], pedidos: [{ metodo: 'POST', url: 'https://api.banco-b.com.br/cob', autenticacao: [{ forma: 'mtls', emissor: 'fornecedor' }, { forma: 'oauth2_cliente', url_token: 'https://api.banco-b.com.br/token', escopo: 'cobranca.ler cobranca.criar', pedido_do_token: 'formulario' }] }] } },
  }],
  ['sem_ensaio', { hosts: ['www1.nfe.fazenda.gov.br'], a_confirmar: true, capacidades: { 'nfe.distribuir': { servico: 'captura', tipos: certificado, pedidos: naSefaz } } }],
])

/** O escritório da semente com uma conexão de cada conector: `cx-<conector>`. */
export async function semear(sql: Sql, o: Parameters<typeof semearEscritorio>[1] = {}): Promise<Semente> {
  const s = await semearEscritorio(sql, o)
  for (const id of POLITICAS.keys()) {
    await sql`insert into conector (id, nome, familia, perfil, setor, versao_adaptador, versao_api_externa, risco_mudanca, modo_teste, credenciais_aceitas, capacidades) values (${id}, ${`Fornecedor ${id}`}, 'mercado', 'nacional', 'fiscal', '1', '1', 'baixo', 'nenhum', '{}', '{}') on conflict do nothing`
    await sql`insert into conexao (escritorio_id, id, conector_id, situacao) values (${s.esc}, ${`cx-${id}`}, ${id}, 'ativa')`
  }
  return s
}

/** Um cartão como o motor deixa: de uma execução, com o hash dos argumentos, quem podia decidir e quem decidiu. */
export async function cartao(sql: Sql, esc: string, o: { ferramenta: string; argumentos: Record<string, unknown>; status?: string; decidido_por?: string | null; hash?: string; pode_aprovar?: string[]; expira_em?: Date; tipo?: string; execucao?: string | null; editados?: Record<string, unknown>; selar?: KeyObject; vale_ate?: Date }): Promise<string> {
  const status = o.status ?? (o.editados ? 'editado_e_aprovado' : 'aprovado')
  const [ex] = o.execucao === null ? [] : await sql`
    insert into execucao (escritorio_id, procedimento_id, versao, setor, entrada, hash_entrada, estado, ator_tipo, origem, prioridade, pagador_tipo, orcamento_centavos, orcamento_tokens, chave_idempotencia)
    values (${esc}, 'teste', 1, 'fiscal', '{}', 'x', ${o.execucao ?? 'aguardando_externo'}, 'pessoa', 'tela', 1, 'bolsa_setor', 0, 0, gen_random_uuid()::text) returning id`
  return sql.begin(async (tx) => {
    const [c] = await tx`
      insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, expira_em, execucao_id, tipo)
      values (${esc}, ${o.ferramenta}, ${tx.json(o.argumentos as never)}, ${o.hash ?? hashDe(o.argumentos)}, 'x', 'integrante', 'i-contabil', ${o.pode_aprovar ?? ['u-admin', 'u-gestora']}, 'pendente', ${o.expira_em ?? new Date(Date.now() + 48 * 3_600_000)}, ${ex?.id ?? null}, ${o.tipo ?? 'aprovacao'}) returning id`
    const id = c!.id as string
    // Nasce pendente e só muda pela decisão, como o banco exige de qualquer um.
    if (status !== 'pendente') {
      await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = ${status}, decidido_por = ${o.decidido_por === undefined ? 'u-admin' : o.decidido_por}, decidido_em = ${new Date()}, argumentos_editados = ${o.editados ? tx.json(o.editados as never) : null} where escritorio_id = ${esc} and id = ${id}`)
      await selarCartao(tx, id, o.selar, o.vale_ate)
    }
    return id
  }) as Promise<string>
}

/** O cartão dos testes é de uma execução de mentira (`teste`), que o motor não conhece; os de verdade, ele confere. */
export const conferirAtoDosTestes = (motor: () => Motor) => async (tx: Tx, c: { cartao_id: string; revalidar: boolean }) => {
  const [e] = await tx`select e.procedimento_id from cartao_aprovacao c join execucao e on e.escritorio_id = c.escritorio_id and e.id = c.execucao_id where c.id = ${c.cartao_id}`
  if (e?.procedimento_id !== 'teste') await motor().conferirAto(tx, c)
}

/** Quem tomou o banco como dono e desligou os gatilhos: escreve no cartão o que quiser. */
export const adulterarCartao = (sql: Sql, esc: string, id: string, campos: Record<string, unknown>) =>
  sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    await tx`update cartao_aprovacao set ${tx(campos as never)} where escritorio_id = ${esc} and id = ${id}`
  })

export function montarCofre(sql: Sql, o: Partial<OpcoesCofre> = {}) {
  // Sem fila neste pacote: os eventos do cofre que acordam alguém são conferidos na estrutura de conectores.
  const boss = { send: () => Promise.resolve('job') } as never
  const eventos = new PortaEventos(boss)
  const guarda = o.guarda ?? new GuardaMemoria()
  const politicas = o.politicas ?? POLITICAS
  const cofre = new Cofre({ sql, eventos, kms: new KmsLocal(), guarda, politicas, autoridades: [AC_TESTE_PEM], chaves_do_selo: 'dispensado', ...o, rede: { ca: [AC_TESTE_PEM], ...o.rede } })
  /** Como o worker pede. */
  const usar = <U extends UsoCofre>(p: PedidoUso<U>) => cofre.usar(p, CHAMADORES.worker)
  // A equipe e o cliente passam pela API; a ronda diária é do worker, com o papel dele.
  const [credenciais, rotina] = [PAPEL_ESCRITA, PAPEL_WORKER].map((papel) => new Credenciais({ sql: comPapel(sql, papel), eventos, agora: o.agora })) as [Credenciais, Credenciais]
  return { cofre, usar, credenciais, rotina, guarda: guarda as GuardaMemoria }
}

export const conectarTeste = () => conectar(URL_COFRE, 6)
export { pessoa, type Semente }
export const doCliente = (s: Semente, cliente_id = s.cliente): ContextoExec => ({ escritorio_id: s.esc, origem: 'tela', ator: { tipo: 'pessoa_cliente', cliente_id, nome: 'Dona da Padaria' } })

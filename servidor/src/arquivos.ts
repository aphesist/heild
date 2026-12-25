import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Contexto, NomeTabela, Repositorio } from '@heild/dominio'
import { comEscritorio, passouDoTeto, type BaseExtensao, type Processos } from '@heild/processos'
import { abrirLink, extensaoArquivos, hashDoToken, recursosSeConfigurados, registrarFerramentasDeArquivos, tokenDe, urlDoApp, type Base, type Recursos } from '@heild/arquivos'
import { authAdmin, EntradaPrimeiroAcesso, evento, idDoLogin } from './auth/contas.ts'
import { emitirToken, type Sessao } from './auth/sessao.ts'
import { noEscritorio, type Sql, type Tx } from './banco/pg.ts'
import { config } from './config.ts'
import { erroDeEntrada, ErroApi } from './executor/erro.ts'
import { operacoes } from './executor/operacoes.ts'

/**
 * A E2 dentro da API (docs/backend/entregas/BE-E2.md): as escritas entram no catálogo tipado e rodam
 * no executor; as leituras e o que devolve URL são a extensão do registro da B2; e aqui ficam as
 * três rotas sem sessão (convite e link compartilhado), com limite por endereço.
 */
registrarFerramentasDeArquivos((o) => {
  if (!operacoes.has(o.nome)) operacoes.set(o.nome, { nome: o.nome, metodo: o.metodo, repositorio: o.repositorio as unknown as Repositorio<NomeTabela> })
})

export interface OpcoesArquivos {
  recursos?: Recursos
  /** Quanto a API espera o original chegar antes de responder 202. */
  espera_ms?: number
}
// Com o prazo do pedido em 9 s (`prazo.ts`), sobra tempo para as leituras de antes e de depois da espera.
const ESPERA_MS = 6_000
const bases = new WeakMap<Processos, { base: Base; espera_ms: number }>()

export function ligarArquivos(o: OpcoesArquivos = {}) {
  const recursos = o.recursos ?? recursosSeConfigurados()
  if (!recursos) return null
  const espera_ms = o.espera_ms ?? ESPERA_MS
  return {
    extensao: extensaoArquivos(recursos, { espera_ms }),
    lembrar: (p: Processos) => void bases.set(p, { base: { ...recursos, sql: p.sql, boss: p.boss, eventos: p.eventos } as Base, espera_ms }),
  }
}

/** Só as definições (contratos e OpenAPI): nada executa. */
export const definicoesDeArquivos = (base: BaseExtensao) => extensaoArquivos({} as Recursos).ferramentas!(base)

/**
 * O que a resposta tem e a idempotência não guarda: o endereço do link compartilhado e o token da
 * empresa nova. Os dois são montados de novo a cada resposta, inclusive na repetida.
 */
export async function completarResposta<T extends { status: number; corpo: unknown }>(nome: string, s: Sessao, r: T): Promise<T> {
  const corpo = r.corpo as { resultado?: string; dados?: Record<string, unknown> }
  if (r.status !== 200 || corpo.resultado !== 'ok' || !corpo.dados) return r
  const com = (mais: Record<string, unknown>) => ({ ...r, corpo: { ...corpo, dados: { ...corpo.dados, ...mais } } })
  if (nome === 'documento.compartilhar') return com({ url: `${urlDoApp()}/compartilhado#${tokenDe('link', s.claims.escritorio_id, String(corpo.dados.link_id))}` })
  if (nome === 'sessao.trocar_empresa') {
    // Na produção, o token novo vem da renovação do login no Supabase (o gancho lê a empresa ativa).
    if (!config.demonstracao || s.claims.auth_sub) return com({ renovar_sessao: true })
    const cliente_id = String(corpo.dados.cliente_id)
    return com({ renovar_sessao: false, ...(await emitirToken({ sub: `cliente:${cliente_id}`, escritorio_id: s.claims.escritorio_id, tipo: 'cliente', cliente_id, login_id: s.claims.login_id, nome: s.claims.nome })) })
  }
  return r
}

/* ---------- Convite do app ---------- */

const Token = z.string().min(20).max(100)
const EntradaAceite = z.object({ token: Token, senha: EntradaPrimeiroAcesso.shape.senha }).strict()
const conviteInvalido = () => new ErroApi('CODIGO_INVALIDO', { mensagem: 'Esse convite não existe, venceu ou já foi usado. Peça outro ao escritório.' })
const claimsDoConvite = (escritorio_id: string) => ({ sub: 'convite', escritorio_id })

/** O convite se ainda vale: aberto, no prazo, o mais recente do login e com alguma empresa esperando. */
async function lerConvite(tx: Tx, id: string) {
  const [c] = await tx`select v.id, v.convite_id, v.login_id, v.cliente_id, v.expira_em, l.nome, l.email, k.nome as empresa, (select coalesce(nullif(e.nome_fantasia, ''), e.razao_social) from escritorio e where e.id = v.escritorio_id) as escritorio
    from convite_cliente v join login_cliente l on l.escritorio_id = v.escritorio_id and l.id = v.login_id join cliente k on k.escritorio_id = v.escritorio_id and k.id = v.cliente_id
    where v.id = ${id} and v.usado_em is null and v.revogado_em is null and v.expira_em > now() and l.situacao = 'convidado'
      and not exists (select 1 from convite_cliente n where n.escritorio_id = v.escritorio_id and n.login_id = v.login_id and (n.criado_em, n.id) > (v.criado_em, v.id))
      and exists (select 1 from conta_cliente x where x.escritorio_id = v.escritorio_id and x.login_id = v.login_id and x.situacao = 'convidada')`
  if (!c) throw conviteInvalido()
  return c
}
async function acharConvite(sql: Sql, token: string) {
  const [r] = await sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return tx`select * from heild_interno.convite_cliente_por_hash(${hashDoToken(token)})`
  })
  if (!r) throw conviteInvalido()
  return { escritorio_id: String(r.escritorio_id), id: String(r.id) }
}

/**
 * Aceitar é uma vez só, e quem gasta o convite é quem define a senha: o token sai de circulação antes
 * de o login ser tocado, então o segundo pedido simultâneo para na porta e não troca a senha do
 * primeiro. Se o Supabase falhar depois disso, o convite volta a valer.
 */
async function aceitarConvite(sql: Sql, e: z.output<typeof EntradaAceite>) {
  const { escritorio_id, id } = await acharConvite(sql, e.token)
  const claims = claimsDoConvite(escritorio_id)
  const { c, auth, usado_em } = await noEscritorio(sql, claims, async (tx) => {
    const c = await lerConvite(tx, id)
    const [usado] = await tx`update convite_cliente set usado_em = now() where id = ${id} and usado_em is null and revogado_em is null returning usado_em::text as em`
    if (!usado) throw conviteInvalido()
    const [auth] = await tx`select auth_id from conta_auth where login_id = ${c.login_id}`
    return { c, auth, usado_em: String(usado.em) }
  })
  try {
    // O login nasce aqui, com o e-mail do convite: quem tem o link provou que recebe esse e-mail.
    const authId = auth ? String(auth.auth_id) : await loginDoConvite(sql, claims, c)
    await authAdmin().definirSenha(authId, e.senha)
    return await ativarPeloConvite(sql, claims, c)
  } catch (x) {
    // Fora do prazo do pedido: se o tempo acabou, é justamente aqui que o convite não pode ficar gasto.
    await comEscritorio(sql as never, escritorio_id, (tx) => tx`update convite_cliente set usado_em = null where id = ${id} and usado_em = ${usado_em}::timestamptz and revogado_em is null`)
    if (passouDoTeto(x)) throw new ErroApi('SERVICO_INDISPONIVEL', { mensagem: 'O acesso não terminou de ser criado: tente de novo com o mesmo link.' })
    throw x
  }
}

/** Cria o login no Supabase e o liga à conta. Retoma o que ficou pela metade; o de outra conta, nunca. */
async function loginDoConvite(sql: Sql, claims: { sub: string; escritorio_id: string }, c: Record<string, unknown>): Promise<string> {
  const email = String(c.email)
  // O id é sempre o mesmo para a mesma conta: a tentativa que parou no meio acha o login que ela criou.
  const authId = await authAdmin().criar(email, idDoLogin(claims.escritorio_id, `cliente:${String(c.login_id)}`)).catch((x: unknown) => {
    // Não diz que o e-mail já tem login: seria contar que a pessoa é cliente de outro escritório.
    if (x instanceof ErroApi && x.codigo === 'ID_EM_USO') throw new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'Não foi possível criar o acesso com este e-mail. Fale com o escritório.' })
    throw x
  })
  await noEscritorio(sql, claims, (tx) => tx`insert into conta_auth (auth_id, escritorio_id, tipo, cliente_id, login_id) values (${authId}, ${claims.escritorio_id}, 'cliente', ${String(c.cliente_id)}, ${String(c.login_id)})`)
  return authId
}

function ativarPeloConvite(sql: Sql, claims: { sub: string; escritorio_id: string }, c: Record<string, unknown>) {
  const { escritorio_id } = claims
  const login_id = String(c.login_id)
  return noEscritorio(sql, claims, async (tx) => {
    const ativas = await tx`update conta_cliente set situacao = 'ativa' where login_id = ${login_id} and situacao = 'convidada' returning cliente_id`
    const empresas = [...new Set(ativas.map((a) => String(a.cliente_id)))]
    const cliente_id = empresas.includes(String(c.cliente_id)) ? String(c.cliente_id) : empresas[0]
    if (!cliente_id) throw conviteInvalido()
    await tx`update login_cliente set situacao = 'ativo', cliente_ativo_id = ${cliente_id} where id = ${login_id}`
    await tx`update convite set aceito_em = now() where id in (select convite_id from convite_cliente where login_id = ${login_id}) and aceito_em is null and recusado_em is null`
    await tx`update convite_cliente set revogado_em = now() where login_id = ${login_id} and usado_em is null and revogado_em is null`
    await evento(tx, { sub: 'convite', escritorio_id, sid: null }, { ator: { tipo: 'pessoa_cliente', nome: String(c.nome), cliente_id }, origem: 'tela' } as Contexto, { nome: 'conta_cliente.aceitar_convite', texto: `${c.nome} aceitou o convite e entrou no app do cliente`, ref: String(c.login_id) })
    // Na demonstração não há Supabase para entrar: o token sai daqui.
    const sessao = config.demonstracao ? await emitirToken({ sub: `cliente:${cliente_id}`, escritorio_id, tipo: 'cliente', cliente_id, login_id: String(c.login_id), nome: String(c.nome) }) : {}
    return { email: String(c.email), cliente_id, empresas: empresas.length, ...sessao }
  })
}

/* ---------- Rotas sem sessão ---------- */

export const EntradasSemSessao = {
  '/v1/app-cliente/convite/ver': { operacao: 'app_cliente_convite_ver', resumo: 'O convite do app do cliente (sem sessão): escritório, empresa e nome, se o link ainda vale.', entrada: z.object({ token: Token }).strict() },
  '/v1/app-cliente/convite/aceitar': { operacao: 'app_cliente_convite_aceitar', resumo: 'Aceita o convite (sem sessão, uma vez só) e define a senha. Depois, a pessoa entra pelo Supabase Auth; na demonstração, o token vem na resposta.', entrada: EntradaAceite },
  '/v1/links/abrir': { operacao: 'links_abrir', resumo: 'Abre o link compartilhado (sem sessão): os documentos, cada um com URL de 5 minutos. `url` nula: o original está sendo buscado, chame de novo.', entrada: z.object({ token: Token }).strict() },
} as const

export function rotasDeArquivos(app: FastifyInstance, sql: Sql, b2: Processos | null, limitar: (req: FastifyRequest, chave: string) => void) {
  const entrada = <E extends z.ZodType>(e: E, corpo: unknown): z.output<E> => {
    const r = e.safeParse(corpo ?? {})
    if (!r.success) throw erroDeEntrada(r.error.issues)
    return r.data
  }
  app.post('/v1/app-cliente/convite/ver', async (req) => {
    limitar(req, 'convite')
    const { token } = entrada(EntradasSemSessao['/v1/app-cliente/convite/ver'].entrada, req.body)
    const { escritorio_id, id } = await acharConvite(sql, token)
    const c = await noEscritorio(sql, claimsDoConvite(escritorio_id), (tx) => lerConvite(tx, id))
    return { resultado: 'ok', dados: { escritorio: c.escritorio, empresa: c.empresa, nome: c.nome, email: c.email, expira_em: c.expira_em } }
  })
  app.post('/v1/app-cliente/convite/aceitar', async (req) => {
    limitar(req, 'convite')
    return { resultado: 'ok', dados: await aceitarConvite(sql, entrada(EntradaAceite, req.body)) }
  })
  app.post('/v1/links/abrir', async (req) => {
    limitar(req, 'link')
    const { token } = entrada(EntradasSemSessao['/v1/links/abrir'].entrada, req.body)
    const b = b2 && bases.get(b2)
    if (!b) throw new ErroApi('ORIGEM_INDISPONIVEL', { mensagem: 'O serviço de arquivos não está ligado.' })
    const l = await abrirLink(b.base, token, b.espera_ms)
    if (!l) throw new ErroApi('NAO_ENCONTRADO', { campo: 'token', mensagem: 'Esse link não existe, venceu ou foi desligado.' })
    return { resultado: 'ok', dados: l }
  })
}

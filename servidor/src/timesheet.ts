/**
 * A ligação do Timesheet (BE-E7A) com o servidor. A regra mora em @heild/timesheet; aqui ficam
 * só as pontas: as operações `ts.*` no executor, as travas da API genérica, as rotas da extensão
 * e das ferramentas diretas, e o relógio que deriva as sessões.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { decodeProtectedHeader } from 'jose'
import { z } from 'zod'
import { autorizar, codigoDaNegacao, comBanco, ErroPermissao, ferramentaTipada, HOJE_TS, nomeDoAtor, registrarEvento, type ComandoValidado, type Contexto, type Registro } from '@heild/dominio'
import {
  assinarAcesso,
  derivarPendentes,
  fixarHoje,
  ferramentasDiretas,
  hashDoSegredo,
  lerAcesso,
  limparTimesheet,
  novoSegredo,
  configuracaoDaExtensao,
  operacoesDoTimesheet,
  renovarDispositivo,
  TABELAS_DO_TIMESHEET,
  TERMO_EXTENSAO,
  travarPessoa,
  VALIDADE_CODIGO_MS,
  VALIDADE_RENOVACAO_MS,
  versaoAbaixo,
  type ComEscritorio,
  type Dispositivo,
  type FerramentaDireta,
} from '@heild/timesheet'
import { abrirSessao, type Sessao } from './auth/sessao.ts'
import { config } from './config.ts'
import { gravarNoEscritorio, noEscritorio, type Sql, type Tx } from './banco/pg.ts'
import { ligarDispositivos } from './dispositivo.ts'
import { BancoServidor } from './executor/banco-servidor.ts'
import { gravarEventos } from './executor/cadeia.ts'
import { ErroApi, erroDeEntrada } from './executor/erro.ts'
import { executar, traduzir } from './executor/executor.ts'
import { operacoes } from './executor/operacoes.ts'
import { consumir, LIMITES } from './limites.ts'
import type { RegistroLeituras } from './leituras.ts'

/* ---------- operações no executor ---------- */

for (const op of operacoesDoTimesheet) {
  const nome = `ts.${op.nome}`
  const repositorio = { [op.nome]: op.executar }
  operacoes.set(nome, { nome, repositorio, metodo: op.nome, interna: true, preparar: op.preparar })
}

/**
 * Métodos do repositório que a API genérica não aceita: `substituir` recebe o ator e a linha
 * inteira por argumento (daria para escrever sessão e evento em nome de outra pessoa).
 */
const substituir = operacoes.get('sessoes.substituir')
if (substituir) substituir.interna = true

/**
 * Tempo, confirmações, ausência e o estado da extensão: fora da demonstração, só as ferramentas
 * tipadas escrevem. A escrita genérica aceitaria qualquer campo da linha (hora declarada como
 * medida, contestação já decidida, ausência de pessoa de outro setor com o motivo de volta).
 */
const SO_TIPADAS = new Set(['sessao_trabalho', 'item_confirmacao', 'ausencia', 'vinculo_extensao', 'pulso_portal'])
for (const [nome, op] of operacoes) if (/^(sessoes|itensConfirmacao|ausencias|vinculosExtensao|pulsos)\./.test(nome)) op.soNaDemonstracao = true

/**
 * A derivação pega a pessoa, a marca do dia e só então as linhas. A operação genérica e a
 * gravação por linhas carregavam a linha primeiro, e as duas se esperavam (409). Aqui entra a
 * mesma ordem: a própria pessoa e os donos do que o comando cita, travados antes de carregar.
 */
async function travarDonos(tx: Tx, citado: unknown, usuarioId: string | null, todos = false) {
  const textos = new Set<string>()
  const colher = (v: unknown, fundo: number) => {
    if (typeof v === 'string') textos.add(v)
    else if (v && typeof v === 'object' && fundo < 5) for (const x of Object.values(v)) colher(x, fundo + 1)
  }
  colher(citado, 0)
  const ids = [...textos]
  const donos = await tx`
    select id as dono from usuario where ${todos} or id = any(${ids}) or id = ${usuarioId}
    union select usuario_dono_id from sessao_trabalho where id = any(${ids}) and usuario_dono_id is not null
    union select usuario_id from item_confirmacao where id = any(${ids}) and usuario_id is not null
    order by dono`
  for (const d of donos) await travarPessoa(tx, String(d.dono))
}
for (const [nome, op] of operacoes) {
  // A reconstrução do repositório reescreve o período de todo mundo.
  if (/^(sessoes|itensConfirmacao)\./.test(nome)) op.preparar ??= (p) => travarDonos(p.tx, p.argumentos, p.usuarioId, nome === 'sessoes.reconstruir')
}

/** A mesma ordem para a gravação por linhas que toca tempo ou item. */
export async function prepararLinhasDoTimesheet(tx: Tx, c: Extract<ComandoValidado, { tipo: 'linhas' }>, usuarioId: string | null) {
  const doTempo = [...c.gravar, ...c.remover].filter((x) => x.tabela === 'sessao_trabalho' || x.tabela === 'item_confirmacao')
  if (doTempo.length) await travarDonos(tx, doTempo, usuarioId)
}

/**
 * `/v1/operacoes` e a gravação por linhas escrevem nas tabelas do Timesheet só dentro destas
 * travas: tempo e itens são da própria pessoa (ou do Gestor do setor, ou do Administrador),
 * custo, fechamento e configuração seguem o papel do catálogo.
 */
export function guardarTimesheet(bs: BancoServidor, ctx: Contexto): void {
  const perfil = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil : ctx.ator.tipo === 'integrante' ? ctx.ator.dono : null
  if (ctx.ator.tipo === 'sistema') return
  const admin = perfil?.papel === 'administrador'
  const gestor = perfil?.papel === 'gestor' && perfil.vinculos.some((v) => v.modo === 'gestao')
  const recusar = (motivo: string): never => {
    throw new ErroPermissao('timesheet.registrar', motivo)
  }
  for (const e of bs.escritas) {
    if (!TABELAS_DO_TIMESHEET.has(e.tabela)) continue
    if (!config.demonstracao && SO_TIPADAS.has(e.tabela)) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: e.tabela, mensagem: 'O Timesheet se escreve pelas ferramentas timesheet.*, ausencia.* e extensao.*.' })
    const antes = bs.antes(e.tabela, e.id) as unknown as Record<string, unknown> | undefined
    const linhas = [antes, e.linha as unknown as Record<string, unknown> | null].filter((l): l is Record<string, unknown> => !!l)
    if (e.tabela === 'sessao_trabalho' || e.tabela === 'item_confirmacao' || e.tabela === 'vinculo_extensao' || e.tabela === 'pulso_portal') {
      const coluna = e.tabela === 'sessao_trabalho' ? 'usuario_dono_id' : 'usuario_id'
      for (const l of linhas) {
        if (admin || (perfil && l[coluna] === perfil.usuario_id)) continue
        if (gestor && perfil!.vinculos.some((v) => v.modo === 'gestao' && v.setor === l.setor_id)) continue
        recusar('Cada pessoa mexe no próprio tempo; o dos outros é do Gestor do setor ou do Administrador.')
      }
    } else if (e.tabela === 'fechamento_timesheet') {
      throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: e.tabela, mensagem: 'O fechamento do mês é por /v1/ferramentas/timesheet.fechar_mes.' })
    } else if (e.tabela === 'custo_hora' || e.tabela === 'conector_core' || e.tabela === 'duracao_padrao') {
      if (!admin) recusar('Só o Administrador.')
    } else if (e.tabela === 'ausencia' || e.tabela === 'equivalencia_core') {
      if (!admin && !gestor) recusar('Só o Gestor do setor ou o Administrador.')
    } else if (e.tabela === 'portal_extensao') {
      const linha = e.linha as unknown as Record<string, unknown> | null
      if (!admin && !(!antes && linha?.situacao === 'pedido' && linha.pedido_por === perfil?.usuario_id)) recusar('A lista de portais é do Administrador.')
    }
  }
}

/**
 * O que o evento pode contar: quem fez o quê. Hora, rótulo, motivo, tipo de ausência, observação e
 * o valor do custo-hora ficam na linha, que tem a sua regra de leitura.
 */
const FRASES: [RegExp, string][] = [
  [/^custo_hora\.definir$/, 'definiu o custo-hora do escritório'],
  [/^timesheet\.confirmar_lote$/, 'confirmou itens do próprio tempo'],
  [/^timesheet\.confirmar$/, 'registrou uma decisão sobre o próprio tempo'],
  [/^timesheet\.contestar$/, 'contestou um registro de tempo'],
  [/^timesheet\.decidir_contestacao$/, 'decidiu uma contestação'],
  [/^timesheet\.(lancar|lancamento\..+|cronometro\..+)$/, 'lançou tempo à mão'],
  [/^timesheet\.revisar_anomalia$/, 'revisou um registro de tempo'],
  [/^timesheet\.atribuir_artefato$/, 'atribuiu um arquivo a uma pessoa'],
  [/^timesheet\.registrar$/, 'encerrou um registro de tempo'],
  [/^ausencia\./, 'registrou uma mudança de ausência'],
]

export function sanearEventos(eventos: Registro[], ctx: Contexto): void {
  for (const e of eventos as unknown as Record<string, unknown>[]) {
    // O do ajuste só nomeia os campos que mudaram: fica como está.
    if (e.resultado === 'negado' || e.resultado === 'erro' || e.nome === 'sessao_trabalho.ajustar') continue
    const frase = FRASES.find(([r]) => r.test(String(e.ferramenta)))?.[1]
    if (!frase) continue
    // Do custo-hora, a equipe sabe quem definiu e desde que mês vale, nunca o valor.
    const vigencia = e.ferramenta === 'custo_hora.definir' ? /\b20\d{2}-(0[1-9]|1[0-2])\b/.exec(String(e.texto))?.[0] : undefined
    e.texto = `${nomeDoAtor(ctx.ator)} ${frase}${vigencia ? `, com vigência desde ${vigencia}` : ''}`
    e.argumentos_resumo = null
  }
}

/* ---------- rotas ---------- */

const segredoDaExtensao = () => process.env.HEILD_SEGREDO_EXTENSAO || (config.demonstracao ? config.segredoToken : null)
const versaoMinima = () => process.env.HEILD_EXTENSAO_MINIMA || '0.1.0'

function exigirSegredo(): string {
  const s = segredoDaExtensao()
  if (!s || s.length < 32) throw new ErroApi('ERRO_INTERNO', { mensagem: 'A extensão não está configurada neste servidor (HEILD_SEGREDO_EXTENSAO).' })
  return s
}

function exigirVersao(v: unknown) {
  if (typeof v !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v)) throw new ErroApi('ENTRADA_INVALIDA', { campo: 'versao_extensao', mensagem: 'Mande a versão da extensão (x.y.z).' })
  if (versaoAbaixo(v, versaoMinima())) throw new ErroApi('VERSAO_DESATUALIZADA', { campo: 'versao_extensao', mensagem: `Atualize a extensão: a versão mínima é ${versaoMinima()}.` })
}

/**
 * O que o token de dispositivo pode chamar (EXTENSAO.md, 3.2): nada além disto. As duas de
 * `documento.*` são da captura de downloads; a rota delas (BE-E2) chama `sessaoDaExtensao`.
 */
const DA_EXTENSAO = new Set(['extensao.pulso', 'extensao.configuracao', 'extensao.pausar', 'extensao.revogar', 'extensao.desvincular', 'timesheet.contexto_atual', 'extensao.clientes', 'documento.preparar_envio', 'documento.registrar'])
/** Pulso: 2 chamadas por minuto por dispositivo (o que ficou no buffer vai numa só). */
const LIMITE_PULSO = { porMinuto: Number(process.env.HEILD_LIMITE_PULSO ?? 2) }
const LIMITE_RENOVACAO_POR_ENDERECO = { porMinuto: Number(process.env.HEILD_LIMITE_RENOVACAO_IP ?? 600) }

export interface Ligacoes {
  sql: Sql
  sessao: (req: FastifyRequest) => Promise<Sessao>
  chaveDe: (req: FastifyRequest) => string | null
  leituras: RegistroLeituras
}

interface Quem {
  s: Sessao
  dispositivo?: Dispositivo
}

const Vincular = z.union([
  z.object({ codigo: z.string().min(20).max(100), versao_extensao: z.string().max(20), nome: z.string().trim().min(1).max(80).optional() }).strict(),
  z.object({ termo_versao: z.string().trim().min(1).max(40), navegador: z.enum(['chrome', 'edge']), validar_apenas: z.boolean().optional() }).strict(),
])

/** A versão vem no cabeçalho `X-Heild-Extensao-Versao` (ou, como antes, no corpo). */
const versaoDe = (req: FastifyRequest, corpo: Record<string, unknown>) => (req.headers['x-heild-extensao-versao'] as string | undefined) ?? corpo.versao_extensao

/**
 * A sessão de quem chama, pela sessão de pessoa ou pelo token de dispositivo (que só vale para
 * os nomes de `DA_EXTENSAO`). Exportada para as rotas de outras trilhas que a extensão usa.
 */
export async function sessaoDaExtensao(sql: Sql, req: FastifyRequest, nome: string, sessao: Ligacoes['sessao']): Promise<Quem> {
    const bruto = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : ''
    let tipo: string | undefined
    try {
      tipo = decodeProtectedHeader(bruto).typ
    } catch {
      tipo = undefined
    }
    if (tipo !== 'ext+jwt') return { s: await sessao(req) }
    const d = await lerAcesso(bruto, exigirSegredo())
    if (!d) throw new ErroApi('SESSAO_INVALIDA')
    if (!DA_EXTENSAO.has(nome)) throw new ErroApi('SESSAO_INVALIDA', { mensagem: 'O token da extensão não vale para esta ferramenta.' })
    // As de outras trilhas não levam a versão no corpo: a mínima é conferida aqui, pelo cabeçalho.
    if (nome.startsWith('documento.')) exigirVersao(req.headers['x-heild-extensao-versao'])
    // A busca de clientes tem ainda o teto por pessoa, no banco (`extensao.clientes`).
    const espera = consumir(`dsp:${d.dispositivo_id}`, { porMinuto: 30 }) ?? (nome === 'extensao.pulso' ? consumir(`pulso:${d.dispositivo_id}`, LIMITE_PULSO) : null)
    if (espera) throw new ErroApi('LIMITE_TAXA', { detalhes: { tentar_de_novo_em: espera } })
    // Revogado vale na chamada seguinte, mesmo com o token de acesso no prazo. Desvincular é a
    // exceção: repetir depois de revogado responde ok.
    const [linha] = await noEscritorio(sql, { sub: d.usuario_id, escritorio_id: d.escritorio_id }, (tx) => tx`
      select 1 from extensao_dispositivo where id = ${d.dispositivo_id} and usuario_id = ${d.usuario_id} and (${nome === 'extensao.desvincular'} or (revogado_em is null and refresh_expira > now()))`)
    if (!linha) throw new ErroApi('SESSAO_INVALIDA', { mensagem: 'O dispositivo foi revogado: vincule a extensão de novo.' })
    // O segundo fator foi passado por quem gerou o código de vínculo.
    const s = await abrirSessao(sql, { sub: d.usuario_id, escritorio_id: d.escritorio_id, tipo: 'equipe', sid: `disp:${d.dispositivo_id}`, aal: 'aal2' })
    // A busca de clientes só existe para a captura: passa pelas mesmas travas.
    if (nome.startsWith('documento.') || nome === 'extensao.clientes') await exigirCaptura(sql, d)
    // O que nasce do dispositivo é marcado como da extensão (EXTENSAO.md, 4).
    return { s: { ...s, ctx: { ...s.ctx, origem: 'extensao' } }, dispositivo: d }
}

/**
 * A captura de downloads só entra com as três coisas ao mesmo tempo: ligada no escritório,
 * ciência da própria pessoa na versão vigente e extensão sem pausa.
 */
async function exigirCaptura(sql: Sql, d: Dispositivo) {
  const [captura, pausada] = await noEscritorio(sql, { sub: d.usuario_id, escritorio_id: d.escritorio_id }, async (tx) => {
    const c = (await configuracaoDaExtensao(tx as never, d.usuario_id)).captura_downloads
    const [v] = await tx`select 1 from vinculo_extensao where usuario_id = ${d.usuario_id} and pausada_ate::timestamptz > now()`
    return [c, !!v] as const
  })
  const falta = !captura.ligada ? 'A captura de downloads está desligada no escritório.' : !captura.ciencia_aceita_em ? 'Falta a sua ciência da captura de downloads.' : pausada ? 'A extensão está pausada.' : null
  if (falta) throw new ErroApi('NEGADO', { mensagem: falta })
}

/** O token já girado que reaparece: o evento é do sistema, na mesma transação da revogação. */
async function eventoDeReuso(tx: Tx, d: Dispositivo, pessoaNome: string) {
  const bs = new BancoServidor(d.escritorio_id)
  comBanco(bs, () =>
    bs.transacao((t) =>
      registrarEvento(t, { ator: { tipo: 'sistema' }, origem: 'extensao' } as Contexto, { nome: 'extensao.revogar', ferramenta: 'extensao.revogar', texto: `A extensão de ${pessoaNome} foi desligada: um token de renovação já usado foi apresentado de novo`, resultado_ref: d.dispositivo_id, visivel_na_linha_do_tempo: false }),
    ),
  )
  const eventos = bs.escritas.filter((x) => x.tabela === 'evento' && x.linha).map((x) => x.linha!) as Registro[]
  await gravarEventos(tx, d.escritorio_id, eventos, { sessao_auth_id: `disp:${d.dispositivo_id}`, idempotencia_chave: null })
}

export function registrarRotasDoTimesheet(app: FastifyInstance, { sql, sessao, chaveDe, leituras }: Ligacoes) {
  // A captura de downloads (BE-E2) recebe o token de dispositivo pelas mesmas travas.
  ligarDispositivos({ sessao: sessaoDaExtensao, captura: async (tx, d) => (await configuracaoDaExtensao(tx as never, d.usuario_id)).captura_downloads })
  const quemChama = (req: FastifyRequest, nome: string) => sessaoDaExtensao(sql, req, nome, sessao)

  const corpoDe = (req: FastifyRequest): Record<string, unknown> => {
    const b = req.body ?? {}
    if (typeof b !== 'object' || Array.isArray(b)) throw new ErroApi('ENTRADA_INVALIDA', { mensagem: 'O corpo é um objeto JSON.' })
    return b as Record<string, unknown>
  }
  const exigirEquipe = (s: Sessao, ferramenta: string) => {
    if (s.claims.tipo !== 'equipe') throw new ErroApi('SESSAO_INVALIDA', { mensagem: 'O Timesheet é da equipe.', ferramenta })
  }

  const direta = async (req: FastifyRequest, rep: FastifyReply, f: FerramentaDireta, bruto: Record<string, unknown>) => {
    const { s, dispositivo } = await quemChama(req, f.nome)
    exigirEquipe(s, f.nome)
    const { validar_apenas: validar, ...resto } = bruto
    if (dispositivo) {
      const versao = versaoDe(req, resto)
      exigirVersao(versao)
      resto.versao_extensao = versao
    }
    const entrada = f.entrada.safeParse(resto)
    if (!entrada.success) throw erroDeEntrada(entrada.error.issues)
    if (validar === true && f.tipo === 'escrita') return rep.send({ resultado: 'validado', erros: [], previa: {} })
    try {
      const dados = await gravarNoEscritorio(sql, { sub: s.claims.sub, escritorio_id: s.claims.escritorio_id }, (tx) => f.executar(tx, { ctx: s.ctx, dispositivo }, entrada.data as never))
      if (f.tipo === 'leitura' && f.tabela) {
        // Quem leu o quê: os ids da página e os filtros.
        const linhas = (dados as { linhas?: { id?: string; usuario_id?: string; integrante_id?: string }[] }).linhas ?? []
        const filtros = Object.fromEntries(Object.entries(entrada.data as Record<string, unknown>).filter(([k]) => k !== 'cursor' && k !== 'limite'))
        leituras.registrar(s, { ferramenta: f.nome, tabela: f.tabela, ids: linhas.map((l) => String(l.id ?? l.usuario_id ?? l.integrante_id)), quantidade: linhas.length, filtros })
      }
      return rep.send({ resultado: 'ok', dados })
    } catch (e) {
      const erro = traduzir(e)
      if (erro.status === 500) app.log.error(e)
      return rep.code(erro.status).send(erro.corpo())
    }
  }

  for (const f of ferramentasDiretas) {
    if (f.nome === 'extensao.vincular' || f.nome === 'extensao.renovar' || f.nome === 'extensao.desvincular') continue
    app.post(`/v1/ferramentas/${f.nome}`, (req, rep) => direta(req, rep, f, corpoDe(req)))
  }
  app.get('/v1/ferramentas/extensao.configuracao', (req, rep) => direta(req, rep, ferramentasDiretas.find((f) => f.nome === 'extensao.configuracao')!, req.query as Record<string, unknown>))

  // Pausar e revogar também vêm da extensão: a mesma ferramenta tipada, com o token do dispositivo.
  for (const nome of ['extensao.pausar', 'extensao.revogar']) {
    app.post(`/v1/ferramentas/${nome}`, async (req, rep) => {
      const { s, dispositivo } = await quemChama(req, nome)
      exigirEquipe(s, nome)
      const corpo = corpoDe(req)
      const { validar_apenas: validarApenas, versao_extensao: _versao, ...bruto } = corpo
      if (dispositivo) exigirVersao(versaoDe(req, corpo))
      const f = ferramentaTipada(nome)
      if (!f || f.tipo !== 'escrita') throw new ErroApi('FERRAMENTA_DESCONHECIDA')
      const entrada = f.entrada.safeParse(bruto)
      if (!entrada.success) throw erroDeEntrada(entrada.error.issues)
      // Pela extensão, o dispositivo só desliga a si mesmo (o "sair").
      if (dispositivo && nome === 'extensao.revogar' && (entrada.data as { dispositivo_id: string }).dispositivo_id !== dispositivo.dispositivo_id) throw new ErroApi('SESSAO_INVALIDA', { mensagem: 'A extensão só revoga o próprio dispositivo.' })
      const chamada = f.chamada(entrada.data as never)
      const r = await executar(sql, { sessao: s, comando: { tipo: 'operacao', operacao: chamada.operacao, argumentos: chamada.argumentos, ids: [] }, chave: chaveDe(req), validarApenas: validarApenas === true, rotulo: nome, confiavel: true, entradaOriginal: bruto })
      if (r.repetida) rep.header('Idempotent-Replayed', 'true')
      return rep.code(r.status).send(r.corpo)
    })
  }

  // O "sair" da extensão: revoga o próprio dispositivo; repetir não muda nada nem grava outro evento.
  app.post('/v1/ferramentas/extensao.desvincular', async (req, rep) => {
    const { s, dispositivo } = await quemChama(req, 'extensao.desvincular')
    if (!dispositivo) throw new ErroApi('SESSAO_INVALIDA', { mensagem: 'Só a extensão se desvincula por aqui; pela plataforma, revogue o dispositivo.' })
    exigirVersao(versaoDe(req, corpoDe(req)))
    const comando: ComandoValidado = { tipo: 'operacao', operacao: 'ts.revogar_dispositivo', argumentos: [{ dispositivo_id: dispositivo.dispositivo_id }], ids: [] }
    const r = await executar(sql, { sessao: s, comando, chave: chaveDe(req), validarApenas: false, rotulo: 'extensao.desvincular', confiavel: true, entradaOriginal: { dispositivo_id: dispositivo.dispositivo_id } })
    if (r.status !== 200) return rep.code(r.status).send(r.corpo)
    return rep.send({ resultado: 'ok', dados: { dispositivo_id: dispositivo.dispositivo_id } })
  })

  /**
   * O vínculo (EXTENSAO.md): com a sessão da pessoa, gera o código de 60 s; sem sessão, a
   * extensão troca o código pelos tokens do dispositivo.
   */
  app.post('/v1/ferramentas/extensao.vincular', async (req, rep) => {
    const corpo = corpoDe(req)
    const b = Vincular.safeParse('codigo' in corpo ? { ...corpo, versao_extensao: versaoDe(req, corpo) } : corpo)
    if (!b.success) throw erroDeEntrada(b.error.issues)
    if ('codigo' in b.data) {
      const espera = consumir(`vincular:${req.ip}`, LIMITES.login)
      if (espera) throw new ErroApi('LIMITE_TAXA', { detalhes: { tentar_de_novo_em: espera } })
      const segredo = exigirSegredo()
      exigirVersao(b.data.versao_extensao)
      const codigoHash = hashDoSegredo(b.data.codigo)
      const invalido = () => new ErroApi('SESSAO_INVALIDA', { campo: 'codigo', mensagem: 'Código de vínculo inválido ou vencido: gere outro em Minha conta.' })
      const [c] = await sql.begin(async (tx) => {
        await tx`select set_config('role', 'api_executor', true)`
        return tx`select * from heild_interno.extensao_codigo_por_hash(${codigoHash})`
      })
      if (!c) throw invalido()
      const escritorioId = String(c.escritorio_id)
      const [dono] = await noEscritorio(sql, { sub: 'extensao', escritorio_id: escritorioId }, (tx) => tx`select usuario_id from extensao_codigo where codigo_hash = ${codigoHash} and usado_em is null and expira_em > now()`)
      if (!dono) throw invalido()
      const s = await abrirSessao(sql, { sub: String(dono.usuario_id), escritorio_id: escritorioId, tipo: 'equipe', sid: 'vinculo', aal: 'aal2' })
      const dispositivo: Dispositivo = { dispositivo_id: `dsp-${novoSegredo().slice(0, 16)}`, usuario_id: String(dono.usuario_id), escritorio_id: escritorioId }
      const renovacao = novoSegredo()
      const argumentos = { codigo_hash: codigoHash, dispositivo_id: dispositivo.dispositivo_id, refresh_hash: hashDoSegredo(renovacao), nome: b.data.nome, versao_extensao: b.data.versao_extensao }
      const comando: ComandoValidado = { tipo: 'operacao', operacao: 'ts.vincular_dispositivo', argumentos: [argumentos], ids: [] }
      const r = await executar(sql, { sessao: s, comando, chave: `vinculo:${codigoHash.slice(0, 40)}`, validarApenas: false, rotulo: 'extensao.vincular', confiavel: true, entradaOriginal: { codigo_hash: codigoHash } })
      // O código ainda pode valer: a primeira troca não terminou, ou o servidor não conseguiu agora.
      if (r.status >= 500 || (r.corpo as { codigo?: string }).codigo === 'PEDIDO_EM_ANDAMENTO') return rep.code(r.status).send(r.corpo)
      // Repetição não devolve token: o segredo de renovação só existe na primeira resposta.
      if (r.status !== 200 || r.repetida) throw invalido()
      const acesso = await assinarAcesso(dispositivo, segredo)
      return rep.send({
        resultado: 'ok',
        dados: { dispositivo_id: dispositivo.dispositivo_id, usuario_id: dispositivo.usuario_id, escopo: 'extensao', token: acesso.token, expira_em: acesso.expira_em, renovacao, renovacao_expira_em: new Date(Date.now() + VALIDADE_RENOVACAO_MS).toISOString() },
      })
    }
    const s = await sessao(req)
    exigirEquipe(s, 'extensao.vincular')
    const d = autorizar(s.ctx, 'extensao.vincular')
    if (!d.permitido) throw new ErroApi(codigoDaNegacao(d.motivo), { mensagem: d.motivo, ferramenta: 'extensao.vincular' })
    // Só a própria pessoa vincula a sua extensão: integrante e "agindo como" não.
    if (s.ctx.ator.tipo !== 'pessoa' || req.headers['x-heild-integrante']) throw new ErroApi('SESSAO_INVALIDA', { mensagem: 'Só a própria pessoa vincula a extensão.' })
    if (b.data.validar_apenas) return rep.send({ resultado: 'validado', erros: [], previa: {} })
    const usuarioId = s.ctx.ator.perfil.usuario_id
    const codigo = novoSegredo()
    const expira = new Date(Date.now() + VALIDADE_CODIGO_MS).toISOString()
    const { termo_versao, navegador } = b.data
    if (termo_versao !== TERMO_EXTENSAO) throw new ErroApi('REGRA_DE_NEGOCIO', { campo: 'termo_versao', mensagem: 'O termo mudou: abra a página de novo e leia a versão atual.' })
    await noEscritorio(sql, { sub: s.claims.sub, escritorio_id: s.claims.escritorio_id }, (tx) => tx`
      insert into extensao_codigo (escritorio_id, codigo_hash, usuario_id, navegador, termo_versao, expira_em)
      values (${s.claims.escritorio_id}, ${hashDoSegredo(codigo)}, ${usuarioId}, ${navegador}, ${termo_versao}, ${expira})`)
    return rep.send({ resultado: 'ok', dados: { codigo, expira_em: expira } })
  })

  /**
   * A renovação (EXTENSAO.md, 3.2 e adendo): devolve token de acesso e token de renovação novos.
   * `/v1/extensao/token` é o caminho antigo da mesma coisa.
   */
  const renovar = async (req: FastifyRequest) => {
    // Várias extensões podem sair pelo mesmo endereço (proxy do escritório): o limite justo é por
    // token; o do endereço é só um teto alto contra enxurrada.
    const teto = consumir(`renovar-ip:${req.ip}`, LIMITE_RENOVACAO_POR_ENDERECO)
    if (teto) throw new ErroApi('LIMITE_TAXA', { detalhes: { tentar_de_novo_em: teto } })
    const corpo = corpoDe(req)
    const b = z.object({ renovacao: z.string().min(20).max(100), versao_extensao: z.string().max(20).optional() }).strict().safeParse(corpo)
    if (!b.success) throw erroDeEntrada(b.error.issues)
    const segredo = exigirSegredo()
    const versao = versaoDe(req, corpo)
    exigirVersao(versao)
    const h = hashDoSegredo(b.data.renovacao)
    const espera = consumir(`renovar:${h}`, LIMITES.login)
    if (espera) throw new ErroApi('LIMITE_TAXA', { detalhes: { tentar_de_novo_em: espera } })
    const [c] = await sql.begin(async (tx) => {
      await tx`select set_config('role', 'api_executor', true)`
      return tx`select * from heild_interno.extensao_refresh_por_hash(${h})`
    })
    if (!c) throw new ErroApi('SESSAO_INVALIDA')
    const escritorioId = String(c.escritorio_id)
    // A revogação por reuso precisa ser gravada: o erro sai depois da transação.
    const r = await noEscritorio(sql, { sub: 'extensao', escritorio_id: escritorioId }, async (tx) => {
      const x = await renovarDispositivo(tx as never, escritorioId, h, String(versao))
      if (x.situacao === 'reuso') await eventoDeReuso(tx, x.dispositivo, x.nome_da_pessoa)
      return x
    })
    if (r.situacao === 'em_andamento') throw new ErroApi('RENOVACAO_EM_ANDAMENTO')
    if (r.situacao !== 'ok') throw new ErroApi('SESSAO_INVALIDA', { mensagem: 'O dispositivo foi revogado ou venceu: vincule a extensão de novo.' })
    const acesso = await assinarAcesso(r.dispositivo, segredo)
    return { resultado: 'ok', dados: { dispositivo_id: r.dispositivo.dispositivo_id, token: acesso.token, expira_em: acesso.expira_em, renovacao: r.renovacao, renovacao_expira_em: r.renovacao_expira_em } }
  }
  app.post('/v1/ferramentas/extensao.renovar', renovar)
  app.post('/v1/extensao/token', renovar)
}

/* ---------- relógio da derivação ---------- */

// Um relógio só para "o dia já passou": na demonstração a tela está parada em HOJE_TS, e a derivação
// (no relógio do processo, no fechar e no reconstruir) tem de concordar com ela.
if (config.demonstracao) fixarHoje(HOJE_TS)

const comEscritorioDe =
  (sql: Sql): ComEscritorio =>
  (escritorioId, fazer) =>
    noEscritorio(sql, { sub: 'sistema:timesheet', escritorio_id: escritorioId }, fazer)

const porSistema = async (sql: Sql, consulta: 'pendentes' | 'todos'): Promise<string[]> => {
  const linhas = await sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return consulta === 'pendentes' ? tx`select * from heild_interno.timesheet_pendentes(200)` : tx`select * from heild_interno.timesheet_escritorios()`
  })
  return linhas.map((l) => String(l.escritorio_id))
}

/** Um passo: deriva o que os eventos e os sinais marcaram, escritório por escritório. */
export async function passoDoTimesheet(sql: Sql, agora?: number) {
  const comEscritorio = comEscritorioDe(sql)
  const resultados: Record<string, unknown> = {}
  for (const esc of await porSistema(sql, 'pendentes')) {
    try {
      resultados[esc] = await derivarPendentes(comEscritorio, esc, agora)
    } catch (e) {
      console.error('[heild] derivação do Timesheet falhou:', esc, e instanceof Error ? e.message : e)
    }
  }
  return resultados
}

export async function limpezaDoTimesheet(sql: Sql, agora = Date.now()) {
  const comEscritorio = comEscritorioDe(sql)
  for (const esc of await porSistema(sql, 'todos')) {
    await comEscritorio(esc, (tx) => limparTimesheet(tx, agora)).catch((e) => console.error('[heild] limpeza do Timesheet falhou:', esc, e instanceof Error ? e.message : e))
  }
}

/** O relógio do processo da API (HEILD_TIMESHEET_MS; 0 desliga). Devolve como parar. */
export function iniciarRelogioDoTimesheet(sql: Sql): () => Promise<void> {
  const ms = Number(process.env.HEILD_TIMESHEET_MS ?? 60_000)
  if (!ms) return async () => {}
  let rodando: Promise<unknown> | null = null
  let ultimaLimpeza = 0
  const passo = async () => {
    await passoDoTimesheet(sql)
    if (Date.now() - ultimaLimpeza > 3600_000) {
      ultimaLimpeza = Date.now()
      await limpezaDoTimesheet(sql)
    }
  }
  const relogio = setInterval(() => {
    rodando ??= passo()
      .catch((e) => console.error('[heild] relógio do Timesheet:', e instanceof Error ? e.message : e))
      .finally(() => (rodando = null))
  }, ms)
  relogio.unref()
  return async () => {
    clearInterval(relogio)
    await rodando
  }
}

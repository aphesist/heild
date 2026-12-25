import {
  autorizar,
  canonizar,
  catalogo,
  codigoDaNegacao,
  codigoDaRegra,
  comBanco,
  comColetorDeJobs,
  comoAtor,
  definirGeradorId,
  definirModoAprovacao,
  ErroAlcada,
  ErroAprovacao,
  ErroPermissao,
  ErroRegra,
  ferramentaDoCatalogo,
  ferramentaTipada,
  nomeDoAtor,
  podeLerLinha,
  novoIdPadrao,
  podeAprovar,
  projetarLinha,
  registrarEvento,
  repos,
  sha256Hex,
  type Alcada,
  type ComandoValidado,
  type Contexto,
  type NomeTabela,
  type Registro,
  type RespostaOk,
  type RespostaValidado,
  SEM_ADMINISTRADOR,
} from '@heild/dominio'
import { carregarPerfis, type Sessao } from '../auth/sessao.ts'
import { gravarNoEscritorio, noEscritorio, paraJson, type Sql, type Tx } from '../banco/pg.ts'
import { chegouPeloApp, naoLidasDe } from '@heild/crm'
import { ErroDePrazo, passouDoTeto } from '@heild/processos'
import { alvoDaAcao } from './alvo.ts'
import { config } from '../config.ts'
import { BancoServidor, PrecisaCarregar } from './banco-servidor.ts'
import { gravarEventos } from './cadeia.ts'
import { assinarCartao } from './assinatura.ts'
import { cancelarCartoesDoSistema } from './cancelar-cartao.ts'
import { decideCartao, protegerCartao } from './cartao.ts'
import { conferirCliente } from './cliente.ts'
import { colunasDe, prepararLinha } from './colunas.ts'
import { agora } from './relogio.ts'
import { ErroApi } from './erro.ts'
import { despacharEventos, enfileirarNaTransacao } from './jobs.ts'
import { aplicarLinhas } from './linhas.ts'
import { escopoDaSessao } from './sincronizar.ts'
import { invalidarEscritorio, TABELAS_DO_PERFIL } from '../auth/cache-perfil.ts'
import { limparArgumentos, operacoes } from './operacoes.ts'
import { guardarTimesheet, prepararLinhasDoTimesheet, sanearEventos } from '../timesheet.ts'

/**
 * O executor (AGENTICO 11): a única porta de escrita. A tela (adaptador `api`), as
 * ferramentas tipadas e, depois, o MCP e o motor de procedimentos (B2) passam por aqui.
 *
 *   1. entrada já validada pelo Zod (rota);
 *   2. idempotência: (escritório, chave) com o hash dos argumentos, na mesma transação;
 *   3. autorizar: dentro do repositório, com a MESMA função do frontend;
 *   4. aprovação: decisão com `aprovacao: true` vira cartão e 202;
 *   5. `validar_apenas`: para aqui, sem efeito e sem evento;
 *   6. transação: efeito + evento com cadeia de hash + resposta de idempotência + commit;
 *   7. negado e erro de regra viram evento numa transação própria.
 */

export interface Pedido {
  sessao: Sessao
  comando: ComandoValidado
  chave: string | null
  validarApenas: boolean
  /** Nome que vai na idempotência e nos eventos de falha: a ferramenta tipada ou a operação. */
  rotulo: string
  /** Argumentos montados pelo próprio servidor (ferramenta tipada): não passam pela limpeza. */
  confiavel: boolean
  /** O que entra no hash da idempotência (a entrada original da ferramenta ou o comando). */
  entradaOriginal: unknown
  /** Ferramentas que um cartão decidido por uma pessoa já liberou para este pedido (aprovacao.decidir). */
  aprovadas?: string[]
  /** O cartão decidido que liberou este pedido: vai em `aprovacao_id` de cada evento (correlação). */
  aprovacaoId?: string
  /** Frase do evento que a tela mandou (ferramenta tipada): o cartão guarda para rodar igual depois. */
  texto?: string
}

export interface Resultado {
  status: number
  corpo: unknown
  repetida?: boolean
}

const MAX_TENTATIVAS = 60
/** Teto de linhas de uma leitura filtrada dentro de uma operação (E7-B). */
const TETO_FILTRO = 2_000
const SO_INSERCAO = new Set(['evento', 'registro_entrega'])

export async function executar(sql: Sql, p: Pedido): Promise<Resultado> {
  const esc = p.sessao.claims.escritorio_id
  const claims = { sub: p.sessao.claims.sub, escritorio_id: esc }
  try {
    if (!p.validarApenas && !p.chave) throw new ErroApi('FALTA_CHAVE_IDEMPOTENCIA', { campo: 'Idempotency-Key' })
    const hashArgumentos = sha256Hex(canonizar({ rotulo: p.rotulo, entrada: p.entradaOriginal }))
    const r = await gravarNoEscritorio(sql, claims, async (tx): Promise<Resultado> => {
      if (p.chave && !p.validarApenas) {
        const novo = await tx`insert into idempotencia (escritorio_id, chave, ferramenta, hash_argumentos, usuario_id)
          values (${esc}, ${p.chave}, ${p.rotulo}, ${hashArgumentos}, ${p.sessao.claims.sub}) on conflict do nothing returning chave`.catch((e: { code?: string }) => {
          // A primeira tentativa ainda não terminou, e pode gravar: quem repete não pode ler uma recusa.
          if (e.code === '55P03') throw new ErroApi('PEDIDO_EM_ANDAMENTO')
          throw e
        })
        if (!novo.length) {
          // Já existe: a outra transação terminou (o insert esperou por ela). Mesmo pedido devolve a mesma resposta.
          const [antes] = await tx`select ferramenta, hash_argumentos, status_http, resposta from idempotencia where escritorio_id = ${esc} and chave = ${p.chave}`
          if (antes.hash_argumentos !== hashArgumentos) throw new ErroApi('CHAVE_REUSADA', { campo: 'Idempotency-Key', detalhes: { ferramenta_original: antes.ferramenta } })
          return { status: Number(antes.status_http), corpo: antes.resposta, repetida: true }
        }
      }
      const bs = new BancoServidor(esc)
      let retorno: unknown
      try {
        retorno = await rodar(tx, bs, p)
      } catch (e) {
        if (e instanceof ErroAprovacao && !p.validarApenas) return pedirAprovacao(tx, p, e, bs)
        throw e
      }
      if (p.validarApenas) {
        await conferirEscritas(tx, bs, p, escritasFinais(bs))
        const corpo: RespostaValidado = { resultado: 'validado', erros: [], previa: contarPorTabela(bs) }
        return { status: 200, corpo }
      }
      const aplicado = await aplicar(tx, bs, p)
      await restringirCusto(tx, p.sessao, aplicado.linhas)
      const corpo: RespostaOk = {
        resultado: 'ok',
        dados: resumirRetorno(retorno),
        linhas: comoAContaVe(p, aplicado.linhas),
        removidas: aplicado.removidas,
        ...eventosQueLe(p, aplicado),
        versao: aplicado.versao,
        cartoes: [],
      }
      if (p.chave) await tx`update idempotencia set status_http = 200, resposta = ${tx.json(corpo as never)} where escritorio_id = ${esc} and chave = ${p.chave}`
      return { status: 200, corpo }
    })
    // Escrita numa tabela do perfil: o cache desta instância sai já (as outras, pela cauda).
    const linhas = (r.corpo as { linhas?: Record<string, unknown> } | null)?.linhas
    if (linhas && Object.keys(linhas).some((t) => TABELAS_DO_PERFIL.has(t))) invalidarEscritorio(esc)
    return r
  } catch (e) {
    const erro = traduzir(e)
    if (p.validarApenas && erro.status !== 500 && erro.status !== 401) {
      const corpo: RespostaValidado = { resultado: 'validado', erros: [{ codigo: erro.codigo, campo: erro.campo, mensagem: erro.message }], previa: {} }
      return { status: 200, corpo }
    }
    let eventoId: string | undefined
    // Log estruturado da recusa (código, operação, campo; sem dado pessoal), para diagnóstico.
    if (erro.status >= 400 && erro.status !== 401) console.warn(JSON.stringify({ nivel: 'recusa', status: erro.status, codigo: erro.codigo, rotulo: p.rotulo, ferramenta: erro.ferramenta ?? null, campo: erro.campo, tabelas: p.comando.tipo === 'linhas' ? [...new Set([...p.comando.gravar.map((g) => g.tabela), ...p.comando.remover.map((r) => r.tabela)])] : undefined, ator: p.sessao.ctx.ator.tipo }))
    if (erro.status === 403 || erro.status === 422) eventoId = await registrarFalha(sql, p, erro).catch((x) => (console.error('[heild] evento de falha não gravou:', x), undefined))
    if (erro.status === 500) console.error('[heild] erro interno:', e)
    return { status: erro.status, corpo: erro.corpo(eventoId) }
  }
}

/** Roda a operação no banco do pedido; carrega o que ela pedir e roda de novo (sem efeito até o fim). */
export async function rodar(tx: Tx, bs: BancoServidor, p: Pedido): Promise<unknown> {
  await prepararOperacao(tx, bs, p)
  bs.decisao = p.aprovacaoId && p.aprovadas?.length ? { cartao_id: p.aprovacaoId, ferramentas: new Set(p.aprovadas) } : null
  for (let i = 0; i < MAX_TENTATIVAS; i++) {
    bs.recomecar()
    try {
      const retorno = comColetorDeJobs((j) => bs.jobs.push(j), () => executarSincrono(bs, p))
      // Escrita vinda de fora (operação genérica ou linhas): as travas do Timesheet.
      if (!p.confiavel) guardarTimesheet(bs, p.sessao.ctx)
      return retorno
    } catch (e) {
      if (!(e instanceof PrecisaCarregar)) throw e
      await carregar(tx, bs, e)
    }
  }
  throw new ErroApi('ERRO_INTERNO', { mensagem: 'A operação pediu dados demais para carregar.' })
}

/** Operação interna só por ferramenta tipada; a que precisa, carrega o seu recorte antes. */
async function prepararOperacao(tx: Tx, bs: BancoServidor, p: Pedido) {
  const ator = p.sessao.ctx.ator
  const usuarioId = ator.tipo === 'pessoa' ? ator.perfil.usuario_id : null
  // A gravação por linhas não tem operação que prepare: o Timesheet trava a pessoa antes das linhas dela.
  if (p.comando.tipo === 'linhas') return prepararLinhasDoTimesheet(tx, p.comando, usuarioId)
  const op = operacoes.get(p.comando.operacao)
  if (!op) return
  if ((op.interna || (op.soNaDemonstracao && !config.demonstracao)) && !p.confiavel) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: 'comando.operacao', mensagem: `${p.comando.operacao} não é aceita por /v1/operacoes: chame a ferramenta tipada.` })
  if (!op.preparar) return
  await op.preparar({ tx, bs, argumentos: p.comando.argumentos, usuarioId, ctx: p.sessao.ctx, validarApenas: p.validarApenas })
}

/**
 * A parte síncrona: os repositórios do app rodam aqui como rodam no navegador. Tudo o
 * que é global (banco, ator, gerador de id, modo de aprovação) é posto e tirado dentro
 * deste bloco síncrono: pedidos concorrentes não se misturam (um processo, um laço).
 */
function executarSincrono(bs: BancoServidor, p: Pedido): unknown {
  // Os ids que a tela gerou, na ordem, por prefixo: a linha gravada fica com o id da otimista.
  // Id que já existe não sobrescreve nada: o `criar` do repositório recusa (ID_EM_USO).
  const filas = new Map<string, string[]>()
  if (p.comando.tipo === 'operacao') {
    for (const { p: prefixo, id } of p.comando.ids) {
      if (!id.startsWith(prefixo)) continue
      filas.set(prefixo, [...(filas.get(prefixo) ?? []), id])
    }
  }
  definirGeradorId((prefixo) => {
    return filas.get(prefixo)?.shift() ?? novoIdPadrao(prefixo)
  })
  definirModoAprovacao(true, p.aprovadas ?? [])
  try {
    return comBanco(bs, () =>
      comoAtor(p.sessao.ctx, () => {
        const c = p.comando
        if (c.tipo === 'linhas') return aplicarLinhas(bs, p.sessao.ctx, c)
        const op = operacoes.get(c.operacao)
        if (!op) throw new ErroApi('OPERACAO_DESCONHECIDA', { campo: 'comando.operacao', mensagem: `Não existe a operação ${c.operacao}.` })
        const args = p.confiavel ? c.argumentos : limparArgumentos(op, c.argumentos)
        const fn = (op.repositorio as unknown as Record<string, (...a: unknown[]) => unknown>)[op.metodo]
        return fn.apply(op.repositorio, args)
      }),
    )
  } finally {
    definirGeradorId(null)
    definirModoAprovacao(false)
  }
}

async function carregar(tx: Tx, bs: BancoServidor, e: PrecisaCarregar) {
  const colunas = await colunasDe(tx)
  if (!colunas.has(e.tabela)) throw new ErroApi('TABELA_SEM_REGRA', { campo: e.tabela, mensagem: `A tabela ${e.tabela} não existe no banco.` })
  if (e.espiadas) {
    const linhas = new Map((await tx`select * from ${tx(e.tabela)} where id = any(${[...e.espiadas]})`).map((l) => [l.id as string, paraJson(l) as unknown as Registro]))
    for (const id of e.espiadas) bs.carregarEspiada(e.tabela, id, linhas.get(id))
  } else if (e.id !== undefined) {
    // A linha que a operação vai mexer fica travada até o fim da transação. Tabela só de
    // inserção (sem política de update) não aceita FOR UPDATE sob RLS: lá a leitura é simples.
    const [linha] = SO_INSERCAO.has(e.tabela)
      ? await tx`select * from ${tx(e.tabela)} where id = ${e.id}`
      : await tx`select * from ${tx(e.tabela)} where id = ${e.id} for update`
    bs.carregarLinha(e.tabela, e.id, linha ? (paraJson(linha) as unknown as Registro) : undefined)
  } else if (e.contagem) {
    const { igual, em, entre, nulas = [] } = e.contagem
    for (const c of [...Object.keys(igual), em.coluna, ...(entre ? [entre.coluna] : []), ...nulas]) if (!colunas.get(e.tabela)!.has(c)) throw new ErroApi('ERRO_INTERNO', { mensagem: `Contagem em coluna inexistente: ${c}` })
    let onde = tx`${tx(em.coluna)} = any(${em.valores})`
    if (entre) onde = tx`${onde} and ${tx(entre.coluna)} >= ${entre.de} and ${tx(entre.coluna)} < ${entre.ate}`
    for (const [c, v] of Object.entries(igual)) onde = tx`${onde} and ${tx(c)} = ${v}`
    for (const c of nulas) onde = tx`${onde} and ${tx(c)} is null`
    if (e.limite !== undefined) {
      // Filtra antes de ordenar: com `order by id limit`, um valor raro faz o banco varrer o escritório pela chave.
      bs.carregarAchados(e.tabela, e.contagem, e.limite, (await tx`with a as materialized (select id from ${tx(e.tabela)} where ${onde}) select id from a order by id limit ${e.limite}`).map((l) => String(l.id)))
      return
    }
    const [n] = await tx`select count(*)::int as n from ${tx(e.tabela)} where ${onde}`
    bs.carregarContagem(e.tabela, e.contagem, n!.n)
  } else if (e.filtro) {
    if (!colunas.get(e.tabela)!.has(e.filtro.coluna)) throw new ErroApi('ERRO_INTERNO', { mensagem: `Filtro em coluna inexistente: ${e.filtro.coluna}` })
    const linhas = await tx`select * from ${tx(e.tabela)} where ${tx(e.filtro.coluna)} = ${e.filtro.valor} order by id limit ${TETO_FILTRO + 1} for update`
    if (linhas.length > TETO_FILTRO) throw new ErroApi('REGRA_DE_NEGOCIO', { mensagem: `Há mais de ${TETO_FILTRO} registros de ${e.tabela} para esta operação: resolva em partes.` })
    bs.carregarFiltro(e.tabela, e.filtro, linhas.map((l) => paraJson(l) as unknown as Registro))
  } else {
    const linhas = await tx`select * from ${tx(e.tabela)} order by ordem nulls last, criado_em, id`
    bs.carregarTabela(e.tabela, linhas.map((l) => paraJson(l) as unknown as Registro))
  }
}

export interface Aplicado {
  linhas: Record<string, Record<string, unknown>[]>
  removidas: Record<string, string[]>
  eventos: string[]
  versao: number | null
}

/** As horas que voltam a quem escreveu ou decidiu seguem a restrição do custo, como a sincronização. */
export async function restringirCusto(tx: Tx, sessao: Sessao, linhas: Aplicado['linhas']) {
  if (!linhas.sessao_trabalho?.some((l) => l.custo)) return
  const escopo = await escopoDaSessao(tx, sessao)
  linhas.sessao_trabalho = linhas.sessao_trabalho.map((l) => projetarLinha(escopo, 'sessao_trabalho', l as Registro & Record<string, unknown>))
}

/**
 * As linhas da resposta, sem o campo que a conta não pode ver, como no `sincronizar`. À pessoa do cliente
 * só vão as linhas que ela lê: o que a ação dela mexeu por dentro (o cartão, a trilha) não volta.
 */
export const comoAContaVe = (p: Pick<Pedido, 'sessao'>, linhas: Aplicado['linhas']): Aplicado['linhas'] => {
  const escopo = { ctx: p.sessao.ctx }
  const cliente = p.sessao.ctx.ator.tipo === 'pessoa_cliente'
  return Object.fromEntries(
    Object.entries(linhas)
      .map(([t, ls]) => [t, (ls as (Registro & Record<string, unknown>)[]).filter((l) => !cliente || podeLerLinha(escopo, t as NomeTabela, l)).map((l) => projetarLinha(escopo, t as NomeTabela, l))] as const)
      .filter(([, ls]) => !cliente || ls.length),
  )
}

/** O id do evento só volta a quem pode ler o evento: à pessoa do cliente, a trilha não vai. */
export function eventosQueLe(p: Pick<Pedido, 'sessao'>, a: Aplicado): { eventos: string[]; evento_id: string | null } {
  const lidos = new Set(((a.linhas.evento ?? []) as (Registro & Record<string, unknown>)[]).filter((l) => podeLerLinha({ ctx: p.sessao.ctx }, 'evento', l)).map((l) => l.id))
  const eventos = a.eventos.filter((id) => lidos.has(id))
  return { eventos, evento_id: eventos.at(-1) ?? null }
}

/**
 * O histórico segue a conversa transferida (`conversa_anterior_id`): só liga a anterior quem já a lê.
 * Sem isto, criar uma conversa no próprio setor abriria a de outro.
 */
async function conferirConversaAnterior(tx: Tx, bs: BancoServidor, p: Pedido) {
  for (const e of bs.escritas) {
    const anterior = e.tabela === 'conversa' ? (e.linha as { conversa_anterior_id?: string | null } | null)?.conversa_anterior_id : null
    if (!anterior || (bs.antes('conversa', e.id) as { conversa_anterior_id?: string | null } | undefined)?.conversa_anterior_id === anterior) continue
    const [c] = await tx`select id, setor_id, cliente_id from conversa where id = ${anterior}`
    if (!c || !podeLerLinha({ ctx: p.sessao.ctx }, 'conversa', c as unknown as Registro & Record<string, unknown>)) throw new ErroApi('NAO_ENCONTRADO', { campo: 'conversa_anterior_id', mensagem: `Não encontrei a conversa ${anterior}.` })
  }
}

type MensagemDoIntegrante = Registro & { sessao_chave?: string; autor_tipo?: string; extras?: Record<string, unknown> | null }
/**
 * A mensagem fica na conversa em que nasceu. A conversa com o Assistente é de quem a escreve: o dono vem da
 * sessão e não muda, e só ele a lê e a altera. (Fora da demonstração, nenhuma porta escreve nesta tabela.)
 */
async function conferirMensagem(tx: Tx, antes: Registro | undefined, linha: Registro, ctx: Contexto) {
  const l = linha as MensagemDoIntegrante
  const era = antes as MensagemDoIntegrante | undefined
  if (era) {
    const integrantes = new Map((await tx`select id, setor from integrante`).map((i) => [String(i.id), String(i.setor)]))
    // Na demonstração, o motor simulado termina de escrever a fala do integrante na sessão de quem estiver na tela.
    const doMotorSimulado = config.demonstracao && era.sessao_chave?.startsWith('time:') && era.autor_tipo === 'integrante'
    if (!doMotorSimulado && !podeLerLinha({ ctx, integrantes }, 'mensagem_integrante', era as never)) throw new ErroApi('NAO_ENCONTRADO', { campo: 'mensagem_integrante', mensagem: `Não encontrei a mensagem ${linha.id}.` })
    if (era.sessao_chave !== l.sessao_chave) throw new ErroApi('IMUTAVEL', { campo: 'mensagem_integrante.sessao_chave', mensagem: 'A mensagem não muda de conversa.' })
  }
  if (l.sessao_chave != null && typeof l.sessao_chave !== 'string') throw new ErroApi('ENTRADA_INVALIDA', { campo: 'mensagem_integrante.sessao_chave', mensagem: 'A conversa da mensagem é um texto.' })
  if (!l.sessao_chave?.startsWith('assistente:')) return
  const dono = era?.extras?.dono_id
  const quem = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : ctx.ator.tipo === 'integrante' ? (ctx.ator.dono?.usuario_id ?? null) : null
  l.extras = { ...l.extras, dono_id: dono ?? quem }
}

/** Quem não vê o honorário copia a versão do perfil sem ele: a nova fica com o da anterior, em vez de perdê-lo. */
async function manterHonorario(tx: Tx, linha: Registro, ctx: Contexto) {
  const v = linha as Registro & { cliente_id: string; honorario?: unknown }
  if (v.honorario != null) return
  const [era] = await tx`select * from versao_perfil where cliente_id = ${v.cliente_id} and id <> ${v.id} and honorario is not null order by vigente_de desc, criado_em desc limit 1`
  if (!era) return
  const l = paraJson(era) as Registro & Record<string, unknown>
  if (projetarLinha({ ctx }, 'versao_perfil', l).honorario == null) v.honorario = l.honorario
}

type ConversaInterna = Registro & { tipo?: string; criada_por?: string | null }
const quemE = (ctx: Contexto) => (ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : ctx.ator.tipo === 'integrante' ? (ctx.ator.dono?.usuario_id ?? null) : null)

/** Quem criou a conversa interna é quem está na sessão, e não muda: é o que deixa chamar os primeiros participantes. */
function conferirConversaInterna(antes: Registro | undefined, linha: Registro, ctx: Contexto) {
  if (ctx.ator.tipo === 'sistema') return
  const [era, l] = [antes as ConversaInterna | undefined, linha as ConversaInterna]
  if (era ? (era.criada_por ?? null) !== (l.criada_por ?? null) || era.tipo !== l.tipo : !!l.criada_por && l.criada_por !== quemE(ctx)) throw new ErroApi('IMUTAVEL', { campo: 'conversa_interna.criada_por', mensagem: 'Quem criou a conversa e o tipo dela não mudam.' })
}

/**
 * Quem põe alguém numa conversa interna privada é quem a criou ou já está nela, e a pessoal é só dos dois.
 * O canal é de todos: entrar nele não abre nada. Sair, cada um sai; quem está na conversa tira outro.
 */
async function conferirParticipacao(tx: Tx, bs: BancoServidor, antes: Registro | undefined, linha: Registro, ctx: Contexto) {
  if (ctx.ator.tipo === 'sistema') return
  type P = Registro & { conversa_interna_id: string; usuario_id: string; saiu_em?: string | null }
  const [era, p] = [antes as P | undefined, linha as P]
  const recusar = (mensagem: string): never => {
    throw new ErroApi('NEGADO', { campo: 'participacao', mensagem })
  }
  if (era && (era.conversa_interna_id !== p.conversa_interna_id || era.usuario_id !== p.usuario_id)) throw new ErroApi('IMUTAVEL', { campo: 'participacao', mensagem: 'A participação não muda de conversa nem de pessoa.' })
  const nova = bs.escritas.find((e) => e.tabela === 'conversa_interna' && e.id === p.conversa_interna_id && !bs.antes('conversa_interna', e.id))?.linha as ConversaInterna | undefined
  const [c] = nova ? [nova] : ((await tx`select id, tipo, criada_por from conversa_interna where id = ${p.conversa_interna_id}`) as unknown as ConversaInterna[])
  if (!c) return recusar('Essa conversa não existe.')
  if (c.tipo === 'canal_geral' || c.tipo === 'canal_setor') return
  const eu = quemE(ctx)
  const outras = (await tx`select id, usuario_id, saiu_em from participacao where conversa_interna_id = ${c.id}`) as unknown as P[]
  const naConversa = outras.some((o) => o.usuario_id === eu && !o.saiu_em)
  if (era && p.saiu_em && p.usuario_id === eu) return
  // Na pessoal, quem saiu pode voltar: ela continua sendo dos mesmos dois.
  if (c.tipo === 'pessoal' && era && p.usuario_id === eu) return
  if (!eu || (c.criada_por !== eu && !naConversa)) recusar('Só quem participa da conversa chama outra pessoa para ela.')
  if (c.tipo === 'pessoal' && new Set([...outras.map((o) => o.usuario_id), ...bs.escritas.filter((e) => e.tabela === 'participacao' && (e.linha as P | null)?.conversa_interna_id === c.id).map((e) => (e.linha as P).usuario_id)]).size > 2) recusar('A conversa pessoal é só das duas pessoas: para chamar mais gente, crie um grupo.')
}

/** O estado de tela é do escritório, menos a cópia da conversa com o Assistente (só do dono). O app do cliente só mexe no que é dele (`s10:`). */
function conferirTela(linha: Registro, ctx: Contexto) {
  if (ctx.ator.tipo === 'sistema') return
  const pode = ctx.ator.tipo === 'pessoa_cliente' ? linha.id.startsWith('s10:') : podeLerLinha({ ctx }, 'registro_tela', linha as never)
  if (!pode) throw new ErroApi('NEGADO', { campo: 'registro_tela', mensagem: 'Este estado de tela não é seu.' })
}

type Escrita = { tabela: NomeTabela; id: string; linha: Registro | null }

/** A última escrita de cada (tabela, id) vale; a ordem é a da primeira. */
function escritasFinais(bs: BancoServidor): Escrita[] {
  const finais = new Map<string, Escrita>()
  for (const e of bs.escritas) {
    const k = `${e.tabela}\u0000${e.id}`
    if (finais.has(k)) finais.delete(k)
    finais.set(k, e)
  }
  return [...finais.values()]
}

/** A operação que decide um cartão, quando o pedido é uma delas. */
const decisaoDe = (p: Pedido) => (p.comando.tipo === 'operacao' && decideCartao(p.comando.operacao) ? p.comando.operacao : null)

/** O que o servidor confere em cada linha, antes de gravar a primeira. `validar_apenas` passa pela mesma conferência. */
async function conferirEscritas(tx: Tx, bs: BancoServidor, p: Pedido, finais: Escrita[], cartaoInterno = false) {
  const ctx = p.sessao.ctx
  await conferirConversaAnterior(tx, bs, p)
  await conferirCliente(tx, bs, ctx, finais)
  for (const { tabela, id, linha } of finais) {
    const antes = bs.antes(tabela, id)
    if (tabela === 'cartao_aprovacao') {
      if (linha) protegerCartao(antes as unknown as Record<string, unknown> | undefined, linha as unknown as Record<string, unknown>, { ctx, decide: decisaoDe(p), interno: cartaoInterno, daAcao: p.aprovacaoId ?? null })
      else if (antes) throw new ErroApi('IMUTAVEL', { campo: `cartao_aprovacao.${id}`, mensagem: 'O cartão de aprovação não se apaga.' })
    }
    if (tabela === 'mensagem_integrante' && linha) await conferirMensagem(tx, antes, linha, ctx)
    if (tabela === 'versao_perfil' && linha && !antes) await manterHonorario(tx, linha, ctx)
    if (tabela === 'participacao' && linha) await conferirParticipacao(tx, bs, antes, linha, ctx)
    if (tabela === 'conversa_interna' && linha) conferirConversaInterna(antes, linha, ctx)
    if (tabela === 'registro_tela') conferirTela(antes ?? linha!, ctx)
  }
}

/** Grava o que a operação fez, na ordem: linhas (inserir, atualizar com a versão lida, excluir) e depois os eventos na cadeia. */
/**
 * O repositório já recusa tirar o último Administrador. Aqui é para dois que saem ao mesmo tempo: cada um
 * ainda via o outro. Com a trava, o segundo confere depois de o primeiro confirmar.
 */
async function exigirAdministrador(tx: Tx, escritorioId: string) {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`administrador:${escritorioId}`}, 0))`
  const [um] = await tx`select 1 from usuario where papel = 'administrador' and situacao = 'ativo' and arquivado_em is null limit 1`
  if (!um) throw new ErroApi('REGRA_DE_NEGOCIO', { mensagem: SEM_ADMINISTRADOR })
}

/**
 * Toda mensagem do cliente gravada por aqui passa pela entrada única do CRM (BE-E6), que cuida do status, da prévia,
 * da hora, das não lidas e do aviso a quem atende, como na do WhatsApp e na do e-mail: a operação ou a ferramenta só grava a mensagem.
 * A conversa a que o próprio pedido dá outro status (o escritório que a encerra) fica como veio.
 */
async function aoChegarDoCliente(tx: Tx, bs: BancoServidor, p: Pedido, finais: Escrita[], r: Aplicado, eventos: Registro[]) {
  type C = { status: string; extras?: unknown } | undefined
  type M = { id: string; conversa_id: string; direcao: string; autor_tipo: string }
  const chegaram = new Map<string, string[]>()
  for (const e of finais) {
    const m = e.tabela === 'mensagem' && !bs.antes('mensagem', e.id) ? (e.linha as unknown as M | null) : null
    if (m?.direcao === 'entrada' && m.autor_tipo === 'pessoa') chegaram.set(m.conversa_id, [...(chegaram.get(m.conversa_id) ?? []), m.id])
  }
  for (const [id, mensagem_ids] of chegaram) {
    const escrita = finais.find((e) => e.tabela === 'conversa' && e.id === id)
    const antes = bs.antes('conversa', id) as unknown as C
    const nasceu = Boolean(escrita && !antes)
    const [era] = antes ? [antes] : await tx`select status from conversa where id = ${id}`
    const nova = (escrita?.linha as unknown as C)?.status
    if (!era || (!nasceu && nova && nova !== era.status && nova !== 'nova' && nova !== 'em_atendimento')) continue
    const x = await chegouPeloApp(tx, { conversa_id: id, mensagem_ids, antes: nasceu ? null : { status: era.status, ...(escrita ? { nao_lidas: naoLidasDe(antes?.extras) } : {}) } })
    if (!x) continue
    // A resposta leva as linhas como ficaram: a conversa e, se o assunto já tinha sido transferido, a mensagem na que continua dele.
    for (const [t, mudadas] of [['conversa', x.conversas], ['mensagem', x.mensagens]] as const) {
      for (const y of mudadas.map(paraJson)) {
        r.linhas[t] = [...(r.linhas[t] ?? []).filter((o) => o.id !== y.id), y]
        r.versao = Math.max(r.versao ?? 0, Number(y.versao_linha))
      }
    }
    if (!x.reaberta) continue
    bs.transacao((t) => registrarEvento(t, p.sessao.ctx, { nome: 'conversa.reabrir', ferramenta: 'conversa.reabrir', texto: 'Conversa reaberta por mensagem nova', setor_id: x.conversa.setor_id as string, cliente_id: (x.conversa.cliente_id as string | null) ?? null, resultado_ref: String(x.conversa.id), visivel_na_linha_do_tempo: false }))
    eventos.push(bs.escritas.at(-1)!.linha!)
  }
}

export async function aplicar(tx: Tx, bs: BancoServidor, p: Pedido, cartaoInterno = false): Promise<Aplicado> {
  const esc = p.sessao.claims.escritorio_id
  const finais = escritasFinais(bs)
  await conferirEscritas(tx, bs, p, finais, cartaoInterno)
  const colunas = await colunasDe(tx)
  const r: Aplicado = { linhas: {}, removidas: {}, eventos: [], versao: null }
  const anotar = (t: string, l: Record<string, unknown>) => {
    ;(r.linhas[t] ??= []).push(l)
    const v = Number(l.versao_linha)
    if (Number.isFinite(v)) r.versao = Math.max(r.versao ?? 0, v)
  }
  const eventos: Registro[] = []
  // O banco também recusa mudar o estado do cartão fora da decisão (gatilho `cartao_so_pela_decisao`).
  const comCartao = finais.some((e) => e.tabela === 'cartao_aprovacao')
  if (comCartao) await tx`select set_config('heild.cartao', ${decisaoDe(p) || cartaoInterno ? 'decisao' : 'fechado'}, true)`
  for (const { tabela, id, linha } of finais) {
    const antes = bs.antes(tabela, id)
    if (tabela === 'evento') {
      if (antes) throw new ErroApi('IMUTAVEL', { campo: `evento.${id}`, mensagem: 'O registro de eventos é imutável: correção é um evento novo (5.2).' })
      if (linha) eventos.push(linha)
      continue
    }
    const cols = colunas.get(tabela)
    if (!cols) throw new ErroApi('TABELA_SEM_REGRA', { campo: tabela })
    if (!linha) {
      if (!antes) continue
      const apagadas = await tx`delete from ${tx(tabela)} where escritorio_id = ${esc} and id = ${id} and versao_linha = ${(antes as unknown as { versao_linha: number }).versao_linha} returning id`
      if (!apagadas.length) throw new ErroApi('VERSAO_DESATUALIZADA', { campo: `${tabela}.${id}`, detalhes: { tabela, id } })
      const [saida] = await tx`insert into remocao (escritorio_id, tabela, id, cliente_id) values (${esc}, ${tabela}, ${id}, ${(antes as { cliente_id?: string | null }).cliente_id ?? null}) returning versao_linha`
      r.versao = Math.max(r.versao ?? 0, Number(saida!.versao_linha))
      ;(r.removidas[tabela] ??= []).push(id)
      continue
    }
    const pronta = prepararLinha(tx, tabela, linha, cols, esc)
    if (!antes) {
      const [nova] = await tx`insert into ${tx(tabela)} ${tx(pronta.valores, pronta.colunas)} returning *`
      anotar(tabela, paraJson(nova))
    } else {
      const mudou = pronta.colunas.filter((c) => c !== 'id' && c !== 'escritorio_id' && c !== 'criado_em' && canonizar((antes as unknown as Record<string, unknown>)[c] ?? null) !== canonizar((linha as unknown as Record<string, unknown>)[c] ?? null))
      if (!mudou.length) continue
      const [nova] = await tx`update ${tx(tabela)} set ${tx(pronta.valores, mudou)} where escritorio_id = ${esc} and id = ${id} and versao_linha = ${(antes as unknown as { versao_linha: number }).versao_linha} returning *`
      if (!nova) throw new ErroApi('VERSAO_DESATUALIZADA', { campo: `${tabela}.${id}`, detalhes: { tabela, id } })
      anotar(tabela, paraJson(nova))
    }
  }
  if (comCartao) await tx`select set_config('heild.cartao', '', true)`
  for (const c of bs.cancelamentos) for (const l of await cancelarCartoesDoSistema(tx, esc, c.cartao_ids, c.motivo)) anotar('cartao_aprovacao', l)
  await aoChegarDoCliente(tx, bs, p, finais, r, eventos)
  if (finais.some((e) => e.tabela === 'usuario' && bs.antes('usuario', e.id))) await exigirAdministrador(tx, esc)
  // Jobs pedidos pelo efeito: na mesma transação (encaixe da B2; ver jobs.ts).
  await enfileirarNaTransacao(tx, bs.jobs)
  if (eventos.length) {
    sanearEventos(eventos, p.sessao.ctx)
    const gravados = await gravarEventos(tx, esc, eventos, { sessao_auth_id: p.sessao.claims.sid, idempotencia_chave: p.chave, aprovacao_id: p.aprovacaoId ?? null })
    for (const g of gravados) {
      anotar('evento', g)
      r.eventos.push(String(g.id))
    }
    // Os gatilhos da B2 veem também os eventos das telas, na mesma transação.
    await despacharEventos(tx, esc, gravados)
  }
  return r
}

/**
 * As linhas que o pedido leu uma a uma, com a versão de cada uma: se alguma mudar até a
 * decisão, aprovar recusa e pede um cartão novo (o estado em que o integrante pediu não vale mais).
 */
function versoesLidas(bs: BancoServidor, registro?: { tabela: string; id?: string }): Record<string, Record<string, number>> {
  const r: Record<string, Record<string, number>> = {}
  // A linha que a operação ia mudar entra mesmo se a tabela foi lida inteira (criar não tem versão).
  const alvo = registro?.id ? (bs.base.get(registro.tabela as NomeTabela)?.get(registro.id) as unknown as Record<string, unknown> | undefined) : undefined
  if (registro?.id && typeof alvo?.versao_linha === 'number') (r[registro.tabela] ??= {})[registro.id] = alvo.versao_linha
  for (const [tabela, linhas] of bs.base) {
    if (bs.completas.has(tabela)) continue
    for (const [id, l] of linhas) {
      const v = (l as unknown as Record<string, unknown> | undefined)?.versao_linha
      if (typeof v === 'number') (r[tabela] ??= {})[id] = v
    }
  }
  return r
}

/** O que quem aprova pode corrigir: o que a ferramenta tipada pedida declara, nela ou no catálogo, ou, sem ela, a do cartão. */
export const editaveisDoPedido = (rotulo: string, entrada: unknown, ferramenta: string): string[] => {
  const t = entrada ? ferramentaTipada(rotulo) : undefined
  return (t?.tipo === 'escrita' ? t.editaveis : undefined) ?? catalogo.find((x) => x.nome === (t ? rotulo : ferramenta))?.editaveis ?? []
}

/** Proposta que não veio de um integrante (MCP aberto): o que muda no cartão. */
export interface CartaoDeFora {
  resumo_humano: string
  usuario_id: string
  extras: Record<string, unknown>
}

/**
 * Quem decide o cartão. Integrante: o dono dele (que o `autorizar` já conferiu), salvo se a regra pede outra
 * pessoa quando o próprio dono faz a ação: aí vale a mesma alçada, com o dono fora. Pessoa, sistema,
 * integrante sem dono ou operação com alçada: quem o `autorizar` deixa usar a ferramenta e tem a
 * alçada pedida (sem ela: Gestor do setor ou Administrador, nunca quem pediu). A operação que deixa quem
 * pediu decidir diz isso na alçada (`quem_pede_decide`), e vale também para o dono. Ninguém: recusa, em
 * vez de um cartão que pessoa alguma poderia decidir.
 */
async function quemDecide(tx: Tx, p: Pedido, e: ErroAprovacao): Promise<{ pode_aprovar: string[]; alcada?: Alcada }> {
  const ator = p.sessao.ctx.ator
  const dono = ator.tipo === 'integrante' ? ator.dono : null
  if (dono && !(e instanceof ErroAlcada)) {
    const d = autorizar({ ...p.sessao.ctx, ator: { tipo: 'pessoa', perfil: dono } }, e.ferramenta, e.alvo)
    if (!d.permitido || !d.aprovacao) return { pode_aprovar: [dono.usuario_id] }
  }
  const quemPediu = ator.tipo === 'pessoa' ? ator.perfil : dono
  const alcada: Alcada = e instanceof ErroAlcada ? e.alcada.quem_pede_decide ? e.alcada : { ...e.alcada, fora: [...new Set([...e.alcada.fora, ...(dono ? [dono.usuario_id] : [])])] } : { papel_minimo: 'gestor', fora: quemPediu ? [quemPediu.usuario_id] : [] }
  const f = ferramentaDoCatalogo(e.ferramenta)
  const pode_aprovar = (await carregarPerfis(tx, { cliente_id: e.alvo.cliente_id })).filter((x) => podeAprovar(x, f, e.alvo, alcada)).map((x) => x.usuario_id)
  if (!pode_aprovar.length) {
    const quem = alcada.papel_minimo === 'administrador' ? 'um Administrador' : 'um Administrador ou um Gestor do setor'
    throw new ErroApi('SEM_APROVADOR', {
      ferramenta: e.ferramenta,
      mensagem: `Isto precisa da aprovação de ${quem}${alcada.fora.length ? ', que não seja quem pediu, lançou ou já aprovou' : ''}, e não há ninguém ativo assim no escritório. Dê o papel ou o setor a outra pessoa em Configurações e peça de novo.`,
      detalhes: { papel_minimo: alcada.papel_minimo, nao_podem: alcada.fora },
    })
  }
  return { pode_aprovar, alcada }
}

/** O pedido que o sistema faz de uma operação (a régua): sem pessoa, integrante nem chave. Usado para pedir o cartão e para conferir o resumo dele. */
export function pedidoDoSistema(escritorio_id: string, operacao: string, entrada: unknown, nome: string): Pedido {
  const ctx: Contexto = { ator: { tipo: 'sistema', nome }, origem: 'job' }
  return {
    sessao: { claims: { sub: 'sistema', escritorio_id, tipo: 'equipe', sid: 'fila' }, perfil: null, ctx },
    comando: { tipo: 'operacao', operacao, argumentos: [entrada], ids: [] },
    chave: null,
    validarApenas: false,
    rotulo: operacao.replace(/^financeiro\./, ''),
    confiavel: true,
    entradaOriginal: entrada,
  }
}

/**
 * Algo pede a aprovação de uma pessoa: vira cartão (Fundações 3.3, 6.4), para o dono do integrante
 * ou para quem tem alçada. O cartão sai assinado (assinatura.ts) e guarda o comando exato, a entrada da ferramenta
 * tipada (para editar antes de aprovar), as versões das linhas lidas e a alçada, conferida de novo
 * na decisão.
 */
export async function pedirAprovacao(tx: Tx, p: Pedido, e: ErroAprovacao, lido?: BancoServidor, deFora?: CartaoDeFora): Promise<Resultado> {
  const esc = p.sessao.claims.escritorio_id
  const ator = p.sessao.ctx.ator
  const dono = deFora ? deFora.usuario_id : ator.tipo === 'integrante' ? (ator.dono?.usuario_id ?? null) : null
  const { pode_aprovar, alcada }: { pode_aprovar: string[]; alcada?: Alcada } = deFora ? { pode_aprovar: [deFora.usuario_id] } : await quemDecide(tx, p, e)
  const bs = new BancoServidor(esc)
  // Pedido do sistema (a régua) atravessa o fim de semana; o de quem está trabalhando vale 48 horas.
  const expira = new Date(agora().getTime() + (ator.tipo === 'sistema' ? 120 : 48) * 3600_000).toISOString()
  const resumo = deFora ? deFora.resumo_humano : e instanceof ErroAlcada ? e.resumo : e.acao ? `${nomeDoAtor(ator)} quer ${e.acao}` : `${nomeDoAtor(ator)} quer usar ${e.ferramenta}: ${p.rotulo}`
  let cartao: Registro | undefined
  for (let i = 0; i < MAX_TENTATIVAS && !cartao; i++) {
    bs.recomecar()
    try {
      cartao = comBanco(bs, () =>
        repos.cartoes.criar(
          {
            ferramenta: e.ferramenta,
            argumentos: {
              rotulo: p.rotulo,
              comando: p.comando,
              alvo: lido ? alvoDaAcao(lido, e.ferramenta, e) : e.alvo,
              confiavel: p.confiavel,
              ...(p.confiavel ? { entrada: p.entradaOriginal } : {}),
              ...(p.texto !== undefined ? { texto: p.texto } : {}),
              versoes: lido ? versoesLidas(lido, e.registro) : {},
              ...(alcada ? { alcada } : {}),
              ...(e instanceof ErroAlcada ? { executa_como: 'decisor' } : {}),
              // E7-B: o que a operação quer achar igual na hora de aprovar (ex.: o dia em que os encargos foram calculados).
              ...('congelado' in e ? { congelado: e.congelado } : {}),
            },
            resumo_humano: resumo, pedido_por_tipo: ator.tipo === 'pessoa' ? 'usuario' : ator.tipo === 'sistema' ? 'sistema' : 'integrante', pedido_por_id: ator.tipo === 'integrante' ? ator.id : ator.tipo === 'pessoa' ? ator.perfil.usuario_id : null, extras: { ...deFora?.extras, edicao: { editaveis: editaveisDoPedido(p.rotulo, p.confiavel ? p.entradaOriginal : null, e.ferramenta) } }, usuario_dono_id: dono, pode_aprovar, status: 'pendente', expira_em: expira },
          { ctx: p.sessao.ctx, semAutorizar: true, texto: deFora ? resumo : `${nomeDoAtor(ator)} pediu aprovação para ${e.ferramenta}` },
        ),
      )
    } catch (x) {
      if (!(x instanceof PrecisaCarregar)) throw x
      await carregar(tx, bs, x)
    }
  }
  if (!cartao) throw new ErroApi('ERRO_INTERNO')
  // Assinado depois de montado, porque a assinatura cobre o id. `argumentos_hash` é coluna da B2, fora do tipo do wireframe.
  for (const x of bs.escritas) if (x.tabela === 'cartao_aprovacao' && x.linha) Object.assign(x.linha, { argumentos_hash: assinarCartao(esc, x.linha as unknown as Record<string, unknown>) })
  // O evento do cartão registra que a ferramenta ficou aguardando aprovação.
  for (const esc2 of bs.escritas) if (esc2.tabela === 'evento' && esc2.linha) Object.assign(esc2.linha, { resultado: 'aguardando_aprovacao', ferramenta: e.ferramenta })
  const aplicado = await aplicar(tx, bs, p, true)
  const corpo = { resultado: 'aguardando_aprovacao', cartao_id: cartao.id, resumo_humano: resumo, expira_em: expira, linhas: comoAContaVe(p, aplicado.linhas), ...eventosQueLe(p, aplicado) }
  if (p.chave) await tx`update idempotencia set status_http = 202, resposta = ${tx.json(corpo as never)} where escritorio_id = ${esc} and chave = ${p.chave}`
  return { status: 202, corpo }
}

/** Negado e erro de regra também são eventos (AGENTICO 11, "toda chamada vira evento"), numa transação própria. */
async function registrarFalha(sql: Sql, p: Pedido, erro: ErroApi): Promise<string | undefined> {
  const esc = p.sessao.claims.escritorio_id
  return noEscritorio(sql, { sub: p.sessao.claims.sub, escritorio_id: esc }, async (tx) => {
    const bs = new BancoServidor(esc)
    const resultado = erro.negado ? 'negado' : 'erro'
    comBanco(bs, () =>
      bs.transacao((t) =>
        registrarEvento(t, p.sessao.ctx, {
          nome: `${erro.ferramenta ?? p.rotulo}.${resultado}`,
          ferramenta: erro.ferramenta ?? p.rotulo,
          resultado,
          texto: `${nomeDoAtor(p.sessao.ctx.ator)} tentou ${p.rotulo}: ${erro.message}`,
          argumentos_resumo: { codigo: erro.codigo, ...(erro.campo ? { campo: erro.campo } : {}) },
          visivel_na_linha_do_tempo: false,
        }),
      ),
    )
    const eventos = bs.escritas.filter((x) => x.tabela === 'evento' && x.linha).map((x) => x.linha!) as Registro[]
    const [g] = await gravarEventos(tx, esc, eventos, { sessao_auth_id: p.sessao.claims.sid, idempotencia_chave: null })
    return g ? String(g.id) : undefined
  })
}

function contarPorTabela(bs: BancoServidor): Record<string, number> {
  const r: Record<string, number> = {}
  for (const e of bs.escritas) r[e.tabela] = (r[e.tabela] ?? 0) + 1
  return r
}

const RETORNO_MAX = 2000
const PULADOS_MAX = 100

/**
 * O que o lote pulou, do jeito que a tela precisa para avisar: cada item com o código do motivo, e o texto de cada
 * motivo uma vez. Passando do teto, `recusados_a_mais` diz quantos ficaram fora da lista: nunca some calado.
 */
function pulados(v: unknown): { recusados?: { item_id: string; codigo: string; encerrado?: true }[]; motivos?: Record<string, string>; recusados_a_mais?: number } {
  const lista = (v as { recusados?: unknown }).recusados
  if (!Array.isArray(lista)) return {}
  const itens = lista as { item_id?: unknown; motivo?: unknown; encerrado?: boolean }[]
  // Os que só se encerraram não pedem nada da pessoa: se algum fica fora da lista, são eles.
  const abertos = itens.filter((x) => !x.encerrado)
  const naLista = itens.length <= PULADOS_MAX ? itens : [...abertos, ...itens.filter((x) => x.encerrado)].slice(0, PULADOS_MAX)
  const codigos = new Map<string, string>()
  const recusados = naLista.map((x) => {
    const texto = String(x.motivo ?? 'O servidor não aceitou este item.').slice(0, 500)
    const codigo = codigos.get(texto) ?? `m${codigos.size + 1}`
    codigos.set(texto, codigo)
    return { item_id: String(x.item_id), codigo, ...(x.encerrado ? { encerrado: true as const } : {}) }
  })
  const aMais = abertos.length - PULADOS_MAX
  return { recusados, motivos: Object.fromEntries([...codigos].map(([texto, codigo]) => [codigo, texto])), ...(aMais > 0 ? { recusados_a_mais: aMais } : {}) }
}

/**
 * O retorno da operação na resposta. O grande não vai inteiro (as linhas já vão em `linhas`), mas a resposta diz
 * que foi cortado, e o que o lote pulou vai sempre: é por ali que a pessoa fica sabendo.
 */
export function resumirRetorno(v: unknown): unknown {
  if (v === undefined || v === null) return null
  const objeto = typeof v === 'object' && !Array.isArray(v)
  const fora = objeto ? pulados(v) : {}
  if (objeto && 'id' in (v as object)) return { id: (v as { id: unknown }).id, ...fora }
  const texto = JSON.stringify(objeto ? { ...v, recusados: undefined } : v)
  if (texto && texto.length <= RETORNO_MAX) return objeto ? { ...v, ...fora } : v
  return { cortado: true, ...fora }
}

/** Tudo vira ErroApi com código estável. */
export function traduzir(e: unknown): ErroApi {
  if (e instanceof ErroApi) return e
  // O tempo acabou, ou o banco interrompeu a consulta pelo teto dela: a transação voltou inteira.
  if (passouDoTeto(e)) return new ErroApi('SERVICO_INDISPONIVEL', { mensagem: (e instanceof ErroDePrazo ? e : new ErroDePrazo()).message })
  if (e instanceof ErroPermissao) return new ErroApi(codigoDaNegacao(e.message), { mensagem: e.message, ferramenta: e.ferramenta })
  if (e instanceof ErroRegra) return new ErroApi(codigoDaRegra(e.message, e.codigo), { mensagem: e.message, detalhes: (e as { detalhes?: Record<string, unknown> }).detalhes })
  const pg = e as { code?: string; message?: string; constraint_name?: string; column_name?: string; table_name?: string }
  if (pg && typeof pg.code === 'string') {
    const onde = pg.table_name ? `${pg.table_name}${pg.column_name ? `.${pg.column_name}` : pg.constraint_name ? `.${pg.constraint_name}` : ''}` : (pg.constraint_name ?? null)
    if (pg.constraint_name === 'cliente_documento_unico') return new ErroApi('DOCUMENTO_REPETIDO', { campo: 'documento', mensagem: 'Este CNPJ ou CPF já está no cadastro, talvez em um cliente arquivado. O cadastro é um só: use o que existe.' })
    if (pg.code === '23505') return new ErroApi(pg.constraint_name?.endsWith('_pkey') ? 'ID_EM_USO' : 'RESTRICAO_DO_BANCO', { campo: onde, mensagem: `Já existe um registro com esse valor (${pg.constraint_name}).` })
    if (pg.code === '23502') return new ErroApi('CAMPO_OBRIGATORIO', { campo: onde, mensagem: `Falta o campo ${pg.column_name}.` })
    if (pg.code === '23514' || pg.code === '23503') return new ErroApi('RESTRICAO_DO_BANCO', { campo: onde, mensagem: `O banco recusou o valor (${pg.constraint_name}).` })
    if (pg.code === '23001' && pg.constraint_name) return new ErroApi('RESTRICAO_DO_BANCO', { campo: onde, mensagem: `O banco recusou o valor (${pg.constraint_name}).` })
    // Sem restrição nomeada, quem recusou foi um gatilho, de propósito, com o motivo escrito para a pessoa.
    if (pg.code === '23001') return new ErroApi('REGRA_DE_NEGOCIO', { campo: onde, mensagem: pg.message ?? 'O banco recusou a mudança.' })
    if (pg.code === '22P02' || pg.code === '22007' || pg.code === '22008' || pg.code === '22023' || pg.code === '42804') return new ErroApi('ENTRADA_INVALIDA', { campo: onde, mensagem: `Valor em formato errado: ${pg.message}` })
    // Impasse ou trava que não veio a tempo: passa sozinho. É 503, e não 409, para a fila da tela repetir em vez de descartar.
    if (pg.code === '40P01' || pg.code === '55P03') return new ErroApi('SERVICO_INDISPONIVEL', { mensagem: 'Outra gravação acontecia ao mesmo tempo: tente de novo.' })
    // Restrição do Timesheet (migração e7a): as horas que contam de uma pessoa não se sobrepõem.
    if (pg.code === '23P01' && pg.constraint_name === 'e7a_horas_sem_sobreposicao') return new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'Este horário já tem hora confirmada: substitua ou ajuste.' })
    if (pg.code === '23P01' && pg.constraint_name === 'e7a_sem_registro_uma_vez') return new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'Este intervalo já tem uma pergunta "sem registro" aberta.' })
    // Gatilho do Timesheet (migração e7a): competência fechada não muda.
    if (pg.code === 'HE001') return new ErroApi('COMPETENCIA_FECHADA', { mensagem: pg.message })
    if (pg.code === '42501') {
      const m = pg.message ?? ''
      if (m.includes('row-level security')) return new ErroApi('FORA_DO_ESCRITORIO', { mensagem: 'O registro não é do escritório da sessão.' })
      if (m.includes('DELETE')) return new ErroApi('EXCLUSAO_PROIBIDA', { mensagem: m })
      return new ErroApi(m.includes('decidido') ? 'JA_DECIDIDO' : 'IMUTAVEL', { mensagem: m })
    }
  }
  return new ErroApi('ERRO_INTERNO')
}

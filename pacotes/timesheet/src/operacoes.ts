import {
  atividadeTs,
  autorizar,
  contextoAtual,
  ErroPermissao,
  ErroRegra,
  nomeDoAtor,
  novoId,
  registrarEvento,
  repos,
  bancoAtual,
  type Contexto,
  type ConfigTimesheet,
  type NomeTabela,
  type Parte,
  type Registro,
  type SessaoTrabalho,
  exigirCorrigivel,
  exigirItemAberto,
  exigirPeriodoLido, exigirSessaoLida, exigirCronometroParado, aposentarPerguntasDaEdicao, saiuSemResposta,
  type PeriodoLido,
} from '@heild/dominio'
import { randomUUID } from 'node:crypto'
import { agoraDoTimesheet, comAVespera, competenciasFechadas, escritorioDoTimesheet, foraDaJornada, pacoteDe, podeVerCliente, podeVerTarefa, primeiroDiaDerivavel, PULSO_MAIS_ANTIGO_MS, RETENCAO_PULSO_DIAS, SETOR_PADRAO, TETO_MEDIDO_HORAS, travarFechamento, travarPessoa, travarPessoas, type Escritorio_, type Tx, vinculoVigente } from './base.ts'
import { subtrair } from './derivacao.ts'
import { derivarIntegrante, derivarPessoa } from './derivar.ts'
import { competenciaIso, diaLocal, fimDaCompetencia, horaLocal, inicioDaCompetencia, instante, somarDias } from './tempo.ts'

/**
 * As escritas do módulo, como operações do executor (mesma transação: idempotência, permissão,
 * efeito e evento). Onde o wireframe já tem o método no repositório, é ele que roda (a regra é
 * uma só); `preparar` carrega só as linhas que a operação precisa, porque o `criar` e o `listar`
 * do app leem a tabela inteira e a de sessões não cabe na memória.
 */

/** O banco do pedido, visto pelo preparo: dar uma tabela por carregada com um recorte dela. */
export interface BancoPreparavel {
  carregarTabela(tabela: NomeTabela, linhas: Registro[]): void
}

export interface Preparo {
  tx: Tx
  bs: BancoPreparavel
  argumentos: unknown[]
  usuarioId: string | null
  /** Quem age: o preparo caro só roda para quem pode (a recusa de verdade é da parte síncrona). */
  ctx: Contexto
  validarApenas: boolean
}

const pode = (p: Preparo, ferramenta: string) => autorizar(p.ctx, ferramenta, {}).permitido

export interface OperacaoTimesheet {
  nome: string
  executar: (...args: never[]) => unknown
  preparar?: (p: Preparo) => Promise<void>
}

/** O que o preparo calculou para a parte síncrona, presa ao objeto de argumentos do pedido. */
const preparado = new WeakMap<object, unknown>()

const pessoaDoCtx = (ctx: Contexto) => (ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : null)

function exigirPessoa(ctx: Contexto, oque: string): string {
  const u = pessoaDoCtx(ctx)
  if (!u) throw new ErroRegra(`Só uma pessoa pode ${oque}.`)
  return u
}

function exigir(ferramenta: string, alvo: { setor_id?: string | null; cliente_id?: string | null } = {}): Contexto {
  const ctx = contextoAtual()
  const d = autorizar(ctx, ferramenta, alvo)
  if (!d.permitido) throw new ErroPermissao(ferramenta, d.motivo)
  return ctx
}

const agoraIso = () => new Date().toISOString()

/* ---------- preparo ---------- */

/** As sessões e os itens de uma pessoa nos dias dados (o recorte que a operação enxerga). */
async function carregarDias(tx: Tx, bs: BancoPreparavel, usuarioId: string, instantes: string[], fuso: string, extras: string[] = []) {
  await travarPessoa(tx, usuarioId)
  const dias = [...new Set(instantes.map((i) => diaLocal(Date.parse(i), fuso)))]
  const faixas = dias.map((d) => [new Date(instante(somarDias(d, -1), '00:00', fuso)).toISOString(), new Date(instante(somarDias(d, 2), '00:00', fuso)).toISOString()])
  const linhas = new Map<string, Registro>()
  for (const [de, ate] of faixas)
    for (const l of await tx`select * from sessao_trabalho where usuario_dono_id = ${usuarioId} and inicio >= ${de} and inicio < ${ate} for update`) linhas.set(String(l.id), l as unknown as Registro)
  if (extras.length) for (const l of await tx`select * from sessao_trabalho where id in ${tx(extras)} for update`) linhas.set(String(l.id), l as unknown as Registro)
  // Do cronômetro que parou todo em disputa, os pedaços que já voltaram podem estar em outro dia.
  const sem = new Set([...linhas.values()].flatMap((l) => (marcaDe(l as unknown as SessaoTrabalho)?.sem_pedaco ? [String((l as unknown as SessaoTrabalho).extras!.cronometro_id)] : [])))
  if (sem.size) for (const l of await tx`select * from sessao_trabalho where usuario_dono_id = ${usuarioId} and extras ->> 'cronometro_id' in ${tx([...sem])} for update`) linhas.set(String(l.id), l as unknown as Registro)
  bs.carregarTabela('sessao_trabalho', [...linhas.values()])
}

async function prepararSessao(p: Preparo, id: string, outros: string[] = []) {
  const [s] = await p.tx`select usuario_dono_id, inicio from sessao_trabalho where id = ${id}`
  if (!s) return p.bs.carregarTabela('sessao_trabalho', [])
  const e = await escritorioDoTimesheet(p.tx)
  await carregarDias(p.tx, p.bs, String(s.usuario_dono_id), [String(s.inicio), ...outros], e.fuso, [id])
}

/** Para quem confirma sessão, o que fecha junto: as perguntas abertas sobre ela, travadas depois da pessoa. */
async function carregarPerguntas(p: Preparo, sessoes: string[]) {
  const abertas = sessoes.length ? await p.tx`select * from item_confirmacao where sessao_ref_id in ${p.tx(sessoes)} and situacao in ('pendente','marcado') for update` : []
  p.bs.carregarTabela('item_confirmacao', abertas as unknown as Registro[])
}

async function prepararItens(p: Preparo, ids: string[], outros: string[] = []) {
  // A trava da pessoa antes das linhas, na mesma ordem da derivação.
  const donosDosItens = ids.length ? await p.tx`select distinct usuario_id from item_confirmacao where id in ${p.tx(ids)} and usuario_id is not null order by usuario_id` : []
  for (const d of donosDosItens) await travarPessoa(p.tx, String(d.usuario_id))
  const itens = ids.length ? await p.tx`select * from item_confirmacao where id in ${p.tx(ids)} for update` : []
  // As abertas das mesmas pessoas nos mesmos dias: a recusa de um item recalculado diz se há pergunta nova.
  const vizinhos = itens.length
    ? await p.tx`
      select * from item_confirmacao
      where usuario_id in ${p.tx(itens.map((i) => String(i.usuario_id)))} and dia in ${p.tx(itens.map((i) => String(i.dia)))} and situacao in ('pendente','marcado')`
    : []
  p.bs.carregarTabela('item_confirmacao', [...itens, ...vizinhos] as unknown as Registro[])
  if (!itens.length) return p.bs.carregarTabela('sessao_trabalho', [])
  const e = await escritorioDoTimesheet(p.tx)
  const refs = itens.map((i) => i.sessao_ref_id as string | null).filter((x): x is string => !!x)
  const donos = new Map<string, string[]>()
  for (const i of itens) if (i.usuario_id) donos.set(String(i.usuario_id), [...(donos.get(String(i.usuario_id)) ?? []), String(i.inicio)])
  // Quem tomou o lugar da sessão do item diz se o tempo já foi confirmado, esteja em que dia estiver.
  const trocas = refs.length ? await p.tx`select substituida_por from sessao_trabalho where id in ${p.tx(refs)} and substituida_por is not null` : []
  const carregar = [...refs, ...trocas.map((t) => String(t.substituida_por))]
  for (const [u, quando] of donos) await carregarDias(p.tx, p.bs, u, [...quando, ...outros], e.fuso, carregar)
  await carregarPerguntas(p, refs)
}

const arg = <T>(p: Preparo) => p.argumentos[0] as T

/* ---------- confirmação, contestação e revisão ---------- */

const PRAZO_DO_ITEM_MS = 7 * 86_400_000
const duracaoEmTexto = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`)

interface NaoEraEsta {
  sessao_id?: string
  inicio?: string
  fim?: string
  sugestao?: { cliente_id?: string | null; atividade_id?: string | null; tarefa_id?: string | null }
  /** O pedido que veio de outra tela: repetido, não cria outro item. */
  origem_tela?: string
}

interface Alvo_ {
  item_id?: string
  sessao_id?: string
  periodo?: PeriodoLido
}

function umDosDois(a: Alvo_) {
  if (!!a.item_id === !!a.sessao_id) throw new ErroRegra('Diga o item de confirmação (item_id) ou a sessão (sessao_id), um dos dois.')
}

/** O que o banco diz sobre o que a pessoa escolheu: a jornada do escritório, os clientes e as tarefas do recorte dela. */
interface Conferencia {
  e: Escritorio_
  clientes: Set<string>
  /** Tarefa visível → setor dela. */
  tarefas: Map<string, string>
}

async function conferencia(p: Preparo, escolhas: { cliente_id?: string | null; tarefa_id?: string | null }[]): Promise<Conferencia> {
  const e = await escritorioDoTimesheet(p.tx)
  const ids = (campo: 'cliente_id' | 'tarefa_id') => [...new Set(escolhas.map((x) => x[campo]).filter((x): x is string => !!x))]
  const clientes = ids('cliente_id').length ? await p.tx`select id from cliente where id in ${p.tx(ids('cliente_id'))}` : []
  const tarefas = ids('tarefa_id').length ? await p.tx`select id, cliente_id, setor_id from tarefa where id in ${p.tx(ids('tarefa_id'))}` : []
  return {
    e,
    clientes: new Set(clientes.map((c) => String(c.id)).filter((id) => podeVerCliente(p.ctx, id))),
    tarefas: new Map(tarefas.filter((t) => podeVerTarefa(p.ctx, t)).map((t) => [String(t.id), String(t.setor_id)])),
  }
}

/** O setor decide qual Gestor vê o tempo: só vale um dos vínculos da pessoa ou o do próprio trabalho (tarefa, atividade do catálogo, o que já tinha). */
function conferirSetor(ctx: Contexto, setor: string | null | undefined, aceitos: (string | null | undefined)[]) {
  if (!setor || ctx.ator.tipo !== 'pessoa') return
  const { papel, vinculos } = ctx.ator.perfil
  if (papel === 'administrador' || vinculos.some((v) => v.setor === setor) || aceitos.includes(setor)) return
  throw new ErroRegra('O setor precisa ser um dos seus, o da tarefa ou o da atividade.')
}

/** Sessão substituída (confirmada, corrigida ou descartada) não se decide de novo: contaria em dobro. */
function exigirViva(id: string) {
  const s = repos.sessoes.obter(id)
  if (!s) throw new ErroRegra(`Não encontrei a sessão ${id}.`)
  if (s.substituida_por) throw new ErroRegra('Esta sessão já foi substituída.')
  return s
}

function semContestacaoPendente(s: SessaoTrabalho) {
  if (s.contestacao?.status === 'pendente') throw new ErroRegra('Esta sessão está contestada e aguarda o Gestor.')
}

function exigirDePessoa(s: SessaoTrabalho) {
  if (s.ator_tipo !== 'pessoa') throw new ErroRegra('Trabalho de integrante não vira hora de pessoa: revise o cartão do integrante.')
}

/** A contestação recusada, e o que o Gestor mudou depois dela, só o Gestor muda. */
const soDoGestor = (s: SessaoTrabalho) => s.contestacao?.status === 'recusada' || !!(s.contestacao as { so_gestor?: boolean } | null | undefined)?.so_gestor
/** A decisão que trava o horário. A estimativa não é hora de ninguém: mesmo decidida, não trava. */
const decidida = (s: SessaoTrabalho) => soDoGestor(s) && s.confianca !== 'estimada'
/** Em disputa ou decidida assim: não se cobre nem se substitui. */
const disputada = (s: SessaoTrabalho) => s.contestacao?.status === 'pendente' || decidida(s)
/** O que já conta como tempo da pessoa (a estimativa ainda não conta). */
const contado = (s: SessaoTrabalho) => s.confianca !== 'estimada' || (s.origem as string) === 'manual' || disputada(s)

const faixaEm = (e: Escritorio_) => (s: { inicio: string; fim: string }) => `${horaLocal(Date.parse(s.inicio), e.fuso)}–${horaLocal(Date.parse(s.fim), e.fuso)}`

/**
 * O tempo que passa a valer como confirmado segue as regras do lançamento: não se sobrepõe entre as
 * partes, não fica no futuro, tem no máximo 24 h e, sobre o que já conta, a pessoa escolhe (sobre
 * outro confirmado, só substituir). Devolve o que ele cruza.
 */
function conferirPartes(u: string, partes: { inicio: string; fim: string }[], e: Escritorio_, substituida?: string, escolha?: Escolha, detalhar = true): SessaoTrabalho[] {
  const ordenadas = [...partes].sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio))
  const todas = new Map<string, SessaoTrabalho>()
  for (const [i, x] of ordenadas.entries()) {
    const duracao = Date.parse(x.fim) - Date.parse(x.inicio)
    if (duracao <= 0) throw new ErroRegra('O fim precisa ser depois do início.')
    if (duracao > MAXIMO_MS) throw new ErroRegra('Uma sessão tem no máximo 24 horas.')
    naoNoFuturo(x.fim)
    if (i && Date.parse(x.inicio) < Date.parse(ordenadas[i - 1].fim)) throw new ErroRegra('As partes se sobrepõem.')
    for (const s of cruzamentos(u, x.inicio, x.fim, substituida ? [substituida] : []))
      if (contado(s)) todas.set(s.id, s)
  }
  const cruzam = [...todas.values()]
  // Quem decide por outra pessoa não recebe o que há no horário dela (pode ser de outro setor).
  if (cruzam.length && !detalhar) throw new ErroRegra('A correção cruza tempo que a pessoa já tem registrado: recuse e peça o horário certo.')
  conferirCruzamentos(cruzam, escolha, e)
  return cruzam
}

function conferirEscolhas(ctx: Contexto, partes: Parte[], x: Conferencia, atual: { cliente_id?: string | null; tarefa_id?: string | null; setores: (string | null | undefined)[] }) {
  for (const p of partes) {
    if (p.cliente_id && p.cliente_id !== atual.cliente_id && !x.clientes.has(p.cliente_id)) throw new ErroRegra(`Não encontrei o cliente ${p.cliente_id}.`)
    if (p.tarefa_id && p.tarefa_id !== atual.tarefa_id && !x.tarefas.has(p.tarefa_id)) throw new ErroRegra(`Não encontrei a tarefa ${p.tarefa_id}.`)
    conferirSetor(ctx, p.setor_id, [...atual.setores, p.tarefa_id ? x.tarefas.get(p.tarefa_id) : null, atividadeTs(p.atividade_id)?.setor])
  }
}

/**
 * O item só se confirma se o tempo dele ainda não foi resolvido por outro caminho. Devolve o que
 * gravar: as partes pedidas ou, quando o intervalo é maior que o sugerido (sessão longa), só os
 * minutos sugeridos.
 */
function conferirItem(id: string, escolha: 'sugestao' | 'alternativa', partes: Parte[] | undefined, x: Conferencia, sobreposicao?: Escolha, periodo?: PeriodoLido) {
  const item = repos.itensConfirmacao.obter(id)
  if (!item) return { partes, cruzam: [] as SessaoTrabalho[], ref: undefined }
  if (item.usuario_id === pessoaDoCtx(contextoAtual())) {
    exigirItemAberto(item)
    exigirPeriodoLido(item, periodo)
  }
  const ref = item.sessao_ref_id ? repos.sessoes.obter(item.sessao_ref_id) : undefined
  if (ref?.substituida_por) throw new ErroRegra('O tempo deste item já foi resolvido na sessão (confirmada, corrigida ou descartada).')
  if (ref) {
    exigirDePessoa(ref)
    semContestacaoPendente(ref)
    semRecusa(ref)
  }
  const u = item.usuario_id
  if (!u || u !== pessoaDoCtx(contextoAtual())) return { partes, cruzam: [] as SessaoTrabalho[], ref: undefined } // a recusa é do repositório
  if (partes) conferirEscolhas(contextoAtual(), partes, x, { cliente_id: item.sugestao?.cliente_id, tarefa_id: item.sugestao?.tarefa_id, setores: [item.setor_id, ref?.setor_id] })
  const inicio = ref?.inicio ?? item.inicio
  const minutos = item.sugestao?.minutos ?? 15
  const fim = ref?.fim ?? item.fim ?? new Date(Date.parse(inicio) + minutos * 60_000).toISOString()
  let gravar = partes
  let medidas = partes ?? [{ inicio, fim }]
  if (!partes && item.sugestao?.minutos && Date.parse(fim) - Date.parse(inicio) > (minutos + 1) * 60_000) {
    const parte: Parte = {
      inicio,
      fim: new Date(Date.parse(inicio) + minutos * 60_000).toISOString(),
      cliente_id: (escolha === 'alternativa' ? item.alternativa_cliente_id : item.sugestao.cliente_id) ?? null,
      atividade_id: item.sugestao.atividade_id ?? null,
      rotulo: item.sugestao.rotulo ?? 'confirmado',
      tarefa_id: escolha === 'alternativa' ? null : (item.sugestao.tarefa_id ?? null),
      setor_id: item.setor_id ?? ref?.setor_id ?? SETOR_PADRAO,
    }
    gravar = [parte]
    medidas = gravar
  }
  return { partes: gravar, cruzam: conferirPartes(u, medidas, x.e, ref?.id, sobreposicao), ref }
}

const iso = (ms: number) => new Date(ms).toISOString()

/**
 * "Manter as duas": nunca duas contando no mesmo minuto (05, adendo de 23/12). A capturada sai da
 * conta no trecho coberto e fica como registro (`cortada_por_sessao_id`); o que sobra dela, fora
 * dele, segue contando.
 */
function cortar(e: Escritorio_, sessoes: SessaoTrabalho[], novas: { id?: string; inicio: string; fim: string }[], por: string) {
  if (!sessoes.length) return
  const cobertos = novas.map(faixaDaSessao)
  const quando = agoraIso()
  bancoAtual().transacao((tx) =>
    sessoes.forEach((c) => {
      // Quem cortou e qual trecho: só esse trecho pode voltar, e só enquanto não for coberto.
      const cortes: Corte[] = novas.flatMap((n) => {
        const t = comum(faixaDaSessao(c), faixaDaSessao(n))
        return n.id && t ? [{ por: n.id, inicio: iso(t.inicio), fim: iso(t.fim), em: quando }] : []
      })
      tx.gravar('sessao_trabalho', { ...c, substituida_por: por, cortada_por_sessao_id: por, ao_vivo: false, atualizado_em: quando, extras: { ...c.extras, cortes } })
      for (const p of subtrair(faixaDaSessao(c), cobertos)) tx.gravar('sessao_trabalho', pedacoDe(e, c, p, quando))
    }),
  )
}

/** Um trecho de `sessao_trabalho.extras.cortes`: quem cobriu, o quê e quando. */
type Corte = { por: string; inicio: string; fim: string; em: string }
type Faixa = { inicio: number; fim: number }

const faixaDaSessao = (s: { inicio: string; fim: string }): Faixa => ({ inicio: Date.parse(s.inicio), fim: Date.parse(s.fim) })
const comum = (a: Faixa, b: Faixa): Faixa | null => {
  const t = { inicio: Math.max(a.inicio, b.inicio), fim: Math.min(a.fim, b.fim) }
  return t.fim > t.inicio ? t : null
}
const contando = (s: SessaoTrabalho) => s.ator_tipo === 'pessoa' && !s.substituida_por && contado(s)
const cortesDe = (s: SessaoTrabalho) => (s.extras?.cortes as Corte[] | undefined) ?? []
const competenciaDe = (e: Escritorio_, instanteMs: number) => diaLocal(instanteMs, e.fuso).slice(0, 7)

/** Um trecho de uma capturada cortada, como sessão que volta a contar. */
function pedacoDe(e: Escritorio_, s: SessaoTrabalho, p: Faixa, quando: string): SessaoTrabalho {
  const { cortes: _, marca_cronometro: __, registro_de: ___, ...extras } = (s.extras ?? {}) as Record<string, unknown>
  return { ...s, id: `ss-${randomUUID()}`, criado_em: quando, atualizado_em: quando, substituida_por: null, cortada_por_sessao_id: null, extras, inicio: iso(p.inicio), fim: iso(p.fim), ao_vivo: false, fora_da_jornada: foraDaJornada(p.inicio, p.fim, e) }
}

/**
 * O trecho de um cronômetro que estava em disputa quando ele parou: o período do cronômetro e, se
 * a disputa o tomou inteiro (ele não teve pedaço), `sem_pedaco`.
 */
const marcaDe = (s: SessaoTrabalho) => s.extras?.marca_cronometro as { inicio: string; fim: string; sem_pedaco?: boolean } | undefined

/** Os pedaços que ainda contam do cronômetro de uma marca, no período em que ele correu. */
function pedacosVivos(linhas: SessaoTrabalho[], marca: SessaoTrabalho): SessaoTrabalho[] {
  const periodo = faixaDaSessao(marcaDe(marca)!)
  return linhas.filter((s) => s.usuario_dono_id === marca.usuario_dono_id && s.extras?.cronometro_id === marca.extras?.cronometro_id && contando(s) && !!comum(faixaDaSessao(s), periodo))
}

/**
 * O trecho em disputa só volta a um cronômetro que tem pedaço contando na hora da devolução (quem
 * descartou ou levou embora todos não o recebe de volta; se trouxer um, recebe) ou que nunca teve
 * pedaço para perder. A marca não se apaga: a linha dela pode ser de mês fechado.
 */
function cronometroVolta(linhas: SessaoTrabalho[], marca: SessaoTrabalho): boolean {
  if (pedacosVivos(linhas, marca).length) return true
  const id = marca.extras?.cronometro_id
  return !!marcaDe(marca)!.sem_pedaco && !linhas.some((s) => s.extras?.cronometro_id === id && !marcaDe(s) && s.id !== id)
}

/** O primeiro instante, a partir de `ms`, que não está num mês fechado. */
function apartirDoAberto(e: Escritorio_, ms: number): number {
  let t = ms
  while (e.fechadas.has(competenciaDe(e, t))) {
    const [ano, mes] = competenciaDe(e, t).split('-').map(Number)
    t = instante(`${mes === 12 ? ano + 1 : ano}-${String((mes % 12) + 1).padStart(2, '0')}-01`, '00:00', e.fuso)
  }
  return t
}

/**
 * "Manter as duas" só tira a capturada da conta enquanto quem a cobre vale. Se quem cortou é
 * descartado, encurtado, movido ou trocado, o trecho cortado que ficou livre volta, sem depender
 * de derivar de novo (dia além da retenção não se deriva). O que passou a ser coberto por outra
 * sessão fica registrado em nome dela, e volta quando ela sair.
 */
function devolvendo<T>(e: Escritorio_, fazer: () => T): T {
  const b = bancoAtual()
  const linhas = () => b.ler('sessao_trabalho')
  const inicial = linhas().map((s) => ({ ...s }))
  const r = fazer()
  const depois = new Map(linhas().map((s) => [s.id, s]))
  const perdeu = new Map<string, Faixa[]>()
  for (const s of inicial.filter(contando)) {
    const n = depois.get(s.id)
    const resto = subtrair(faixaDaSessao(s), n && contando(n) ? [faixaDaSessao(n)] : [])
    if (resto.length) perdeu.set(s.id, resto)
  }
  if (!perdeu.size) return r
  const quando = agoraIso()
  // A linha de mês fechado não se escreve: a marca dela passa para um registro no mês aberto.
  const registros = new Map(linhas().flatMap((s) => (s.extras?.registro_de ? [[String(s.extras.registro_de), s.id] as const] : [])))
  // Do corte mais novo para o mais antigo: a camada de cima volta antes da que está por baixo dela.
  const afetados = linhas()
    .filter((o) => o.ator_tipo === 'pessoa' && o.substituida_por && o.cortada_por_sessao_id && !registros.has(o.id))
    .flatMap((o) => cortesDe(o).filter((c) => perdeu.has(c.por)).map((c) => ({ id: o.id, c })))
    .sort((x, y) => y.c.em.localeCompare(x.c.em))
  for (const { id, c } of afetados) {
    const o = linhas().find((s) => s.id === (registros.get(id) ?? id))!
    const atual = cortesDe(o).find((x) => x.por === c.por && x.em === c.em && !!comum(faixaDaSessao(x), faixaDaSessao(c)))
    if (!atual) continue
    const cortado = faixaDaSessao(atual)
    const livres = perdeu.get(c.por)!.flatMap((f) => comum(f, cortado) ?? [])
    if (!livres.length) continue
    // Sem pedaço contando, o cronômetro não recebe nada; o que outra sessão cobre ainda é anotado.
    const volta = !marcaDe(o) || cronometroVolta(linhas(), o)
    const herdados: Corte[] = []
    for (const livre of livres) {
      const cobrem = linhas().filter((s) => s.usuario_dono_id === o.usuario_dono_id && contando(s))
      for (const n of cobrem) {
        const t = comum(livre, faixaDaSessao(n))
        if (t) herdados.push({ por: n.id, inicio: iso(t.inicio), fim: iso(t.fim), em: c.em })
      }
      for (const p of volta ? subtrair(livre, cobrem.map(faixaDaSessao)) : []) {
        const trecho = { inicio: apartirDoAberto(e, p.inicio), fim: p.fim }
        if (trecho.fim - trecho.inicio < 60_000) continue
        // O trecho do cronômetro volta como o pedaço vivo mais perto dele está hoje (a pessoa pode ter corrigido).
        const perto = marcaDe(o) ? pedacosVivos(linhas(), o).sort((x, y) => distancia(faixaDaSessao(x), trecho) - distancia(faixaDaSessao(y), trecho))[0] : undefined
        const base = perto ? ({ ...o, ...campos(perto) } as SessaoTrabalho) : o
        b.transacao((tx) => tx.gravar('sessao_trabalho', pedacoDe(e, base, trecho, quando)))
      }
    }
    if (!volta && !herdados.length) continue
    const resto = subtrair(cortado, livres).map((p) => ({ ...atual, inicio: iso(p.inicio), fim: iso(p.fim) }))
    const cortes = [...cortesDe(o).filter((x) => x !== atual), ...resto, ...herdados]
    if (!e.fechadas.has(competenciaDe(e, Date.parse(o.inicio)))) {
      b.transacao((tx) => tx.gravar('sessao_trabalho', { ...o, extras: { ...o.extras, cortes } }))
      continue
    }
    const inicio = apartirDoAberto(e, cortado.inicio)
    if (inicio >= cortado.fim) continue
    const abertos = cortes.flatMap((x) => {
      const de = apartirDoAberto(e, Date.parse(x.inicio))
      return de < Date.parse(x.fim) ? [{ ...x, inicio: iso(de) }] : []
    })
    const registro = { ...o, id: `ss-${randomUUID()}`, criado_em: quando, atualizado_em: quando, inicio: iso(inicio), fim: iso(cortado.fim), substituida_por: c.por, cortada_por_sessao_id: c.por, extras: { ...o.extras, registro_de: id, cortes: abertos } }
    b.transacao((tx) => tx.gravar('sessao_trabalho', registro))
    registros.set(id, registro.id)
  }
  return r
}

const distancia = (a: Faixa, b: Faixa) => Math.max(0, b.inicio - a.fim, a.inicio - b.fim)
const campos = (s: SessaoTrabalho) => {
  const x = s as ComVersoes
  return { cliente_id: x.cliente_id, atividade_id: x.atividade_id, setor_id: x.setor_id, tarefa_id: x.tarefa_id, rotulo: x.rotulo, pacote: x.pacote, faturavel: x.faturavel, descricao: x.descricao }
}

type Revisada = { revisada_em?: string | null; total_revisto_seg?: number }
const totalQueConta = (sessoes: SessaoTrabalho[]) => sessoes.filter((s) => s.confianca !== 'estimada').reduce((soma, s) => soma + Date.parse(s.fim) - Date.parse(s.inicio), 0)

/**
 * O teto diário vale também para o que a pessoa confirma ou lança: passar dele não é proibido, mas
 * fica marcado para outra pessoa revisar.
 */
function marcarExcesso(e: Escritorio_, ids: string[]) {
  const b = bancoAtual()
  const linhas = b.ler('sessao_trabalho')
  const teto = ((e.cfg as { teto_medido_horas?: number }).teto_medido_horas ?? TETO_MEDIDO_HORAS) * 3600_000
  const dia = (s: SessaoTrabalho) => diaLocal(Date.parse(s.inicio), e.fuso)
  const passam = linhas.filter((n) => {
    // A revista não impede uma nova: se o dia passar do que foi revisto, volta a marcar.
    if (!ids.includes(n.id) || (n.anomalia && !(n.anomalia as Revisada).revisada_em)) return false
    const doDia = linhas.filter((s) => s.ator_tipo === 'pessoa' && s.usuario_dono_id === n.usuario_dono_id && !s.substituida_por && dia(s) === dia(n))
    const revisto = Math.max(0, ...doDia.map((s) => ((s.anomalia as Revisada | null)?.total_revisto_seg ?? 0) * 1000))
    return totalQueConta(doDia) > Math.max(teto, revisto)
  })
  if (passam.length)
    b.transacao((tx) =>
      passam.forEach((n) => {
        const { revisada_em: _, revisao: __, total_revisto_seg: ___, ...antiga } = (n.anomalia ?? {}) as Record<string, unknown>
        tx.gravar('sessao_trabalho', { ...n, anomalia: { ...antiga, tipo: 'dia_longo', texto: 'o dia passa do teto de horas: outra pessoa confere' } as SessaoTrabalho['anomalia'] })
      }),
    )
}

/**
 * Depois de gravar: a jornada e o pacote são das horas novas (não copiados da original), a anomalia
 * ainda não revista vai junto (confirmar não a apaga) e o que elas cruzam é substituído ou cortado.
 */
function gravarConfirmadas<T>(e: Escritorio_, cruzam: SessaoTrabalho[], escolha: Escolha | undefined, fazer: () => T, original?: SessaoTrabalho): T {
  return devolvendo(e, () => substituindo(e, cruzam, escolha, fazer, original))
}

function substituindo<T>(e: Escritorio_, cruzam: SessaoTrabalho[], escolha: Escolha | undefined, fazer: () => T, original?: SessaoTrabalho): T {
  const b = bancoAtual()
  const antes = new Set(b.ler('sessao_trabalho').map((s) => s.id))
  const r = fazer()
  const novas = b.ler('sessao_trabalho').filter((s) => !antes.has(s.id))
  if (!novas.length) return r
  // A anomalia que espera revisão vai junto. A já revista (com o total visto) só para o que fica no
  // dia da original: em outro dia esconderia o excesso. O descarte revertido não passa adiante: a
  // pessoa contestaria o próprio descarte.
  const revista = original?.anomalia as (Revisada & { revisao?: string }) | null | undefined
  const diaDe = (s: { inicio: string }) => diaLocal(Date.parse(s.inicio), e.fuso)
  const anomaliaDe = (n: SessaoTrabalho) => (!revista || revista.revisao === 'descartada' || (revista.revisada_em && diaDe(n) !== diaDe(original!)) ? null : original!.anomalia)
  const cronometro = original?.extras?.cronometro_id
  // O repositório monta a sessão nova sem o que só o lançamento tem.
  const lancamento = original as ComVersoes | undefined
  const do_lancamento = lancamento ? { faturavel: lancamento.faturavel, descricao: lancamento.descricao } : {}
  b.transacao((tx) =>
    novas.forEach((n) =>
      tx.gravar('sessao_trabalho', { ...n, ...do_lancamento, pacote: pacoteDe(n.atividade_id, n.setor_id), fora_da_jornada: foraDaJornada(Date.parse(n.inicio), Date.parse(n.fim), e), ...(anomaliaDe(n) ? { anomalia: anomaliaDe(n) } : {}), ...(cronometro ? { extras: { ...n.extras, cronometro_id: cronometro } } : {}) }),
    ),
  )
  if (escolha === 'substituir') marcarSubstituidas(cruzam, novas[0].id)
  else cortar(e, cruzam, novas, novas[0].id)
  marcarExcesso(e, novas.map((n) => n.id))
  return r
}

const prepararAlvo = async (p: Preparo) => {
  const a = arg<Alvo_ & { partes?: Parte[] }>(p)
  const inicios = (a.partes ?? []).flatMap((x) => [x.inicio, x.fim])
  if (a.item_id) await prepararItens(p, [a.item_id], inicios)
  else if (a.sessao_id) {
    await prepararSessao(p, a.sessao_id, inicios)
    await carregarPerguntas(p, [a.sessao_id])
  }
  preparado.set(a, await conferencia(p, a.partes ?? []))
}

/** Depois de uma contestação recusada, a mesma sessão só muda pelo Gestor. */
function semRecusa(s: SessaoTrabalho) {
  if (s.contestacao?.status === 'recusada') throw new ErroRegra('A contestação desta sessão foi recusada: agora só o Gestor muda.')
  if (soDoGestor(s)) throw new ErroRegra('Esta sessão foi ajustada pelo Gestor depois de uma recusa: agora só o Gestor muda.')
}

/** A própria sessão, pronta para decidir: viva, de pessoa, sem contestação pendente nem recusada. */
function exigirDecidivel(id: string) {
  const s = exigirViva(id)
  exigirDePessoa(s)
  semContestacaoPendente(s)
  semRecusa(s)
  return s
}

function corrigirSessao(id: string, partes: Parte[], x: Conferencia, sobreposicao?: Escolha, periodo?: PeriodoLido) {
  const s = exigirDecidivel(id)
  const ctx = contextoAtual()
  let cruzam: SessaoTrabalho[] = []
  if (s.usuario_dono_id && s.usuario_dono_id === pessoaDoCtx(ctx)) {
    exigirSessaoLida(s, periodo)
    conferirEscolhas(ctx, partes, x, { cliente_id: s.cliente_id, tarefa_id: s.tarefa_id, setores: [s.setor_id] })
    cruzam = conferirPartes(s.usuario_dono_id, partes, x.e, s.id, sobreposicao)
  }
  return gravarConfirmadas(x.e, cruzam, sobreposicao, () => repos.sessoes.corrigir(id, partes, { periodo })[0], s)
}

const operacoesDeConfirmacao: OperacaoTimesheet[] = [
  {
    nome: 'confirmar',
    preparar: prepararAlvo,
    executar: (a: Alvo_ & { escolha?: 'sugestao' | 'alternativa'; partes?: Parte[]; sobreposicao?: Escolha }) => {
      umDosDois(a)
      const x = preparado.get(a) as Conferencia
      if (a.item_id) {
        const { partes, cruzam, ref } = conferirItem(a.item_id, a.escolha ?? 'sugestao', a.partes, x, a.sobreposicao, a.periodo)
        return gravarConfirmadas(x.e, cruzam, a.sobreposicao, () => repos.itensConfirmacao.confirmar(a.item_id!, partes ?? a.escolha ?? 'sugestao', { periodo: a.periodo }), ref)
      }
      if (a.partes?.length) return corrigirSessao(a.sessao_id!, a.partes, x, a.sobreposicao, a.periodo)
      const s = exigirDecidivel(a.sessao_id!)
      if (s.usuario_dono_id === pessoaDoCtx(contextoAtual())) exigirSessaoLida(s, a.periodo)
      const cruzam = s.usuario_dono_id === pessoaDoCtx(contextoAtual()) ? conferirPartes(s.usuario_dono_id!, [{ inicio: s.inicio, fim: s.fim }], x.e, s.id, a.sobreposicao) : []
      return gravarConfirmadas(x.e, cruzam, a.sobreposicao, () => repos.sessoes.confirmar(a.sessao_id!, { periodo: a.periodo }), s)
    },
  },
  {
    nome: 'confirmar_lote',
    preparar: async (p) => {
      const a = arg<{ item_ids: string[] }>(p)
      await prepararItens(p, a.item_ids)
      preparado.set(a, await conferencia(p, []))
    },
    // Um por vez, cada um vendo o que os anteriores gravaram; o que já foi resolvido fica de fora.
    executar: (a: { item_ids: string[]; periodos: Record<string, PeriodoLido>; sobreposicao?: Escolha }) => {
      const x = preparado.get(a) as Conferencia
      const confirmados: string[] = []
      const recusados: { item_id: string; motivo: string; encerrado?: boolean }[] = []
      for (const id of a.item_ids) {
        const item = repos.itensConfirmacao.obter(id)
        if (!item || !(item.sugestao?.cliente_id || item.sugestao?.atividade_id)) {
          // O que não existe e o de outra pessoa têm a mesma frase: a resposta não conta qual dos dois é.
          recusados.push({ item_id: id, motivo: item ? 'Este item não tem sugestão de cliente nem de atividade: confirme-o sozinho, escolhendo.' : 'Este item não está mais à espera de confirmação: confira no dia.' })
          continue
        }
        // Um item de mês fechado não derruba os outros.
        if (x.e.fechadas.has(item.dia.slice(0, 7))) {
          recusados.push({ item_id: id, motivo: 'O mês deste item já está fechado: o que foi fechado não muda.' })
          continue
        }
        // Outro item da mesma sessão, neste lote ou antes, já a confirmou e levou este junto.
        if (item.resultado === 'confirmado pela sessão' && item.usuario_id === pessoaDoCtx(contextoAtual())) {
          recusados.push({ item_id: id, motivo: 'O tempo deste item já foi resolvido na sessão: o item foi encerrado.', encerrado: true })
          continue
        }
        // Só se encerra o item cujo tempo foi decidido por inteiro (descartado, confirmado ou corrigido). A sessão
        // cortada por cima, recalculada ou substituída por um lançamento deixa tempo sem decisão: o item segue aberto.
        const ref = item.sessao_ref_id ? repos.sessoes.obter(item.sessao_ref_id) : undefined
        if (ref?.substituida_por && item.usuario_id === pessoaDoCtx(contextoAtual()) && (item.situacao === 'pendente' || item.situacao === 'marcado')) {
          if (ref.substituida_por !== 'descartada') {
            const semDecisao =
              ref.cortada_por_sessao_id || ref.substituida_por === 'recalculada'
                ? 'A sessão deste item mudou e parte do tempo segue sem decisão: confira no dia e descarte o item se não couber mais.'
                : repos.sessoes.obter(ref.substituida_por)?.origem !== 'confirmacao'
                  ? 'O tempo deste item foi substituído por um lançamento: confira no dia e descarte o item se não couber mais.'
                  : null
            if (semDecisao) {
              recusados.push({ item_id: id, motivo: semDecisao })
              continue
            }
          }
          repos.itensConfirmacao.atualizar(id, { situacao: ref.substituida_por === 'descartada' ? 'descartado' : 'confirmado', resultado: 'já resolvido na sessão' }, { ferramenta: 'timesheet.confirmar_lote' })
          recusados.push({ item_id: id, motivo: 'O tempo deste item já foi resolvido na sessão: o item foi encerrado.', encerrado: true })
          continue
        }
        let conferido: ReturnType<typeof conferirItem>
        try {
          conferido = conferirItem(id, 'sugestao', undefined, x, a.sobreposicao, a.periodos[id])
        } catch (erro) {
          if (!(erro instanceof ErroRegra)) throw erro
          recusados.push({ item_id: id, motivo: erro.message })
          continue
        }
        confirmados.push(gravarConfirmadas(x.e, conferido.cruzam, a.sobreposicao, () => repos.itensConfirmacao.confirmar(id, conferido.partes ?? 'sugestao', { lote: true, periodo: a.periodos[id] }).id, conferido.ref))
      }
      return { confirmados, recusados }
    },
  },
  {
    // "Não era esta" (05, H2 e H7): o intervalo vira item da própria pessoa, para corrigir.
    nome: 'nao_era_esta',
    preparar: async (p) => {
      const a = arg<NaoEraEsta>(p)
      // As duas pessoas (quem pede e o dono da sessão) na ordem de todo o resto.
      const [dona] = a.sessao_id ? await p.tx`select usuario_dono_id from sessao_trabalho where id = ${a.sessao_id}` : []
      await travarPessoas(p.tx, [p.usuarioId, dona?.usuario_dono_id as string | null])
      if (a.sessao_id) await prepararSessao(p, a.sessao_id)
      else p.bs.carregarTabela('sessao_trabalho', [])
      p.bs.carregarTabela('item_confirmacao', (await p.tx`select * from item_confirmacao where usuario_id = ${p.usuarioId} and tipo = 'nao_era_esta'`) as unknown as Registro[])
      preparado.set(a, await conferencia(p, [a.sugestao ?? {}]))
    },
    executar: (a: NaoEraEsta) => {
      const x = preparado.get(a) as Conferencia
      const ctx = exigir('timesheet.confirmar')
      const u = exigirPessoa(ctx, 'dizer que não era esta a tarefa')
      const s = a.sessao_id ? repos.sessoes.obter(a.sessao_id) : undefined
      if (a.sessao_id && !s) throw new ErroRegra(`Não encontrei a sessão ${a.sessao_id}.`)
      if (s && s.usuario_dono_id !== u) throw new ErroPermissao('timesheet.confirmar', 'Só a própria pessoa diz que não era esta.')
      if (s) exigirCronometroParado(s)
      const inicio = s?.inicio ?? a.inicio
      const fim = s?.fim ?? a.fim
      if (!inicio || !fim) throw new ErroRegra('Informe a sessão ou o início e o fim.')
      if (!s) {
        if (Date.parse(fim) <= Date.parse(inicio)) throw new ErroRegra('O fim precisa ser depois do início.')
        if (Date.parse(fim) - Date.parse(inicio) > MAXIMO_MS) throw new ErroRegra('Um intervalo tem no máximo 24 horas.')
        naoNoFuturo(fim)
      }
      const sug = a.sugestao
      if (sug?.cliente_id && !x.clientes.has(sug.cliente_id)) throw new ErroRegra(`Não encontrei o cliente ${sug.cliente_id}.`)
      if (sug?.tarefa_id && !x.tarefas.has(sug.tarefa_id)) throw new ErroRegra(`Não encontrei a tarefa ${sug.tarefa_id}.`)
      // O que o recálculo retirou não é o mesmo pedido: pode ser dito de novo.
      const repetido = repos.itensConfirmacao.listar((i) => !saiuSemResposta(i.resultado) && (a.origem_tela ? i.extras?.s04 === a.origem_tela : s ? i.sessao_ref_id === s.id : Date.parse(i.inicio) === Date.parse(inicio)))[0]
      if (repetido) return repetido
      // Sobre sessão já decidida (descartada, substituída, contestação recusada) o item nunca se resolveria.
      if (s) exigirDecidivel(s.id)
      const minutos = Math.max(1, Math.round((Date.parse(fim) - Date.parse(inicio)) / 60_000))
      const meus = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.vinculos.map((v) => String(v.setor)) : []
      const setor_id = (s?.setor_id ?? (sug?.tarefa_id ? x.tarefas.get(sug.tarefa_id) : undefined) ?? (meus.includes(SETOR_PADRAO) ? SETOR_PADRAO : (meus[0] ?? SETOR_PADRAO))) as SessaoTrabalho['setor_id']
      return repos.itensConfirmacao.criar(
        {
          usuario_id: u,
          setor_id,
          dia: diaLocal(Date.parse(inicio), x.e.fuso),
          inicio,
          fim,
          tipo: 'nao_era_esta',
          texto: `"Não era esta": ${s ? `${`${s.atividade_id ?? ''} ${s.rotulo}`.trim()} ` : 'tarefa '}aberta por engano`,
          pista: `${minutos} min na tarefa errada`,
          sugestao: sug?.cliente_id || sug?.atividade_id ? { cliente_id: sug.cliente_id ?? null, atividade_id: sug.atividade_id ?? null, tarefa_id: sug.tarefa_id ?? null, rotulo: atividadeTs(sug.atividade_id ?? null)?.rotulo ?? 'corrigido', minutos } : null,
          sessao_ref_id: s?.id ?? null,
          situacao: sug?.cliente_id || sug?.atividade_id ? 'marcado' : 'pendente',
          expira_em: new Date(agoraDoTimesheet(Date.now(), x.e.fuso) + PRAZO_DO_ITEM_MS).toISOString(),
          ...(a.origem_tela ? { extras: { s04: a.origem_tela } } : {}),
        },
        { ferramenta: 'timesheet.confirmar' },
      )
    },
  },
  {
    nome: 'marcar',
    preparar: (p) => prepararItens(p, [arg<{ item_id: string }>(p).item_id]),
    executar: (a: { item_id: string; marcado: boolean }) => {
      if (!repos.itensConfirmacao.obter(a.item_id)) throw new ErroRegra(`Não encontrei o item ${a.item_id}.`)
      repos.itensConfirmacao.marcar(a.item_id, a.marcado)
      return { id: a.item_id }
    },
  },
  {
    nome: 'descartar',
    preparar: prepararAlvo,
    executar: (a: Alvo_ & { motivo?: string }) => {
      umDosDois(a)
      const x = preparado.get(a) as Conferencia
      if (a.item_id) {
        const item = repos.itensConfirmacao.obter(a.item_id)
        const ref = item?.sessao_ref_id ? repos.sessoes.obter(item.sessao_ref_id) : undefined
        if (item && item.usuario_id === pessoaDoCtx(contextoAtual())) exigirItemAberto(item)
        if (ref && item?.usuario_id === pessoaDoCtx(contextoAtual())) {
          semContestacaoPendente(ref)
          semRecusa(ref)
        }
        return devolvendo(x.e, () => repos.itensConfirmacao.descartar(a.item_id!, { periodo: a.periodo }))
      }
      // O `descartar` de sessão do repositório não confere o dono: a regra (só a própria pessoa) é aqui.
      const s = repos.sessoes.obter(a.sessao_id!)
      if (s && s.usuario_dono_id !== pessoaDoCtx(contextoAtual())) throw new ErroPermissao('timesheet.confirmar', 'Só a própria pessoa descarta o próprio tempo; o Gestor decide contestações.')
      if (s) {
        exigirViva(s.id)
        exigirDePessoa(s)
        semContestacaoPendente(s)
        semRecusa(s)
        exigirSessaoLida(s, a.periodo)
      }
      return devolvendo(x.e, () => repos.sessoes.descartar(a.sessao_id!, { motivo: a.motivo, periodo: a.periodo }))
    },
  },
  {
    nome: 'contestar',
    preparar: async (p) => {
      const a = arg<{ sessao_id: string; correcao_dados?: { cliente_id?: string | null } }>(p)
      await prepararSessao(p, a.sessao_id)
      preparado.set(a, await conferencia(p, [a.correcao_dados ?? {}]))
    },
    executar: (a: { sessao_id: string; motivo: 'cliente' | 'atividade' | 'tempo' | 'nao_era_trabalho'; correcao: string; correcao_dados?: { cliente_id?: string | null; inicio?: string; fim?: string }; nota?: string; periodo?: PeriodoLido }) => {
      const x = preparado.get(a) as Conferencia
      const { sessao_id, periodo, ...c } = a
      const s = repos.sessoes.obter(sessao_id)
      const pedido = a.correcao_dados
      if (s && s.usuario_dono_id === pessoaDoCtx(contextoAtual())) {
        if (s.substituida_por === 'descartada' && (s.anomalia as { descartada_por?: string } | null | undefined)?.descartada_por) return contestarDescarte(s, a)
        semRecusa(s)
        if (s.confianca === 'estimada' && (s.origem as string) !== 'manual') throw new ErroRegra('Estimativa ainda não é hora sua: confirme, corrija ou descarte.')
      }
      if (s && pedido && s.usuario_dono_id === pessoaDoCtx(contextoAtual())) {
        if (pedido.cliente_id && pedido.cliente_id !== s.cliente_id && !x.clientes.has(pedido.cliente_id)) throw new ErroRegra(`Não encontrei o cliente ${pedido.cliente_id}.`)
        if (pedido.inicio || pedido.fim) conferirPartes(s.usuario_dono_id!, [{ inicio: pedido.inicio ?? s.inicio, fim: pedido.fim ?? s.fim }], x.e, s.id)
      }
      return repos.sessoes.contestar(sessao_id, c, { periodo })
    },
  },
  {
    nome: 'decidir_contestacao',
    preparar: async (p) => {
      const a = arg<{ sessao_id: string; ajuste?: Ajuste }>(p)
      const [s] = await p.tx`select contestacao from sessao_trabalho where id = ${a.sessao_id}`
      const pedido = (s?.contestacao as { correcao_dados?: { inicio?: string } } | null)?.correcao_dados
      await prepararSessao(p, a.sessao_id, [a.ajuste?.inicio, pedido?.inicio].filter((i): i is string => !!i))
      await carregarPerguntas(p, [a.sessao_id])
      preparado.set(a, await conferencia(p, [a.ajuste ?? {}]))
    },
    executar: (a: { sessao_id: string; aceita: boolean; motivo_recusa?: string; ajuste?: Ajuste }) => {
      const x = preparado.get(a) as Conferencia
      const reaberta = reabrirRecusada(a, x)
      const descartada = contestacaoDeDescarte(repos.sessoes.obter(a.sessao_id))
      if (descartada) {
        const r = decidirDescarte(x.e, descartada, a.aceita, a.motivo_recusa ?? '')
        if (reaberta) marcarSoDoGestor([a.sessao_id], trilha(reaberta, r.contestacao, a.ajuste))
        return r
      }
      const s = exigirViva(a.sessao_id)
      exigirDePessoa(s)
      const pedido = s.contestacao?.correcao_dados as { inicio?: string; fim?: string } | undefined
      // Entre o pedido e a decisão a pessoa pode ter lançado o mesmo horário.
      // Quem contestou não decide: a recusa é do repositório.
      let horas = false
      if (a.aceita && s.usuario_dono_id && s.usuario_dono_id !== pessoaDoCtx(contextoAtual()) && (pedido?.inicio || pedido?.fim)) {
        exigir('timesheet.decidir_contestacao', { setor_id: s.setor_id, cliente_id: s.cliente_id })
        conferirPartes(s.usuario_dono_id, [{ inicio: pedido.inicio ?? s.inicio, fim: pedido.fim ?? s.fim }], x.e, s.id, undefined, false)
        horas = true
      }
      const decidir = () => repos.sessoes.decidirContestacao(a.sessao_id, a.aceita, a.motivo_recusa ?? '')
      const antes = new Set(bancoAtual().ler('sessao_trabalho').map((n) => n.id))
      const r = horas || a.aceita ? gravarConfirmadas(x.e, [], undefined, decidir, s) : decidir()
      // O que o Gestor decidiu depois da própria recusa continua sendo só dele.
      if (reaberta) marcarSoDoGestor([a.sessao_id, ...bancoAtual().ler('sessao_trabalho').filter((n) => !antes.has(n.id) && (n.origem as string) === 'confirmacao').map((n) => n.id)], trilha(reaberta, r.contestacao, a.ajuste))
      return r
    },
  },
  {
    nome: 'atribuir_artefato',
    preparar: async (p) => {
      const a = arg<{ item_id: string; usuario_id: string }>(p)
      // Quem recebe o item também se trava, junto do dono de hoje e antes da linha.
      const [i] = await p.tx`select usuario_id from item_confirmacao where id = ${a.item_id}`
      await travarPessoas(p.tx, [a.usuario_id, i?.usuario_id as string | null])
      await prepararItens(p, [a.item_id])
      const [u] = await p.tx`select nome from usuario where id = ${a.usuario_id} and situacao = 'ativo'`
      preparado.set(a, u?.nome ?? null)
    },
    executar: (a: { item_id: string; usuario_id: string }) => {
      const nome = preparado.get(a) as string | null
      if (!nome) throw new ErroRegra(`Não encontrei a pessoa ${a.usuario_id}.`)
      return repos.itensConfirmacao.atribuir(a.item_id, a.usuario_id, nome)
    },
  },
  {
    nome: 'revisar_anomalia',
    preparar: async (p) => {
      const a = arg<{ sessao_id: string }>(p)
      await prepararSessao(p, a.sessao_id)
      p.bs.carregarTabela('item_confirmacao', (await p.tx`select * from item_confirmacao where sessao_ref_id = ${a.sessao_id}`) as unknown as Registro[])
      preparado.set(a, await escritorioDoTimesheet(p.tx))
    },
    executar: (a: { sessao_id: string; revisao: 'descartada' | 'mantida' | 'corrigida'; motivo?: string; periodo?: PeriodoLido }) => {
      const e = preparado.get(a) as Escritorio_
      const s = exigirViva(a.sessao_id)
      const eu = pessoaDoCtx(contextoAtual())
      if (eu && s.usuario_dono_id === eu) throw new ErroRegra('Ninguém revisa a própria anomalia: corrija ou descarte a sessão, ou peça a outro Gestor.')
      const motivo = a.motivo?.trim() ?? ''
      if (a.revisao === 'corrigida') exigirCorrigivel(s)
      if (a.revisao === 'descartada' && s.ator_tipo === 'pessoa' && !motivo) throw new ErroRegra('Descartar o tempo de outra pessoa exige o motivo.')
      const r = devolvendo(e, () => repos.sessoes.revisarAnomalia(a.sessao_id, a.revisao, { periodo: a.periodo }))
      if (a.revisao !== 'descartada' && r.anomalia) {
        // Quanto o dia tinha quando foi revisto: só o que passar disso pede revisão de novo.
        const dia = diaLocal(Date.parse(r.inicio), e.fuso)
        const doDia = bancoAtual().ler('sessao_trabalho').filter((n) => n.ator_tipo === 'pessoa' && n.usuario_dono_id === r.usuario_dono_id && !n.substituida_por && diaLocal(Date.parse(n.inicio), e.fuso) === dia)
        const anomalia = { ...r.anomalia, total_revisto_seg: totalQueConta(doDia) / 1000 }
        bancoAtual().transacao((tx) => tx.gravar('sessao_trabalho', { ...r, anomalia: anomalia as SessaoTrabalho['anomalia'] }))
      }
      // Pedir correção: a pessoa recebe o item em Confirmações (um só enquanto não responder).
      if (a.revisao === 'corrigida' && s.ator_tipo === 'pessoa' && s.usuario_dono_id && !repos.itensConfirmacao.listar((i) => i.sessao_ref_id === s.id && (i.situacao === 'pendente' || i.situacao === 'marcado')).length) {
        const minutos = Math.round((Date.parse(s.fim) - Date.parse(s.inicio)) / 60_000)
        repos.itensConfirmacao.criar(
          {
            usuario_id: s.usuario_dono_id,
            setor_id: s.setor_id,
            dia: diaLocal(Date.parse(s.inicio), e.fuso),
            inicio: s.inicio,
            fim: s.fim,
            tipo: 'sessao_longa',
            texto: `Confirma ${duracaoEmTexto(minutos)} em ${`${s.atividade_id ?? ''} ${s.rotulo}`.trim()}?`,
            pista: s.anomalia?.texto ?? 'sessão anômala',
            sugestao: { atividade_id: s.atividade_id, rotulo: s.rotulo, cliente_id: s.cliente_id, minutos, tarefa_id: s.tarefa_id },
            sessao_ref_id: s.id,
            situacao: 'pendente',
            expira_em: new Date(agoraDoTimesheet(Date.now(), e.fuso) + PRAZO_DO_ITEM_MS).toISOString(),
          },
          { ferramenta: 'timesheet.revisar_anomalia' },
        )
      }
      if (a.revisao === 'descartada' && s.ator_tipo === 'pessoa' && s.usuario_dono_id) {
        const ctx = contextoAtual()
        const quando = agoraIso()
        bancoAtual().transacao((tx) => {
          tx.gravar('sessao_trabalho', { ...r, anomalia: r.anomalia && ({ ...r.anomalia, descartada_por: eu, motivo_descarte: motivo } as SessaoTrabalho['anomalia']) })
          // O aviso não leva hora nem rótulo: a pessoa abre o próprio tempo para ver.
          tx.gravar('notificacao', {
            id: `nt-${randomUUID()}`,
            escritorio_id: bancoAtual().escritorioId ?? '',
            criado_em: quando,
            atualizado_em: quando,
            destinatario_tipo: 'usuario',
            destinatario_ids: [s.usuario_dono_id!],
            categoria: 'sistema',
            prioridade: 'normal',
            titulo: 'Uma sessão sua foi descartada na revisão',
            corpo: `${nomeDoAtor(ctx.ator)} descartou: ${motivo}. Se foi trabalho, conteste em Meu tempo.`,
            publicada_por_tipo: 'sistema',
            lida_por: [],
            quando: horaLocal(Date.parse(quando), e.fuso),
          })
        })
      }
      return r
    },
  },
]

type Ajuste = { cliente_id?: string | null; atividade_id?: string | null; inicio?: string; fim?: string }

/** A marca de "só o Gestor muda" nas sessões que nasceram (ou voltaram) de uma decisão reaberta. */
function marcarSoDoGestor(ids: string[], decisao: SessaoTrabalho['contestacao']) {
  const b = bancoAtual()
  const linhas = b.ler('sessao_trabalho').filter((n) => ids.includes(n.id))
  b.transacao((tx) => linhas.forEach((n) => tx.gravar('sessao_trabalho', { ...n, contestacao: { ...decisao!, so_gestor: true } as SessaoTrabalho['contestacao'] })))
}

/** A contestação como estava antes de o Gestor voltar a ela. */
interface Reaberta {
  anterior: Record<string, unknown> & { anteriores?: unknown[]; do_descarte?: boolean }
  sessao: SessaoTrabalho
  /** A sessão estava descartada (e volta). */
  descarte: boolean
}

/**
 * A trilha da recusa não se apaga: a contestação anterior vai inteira para `anteriores`. Com
 * `ajuste`, o pedido, o motivo e a recusa continuam como foram, e o que o Gestor mudou entra em
 * campo próprio; sem `ajuste`, ele passou a aceitar o pedido, e a decisão nova é a que vale.
 */
function trilha(r: Reaberta, decisao: SessaoTrabalho['contestacao'], ajuste: Ajuste | undefined): SessaoTrabalho['contestacao'] {
  const { anteriores = [], ...antes } = r.anterior
  const historia = [...anteriores, antes]
  const ctx = contextoAtual()
  const s = r.sessao
  const quem = () => ({ por: pessoaDoCtx(ctx), por_nome: nomeDoAtor(ctx.ator), em: agoraIso() })
  // O pedido recusado era de outra coisa (a sessão saiu depois, na revisão): ele segue recusado, e a volta vai à parte.
  if (!ajuste && r.descarte && !r.anterior.do_descarte) return { ...r.anterior, anteriores: historia, volta: quem() } as unknown as SessaoTrabalho['contestacao']
  if (!ajuste) return { ...(decisao as object), anteriores: historia } as unknown as SessaoTrabalho['contestacao']
  // O evento diz o que mudou, sem os valores (hora e cliente ficam na linha, com a regra de leitura dela).
  const mudou = [
    ajuste.cliente_id !== undefined && ajuste.cliente_id !== s.cliente_id && 'o cliente',
    ajuste.atividade_id !== undefined && ajuste.atividade_id !== s.atividade_id && 'a atividade',
    ajuste.inicio && Date.parse(ajuste.inicio) !== Date.parse(s.inicio) && 'o início',
    ajuste.fim && Date.parse(ajuste.fim) !== Date.parse(s.fim) && 'o fim',
  ].filter(Boolean)
  bancoAtual().transacao((tx) =>
    registrarEvento(tx, ctx, { nome: 'sessao_trabalho.ajustar', ferramenta: 'timesheet.decidir_contestacao', resultado_ref: s.id, cliente_id: s.cliente_id ?? null, setor_id: s.setor_id, texto: `${nomeDoAtor(ctx.ator)} ajustou um registro de tempo depois da recusa: mudou ${mudou.join(', ') || 'nada'}` }),
  )
  return { ...r.anterior, anteriores: historia, ajuste: { ...ajuste, ...quem() } } as unknown as SessaoTrabalho['contestacao']
}

/**
 * Depois da recusa a sessão só muda pelo Gestor: ele volta à própria decisão e aceita. Sem
 * `ajuste`, vale o pedido original; com `ajuste`, parte-se da sessão como está, e nem o pedido
 * recusado nem o motivo dele voltam a valer. A sessão fica "pendente" só dentro desta operação e
 * segue o caminho de sempre (mesmas permissões e conferências).
 */
function reabrirRecusada(a: { sessao_id: string; aceita: boolean; ajuste?: Ajuste }, x: Conferencia): Reaberta | null {
  const s = repos.sessoes.obter(a.sessao_id)
  if (!s || !soDoGestor(s)) {
    if (a.ajuste) throw new ErroRegra('`ajuste` é para mudar a sessão cuja contestação foi recusada.')
    return null
  }
  const c = s.contestacao as unknown as Reaberta['anterior'] & { status: string; motivo: string; do_descarte?: boolean; confianca_antes?: string; ajuste?: unknown }
  // O descarte (contestado, ou feito depois da recusa) também se revê: a sessão está fora da conta.
  const descarte = s.substituida_por === 'descartada' && (!!c.do_descarte || !!(s.anomalia as { descartada_por?: string } | null)?.descartada_por)
  if (!descarte) exigirViva(s.id)
  const ctx = exigir('timesheet.decidir_contestacao', { setor_id: s.setor_id, cliente_id: s.cliente_id })
  if (s.usuario_dono_id === exigirPessoa(ctx, 'mudar uma sessão recusada')) throw new ErroRegra('Quem contestou não decide a própria contestação: outro Gestor ou o Administrador decide.')
  if (!a.aceita) throw new ErroRegra('A contestação já foi recusada: para mudar a sessão, aceite e diga a correção em `ajuste`.')
  if (descarte && a.ajuste) throw new ErroRegra('A sessão está descartada: aceite sem `ajuste` para ela voltar.')
  // Sem pedido recusado em aberto (já houve ajuste, ou o pedido já foi aceito), aceitar não diz o que muda.
  if (!descarte && (c.status !== 'recusada' || c.ajuste) && !a.ajuste) throw new ErroRegra('Diga a correção em `ajuste`.')
  if (a.ajuste?.cliente_id === null && s.cliente_id) throw new ErroRegra('A sessão tem cliente: diga qual passa a ser.')
  if (a.ajuste?.atividade_id === null && s.atividade_id) throw new ErroRegra('A sessão tem atividade: diga qual passa a ser.')
  if (a.ajuste?.cliente_id && a.ajuste.cliente_id !== s.cliente_id && !x.clientes.has(a.ajuste.cliente_id)) throw new ErroRegra(`Não encontrei o cliente ${a.ajuste.cliente_id}.`)
  const contestacao = {
    ...c,
    status: 'pendente',
    motivo_recusa: undefined,
    ...(a.ajuste ? { motivo: a.ajuste.cliente_id !== undefined ? 'cliente' : a.ajuste.atividade_id !== undefined ? 'atividade' : 'tempo', correcao_dados: a.ajuste } : {}),
    ...(descarte && !c.do_descarte ? { do_descarte: true, confianca_antes: s.confianca } : {}),
  }
  bancoAtual().transacao((tx) => tx.gravar('sessao_trabalho', { ...s, contestacao: contestacao as unknown as SessaoTrabalho['contestacao'], confianca: 'contestada' }))
  return { anterior: c, sessao: { ...s }, descarte }
}

/** A sessão que a revisão de outra pessoa descartou e o dono contestou. */
function contestacaoDeDescarte(s: SessaoTrabalho | undefined) {
  return s && s.substituida_por === 'descartada' && s.contestacao?.status === 'pendente' && (s.contestacao as { do_descarte?: boolean }).do_descarte ? s : null
}

/** Contestar o descarte: a sessão segue fora da conta até o Gestor decidir. */
function contestarDescarte(s: SessaoTrabalho, c: { motivo: string; correcao: string; nota?: string }) {
  const ctx = exigir('timesheet.contestar', { setor_id: s.setor_id, cliente_id: s.cliente_id })
  const eu = exigirPessoa(ctx, 'contestar o próprio tempo')
  if (s.contestacao) throw new ErroRegra('Esta sessão já teve contestação: agora só o Gestor muda.')
  const contestacao = { motivo: c.motivo, correcao: c.correcao, nota: c.nota, por: eu, em: agoraIso(), status: 'pendente', confianca_antes: s.confianca, do_descarte: true }
  const nova = { ...s, contestacao: contestacao as unknown as SessaoTrabalho['contestacao'], confianca: 'contestada' as const, atualizado_em: agoraIso() }
  bancoAtual().transacao((tx) => {
    tx.gravar('sessao_trabalho', nova)
    registrarEvento(tx, ctx, { nome: 'sessao_trabalho.contestar', ferramenta: 'timesheet.contestar', resultado_ref: s.id, cliente_id: s.cliente_id ?? null, setor_id: s.setor_id, texto: `${nomeDoAtor(ctx.ator)} contestou um descarte` })
  })
  return nova
}

function decidirDescarte(e: Escritorio_, s: SessaoTrabalho, aceita: boolean, motivoRecusa: string) {
  const ctx = exigir('timesheet.decidir_contestacao', { setor_id: s.setor_id, cliente_id: s.cliente_id })
  const eu = exigirPessoa(ctx, 'decidir a contestação')
  if (eu === s.usuario_dono_id) throw new ErroRegra('Quem contestou não decide a própria contestação: outro Gestor ou o Administrador decide.')
  if (eu === (s.anomalia as { descartada_por?: string } | null)?.descartada_por) throw new ErroRegra('Quem descartou não decide a contestação do próprio descarte: outro Gestor ou o Administrador decide.')
  // A sessão volta a contar: não pode voltar por cima do que passou a contar no lugar.
  if (aceita && cruzamentos(s.usuario_dono_id!, s.inicio, s.fim, [s.id]).some(contado))
    throw new ErroRegra('Há outro tempo da pessoa nesse horário: a sessão descartada não volta por cima. Recuse, ou peça que o outro registro seja ajustado antes.')
  if (!aceita && !motivoRecusa.trim()) throw new ErroRegra('Recusar exige o motivo.')
  const c = s.contestacao!
  const decisao = { ...c, status: aceita ? ('aceita' as const) : ('recusada' as const), decidido_por: eu, decidido_por_nome: nomeDoAtor(ctx.ator), decidido_em: agoraIso(), motivo_recusa: aceita ? undefined : motivoRecusa }
  const nova = { ...s, contestacao: decisao, confianca: c.confianca_antes, substituida_por: aceita ? null : 'descartada', atualizado_em: agoraIso() }
  bancoAtual().transacao((tx) => {
    tx.gravar('sessao_trabalho', nova)
    registrarEvento(tx, ctx, { nome: 'sessao_trabalho.decidir', ferramenta: 'timesheet.decidir_contestacao', resultado_ref: s.id, cliente_id: s.cliente_id ?? null, setor_id: s.setor_id, texto: `${nomeDoAtor(ctx.ator)} ${aceita ? 'aceitou' : 'recusou'} a contestação de um descarte` })
  })
  if (aceita) marcarExcesso(e, [s.id])
  return nova
}

/* ---------- lançamento manual (S06b) e cronômetro ---------- */

export interface DadosLancamento {
  cliente_id?: string | null
  atividade_id?: string | null
  tarefa_id?: string | null
  setor_id?: string
  rotulo?: string
  inicio?: string
  fim?: string
  descricao?: string
  faturavel?: boolean
  lancamento_de?: string | null
  sobreposicao?: EscolhaDoLancamento
  /** As capturas que a tela mostrou quando a pessoa escolheu substituir. */
  capturas_vistas?: string[]
  cronometro?: boolean
}

type Escolha = 'manter' | 'substituir'
/** Do lançamento: `substituir_capturada` é o "o meu substitui a capturada" da tela, que não apaga hora confirmada. */
type EscolhaDoLancamento = Escolha | 'substituir_capturada'

const MAXIMO_MS = 24 * 3600_000

interface Preparado {
  e: Escritorio_
  tarefa: { id: string; cliente_id: string | null; setor_id: string; atividade_id: string; titulo: string } | null
  cliente: boolean
  origem?: SessaoTrabalho
}

async function prepararLancamento(p: Preparo, d: DadosLancamento, extras: string[] = [], outrosInstantes: string[] = []): Promise<Preparado> {
  const e = await escritorioDoTimesheet(p.tx)
  const [tarefa] = d.tarefa_id ? await p.tx`select id, cliente_id, setor_id, atividade_id, titulo from tarefa where id = ${d.tarefa_id}` : []
  const [cliente] = d.cliente_id ? await p.tx`select id from cliente where id = ${d.cliente_id}` : []
  if (p.usuarioId) {
    await carregarDias(p.tx, p.bs, p.usuarioId, [d.inicio ?? agoraIso(), ...outrosInstantes], e.fuso, extras)
  } else p.bs.carregarTabela('sessao_trabalho', [])
  // Cliente e tarefa fora do recorte da pessoa valem como inexistentes (o título não vaza no rótulo).
  return { e, tarefa: tarefa && podeVerTarefa(p.ctx, tarefa) ? (tarefa as unknown as Preparado['tarefa']) : null, cliente: !!cliente && podeVerCliente(p.ctx, String(cliente.id)) }
}

/** O cronômetro aberto da pessoa, se houver (no banco, não só no recorte do dia). */
async function cronometroAberto(tx: Tx, usuarioId: string): Promise<boolean> {
  const r = await tx`select 1 from sessao_trabalho where usuario_dono_id = ${usuarioId} and origem = 'manual' and ao_vivo and substituida_por is null limit 1`
  return r.length > 0
}

function lancar(d: DadosLancamento, x: Preparado, setoresAceitos: string[] = []): SessaoTrabalho | { sessao_id: string; minutos_que_saem: number; minutos_que_entram: number } {
  const ctx = exigir('timesheet.lancar')
  const u = exigirPessoa(ctx, 'lançar o próprio tempo')
  if (d.tarefa_id && !x.tarefa) throw new ErroRegra(`Não encontrei a tarefa ${d.tarefa_id}.`)
  if (d.cliente_id && !x.cliente) throw new ErroRegra(`Não encontrei o cliente ${d.cliente_id}.`)
  const cliente_id = d.cliente_id ?? x.tarefa?.cliente_id ?? null
  const atividade_id = d.atividade_id ?? x.tarefa?.atividade_id ?? null
  if (!cliente_id && !atividade_id) throw new ErroRegra('Escolha o cliente ou a atividade (ou uma atividade interna).')
  const inicio = d.cronometro ? agoraIso() : d.inicio
  const fim = d.cronometro ? inicio : d.fim
  if (!inicio || !fim) throw new ErroRegra('Informe o início e o fim.')
  const duracao = Date.parse(fim) - Date.parse(inicio)
  if (!d.cronometro && duracao <= 0) throw new ErroRegra('O fim precisa ser depois do início.')
  if (duracao > MAXIMO_MS) throw new ErroRegra('Um lançamento tem no máximo 24 horas.')
  if (!d.cronometro) naoNoFuturo(fim)
  const faixa = faixaEm(x.e)
  const cruzam = d.cronometro ? [] : cruzamentos(u, inicio, fim)
  conferirCruzamentos(cruzam, d.sobreposicao, x.e, d.capturas_vistas)
  const rotulo = d.rotulo?.trim() || x.tarefa?.titulo || 'Lançamento manual'
  const daAtividade = atividadeTs(atividade_id)?.setor
  conferirSetor(ctx, d.setor_id, [x.tarefa?.setor_id, daAtividade, ...setoresAceitos])
  // Sem escolha: o da tarefa, o da atividade (como a tela) ou um da pessoa, para o Gestor dela ver.
  const meus = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.vinculos.map((v) => String(v.setor)) : []
  const setor_id = (d.setor_id ?? x.tarefa?.setor_id ?? daAtividade ?? (meus.includes(SETOR_PADRAO) ? SETOR_PADRAO : (meus[0] ?? SETOR_PADRAO))) as SessaoTrabalho['setor_id']
  const nova = devolvendo(x.e, () => {
    const criada = repos.sessoes.criar(
    {
      // O mesmo prefixo da tela: o id que ela gerou vale no servidor.
      id: novoId('sm'),
      ator_tipo: 'pessoa',
      ator_id: u,
      usuario_dono_id: u,
      cliente_id,
      setor_id,
      atividade_id,
      rotulo,
      tarefa_id: d.tarefa_id ?? null,
      origem: 'manual' as SessaoTrabalho['origem'],
      inicio,
      fim,
      confianca: 'confirmada',
      evidencias: [
        `lançado à mão por ${nomeDoAtor(ctx.ator)}${d.lancamento_de ? ' (duplicado de outro lançamento)' : ''}`,
        ...(cruzam.length ? [`cruza ${cruzam.map((c) => `${faixa(c)} ${c.rotulo} (${c.origem})`).join('; ')}: ${d.sobreposicao === 'manter' ? 'a capturada fica como registro nesse horário' : 'substituiu a capturada'}`] : []),
      ],
      pacote: pacoteDe(atividade_id, setor_id),
      fora_da_jornada: d.cronometro ? false : foraDaJornada(Date.parse(inicio), Date.parse(fim), x.e),
      ao_vivo: d.cronometro ? true : undefined,
      extras: d.cronometro ? { cronometro: true } : {},
      ...({ descricao: d.descricao?.trim() || null, faturavel: d.faturavel ?? false, lancamento_de: d.lancamento_de ?? null, versoes: [] } as object),
    },
    { ferramenta: 'timesheet.lancar', texto: `${nomeDoAtor(ctx.ator)} ${d.cronometro ? 'iniciou o cronômetro' : 'lançou à mão'}: ${rotulo}${d.cronometro ? '' : `, ${faixa({ inicio, fim })}`}` },
    )
    // `substituir_capturada` só chega aqui com as confirmadas que a pessoa viu: daí em diante é substituir.
    if (d.sobreposicao && d.sobreposicao !== 'manter') marcarSubstituidas(cruzam, criada.id)
    else cortar(x.e, cruzam, [criada], criada.id)
    return criada
  })
  marcarExcesso(x.e, [nova.id])
  // Substituir troca a captura inteira: a resposta diz quanto sai, que pode ser bem mais do que entra.
  const saem = d.sobreposicao && d.sobreposicao !== 'manter' ? minutosDe(cruzam) : 0
  return saem ? { sessao_id: nova.id, minutos_que_saem: saem, minutos_que_entram: minutosDe([nova]) } : nova
}

const minutosDe = (sessoes: { inicio: string; fim: string }[]) => Math.round(sessoes.reduce((t, s) => t + Date.parse(s.fim) - Date.parse(s.inicio), 0) / 60_000)

/** As sessões vivas da pessoa que cruzam o intervalo (o cronômetro aberto, sem duração, não cruza). */
const cruzamentos = (u: string, inicio: string, fim: string, ignorar: string[] = []) =>
  repos.sessoes.listar((s) => s.ator_tipo === 'pessoa' && s.usuario_dono_id === u && !s.substituida_por && !ignorar.includes(s.id) && Date.parse(s.inicio) < Date.parse(fim) && Date.parse(s.fim) > Date.parse(inicio))

/** Sobre tempo já confirmado só se substitui (manter as duas contaria em dobro); sobre captura, a pessoa escolhe. */
function conferirCruzamentos(cruzam: SessaoTrabalho[], escolha: EscolhaDoLancamento | undefined, e: Escritorio_, vistas: string[] = []) {
  const faixa = faixaEm(e)
  // A sessão que começou num mês fechado entrou inteira na fotografia dele (mesmo o que passa da
  // meia-noite do último dia): pôr outra por cima cobraria a mesma hora duas vezes.
  const doFechado = cruzam.filter((c) => e.fechadas.has(competenciaDe(e, Date.parse(c.inicio))))
  if (doFechado.length) {
    // A que vai mais longe: depois do fim dela não sobra outra.
    const c = doFechado.reduce((a, b) => (Date.parse(b.fim) > Date.parse(a.fim) ? b : a))
    const mes = competenciaDe(e, Date.parse(c.inicio))
    const fora = c.confianca === 'contestada' || (c.confianca === 'estimada' && (c as { derivacao?: string }).derivacao === 'eventos')
    const porque = fora ? `de ${mes}, mês já fechado, que ficou fora do fechamento (${c.confianca}) e não muda mais` : `que já entrou no fechamento de ${mes}`
    // A hora só ajuda quando a sessão passa para um mês aberto.
    const saida = e.fechadas.has(competenciaDe(e, Date.parse(c.fim) - 1)) ? 'o que foi fechado não muda' : `comece depois das ${horaLocal(Date.parse(c.fim), e.fuso)}`
    throw new ErroRegra(`Esse horário faz parte de uma sessão (${faixa(c)}) ${porque}: ${saida}.`, 'COMPETENCIA_FECHADA')
  }
  const lista = (l: SessaoTrabalho[]) => l.map((c) => `${faixa(c)} ${c.rotulo}`).join('; ')
  const recusadas = cruzam.filter(decidida)
  if (recusadas.length) throw new ErroRegra(`Nesse horário há tempo com contestação já decidida (${lista(recusadas)}), que agora só o Gestor muda: ajuste o horário.`)
  const pendentes = cruzam.filter((c) => c.contestacao?.status === 'pendente')
  if (pendentes.length) throw new ErroRegra(`Nesse horário há tempo contestado que aguarda o Gestor (${lista(pendentes)}): ajuste o horário.`)
  const confirmada = (c: SessaoTrabalho) => (c.origem as string) === 'manual' || c.confianca === 'confirmada' || c.confianca === 'contestada'
  const manuais = cruzam.filter(confirmada)
  const digitadas = manuais.filter((c) => c.origem === 'manual')
  if (digitadas.length && escolha === 'substituir_capturada')
    throw new ErroRegra(`O seu só substitui a capturada, e nesse horário há lançamento seu (${lista(digitadas)}): ajuste o horário, ou edite ou descarte esse lançamento antes.`)
  // Nem uma captura confirmada que a tela ainda não tinha quando a pessoa escolheu.
  const naoMostradas = escolha === 'substituir_capturada' ? manuais.filter((c) => !vistas.includes(c.id)) : []
  if (naoMostradas.length)
    throw new ErroRegra(`Nesse horário há hora confirmada que a tela não mostrou (${lista(naoMostradas)}): atualize, confira e substitua de novo.`)
  if (manuais.length && (!escolha || escolha === 'manter')) throw new ErroRegra(`Este horário já tem hora confirmada sua (${lista(manuais)}): substitua ou ajuste o horário.`)
  const capturadas = cruzam.filter((c) => !confirmada(c))
  if (capturadas.length && !escolha)
    throw new ErroRegra(`Cruza ${capturadas.length === 1 ? 'uma sessão capturada' : `${capturadas.length} sessões capturadas`} (${lista(capturadas)}): escolha manter as duas ou substituir.`)
}

function naoNoFuturo(fim: string) {
  if (Date.parse(fim) > Date.now() + 60_000) throw new ErroRegra('Não se lança tempo que ainda não aconteceu.')
}

function marcarSubstituidas(sessoes: SessaoTrabalho[], por: string) {
  if (!sessoes.length) return
  // Só a marca: o evento é o do lançamento.
  bancoAtual().transacao((tx) => sessoes.forEach((c) => tx.gravar('sessao_trabalho', { ...c, substituida_por: por, ao_vivo: false, atualizado_em: agoraIso() })))
}

type ComVersoes = SessaoTrabalho & { descricao?: string | null; faturavel?: boolean | null; versoes?: unknown[] | null }

function meuLancamento(id: string, ctx: Contexto, oque: string): ComVersoes {
  const s = repos.sessoes.obter(id) as ComVersoes | undefined
  if (!s) throw new ErroRegra(`Não encontrei a sessão ${id}.`)
  if ((s.origem as string) !== 'manual') throw new ErroRegra('Só lançamento manual se edita assim; sessão capturada se corrige ou contesta.')
  if (s.usuario_dono_id !== exigirPessoa(ctx, oque)) throw new ErroPermissao('timesheet.lancar', `Só a própria pessoa pode ${oque}.`)
  exigirViva(id)
  semContestacaoPendente(s)
  semRecusa(s)
  return s
}

const CAMPOS_EDITAVEIS = ['cliente_id', 'atividade_id', 'rotulo', 'tarefa_id', 'setor_id', 'inicio', 'fim', 'descricao', 'faturavel'] as const

const operacoesDeLancamento: OperacaoTimesheet[] = [
  {
    nome: 'lancar',
    preparar: async (p) => {
      const d = arg<DadosLancamento>(p)
      const x = await prepararLancamento(p, d)
      if (d.cronometro && p.usuarioId && (await cronometroAberto(p.tx, p.usuarioId))) preparado.set(d, { ...x, aberto: true })
      else preparado.set(d, x)
    },
    executar: (d: DadosLancamento) => {
      const x = preparado.get(d) as Preparado & { aberto?: boolean }
      if (x.aberto) throw new ErroRegra('Já há um cronômetro contando: pare antes de iniciar outro.')
      return lancar(d, x)
    },
  },
  {
    nome: 'editar_lancamento',
    preparar: async (p) => {
      const d = arg<DadosLancamento & { sessao_id: string }>(p)
      // O dia em que o lançamento está também entra: mudar só o fim pode cruzar quem está lá.
      const [s] = await p.tx`select inicio from sessao_trabalho where id = ${d.sessao_id}`
      preparado.set(d, await prepararLancamento(p, d, [d.sessao_id], s ? [new Date(String(s.inicio)).toISOString()] : []))
      await carregarPerguntas(p, [d.sessao_id])
    },
    executar: (d: DadosLancamento & { sessao_id: string }) => {
      const x = preparado.get(d) as Preparado
      const ctx = exigir('timesheet.lancar')
      const s = meuLancamento(d.sessao_id, ctx, 'editar o próprio lançamento')
      if (s.substituida_por) throw new ErroRegra('Este lançamento foi descartado ou substituído.')
      if (s.ao_vivo) throw new ErroRegra('Pare o cronômetro antes de editar.')
      if (d.cliente_id && !x.cliente) throw new ErroRegra(`Não encontrei o cliente ${d.cliente_id}.`)
      if (d.tarefa_id && !x.tarefa) throw new ErroRegra(`Não encontrei a tarefa ${d.tarefa_id}.`)
      const patch = Object.fromEntries(CAMPOS_EDITAVEIS.filter((c) => d[c] !== undefined).map((c) => [c, d[c]])) as Partial<ComVersoes>
      const inicio = (patch.inicio as string | undefined) ?? s.inicio
      const fim = (patch.fim as string | undefined) ?? s.fim
      const duracao = Date.parse(fim) - Date.parse(inicio)
      if (duracao <= 0) throw new ErroRegra('O fim precisa ser depois do início.')
      if (duracao > MAXIMO_MS) throw new ErroRegra('Um lançamento tem no máximo 24 horas.')
      conferirSetor(ctx, d.setor_id, [s.setor_id, x.tarefa?.setor_id, atividadeTs(d.atividade_id ?? s.atividade_id)?.setor])
      if (!(patch.cliente_id === undefined ? s.cliente_id : patch.cliente_id) && !(patch.atividade_id === undefined ? s.atividade_id : patch.atividade_id)) throw new ErroRegra('Escolha o cliente ou a atividade (ou uma atividade interna).')
      let cruzam: SessaoTrabalho[] = []
      if (d.inicio !== undefined || d.fim !== undefined) {
        naoNoFuturo(fim)
        cruzam = cruzamentos(s.usuario_dono_id!, inicio, fim, [s.id])
        conferirCruzamentos(cruzam, d.sobreposicao, x.e)
      }
      const antes = Object.fromEntries(CAMPOS_EDITAVEIS.map((c) => [c, s[c] ?? null]))
      const versoes = [...(s.versoes ?? []), { em: agoraIso(), por: exigirPessoa(ctx, 'editar'), por_nome: nomeDoAtor(ctx.ator), antes }]
      aposentarPerguntasDaEdicao(s, patch)
      const editada = devolvendo(x.e, () => {
        const nova = repos.sessoes.atualizar(
          s.id,
          { ...patch, ...({ versoes } as object), fora_da_jornada: foraDaJornada(Date.parse(inicio), Date.parse(fim), x.e), pacote: pacoteDe((patch.atividade_id as string | null | undefined) ?? s.atividade_id, (patch.setor_id as string | undefined) ?? s.setor_id) },
          { ferramenta: 'timesheet.lancar', texto: `${nomeDoAtor(ctx.ator)} editou o lançamento ${s.rotulo} (versão ${versoes.length + 1})` },
        )
        if (d.sobreposicao === 'substituir') marcarSubstituidas(cruzam, s.id)
        else cortar(x.e, cruzam, [{ id: s.id, inicio, fim }], s.id)
        return nova
      })
      // Só a mudança de horário confere o teto: editar a descrição não reabre o que foi revisto.
      if (d.inicio !== undefined || d.fim !== undefined) marcarExcesso(x.e, [s.id])
      return editada
    },
  },
  {
    nome: 'duplicar_lancamento',
    preparar: async (p) => {
      const d = arg<{ sessao_id: string; dia: string }>(p)
      const e = await escritorioDoTimesheet(p.tx)
      const [s] = await p.tx`select * from sessao_trabalho where id = ${d.sessao_id}`
      const troca = (iso: string) => new Date(instante(d.dia, horaLocal(Date.parse(iso), e.fuso), e.fuso)).toISOString()
      const x = await prepararLancamento(p, { inicio: s ? troca(String(s.inicio)) : undefined, cliente_id: (s?.cliente_id as string | null) ?? null, tarefa_id: (s?.tarefa_id as string | null) ?? null }, [d.sessao_id])
      preparado.set(d, { ...x, novo: s ? { inicio: troca(String(s.inicio)), fim: troca(String(s.fim)) } : null })
    },
    executar: (d: { sessao_id: string; dia: string; sobreposicao?: EscolhaDoLancamento; capturas_vistas?: string[] }) => {
      const x = preparado.get(d) as Preparado & { novo: { inicio: string; fim: string } | null }
      const s = meuLancamento(d.sessao_id, exigir('timesheet.lancar'), 'duplicar o próprio lançamento')
      return lancar(
        { cliente_id: s.cliente_id, atividade_id: s.atividade_id, rotulo: s.rotulo, tarefa_id: s.tarefa_id, setor_id: s.setor_id, inicio: x.novo!.inicio, fim: x.novo!.fim, descricao: s.descricao ?? undefined, faturavel: !!s.faturavel, lancamento_de: s.id, sobreposicao: d.sobreposicao, capturas_vistas: d.capturas_vistas },
        x,
        [s.setor_id],
      )
    },
  },
  {
    nome: 'parar_cronometro',
    preparar: async (p) => {
      const d = arg<{ sessao_id: string }>(p)
      await prepararSessao(p, d.sessao_id, [agoraIso()])
      preparado.set(d, await escritorioDoTimesheet(p.tx))
    },
    executar: (d: { sessao_id: string; sobreposicao?: Escolha }) => {
      const e = preparado.get(d) as Escritorio_
      const ctx = exigir('timesheet.lancar')
      const s = meuLancamento(d.sessao_id, ctx, 'parar o próprio cronômetro')
      if (!s.extras?.cronometro || !s.ao_vivo) throw new ErroRegra('Este cronômetro já parou.')
      // Pelo relógio do servidor; no mínimo um minuto, no máximo um dia.
      const inicio = Date.parse(s.inicio)
      const fim = new Date(Math.min(inicio + MAXIMO_MS, Math.max(inicio + 60_000, Date.now()))).toISOString()
      // O que foi trabalhado ou lançado enquanto ele corria não conta duas vezes. O trecho em
      // disputa não impede parar: sai do cronômetro, que fica com o resto.
      // A estimativa de um mês fechado nunca vai contar nem se escreve: não segura o cronômetro.
      const todos = cruzamentos(s.usuario_dono_id!, s.inicio, fim, [s.id]).filter((c) => contado(c) || !e.fechadas.has(competenciaDe(e, Date.parse(c.inicio))))
      // O que conta e começou num mês fechado também não se cobre: já entrou na fotografia.
      const intocavel = (c: SessaoTrabalho) => disputada(c) || (contado(c) && e.fechadas.has(competenciaDe(e, Date.parse(c.inicio))))
      const trechos = subtrair({ inicio, fim: Date.parse(fim) }, todos.filter(intocavel).map(faixaDaSessao)).filter((t) => t.fim - t.inicio >= 60_000)
      const cruzam = todos.filter((c) => !intocavel(c) && trechos.some((t) => Date.parse(c.inicio) < t.fim && Date.parse(c.fim) > t.inicio))
      conferirCruzamentos(cruzam, d.sobreposicao, e)
      const parado = devolvendo(e, () => {
        const primeiro = trechos[0] ? { inicio: iso(trechos[0].inicio), fim: iso(trechos[0].fim) } : { inicio: s.inicio, fim }
        const linha = repos.sessoes.atualizar(
          s.id,
          { ...primeiro, ao_vivo: false, fora_da_jornada: foraDaJornada(Date.parse(primeiro.inicio), Date.parse(primeiro.fim), e), extras: { ...s.extras, cronometro: false, cronometro_id: s.id }, ...(trechos.length ? {} : { substituida_por: 'descartada' }) },
          { ferramenta: 'timesheet.lancar', texto: `${nomeDoAtor(ctx.ator)} parou o cronômetro: ${s.rotulo}` },
        )
        const demais = trechos.slice(1).map((t) => ({ ...linha, id: `ss-${randomUUID()}`, inicio: iso(t.inicio), fim: iso(t.fim), fora_da_jornada: foraDaJornada(t.inicio, t.fim, e) }))
        if (demais.length) bancoAtual().transacao((tx) => demais.forEach((n) => tx.gravar('sessao_trabalho', n)))
        // O trecho em disputa fica registrado como cortado: se a disputada sair ou encolher, ele
        // volta ao cronômetro (é o registro da própria pessoa).
        const quando = agoraIso()
        const emDisputa = todos.filter(disputada).flatMap((c) => {
          const t = comum({ inicio, fim: Date.parse(fim) }, faixaDaSessao(c))
          return t ? [{ por: c.id, inicio: iso(t.inicio), fim: iso(t.fim), em: quando }] : []
        })
        bancoAtual().transacao((tx) =>
          emDisputa.forEach((c) => tx.gravar('sessao_trabalho', { ...linha, id: `ss-${randomUUID()}`, inicio: c.inicio, fim: c.fim, substituida_por: c.por, cortada_por_sessao_id: c.por, extras: { ...linha.extras, cortes: [c], marca_cronometro: { inicio: s.inicio, fim, ...(trechos.length ? {} : { sem_pedaco: true }) } } })),
        )
        const novas = trechos.length ? [linha, ...demais] : []
        if (d.sobreposicao === 'substituir') marcarSubstituidas(cruzam, s.id)
        else cortar(e, cruzam, novas, s.id)
        marcarExcesso(e, novas.map((n) => n.id))
        return linha
      })
      return parado
    },
  },
]

/* ---------- ausência e custo-hora ---------- */

const operacoesDeCadastro: OperacaoTimesheet[] = [
  {
    nome: 'cancelar_ausencia',
    preparar: async (p) => {
      const a = arg<{ ausencia_id: string }>(p)
      const linhas = await p.tx`select * from ausencia where id = ${a.ausencia_id} and arquivado_em is null for update`
      const setores = linhas[0] ? (await p.tx`select setor_id from vinculo_setor where usuario_id = ${String(linhas[0].usuario_id)} and ${vinculoVigente(p.tx)}`).map((v) => String(v.setor_id)) : []
      preparado.set(a, { setores })
      p.bs.carregarTabela('ausencia', linhas as unknown as Registro[])
    },
    executar: (a: { ausencia_id: string }) => {
      const x = preparado.get(a) as { setores: string[] }
      const ctx = exigir('ausencia.registrar')
      const perfil = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil : null
      // Inexistente e de outro setor respondem igual.
      if (!repos.ausencias.obter(a.ausencia_id) || (perfil && perfil.papel !== 'administrador' && !perfil.vinculos.some((v) => v.modo === 'gestao' && x.setores.includes(v.setor))))
        throw new ErroRegra(`Não encontrei a ausência ${a.ausencia_id}.`)
      repos.ausencias.arquivar(a.ausencia_id, { motivo: 'cancelada' })
      return { id: a.ausencia_id }
    },
  },
  {
    nome: 'registrar_ausencia',
    preparar: async (p) => {
      const a = arg<{ usuario_id: string; substituto_id?: string }>(p)
      const [u] = await p.tx`select id from usuario where id = ${a.usuario_id}`
      const [s] = a.substituto_id ? await p.tx`select id from usuario where id = ${a.substituto_id}` : [{ id: null }]
      const setores = (await p.tx`select setor_id from vinculo_setor where usuario_id = ${a.usuario_id} and ${vinculoVigente(p.tx)}`).map((v) => String(v.setor_id))
      preparado.set(a, { existe: !!u, substituto: !!s, setores })
      p.bs.carregarTabela('ausencia', (await p.tx`select * from ausencia where usuario_id = ${a.usuario_id}`) as unknown as Registro[])
    },
    executar: (a: { usuario_id: string; tipo: 'ferias' | 'licenca' | 'atestado' | 'folga' | 'treinamento_externo'; inicio: string; fim: string; substituto_id?: string; observacao?: string }) => {
      const x = preparado.get(a) as { existe: boolean; substituto: boolean; setores: string[] }
      const ctx = exigir('ausencia.registrar')
      const quem = exigirPessoa(ctx, 'registrar ausência')
      if (!x.existe) throw new ErroRegra(`Não encontrei a pessoa ${a.usuario_id}.`)
      if (!x.substituto) throw new ErroRegra(`Não encontrei a pessoa ${a.substituto_id}.`)
      // O Gestor registra a ausência de quem está num setor que gere.
      const perfil = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil : null
      if (perfil && perfil.papel !== 'administrador' && !perfil.vinculos.some((v) => v.modo === 'gestao' && x.setores.includes(v.setor)))
        throw new ErroPermissao('ausencia.registrar', 'Só de quem está num setor que você gere.')
      if (a.fim < a.inicio) throw new ErroRegra('O fim da ausência é antes do início.')
      return repos.ausencias.criar({ ...a, registrada_por: quem }, { texto: `${nomeDoAtor(ctx.ator)} registrou uma ausência` })
    },
  },
  {
    nome: 'definir_custo_hora',
    preparar: async (p) => {
      p.bs.carregarTabela('custo_hora', [])
    },
    executar: (a: { competencia: string; modo: 'gastos' | 'direto'; gastos?: { nome: string; valor: number }[]; horas_produtivas?: number; valor?: number; por_cargo?: boolean; fatores_cargo?: { cargo: string; fator: number }[]; por_pacote?: boolean; valor_bpo?: number }) => {
      const ctx = exigir('custo_hora.definir')
      const quem = exigirPessoa(ctx, 'definir o custo-hora')
      // A vigência pode ser de um mês fechado: a fotografia dele guarda o custo-hora que usou.
      const competencia = competenciaIso(a.competencia)
      let valor = a.valor
      if (a.modo === 'gastos') {
        if (!a.gastos?.length || !a.horas_produtivas) throw new ErroRegra('Informe os gastos do mês e as horas produtivas.')
        valor = Math.round((a.gastos.reduce((s, g) => s + g.valor, 0) / a.horas_produtivas) * 100) / 100
      }
      if (!valor || valor <= 0) throw new ErroRegra('O custo-hora precisa ser maior que zero.')
      if (a.por_pacote && !a.valor_bpo) throw new ErroRegra('Com custo por pacote, informe o valor do BPO.')
      return repos.custosHora.criar(
        { competencia, modo: a.modo, gastos: a.gastos ?? [], horas_produtivas: a.horas_produtivas ?? 0, valor, por_cargo: a.por_cargo ?? false, fatores_cargo: a.fatores_cargo, por_pacote: a.por_pacote ?? false, valor_bpo: a.por_pacote ? a.valor_bpo : null, definido_por: quem, definido_por_nome: nomeDoAtor(ctx.ator) },
        // O valor é restrito: o evento, que a equipe lê, não o leva.
        { texto: `${nomeDoAtor(ctx.ator)} definiu o custo-hora de ${competencia}` },
      )
    },
  },
]

/* ---------- fechamento, reconstrução, calibração e configuração ---------- */

interface LinhaFechamento {
  cliente_id: string
  pacote: 'contabil' | 'bpo'
  horas: number
  horas_estimadas: number
  honorario: number | null
  variaveis: number
  custo_hora: number
}

/**
 * O que a derivação estimou (dia sem nenhum sinal de presença) não é hora real até a pessoa
 * confirmar: fica marcado como estimado e fora de custo, rentabilidade e fechamento.
 */
export const contaComoReal = (tx: Tx) => tx`(derivacao is distinct from 'eventos' or confianca <> 'estimada')`

/** As fotografias do mês: horas por cliente e pacote, honorário do contrato, variáveis e custo-hora. */
export async function calcularFechamento(tx: Tx, competencia: string, e: Escritorio_): Promise<{ linhas: LinhaFechamento[]; custo: number | null }> {
  const de = new Date(instante(inicioDaCompetencia(competencia), '00:00', e.fuso)).toISOString()
  const ate = new Date(instante(somarDias(fimDaCompetencia(competencia), 1), '00:00', e.fuso)).toISOString()
  const [custo] = await tx`select valor, por_pacote, valor_bpo from custo_hora where competencia <= ${competencia} order by competencia desc, criado_em desc limit 1`
  const horas = await tx`
    select cliente_id, case when pacote = 'bpo' then 'bpo' else 'contabil' end as pacote,
      coalesce(sum(extract(epoch from fim - inicio)) filter (where ator_tipo = 'pessoa' and confianca <> 'contestada'), 0) / 3600 as horas,
      coalesce(sum(extract(epoch from fim - inicio)) filter (where ator_tipo = 'pessoa' and confianca = 'estimada'), 0) / 3600 as estimadas,
      coalesce(sum((custo->>'centavos')::numeric) filter (where ator_tipo = 'integrante'), 0) / 100 as variaveis
    from sessao_trabalho
    where inicio >= ${de} and inicio < ${ate} and cliente_id is not null and substituida_por is null and ${contaComoReal(tx)}
    group by 1, 2`
  const honorarios = await tx`
    select c.cliente_id, case when i.setor_id = 'bpo_financeiro' then 'bpo' else 'contabil' end as pacote, sum(i.valor) as valor
    from contrato_honorarios c
    join item_contrato i on i.contrato_id = c.id
    where c.situacao in ('ativo', 'encerrado')
      and c.vigente_de <= ${competencia} and (c.vigente_ate is null or c.vigente_ate = '' or c.vigente_ate >= ${competencia})
      and i.vigente_de <= ${competencia} and (i.vigente_ate is null or i.vigente_ate = '' or i.vigente_ate >= ${competencia})
    group by 1, 2`
  const hon = new Map(honorarios.map((h) => [`${h.cliente_id}|${h.pacote}`, Number(h.valor)]))
  const chaves = new Set([...horas.map((h) => `${h.cliente_id}|${h.pacote}`), ...hon.keys()])
  const porChave = new Map(horas.map((h) => [`${h.cliente_id}|${h.pacote}`, h]))
  const dois = (n: number) => Math.round(n * 100) / 100
  const valorDe = (pacote: string) => Number(pacote === 'bpo' && custo?.por_pacote && custo.valor_bpo ? custo.valor_bpo : (custo?.valor ?? 0))
  return {
    custo: custo ? Number(custo.valor) : null,
    linhas: [...chaves].sort().map((k) => {
      const [cliente_id, pacote] = k.split('|') as [string, 'contabil' | 'bpo']
      const h = porChave.get(k)
      // Sem contrato: "não informado", nunca zero (05, 9.2).
      return { cliente_id, pacote, horas: dois(Number(h?.horas ?? 0)), horas_estimadas: dois(Number(h?.estimadas ?? 0)), honorario: hon.get(k) ?? null, variaveis: dois(Number(h?.variaveis ?? 0)), custo_hora: valorDe(pacote) }
    }),
  }
}

/**
 * Reconstrói um período. De uma pessoa, deriva na própria transação e devolve a contagem. Do
 * escritório inteiro (que não cabe no tempo de um pedido), marca os dias e o relógio deriva.
 */
export async function reconstruir(tx: Tx, de: string, ate: string, usuarioId: string | null, agora = Date.now()): Promise<Record<string, number>> {
  // Antes de tudo: o fechamento apaga marcas e só pede a cadeia no fim.
  await travarFechamento(tx)
  const e = await escritorioDoTimesheet(tx)
  const fechadas = e.fechadas
  const aVencer = tx`situacao in ('pendente', 'marcado') and dia >= ${de} and dia <= ${ate} and expira_em < ${new Date(agoraDoTimesheet(agora, e.fuso)).toISOString()} and to_char(dia, 'YYYY-MM') <> all (${[...fechadas]})`
  const desde = new Date(instante(de, '00:00', e.fuso)).toISOString()
  const antes = new Date(instante(somarDias(ate, 1), '00:00', e.fuso)).toISOString()
  // O escritório inteiro: os dias com evento, sinal ou execução no período.
  const doPeriodo = tx`(
      select ator_id as quem, (criado_em at time zone ${e.fuso})::date as dia from evento where ator_tipo = 'pessoa' and resultado = 'ok' and ator_id is not null and criado_em >= ${desde} and criado_em < ${antes}
      union select usuario_id, (em at time zone ${e.fuso})::date from atividade_pulso where em >= ${desde} and em < ${antes}
      union select 'integrante:' || integrante_id, (concluida_em at time zone ${e.fuso})::date from execucao where integrante_id is not null and concluida_em >= ${desde} and concluida_em < ${antes}
    ) x`
  // As pessoas travadas antes das linhas, da cadeia e das marcas delas, na mesma ordem de quem
  // escreve: o relógio de uma pessoa refaz a véspera e a marca no commit.
  const donos = usuarioId
    ? [{ usuario_id: usuarioId }]
    : await tx`
        select usuario_id from item_confirmacao where ${aVencer} and usuario_id is not null
        union select quem from ${doPeriodo} where quem not like 'integrante:%'`
  const travadas = donos.map((d) => String(d.usuario_id))
  await travarPessoas(tx, travadas)
  const vencidos = await tx`update item_confirmacao set situacao = 'expirado' where ${aVencer} ${usuarioId ? tx`and usuario_id = ${usuarioId}` : tx``} returning id`
  if (usuarioId) {
    // A véspera junto: o que atravessa a meia-noite muda o fim dela.
    const r = await derivarPessoa(tx, usuarioId, somarDias(de, -1), ate, agora, e)
    return { ...r, expirados: r.expirados + vencidos.length, pessoas: 1 }
  }
  // A cadeia antes das marcas: quem grava um evento trava a cadeia e só depois marca o dia.
  await tx`select 1 from cadeia_evento where escritorio_id = ${e.id} for update`
  // Só quem foi travado (e os integrantes): o que chegar de outra pessoa agora marca o próprio dia.
  const marcados = await tx`
    insert into derivacao_pendente (escritorio_id, usuario_id, dia)
    select ${e.id}, quem, dia from ${doPeriodo}
    where quem = any(${travadas}) or quem like 'integrante:%'
    order by quem, dia
    on conflict (escritorio_id, usuario_id, dia) do update set marcado_em = now()
    returning usuario_id`
  return { agendados: marcados.length, pessoas: new Set(marcados.map((m) => String(m.usuario_id))).size, expirados: vencidos.length }
}

const PERIODO_MAXIMO = 62

/** Quantos dias pendentes o fechamento deriva dentro do próprio pedido (cerca de 0,1 s por dia). */
const FILA_NO_PEDIDO = 60

const operacoesDeGestao: OperacaoTimesheet[] = [
  {
    nome: 'fechar_mes',
    preparar: async (p) => {
      p.bs.carregarTabela('fechamento_timesheet', [])
      if (!pode(p, 'timesheet.fechar_mes')) return
      const a = arg<{ competencia: string }>(p)
      const e = await escritorioDoTimesheet(p.tx)
      const competencia = competenciaIso(a.competencia)
      await travarFechamento(p.tx)
      const fechadas = await competenciasFechadas(p.tx)
      // O que ainda não foi derivado do mês entra antes da fotografia. Fila grande (depois de
      // uma reconstrução) não cabe no tempo do pedido: o relógio termina e a pessoa fecha depois.
      const [fila] = await p.tx`select count(*)::int as n from derivacao_pendente where to_char(dia, 'YYYY-MM') = ${competencia}`
      const derivando = Number(fila.n) > FILA_NO_PEDIDO
      const de = new Date(instante(inicioDaCompetencia(competencia), '00:00', e.fuso)).toISOString()
      const ate = new Date(instante(somarDias(fimDaCompetencia(competencia), 1), '00:00', e.fuso)).toISOString()
      const grava = !fechadas.has(competencia) && !p.validarApenas && !derivando
      // Cronômetro aberto de conta desativada: não tem quem pare, e o fechamento o encerra.
      const esquecido = p.tx`u.escritorio_id = s.escritorio_id and u.id = s.usuario_dono_id and u.situacao <> 'ativo' and s.origem = 'manual' and s.ao_vivo and s.substituida_por is null and s.inicio >= ${de} and s.inicio < ${ate}`
      if (grava) {
        // Todas as pessoas travadas antes de tirar as marcas e de mexer nas linhas (a ordem de quem escreve).
        const quem = await p.tx`
          select usuario_id from derivacao_pendente where to_char(dia, 'YYYY-MM') = ${competencia} and usuario_id not like 'integrante:%'
          union select s.usuario_dono_id from sessao_trabalho s join usuario u on ${esquecido}
          order by usuario_id`
        for (const u of quem) await travarPessoa(p.tx, String(u.usuario_id))
        // Só o que foi travado (e os integrantes): marca de outra pessoa que chegue agora fica para o relógio.
        const travadas = quem.map((u) => String(u.usuario_id))
        const marcas = await p.tx`delete from derivacao_pendente where to_char(dia, 'YYYY-MM') = ${competencia} and (usuario_id = any(${travadas}) or usuario_id like 'integrante:%') returning usuario_id, dia`
        for (const u of [...new Set(marcas.map((m) => String(m.usuario_id)))]) {
          const dias = marcas.filter((m) => String(m.usuario_id) === u).map((m) => String(m.dia))
          for (const dia of u.startsWith('integrante:') ? dias : comAVespera(dias)) {
            if (u.startsWith('integrante:')) await derivarIntegrante(p.tx, u.slice('integrante:'.length), dia, dia, e)
            else await derivarPessoa(p.tx, u, dia, dia, Date.now(), e)
          }
        }
      }
      // Daqui em diante ninguém escreve na competência até o fim: a mesma trava que o gatilho pega.
      await p.tx`select pg_advisory_xact_lock(hashtextextended(${`timesheet:competencia:${e.id}:${competencia}`}, 0))`
      // O cronômetro esquecido é encerrado sem contar tempo.
      if (grava) await p.tx`update sessao_trabalho s set ao_vivo = false from usuario u where ${esquecido}`
      const abertos = await p.tx`
        select distinct u.nome from sessao_trabalho s join usuario u on u.id = s.usuario_dono_id
        where s.origem = 'manual' and s.ao_vivo and s.substituida_por is null and s.inicio >= ${de} and s.inicio < ${ate} and u.situacao = 'ativo'
        order by 1 limit 10`
      const [estimadas] = await p.tx`
        select count(*)::int as n, coalesce(sum(extract(epoch from fim - inicio)), 0)::float / 3600 as horas from sessao_trabalho
        where derivacao = 'eventos' and confianca = 'estimada' and substituida_por is null and inicio >= ${de} and inicio < ${ate}`
      const [contestadas] = await p.tx`
        select count(*)::int as n from sessao_trabalho
        where contestacao->>'status' = 'pendente' and inicio >= ${de} and inicio < ${ate}
          and (substituida_por is null or (substituida_por = 'descartada' and contestacao->>'do_descarte' = 'true'))`
      preparado.set(a, {
        contestadas: Number(contestadas.n),
        ...(await calcularFechamento(p.tx, competencia, e)),
        fechada: fechadas.has(competencia),
        derivando,
        atual: diaLocal(Date.now(), e.fuso).slice(0, 7),
        abertos: abertos.map((x) => String(x.nome)),
        estimadas: { n: Number(estimadas.n), horas: Math.round(Number(estimadas.horas) * 100) / 100 },
      })
    },
    executar: (a: { competencia: string; sem_estimadas?: boolean }) => {
      const x = preparado.get(a) as { linhas: LinhaFechamento[]; custo: number | null; fechada: boolean; derivando: boolean; atual: string; abertos: string[]; estimadas: { n: number; horas: number }; contestadas: number }
      const ctx = exigir('timesheet.fechar_mes')
      const competencia = competenciaIso(a.competencia)
      if (x.fechada) throw new ErroRegra(`A competência ${competencia} já está fechada.`, 'COMPETENCIA_FECHADA')
      if (competencia >= x.atual) throw new ErroRegra('Só se fecha mês que já terminou.')
      if (x.derivando) throw new ErroRegra(`O Timesheet de ${competencia} ainda está sendo calculado. Tente fechar de novo em alguns minutos.`)
      if (x.abertos.length) throw new ErroRegra(`Há cronômetro aberto em ${competencia} (${x.abertos.join(', ')}): quem iniciou precisa parar antes de fechar.`)
      if (x.contestadas && !a.sem_estimadas)
        throw new ErroRegra(`Há ${x.contestadas} ${x.contestadas === 1 ? 'contestação aguardando' : 'contestações aguardando'} o Gestor em ${competencia}; o tempo contestado fica fora do fechamento. Decida antes ou feche assim mesmo com \`sem_estimadas\`.`)
      if (x.estimadas.n && !a.sem_estimadas)
        throw new ErroRegra(`Há ${x.estimadas.n} ${x.estimadas.n === 1 ? 'sessão estimada' : 'sessões estimadas'} sem confirmação em ${competencia} (${String(x.estimadas.horas).replace('.', ',')} h), que ficam fora do fechamento. Peça a confirmação ou feche assim mesmo com \`sem_estimadas\`.`)
      if (x.custo === null) throw new ErroRegra('Defina o custo-hora antes de fechar o mês.')
      if (!x.linhas.length) throw new ErroRegra(`Não há horas nem honorário em ${competencia} para fechar.`)
      const b = bancoAtual()
      const quando = agoraIso()
      b.transacao((tx) => {
        x.linhas.forEach((l, i) =>
          tx.gravar('fechamento_timesheet', { id: `ft-${randomUUID()}`, escritorio_id: b.escritorioId ?? '', criado_em: quando, atualizado_em: quando, ordem: i + 1, competencia, marcos: [], ...l }),
        )
        registrarEvento(tx, ctx, { nome: 'timesheet.fechar_mes', ferramenta: 'timesheet.fechar_mes', texto: `${nomeDoAtor(ctx.ator)} fechou o Timesheet de ${competencia}: ${x.linhas.length} clientes`, visivel_na_linha_do_tempo: false })
      })
      return { competencia, linhas: x.linhas.length, estimadas_fora: x.estimadas.n, contestadas_fora: x.contestadas }
    },
  },
  {
    nome: 'reconstruir',
    preparar: async (p) => {
      const a = arg<{ de: string; ate: string; usuario_id?: string }>(p)
      const dias = (Date.parse(a.ate) - Date.parse(a.de)) / 86_400_000
      if (dias < 0 || dias >= PERIODO_MAXIMO) return
      const e = await escritorioDoTimesheet(p.tx)
      const desde = primeiroDiaDerivavel(Date.now(), e.fuso)
      if (a.de < desde) return void preparado.set(a, { antigoDemais: desde })
      preparado.set(a, {})
      if (!p.validarApenas && pode(p, 'timesheet.reconstruir')) preparado.set(a, { resultado: await reconstruir(p.tx, a.de, a.ate, a.usuario_id ?? null) })
    },
    executar: (a: { de: string; ate: string; usuario_id?: string }) => {
      const ctx = exigir('timesheet.reconstruir')
      const x = preparado.get(a) as { resultado?: Record<string, number>; antigoDemais?: string } | undefined
      if (!x) throw new ErroRegra(`Período inválido: até ${PERIODO_MAXIMO} dias, com o fim depois do início.`)
      if (x.antigoDemais) throw new ErroRegra(`Os sinais de presença são guardados por ${RETENCAO_PULSO_DIAS} dias: dá para reconstruir a partir de ${x.antigoDemais.split('-').reverse().join('/')}.`)
      const r = x.resultado ?? {}
      bancoAtual().transacao((tx) =>
        registrarEvento(tx, ctx, { nome: 'timesheet.reconstruir', ferramenta: 'timesheet.reconstruir', texto: `${nomeDoAtor(ctx.ator)} ${a.usuario_id ? `reconstruiu o Timesheet de ${a.de} a ${a.ate}: ${r.novas ?? 0} sessões novas, ${r.ajustadas ?? 0} ajustadas` : `pediu a reconstrução do Timesheet de ${a.de} a ${a.ate}`}`, visivel_na_linha_do_tempo: false }),
      )
      return r
    },
  },
  {
    nome: 'calibrar',
    preparar: async (p) => {
      p.bs.carregarTabela('duracao_padrao', [])
      if (!pode(p, 'timesheet.calibrar')) return
      const a = arg<object>(p)
      // Mediana das sessões medidas: pelo menos 20 por atividade (05, 11.2).
      const medidas = await p.tx`
        select atividade_id, count(*)::int as n, percentile_cont(0.5) within group (order by extract(epoch from fim - inicio) / 60) as mediana
        from sessao_trabalho
        where ator_tipo = 'pessoa' and substituida_por is null and atividade_id is not null and confianca in ('automatica', 'confirmada') and origem <> 'manual'
          and inicio >= now() - interval '180 days'
        group by atividade_id having count(*) >= 20
        order by atividade_id`
      p.bs.carregarTabela('duracao_padrao', (await p.tx`select * from duracao_padrao for update`) as unknown as Registro[])
      preparado.set(a, medidas)
    },
    executar: (a: object) => {
      const medidas = preparado.get(a) as { atividade_id: string; n: number; mediana: number }[]
      const ctx = exigir('timesheet.calibrar')
      const b = bancoAtual()
      const atuais = new Map(repos.duracoesPadrao.listar().map((d) => [d.atividade_id, d]))
      const quando = agoraIso()
      b.transacao((tx) => {
        for (const m of medidas) {
          const d = atuais.get(m.atividade_id)
          const mediana_min = Math.max(1, Math.round(Number(m.mediana)))
          tx.gravar(
            'duracao_padrao',
            d
              ? { ...d, mediana_min, n: Number(m.n), atualizado_em: quando }
              : { id: `dp-${m.atividade_id}`, escritorio_id: b.escritorioId ?? '', criado_em: quando, atualizado_em: quando, atividade_id: m.atividade_id, rotulo: m.atividade_id, catalogo_min: mediana_min, mediana_min, n: Number(m.n), origem: 'calibracao' },
          )
        }
        registrarEvento(tx, ctx, { nome: 'timesheet.calibrar', ferramenta: 'timesheet.calibrar', texto: `${nomeDoAtor(ctx.ator)} recalculou as durações medidas: ${medidas.length} atividades`, visivel_na_linha_do_tempo: false })
      })
      return { atividades: medidas.length }
    },
  },
  {
    nome: 'configurar',
    preparar: async (p) => {
      const a = arg<{ duracoes?: { atividade_id: string }[] }>(p)
      p.bs.carregarTabela('escritorio', (await p.tx`select * from escritorio for update`) as unknown as Registro[])
      p.bs.carregarTabela('duracao_padrao', (await p.tx`select * from duracao_padrao for update`) as unknown as Registro[])
      preparado.set(a, await escritorioDoTimesheet(p.tx))
    },
    executar: (a: Partial<ConfigTimesheet> & { inatividade_min?: number; duracoes?: { atividade_id: string; adotada_min: number | null }[] }) => {
      const e = preparado.get(a) as Escritorio_
      const ctx = exigir('timesheet.configurar')
      const b = bancoAtual()
      const { inatividade_min, duracoes, ...novos } = a
      const cfg = { ...e.cfg, ...novos }
      if (cfg.jornada_fim <= cfg.jornada_inicio || cfg.intervalo_fim < cfg.intervalo_inicio) throw new ErroRegra('Confira os horários da jornada e do intervalo.')
      const atual = b.ler('escritorio')[0]
      const quando = agoraIso()
      const atuais = new Map(repos.duracoesPadrao.listar().map((d) => [d.atividade_id, d]))
      b.transacao((tx) => {
        if (inatividade_min !== undefined || Object.keys(novos).length)
          tx.gravar('escritorio', { ...atual, inatividade_min: inatividade_min ?? atual.inatividade_min, configuracao: { ...atual.configuracao, timesheet: cfg }, atualizado_em: quando })
        for (const x of duracoes ?? []) {
          const d = atuais.get(x.atividade_id)
          if (!d) throw new ErroRegra(`Não há duração padrão para ${x.atividade_id}: calibre antes de adotar.`)
          tx.gravar('duracao_padrao', { ...d, adotada_min: x.adotada_min, origem: x.adotada_min === null ? 'catalogo' : 'escritorio', atualizado_em: quando })
        }
        registrarEvento(tx, ctx, { nome: 'timesheet.configurar', ferramenta: 'timesheet.configurar', texto: `${nomeDoAtor(ctx.ator)} mudou a configuração do Timesheet`, visivel_na_linha_do_tempo: false })
      })
      return { configurado: true }
    },
  },
]

/* ---------- cores e portais ---------- */

const operacoesDeIntegracao: OperacaoTimesheet[] = [
  {
    nome: 'equivalencia',
    executar: (a: { equivalencia_id: string; atividade_id: string | null; nao_medido?: boolean }) => {
      const atividade_id = a.nao_medido ? null : a.atividade_id
      return repos.equivalencias.atualizar(a.equivalencia_id, { atividade_id, situacao: a.nao_medido ? 'nao_medido' : atividade_id ? 'equivalente' : 'sem_equivalente' }, { ferramenta: 'core.equivalencia' })
    },
  },
  {
    nome: 'conectar_core',
    preparar: async (p) => p.bs.carregarTabela('conector_core', (await p.tx`select * from conector_core for update`) as unknown as Registro[]),
    // Só a configuração: a credencial do core é do conector (trilha BE-E4A), nunca daqui.
    executar: (a: { core: 'Alterdata' | 'Domínio' | 'Questor' | 'Contmatic'; modo: string; mapa_departamento?: { core: string; setor_id: string | null }[]; mapa_responsavel?: { core: string; usuario_id: string | null }[] }) => {
      const atual = repos.conectoresCore.listar((c) => c.core === a.core)[0]
      if (atual) return repos.conectoresCore.atualizar(atual.id, { modo: a.modo, ...(a.mapa_departamento ? { mapa_departamento: a.mapa_departamento } : {}), ...(a.mapa_responsavel ? { mapa_responsavel: a.mapa_responsavel } : {}) }, { ferramenta: 'core.conectar' })
      const importacao = /relat|arquivo|importa/i.test(a.modo)
      return repos.conectoresCore.criar(
        { core: a.core, modo: a.modo, status: importacao ? 'importacao' : 'nao_conectado', detalhe: importacao ? 'aguardando o primeiro arquivo' : 'sem credencial', mapa_departamento: a.mapa_departamento ?? [], mapa_responsavel: a.mapa_responsavel ?? [] },
        { ferramenta: 'core.conectar' },
      )
    },
  },
  {
    nome: 'pedir_portal',
    preparar: async (p) => p.bs.carregarTabela('portal_extensao', (await p.tx`select * from portal_extensao`) as unknown as Registro[]),
    executar: (a: { portal: string; dominio: string; motivo: string }) => {
      const quem = exigirPessoa(contextoAtual(), 'pedir um portal')
      if (repos.portaisExtensao.listar((x) => x.dominio === a.dominio).length) throw new ErroRegra('Esse domínio já está na lista.')
      return repos.portaisExtensao.criar({ ...a, leitura: 'a definir', atividade_sugerida: '', situacao: 'pedido', pedido_por: quem, versao: 1 }, { ferramenta: 'extensao.portal.pedir' })
    },
  },
  {
    nome: 'configurar_portal',
    preparar: async (p) => p.bs.carregarTabela('portal_extensao', (await p.tx`select * from portal_extensao for update`) as unknown as Registro[]),
    executar: ({ portal_id, ...m }: { portal_id: string; situacao?: 'ativo' | 'desligado'; dominio?: string; leitura?: string; atividade_sugerida?: string }) => {
      const atual = repos.portaisExtensao.obter(portal_id)
      if (!atual) throw new ErroRegra(`Não encontrei o portal ${portal_id}.`)
      return repos.portaisExtensao.atualizar(portal_id, { ...m, versao: atual.versao + 1 }, { ferramenta: 'extensao.portal.configurar' })
    },
  },
  {
    nome: 'pausar',
    preparar: async (p) => {
      const a = arg<object>(p)
      const e = await escritorioDoTimesheet(p.tx)
      p.bs.carregarTabela('vinculo_extensao', p.usuarioId ? ((await p.tx`select * from vinculo_extensao where usuario_id = ${p.usuarioId} for update`) as unknown as Registro[]) : [])
      preparado.set(a, e)
    },
    executar: (a: { ate: '30min' | 'fim_do_dia' | 'religar' | 'retomar' }) => {
      const e = preparado.get(a) as Escritorio_
      const ctx = exigir('extensao.pausar')
      const u = exigirPessoa(ctx, 'pausar a extensão')
      const v = repos.vinculosExtensao.listar((x) => x.usuario_id === u)[0]
      if (!v) throw new ErroRegra('A extensão não está vinculada à sua conta.')
      const agora = Date.now()
      const quando = new Date(agora).toISOString()
      const ate =
        a.ate === 'retomar'
          ? null
          : a.ate === '30min'
            ? new Date(agora + 30 * 60_000).toISOString()
            : a.ate === 'fim_do_dia'
              ? new Date(instante(somarDias(diaLocal(agora, e.fuso), 1), '00:00', e.fuso)).toISOString()
              : '9999-01-01T00:00:00.000Z'
      // Os mesmos rótulos da tela, que escreve "pausada {rótulo}".
      const rotulo = { '30min': 'por 30 min', fim_do_dia: 'até o fim do dia', religar: 'até eu religar', retomar: null }[a.ate]
      // Sem evento: pausar é direito, não é dado de desempenho. Do passado fica só o que ainda
      // barra pulso atrasado (o prazo em que a fila da extensão é aceita).
      const recentes = (v.pausas ?? [])
        .filter((p) => !p.ate || Date.parse(p.ate) > agora - PULSO_MAIS_ANTIGO_MS)
        .map((p) => (!p.ate || Date.parse(p.ate) > agora ? { ...p, ate: quando } : p))
      const pausas = ate ? [...recentes, { de: quando, ate: a.ate === 'religar' ? null : ate, rotulo: rotulo! }] : recentes
      bancoAtual().transacao((tx) => tx.gravar('vinculo_extensao', { ...v, pausada_ate: ate, pausa_rotulo: rotulo, pausas, atualizado_em: quando }))
      return { pausada_ate: ate }
    },
  },
]

export const operacoesTimesheet: OperacaoTimesheet[] = [
  ...operacoesDeConfirmacao,
  ...operacoesDeLancamento,
  ...operacoesDeCadastro,
  ...operacoesDeGestao,
  ...operacoesDeIntegracao,
]

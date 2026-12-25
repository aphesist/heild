import { autorizar, ErroPermissao, ErroRegra, veCustoHora, type Contexto, type Perfil } from '@heild/dominio'
import { buracos } from './derivar.ts'
import { competenciasFechadas, escritorioDoTimesheet, hojeDoTimesheet, podeVerCliente, vinculoVigente, type Escritorio_, type Tx } from './base.ts'
import { calcularFechamento, contaComoReal } from './operacoes.ts'
import { competenciaIso, diaLocal, diasEntre, fimDaCompetencia, inicioDaCompetencia, instante, somarDias, util } from './tempo.ts'

/**
 * Os relatórios do módulo (05, 7 e 9): leituras paginadas por cursor de chave, com teto de
 * período e de linhas, um número fixo de consultas por página (sem N+1).
 *
 * Quem vê: cada um, o próprio; o Gestor, os setores que gere; a Rentabilidade, o Administrador e
 * o Gestor que gere Gestão ou Financeiro. Quem não vê o custo-hora (`veCustoHora`: com a
 * restrição ligada, o Gestor) recebe só as horas e a faixa da margem: custo, margem, honorário ou
 * variáveis em reais, divididos pelas horas, entregariam o valor. Com a carteira ligada, o Gestor
 * não recebe cliente de fora dela.
 */

export const PERIODO_MAXIMO_DIAS = 62
export const PERIODO_DA_COBERTURA = 31

export interface Pagina<T> {
  linhas: T[]
  totais?: Record<string, number | null>
  cursor: string | null
}

const codificar = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
function decodificar(s: string | undefined): string[] | null {
  if (!s) return null
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'))
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v
  } catch {
    /* cai no erro abaixo */
  }
  throw new ErroRegra('Cursor inválido.', 'CURSOR_INVALIDO')
}

const dois = (n: number) => Math.round(n * 100) / 100
const horas = (segundos: unknown) => dois(Number(segundos ?? 0) / 3600)

function exigir(ctx: Contexto, ferramenta: string) {
  const d = autorizar(ctx, ferramenta, {}, 'ler')
  if (!d.permitido) throw new ErroPermissao(ferramenta, d.motivo)
}

function perfilDe(ctx: Contexto): Perfil {
  if (ctx.ator.tipo === 'pessoa') return ctx.ator.perfil
  if (ctx.ator.tipo === 'integrante' && ctx.ator.dono) return ctx.ator.dono
  throw new ErroPermissao('timesheet.listar_sessoes', 'Relatório do Timesheet é da equipe.')
}

const setoresGeridos = (p: Perfil) => [...new Set(p.vinculos.filter((v) => v.modo === 'gestao').map((v) => String(v.setor)))]

/** O que a pessoa alcança: tudo (Administrador), os setores que gere, ou só o próprio. */
export function alcance(p: Perfil): { todos: boolean; setores: string[] } {
  if (p.papel === 'administrador') return { todos: true, setores: [] }
  return { todos: false, setores: p.papel === 'gestor' ? setoresGeridos(p) : [] }
}

export function vePorRentabilidade(p: Perfil): boolean {
  return p.papel === 'administrador' || (p.papel === 'gestor' && setoresGeridos(p).some((s) => s === 'gestao_atendimento' || s === 'financeiro_escritorio'))
}

function periodo(de: string, ate: string, teto: number) {
  const dias = (Date.parse(ate) - Date.parse(de)) / 86_400_000
  if (dias < 0 || dias >= teto) throw new ErroRegra(`Período inválido: até ${teto} dias, com o fim depois do início.`)
}

const limites = (e: Escritorio_, de: string, ate: string) => ({
  desde: new Date(instante(de, '00:00', e.fuso)).toISOString(),
  antes: new Date(instante(somarDias(ate, 1), '00:00', e.fuso)).toISOString(),
})

/* ---------- cobertura ---------- */

export interface LinhaCobertura {
  usuario_id: string
  nome: string
  horas_registradas: number
  horas_automaticas: number
  horas_estimadas: number
  horas_confirmadas: number
  horas_manuais: number
  horas_fora_da_jornada: number
  horas_sem_classificacao: number
  horas_capacidade: number
  dias_de_ausencia: number
  /** Automáticas ÷ (registradas + sem classificação); nula sem hora nenhuma. */
  cobertura_pct: number | null
}

export async function relatorioCobertura(tx: Tx, ctx: Contexto, q: { de: string; ate: string; setor_id?: string; usuario_id?: string; limite?: number; cursor?: string }, agora = Date.now()): Promise<Pagina<LinhaCobertura>> {
  exigir(ctx, 'timesheet.listar_sessoes')
  periodo(q.de, q.ate, PERIODO_DA_COBERTURA)
  const p = perfilDe(ctx)
  const a = alcance(p)
  if (q.usuario_id && q.usuario_id !== p.usuario_id && !a.todos && !a.setores.length) throw new ErroPermissao('timesheet.listar_sessoes', 'Você vê só o próprio tempo.')
  if (q.setor_id && !a.todos && !a.setores.includes(q.setor_id)) throw new ErroPermissao('timesheet.listar_sessoes', 'Só dos setores que você gere.')
  const e = await escritorioDoTimesheet(tx)
  const { desde, antes } = limites(e, q.de, q.ate)
  const limite = Math.min(q.limite ?? 20, 50)
  const depois = decodificar(q.cursor)?.[0] ?? ''
  const porSetor = q.setor_id ? [q.setor_id] : null

  const escopo = a.todos
    ? porSetor
      ? tx`and exists (select 1 from vinculo_setor v where v.usuario_id = u.id and ${vinculoVigente(tx)} and v.setor_id in ${tx(porSetor)})`
      : tx``
    : a.setores.length
      ? porSetor
        ? tx`and exists (select 1 from vinculo_setor v where v.usuario_id = u.id and ${vinculoVigente(tx)} and v.setor_id in ${tx(porSetor)})`
        : tx`and (u.id = ${p.usuario_id} or exists (select 1 from vinculo_setor v where v.usuario_id = u.id and ${vinculoVigente(tx)} and v.setor_id in ${tx(a.setores)}))`
      : tx`and u.id = ${p.usuario_id}`
  const pessoas = await tx`
    select u.id, u.nome from usuario u
    where u.situacao = 'ativo' and u.id > ${depois} ${q.usuario_id ? tx`and u.id = ${q.usuario_id}` : tx``} ${escopo}
    order by u.id limit ${limite + 1}`
  const pagina = pessoas.slice(0, limite)
  const ids = pagina.map((u) => String(u.id))
  if (!ids.length) return { linhas: [], cursor: null }

  // Dos outros, o Gestor vê só as horas dos setores que gere (ou do setor filtrado); o próprio, inteiro.
  const setores = porSetor ?? (a.todos ? null : a.setores.length ? a.setores : null)
  const recorte = setores ? tx`and (setor_id in ${tx(setores)} ${porSetor ? tx`` : tx`or usuario_dono_id = ${p.usuario_id}`})` : tx``
  const sessoes = await tx`
    select usuario_dono_id as u,
      sum(extract(epoch from fim - inicio)) filter (where confianca <> 'contestada') as registradas,
      sum(extract(epoch from fim - inicio)) filter (where confianca = 'automatica') as automaticas,
      sum(extract(epoch from fim - inicio)) filter (where confianca = 'estimada') as estimadas,
      sum(extract(epoch from fim - inicio)) filter (where confianca = 'confirmada' and origem <> 'manual') as confirmadas,
      sum(extract(epoch from fim - inicio)) filter (where origem = 'manual' and confianca <> 'contestada') as manuais,
      sum(extract(epoch from fim - inicio)) filter (where fora_da_jornada and confianca <> 'contestada') as fora
    from sessao_trabalho
    where usuario_dono_id in ${tx(ids)} and ator_tipo = 'pessoa' and substituida_por is null and inicio >= ${desde} and inicio < ${antes} ${recorte}
    group by usuario_dono_id`
  const ocupacao = await tx`
    select usuario_dono_id as u, inicio, fim from sessao_trabalho
    where usuario_dono_id in ${tx(ids)} and ator_tipo = 'pessoa' and substituida_por is null and inicio >= ${desde} and inicio < ${antes}
    order by usuario_dono_id, inicio`
  const ausencias = await tx`select usuario_id as u, inicio, fim from ausencia where usuario_id in ${tx(ids)} and inicio <= ${q.ate} and fim >= ${q.de} and arquivado_em is null`

  const hoje = diaLocal(agora, e.fuso)
  const passado = hojeDoTimesheet(agora, e.fuso)
  const dias = diasEntre(q.de, q.ate < hoje ? q.ate : hoje).filter(util)
  const minutos = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3))
  const jornada = (minutos(e.cfg.jornada_fim) - minutos(e.cfg.jornada_inicio) - (minutos(e.cfg.intervalo_fim) - minutos(e.cfg.intervalo_inicio))) / 60
  const porPessoa = new Map(sessoes.map((s) => [String(s.u), s]))

  const linhas = pagina.map((u) => {
    const id = String(u.id)
    const s = porPessoa.get(id)
    const fora = ausencias.filter((x) => x.u === id)
    const ausente = (d: string) => fora.some((x) => d >= String(x.inicio) && d <= String(x.fim))
    const meus = ocupacao.filter((o) => o.u === id).map((o) => ({ inicio: Date.parse(String(o.inicio)), fim: Date.parse(String(o.fim)) }))
    const comRegistro = new Set(meus.map((m) => diaLocal(m.inicio, e.fuso)))
    // Sem classificação: buraco na jornada de dia passado em que houve registro (05, 11).
    const semClassificacao = dias.filter((d) => d < passado && comRegistro.has(d) && !ausente(d)).reduce((t, d) => t + buracos(meus, d, e).reduce((x, b) => x + b.fim - b.inicio, 0), 0) / 1000
    const registradas = horas(s?.registradas)
    const sem = horas(semClassificacao)
    const automaticas = horas(s?.automaticas)
    return {
      usuario_id: id,
      nome: String(u.nome),
      horas_registradas: registradas,
      horas_automaticas: automaticas,
      horas_estimadas: horas(s?.estimadas),
      horas_confirmadas: horas(s?.confirmadas),
      horas_manuais: horas(s?.manuais),
      horas_fora_da_jornada: horas(s?.fora),
      horas_sem_classificacao: sem,
      horas_capacidade: dois(dias.filter((d) => !ausente(d)).length * jornada),
      dias_de_ausencia: dias.filter(ausente).length,
      cobertura_pct: registradas + sem > 0 ? Math.round((automaticas / (registradas + sem)) * 100) : null,
    }
  })
  return { linhas, cursor: pessoas.length > limite ? codificar([ids.at(-1)]) : null }
}

/** Os clientes que a carteira tira de quem não é Administrador. */
async function clientesForaDaCarteira(tx: Tx, ctx: Contexto): Promise<string[]> {
  if (perfilDe(ctx).papel === 'administrador') return []
  const todos = await tx`select id from cliente`
  return todos.map((c) => String(c.id)).filter((id) => !podeVerCliente(ctx, id))
}

/* ---------- rentabilidade ---------- */

export interface LinhaRentabilidade {
  id: string
  nome: string
  horas: number
  horas_estimadas: number
  /** Nulo: sem contrato, "não informado" (nunca zero). */
  honorario: number | null
  variaveis: number
  custo: number
  margem: number | null
  margem_pct: number | null
  /** Para quem não vê o custo-hora, no lugar de custo, margem e percentual. */
  faixa_margem?: FaixaMargem | null
  deficitario: boolean
  por_setor?: { setor_id: string; horas: number }[]
}

export type FaixaMargem = 'negativa' | 'ate_20' | 'de_20_a_40' | 'acima_de_40'

const faixaDe = (pct: number | null): FaixaMargem | null => (pct === null ? null : pct < 0 ? 'negativa' : pct < 20 ? 'ate_20' : pct < 40 ? 'de_20_a_40' : 'acima_de_40')

interface Base {
  cliente_id: string
  pacote: 'contabil' | 'bpo'
  horas: number
  horas_estimadas: number
  honorario: number | null
  variaveis: number
  custo_hora: number
}

export async function relatorioRentabilidade(
  tx: Tx,
  ctx: Contexto,
  q: { competencia: string; agrupar?: 'cliente' | 'setor'; pacote?: 'todos' | 'contabil' | 'bpo'; so_medidas?: boolean; limite?: number; cursor?: string },
  agora = Date.now(),
) {
  exigir(ctx, 'timesheet.listar_sessoes')
  const p = perfilDe(ctx)
  if (!vePorRentabilidade(p)) throw new ErroPermissao('timesheet.listar_sessoes', 'A rentabilidade é do Administrador e do Gestor que gere Gestão ou Financeiro.')
  const e = await escritorioDoTimesheet(tx)
  const competencia = competenciaIso(q.competencia)
  const atual = diaLocal(agora, e.fuso).slice(0, 7)
  if (competencia > atual) throw new ErroRegra('A competência ainda não começou.')
  const fechada = (await competenciasFechadas(tx)).has(competencia)
  const pacote = q.pacote ?? 'todos'
  const doPacote = (l: { pacote: string }) => pacote === 'todos' || l.pacote === pacote

  // Fechada lê a fotografia; aberta, as sessões até hoje, com o honorário proporcional.
  let base: Base[]
  let custoHora: number | null
  let fator = 1
  if (fechada) {
    base = (await tx`select cliente_id, pacote, horas, horas_estimadas, honorario, variaveis, custo_hora from fechamento_timesheet where competencia = ${competencia}`) as unknown as Base[]
    custoHora = base.find((l) => l.pacote === 'contabil')?.custo_hora ?? base[0]?.custo_hora ?? null
  } else {
    const x = await calcularFechamento(tx, competencia, e)
    base = x.linhas
    custoHora = x.custo
    if (competencia === atual) {
      const uteis = (de: string, ate: string) => diasEntre(de, ate).filter(util).length
      fator = uteis(inicioDaCompetencia(competencia), diaLocal(agora, e.fuso)) / uteis(inicioDaCompetencia(competencia), fimDaCompetencia(competencia))
    }
  }
  const fora = await clientesForaDaCarteira(tx, ctx)
  const escondidos = new Set(fora)
  base = base.filter((l) => doPacote(l) && !escondidos.has(l.cliente_id))
  const horasDe = (l: Base) => l.horas - (q.so_medidas ? l.horas_estimadas : 0)
  const honorarioDe = (v: number | null) => (v === null ? null : dois(v * fator))

  const { desde, antes } = limites(e, inicioDaCompetencia(competencia), fimDaCompetencia(competencia))
  const recorte = pacote === 'todos' ? tx`` : pacote === 'bpo' ? tx`and pacote = 'bpo'` : tx`and pacote <> 'bpo'`
  const linhaDe = (id: string, nome: string, ls: { horas: number; horas_estimadas: number; honorario: number | null; variaveis: number; custo: number }) => {
    const margem = ls.honorario === null || custoHora === null ? null : dois(ls.honorario - ls.custo)
    return { id, nome, horas: dois(ls.horas), horas_estimadas: dois(ls.horas_estimadas), honorario: ls.honorario, variaveis: dois(ls.variaveis), custo: dois(ls.custo), margem, margem_pct: ls.honorario && margem !== null ? Math.round((margem / ls.honorario) * 100) : null, deficitario: false }
  }
  const somaHonorario = (v: (number | null)[]) => (v.some((x) => x !== null) ? v.reduce<number>((t, x) => t + (x ?? 0), 0) : null)

  let todas: LinhaRentabilidade[]
  if ((q.agrupar ?? 'cliente') === 'setor') {
    const porSetor = await tx`
      select setor_id, case when pacote = 'bpo' then 'bpo' else 'contabil' end as pacote,
        coalesce(sum(extract(epoch from fim - inicio)) filter (where ator_tipo = 'pessoa' and confianca <> 'contestada' and ${contaComoReal(tx)}), 0) / 3600 as horas,
        coalesce(sum(extract(epoch from fim - inicio)) filter (where ator_tipo = 'pessoa' and confianca = 'estimada' and ${contaComoReal(tx)}), 0) / 3600 as estimadas,
        coalesce(sum(extract(epoch from fim - inicio)) filter (where ator_tipo = 'pessoa' and confianca = 'estimada' and derivacao = 'eventos'), 0) / 3600 as a_confirmar,
        coalesce(sum((custo->>'centavos')::numeric) filter (where ator_tipo = 'integrante' and ${contaComoReal(tx)}), 0) / 100 as variaveis
      from sessao_trabalho
      where inicio >= ${desde} and inicio < ${antes} and cliente_id is not null and cliente_id <> all (${fora}) and substituida_por is null ${recorte}
      group by 1, 2`
    const honorarios = await tx`
      select i.setor_id, sum(i.valor) as valor from contrato_honorarios c join item_contrato i on i.contrato_id = c.id
      where c.situacao in ('ativo', 'encerrado') and c.cliente_id <> all (${fora})
        and c.vigente_de <= ${competencia} and (c.vigente_ate is null or c.vigente_ate = '' or c.vigente_ate >= ${competencia})
        and i.vigente_de <= ${competencia} and (i.vigente_ate is null or i.vigente_ate = '' or i.vigente_ate >= ${competencia})
        ${pacote === 'todos' ? tx`` : pacote === 'bpo' ? tx`and i.setor_id = 'bpo_financeiro'` : tx`and i.setor_id <> 'bpo_financeiro'`}
      group by i.setor_id`
    const valorDe = (pac: string) => base.find((l) => l.pacote === pac)?.custo_hora ?? custoHora ?? 0
    const setores = [...new Set([...porSetor.map((s) => String(s.setor_id)), ...honorarios.map((h) => String(h.setor_id))])]
    todas = setores.map((setor) => {
      const ls = porSetor.filter((s) => s.setor_id === setor)
      const h = honorarios.find((x) => x.setor_id === setor)
      const horasSetor = ls.reduce((t, l) => t + Number(l.horas) - (q.so_medidas ? Number(l.estimadas) : 0), 0)
      const variaveis = ls.reduce((t, l) => t + Number(l.variaveis), 0)
      const custo = ls.reduce((t, l) => t + (Number(l.horas) - (q.so_medidas ? Number(l.estimadas) : 0)) * valorDe(String(l.pacote)), 0) + variaveis
      return linhaDe(setor, setor, { horas: horasSetor, horas_estimadas: ls.reduce((t, l) => t + Number(l.estimadas) + Number(l.a_confirmar), 0), honorario: h ? honorarioDe(Number(h.valor)) : null, variaveis, custo })
    })
  } else {
    const clientes = [...new Set(base.map((l) => l.cliente_id))]
    const nomes = new Map((clientes.length ? await tx`select id, nome from cliente where id in ${tx(clientes)}` : []).map((c) => [String(c.id), String(c.nome)]))
    const porCliente = new Map<string, Base[]>()
    for (const l of base) porCliente.set(l.cliente_id, [...(porCliente.get(l.cliente_id) ?? []), l])
    todas = [...porCliente.entries()].map(([id, ls]) => {
      const variaveis = ls.reduce((t, l) => t + l.variaveis, 0)
      return linhaDe(id, nomes.get(id) ?? id, {
        horas: ls.reduce((t, l) => t + horasDe(l), 0),
        horas_estimadas: ls.reduce((t, l) => t + l.horas_estimadas, 0),
        honorario: honorarioDe(somaHonorario(ls.map((l) => l.honorario))),
        variaveis,
        custo: ls.reduce((t, l) => t + horasDe(l) * l.custo_hora, 0) + variaveis,
      })
    })
    // Deficitário: negativo no mês e em pelo menos um dos dois anteriores (05, adendo).
    const [a, m] = competencia.split('-').map(Number)
    const anteriores = [1, 2].map((n) => new Date(Date.UTC(a, m - 1 - n, 1)).toISOString().slice(0, 7))
    const negativos = await tx`
      select distinct cliente_id from (
        select cliente_id, competencia from fechamento_timesheet
        where competencia in ${tx(anteriores)} ${pacote === 'todos' ? tx`` : tx`and pacote = ${pacote}`}
        group by cliente_id, competencia
        having sum(honorario) - sum(horas * custo_hora + variaveis) < 0
      ) x`
    const ruins = new Set(negativos.map((n) => String(n.cliente_id)))
    todas = todas.map((l) => ({ ...l, deficitario: l.margem !== null && l.margem < 0 && ruins.has(l.id) }))
  }

  todas.sort((x, y) => x.nome.localeCompare(y.nome, 'pt-BR') || x.id.localeCompare(y.id))
  const limite = Math.min(q.limite ?? 20, 100)
  const depois = decodificar(q.cursor)
  const inicio = depois ? todas.findIndex((l) => l.nome.localeCompare(depois[0], 'pt-BR') > 0 || (l.nome === depois[0] && l.id > depois[1])) : 0
  const linhas = inicio < 0 ? [] : todas.slice(inicio, inicio + limite)

  if ((q.agrupar ?? 'cliente') === 'cliente' && linhas.length) {
    const setores = await tx`
      select cliente_id, setor_id, sum(extract(epoch from fim - inicio)) / 3600 as horas from sessao_trabalho
      where cliente_id in ${tx(linhas.map((l) => l.id))} and inicio >= ${desde} and inicio < ${antes} and ator_tipo = 'pessoa' and substituida_por is null and confianca <> 'contestada' and ${contaComoReal(tx)} ${recorte}
      group by 1, 2 order by 1, 2`
    // As que aguardam confirmação ficam fora das horas, mas aparecem como estimadas.
    const aConfirmar = await tx`
      select cliente_id, sum(extract(epoch from fim - inicio)) / 3600 as horas from sessao_trabalho
      where cliente_id in ${tx(linhas.map((l) => l.id))} and inicio >= ${desde} and inicio < ${antes} and ator_tipo = 'pessoa' and substituida_por is null and derivacao = 'eventos' and confianca = 'estimada' ${recorte}
      group by 1`
    for (const l of linhas) l.horas_estimadas = dois(l.horas_estimadas + Number(aConfirmar.find((s) => s.cliente_id === l.id)?.horas ?? 0))
    for (const l of linhas) l.por_setor = setores.filter((s) => s.cliente_id === l.id).map((s) => ({ setor_id: String(s.setor_id), horas: dois(Number(s.horas)) }))
  }

  const ultimo = linhas.at(-1)
  const honorario = somaHonorario(todas.map((l) => l.honorario))
  const custo = dois(todas.reduce((t, l) => t + l.custo, 0))
  const vejo = veCustoHora(p.papel, (e.cfg as { custo_hora_so_administrador?: boolean }).custo_hora_so_administrador)
  const semCusto = (l: LinhaRentabilidade) => {
    if (vejo) return l
    const { honorario: _h, variaveis: _v, ...resto } = l
    void _h
    void _v
    // A faixa só em mês fechado: em mês aberto, mexer no próprio tempo e reler a faixa mediria o custo.
    return { ...resto, custo: null, margem: null, margem_pct: null, faixa_margem: fechada ? faixaDe(l.margem_pct) : null, deficitario: fechada && l.deficitario }
  }
  return {
    competencia,
    fechada,
    /** Fração do mês corrente já decorrida (dias úteis), aplicada ao honorário. */
    fator_honorario: dois(fator),
    ...(vejo ? { custo_hora: custoHora } : { nota: 'custo-hora definido pelo Administrador' }),
    sem_custo_hora: custoHora === null,
    totais: { horas: dois(todas.reduce((t, l) => t + l.horas, 0)), ...(vejo ? { honorario } : {}), custo: vejo ? custo : null, margem: !vejo || honorario === null || custoHora === null ? null : dois(honorario - custo), deficitarios: vejo || fechada ? todas.filter((l) => l.deficitario).length : 0, linhas: todas.length },
    linhas: linhas.map(semCusto),
    cursor: ultimo && inicio + limite < todas.length ? codificar([ultimo.nome, ultimo.id]) : null,
  }
}

/* ---------- o que os integrantes fizeram ---------- */

export async function relatorioIntegrantes(tx: Tx, ctx: Contexto, q: { de: string; ate: string; limite?: number; cursor?: string }) {
  exigir(ctx, 'timesheet.listar_sessoes')
  periodo(q.de, q.ate, PERIODO_MAXIMO_DIAS)
  const p = perfilDe(ctx)
  const a = alcance(p)
  const e = await escritorioDoTimesheet(tx)
  const { desde, antes } = limites(e, q.de, q.ate)
  const limite = Math.min(q.limite ?? 20, 100)
  const depois = decodificar(q.cursor)?.[0] ?? ''
  // Sem gestão, a pessoa vê o que foi feito em nome dela.
  // Com o prefixo: `integrante` tem colunas de mesmo nome.
  const recorte = a.todos ? tx`` : a.setores.length ? tx`and (s.setor_id in ${tx(a.setores)} or s.usuario_dono_id = ${p.usuario_id})` : tx`and s.usuario_dono_id = ${p.usuario_id}`
  const r = await tx`
    select s.ator_id, coalesce(max(i.nome_exibido), max(i.setor)) as nome, count(*)::int as sessoes, count(distinct s.cliente_id)::int as clientes,
      coalesce(sum((s.custo->>'maquina_seg')::numeric), 0) as maquina_seg, coalesce(sum((s.custo->>'centavos')::numeric), 0) as centavos,
      coalesce(sum((s.custo->>'passos')::numeric), 0) as passos, coalesce(sum((s.custo->>'poupadas_min')::numeric), 0) as poupadas_min
    from sessao_trabalho s
    left join integrante i on i.id = s.ator_id
    where s.ator_tipo = 'integrante' and s.substituida_por is null and s.inicio >= ${desde} and s.inicio < ${antes} and s.ator_id > ${depois} ${recorte}
    group by s.ator_id order by s.ator_id limit ${limite + 1}`
  // O custo da máquina também é custo: segue a mesma regra do custo-hora.
  const comCusto = veCustoHora(p.papel, (e.cfg as { custo_hora_so_administrador?: boolean }).custo_hora_so_administrador)
  const linhas = r.slice(0, limite).map((x) => ({
    integrante_id: String(x.ator_id),
    nome: String(x.nome ?? x.ator_id),
    sessoes: Number(x.sessoes),
    clientes: Number(x.clientes),
    horas_de_maquina: horas(x.maquina_seg),
    passos: Number(x.passos),
    horas_poupadas: dois(Number(x.poupadas_min) / 60),
    ...(comCusto ? { centavos: dois(Number(x.centavos)) } : {}),
  }))
  return { linhas, cursor: r.length > limite ? codificar([linhas.at(-1)!.integrante_id]) : null }
}

/* ---------- exportação ---------- */

export async function exportar(tx: Tx, ctx: Contexto, q: { de: string; ate: string; usuario_id?: string; limite?: number; cursor?: string }, proprio: boolean) {
  const ferramenta = proprio ? 'timesheet.exportar_proprio' : 'timesheet.exportar'
  exigir(ctx, ferramenta)
  periodo(q.de, q.ate, PERIODO_MAXIMO_DIAS)
  const p = perfilDe(ctx)
  const a = alcance(p)
  const e = await escritorioDoTimesheet(tx)
  const { desde, antes } = limites(e, q.de, q.ate)
  const limite = Math.min(q.limite ?? 100, 500)
  const depois = decodificar(q.cursor)
  const escopo = proprio
    ? tx`and s.usuario_dono_id = ${p.usuario_id}`
    : a.todos
      ? tx``
      : tx`and s.setor_id in ${tx(a.setores.length ? a.setores : [''])}`
  const fora = proprio ? [] : await clientesForaDaCarteira(tx, ctx)
  const r = await tx`
    select s.id, s.usuario_dono_id, u.nome as pessoa, s.inicio, s.fim, s.cliente_id, c.nome as cliente, s.atividade_id, s.rotulo, s.setor_id, s.origem, s.confianca
    from sessao_trabalho s
    left join usuario u on u.id = s.usuario_dono_id
    left join cliente c on c.id = s.cliente_id
    where s.ator_tipo = 'pessoa' and s.substituida_por is null and s.inicio >= ${desde} and s.inicio < ${antes} ${escopo}
      ${fora.length ? tx`and (s.cliente_id is null or s.cliente_id <> all (${fora}))` : tx``}
      ${q.usuario_id && !proprio ? tx`and s.usuario_dono_id = ${q.usuario_id}` : tx``}
      ${depois ? tx`and (s.inicio, s.id) > (${depois[0]}::timestamptz, ${depois[1]})` : tx``}
    order by s.inicio, s.id limit ${limite + 1}`
  const linhas = r.slice(0, limite).map((x) => ({
    id: String(x.id),
    dia: diaLocal(Date.parse(String(x.inicio)), e.fuso),
    pessoa_id: String(x.usuario_dono_id),
    pessoa: (x.pessoa as string | null) ?? null,
    inicio: String(x.inicio),
    fim: String(x.fim),
    minutos: Math.round((Date.parse(String(x.fim)) - Date.parse(String(x.inicio))) / 60_000),
    cliente_id: (x.cliente_id as string | null) ?? null,
    cliente: (x.cliente as string | null) ?? null,
    atividade_id: (x.atividade_id as string | null) ?? null,
    rotulo: String(x.rotulo),
    setor_id: String(x.setor_id),
    origem: String(x.origem),
    confianca: String(x.confianca),
  }))
  const ultimo = linhas.at(-1)
  return { linhas, cursor: r.length > limite && ultimo ? codificar([ultimo.inicio, ultimo.id]) : null }
}

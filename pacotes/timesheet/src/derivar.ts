import { randomUUID } from 'node:crypto'
import { LANCAMENTO_EDITADO, saiuSemResposta } from '@heild/dominio'
import { agoraDoTimesheet, comAVespera, competenciasFechadas, escritorioDoTimesheet, foraDaJornada, hojeDoTimesheet, pacoteDe, primeiroDiaDerivavel, SETOR_DA_ABA, setorDaPessoa, TETO_MEDIDO_HORAS, travarPessoa, type ComEscritorio, type Escritorio_, type Tx } from './base.ts'
import { derivarTrechos, PORTAL_MINIMO_MS, subtrair, type Contexto, type Derivado, type Ponto, type Trecho } from './derivacao.ts'
import { diaLocal, diasEntre, horaLocal, instante, somarDias, util } from './tempo.ts'

/**
 * A derivação no banco: lê os eventos e os sinais de uma pessoa numa janela de dias, roda a
 * varredura pura e reconcilia com as sessões que já existem. É idempotente: rodar de novo sobre
 * os mesmos eventos não grava nada.
 *
 * Nunca mexe no que a pessoa decidiu (confirmado, contestado, corrigido, descartado), no que
 * ela lançou à mão, nem em competência fechada.
 */

const INICIO = 'tarefa.iniciar'
const FIM = new Set(['tarefa.concluir', 'tarefa.enviar_revisao', 'tarefa.aguardar_cliente', 'tarefa.aguardar_terceiro', 'tarefa.cancelar'])
const LONGA_MS = 6 * 3600_000
const BURACO_MS = 10 * 60_000

export interface ResultadoDerivacao {
  relidas: number
  novas: number
  ajustadas: number
  substituidas: number
  anomalias: number
  itens: number
  expirados: number
}

const vazio = (): ResultadoDerivacao => ({ relidas: 0, novas: 0, ajustadas: 0, substituidas: 0, anomalias: 0, itens: 0, expirados: 0 })

export function somarResultados(a: ResultadoDerivacao, b: ResultadoDerivacao): ResultadoDerivacao {
  const r = { ...a }
  for (const k of Object.keys(r) as (keyof ResultadoDerivacao)[]) r[k] += b[k]
  return r
}

interface Evento {
  id: string
  seq: number | null
  criado_em: string
  ferramenta: string
  cliente_id: string | null
  setor_id: string | null
  resultado_ref: string | null
}

interface Pulso {
  em: string
  dispositivo_id: string
  fonte: 'plataforma' | 'extensao'
  tela: string | null
  portal: string | null
  cliente_id: string | null
  tarefa_id: string | null
  conversa_id: string | null
  metodo: string | null
  cliente_nao_resolvido: boolean
  atrasado: boolean
}

interface Tarefa {
  id: string
  cliente_id: string | null
  setor_id: string
  atividade_id: string | null
  titulo: string
}

const unicos = (v: (string | null | undefined)[]) => [...new Set(v.filter((x): x is string => !!x))]

const daTarefa = (t: Tarefa): Contexto => ({ cliente_id: t.cliente_id, tarefa_id: t.id, conversa_id: null, setor_id: t.setor_id, atividade_id: t.atividade_id, rotulo: t.titulo })

async function tarefas(tx: Tx, ids: string[]): Promise<Map<string, Tarefa>> {
  if (!ids.length) return new Map()
  const r = await tx`select id, cliente_id, setor_id, atividade_id, titulo from tarefa where id in ${tx(ids)}`
  return new Map(r.map((t) => [String(t.id), t as unknown as Tarefa]))
}

/** Conversas citadas por eventos do CRM (o `resultado_ref` é a conversa ou a mensagem). */
async function conversas(tx: Tx, refs: string[]): Promise<Map<string, Contexto>> {
  if (!refs.length) return new Map()
  const r = await tx`
    select x.ref, c.id, c.cliente_id, c.setor_id from (
      select id as ref, id as conversa_id from conversa where id in ${tx(refs)}
      union all
      select id as ref, conversa_id from mensagem where id in ${tx(refs)}
    ) x join conversa c on c.id = x.conversa_id`
  return new Map(r.map((c) => [String(c.ref), { cliente_id: (c.cliente_id as string | null) ?? null, tarefa_id: null, conversa_id: String(c.id), setor_id: (c.setor_id as string | null) ?? null, atividade_id: 'GES-025', rotulo: 'Atendimento' }]))
}

/** A tarefa que a pessoa tinha aberta antes da janela (iniciada e ainda não encerrada). */
async function tarefaAberta(tx: Tx, usuarioId: string, antes: string): Promise<Contexto | null> {
  const [ultimo] = await tx`
    select resultado_ref, criado_em from evento
    where ator_tipo = 'pessoa' and ator_id = ${usuarioId} and ferramenta = ${INICIO} and resultado = 'ok'
      and criado_em < ${antes} and criado_em >= ${antes}::timestamptz - interval '14 days'
    order by criado_em desc limit 1`
  if (!ultimo?.resultado_ref) return null
  const [fim] = await tx`
    select 1 from evento where resultado_ref = ${ultimo.resultado_ref} and resultado = 'ok' and ferramenta in ${tx([...FIM])}
      and criado_em >= ${ultimo.criado_em} and criado_em < ${antes} limit 1`
  if (fim) return null
  const t = (await tarefas(tx, [String(ultimo.resultado_ref)])).get(String(ultimo.resultado_ref))
  return t ? daTarefa(t) : null
}

/** Os pontos de atividade de uma pessoa entre dois instantes. */
export async function pontosDaPessoa(tx: Tx, usuarioId: string, desde: string, ate: string): Promise<Ponto[]> {
  const eventos = (await tx`
    select id, seq, criado_em, ferramenta, cliente_id, setor_id, resultado_ref from evento
    where ator_tipo = 'pessoa' and ator_id = ${usuarioId} and criado_em >= ${desde} and criado_em < ${ate}
      and resultado = 'ok' and origem in ('tela', 'chat', 'api_externa', 'extensao')
      and ferramenta not like 'timesheet.%' and ferramenta not like 'extensao.%'
    order by criado_em, seq`) as unknown as Evento[]
  const pulsos = (await tx`
    select em, dispositivo_id, fonte, tela, portal, cliente_id, tarefa_id, conversa_id, metodo, cliente_nao_resolvido,
      (fonte = 'extensao' and recebido_em - em > interval '5 minutes') as atrasado
    from atividade_pulso
    where usuario_id = ${usuarioId} and em >= ${desde} and em < ${ate}
    order by em, dispositivo_id`) as unknown as Pulso[]

  const ts = await tarefas(tx, unicos([...eventos.filter((e) => e.ferramenta.startsWith('tarefa.')).map((e) => e.resultado_ref), ...pulsos.map((p) => p.tarefa_id)]))
  const cs = await conversas(tx, unicos([...eventos.filter((e) => e.ferramenta.startsWith('conversa.')).map((e) => e.resultado_ref), ...pulsos.map((p) => p.conversa_id)]))

  const doEvento = (e: Evento, ordem: number): Ponto => {
    const base = { t: Date.parse(e.criado_em), ordem, evidencia: `evento:${e.id}` }
    const tarefa = e.ferramenta.startsWith('tarefa.') && e.resultado_ref ? ts.get(e.resultado_ref) : undefined
    if (tarefa && e.ferramenta === INICIO) return { ...base, ...daTarefa(tarefa), tipo: 'inicio' }
    if (tarefa && FIM.has(e.ferramenta)) return { ...base, ...daTarefa(tarefa), tipo: 'fim' }
    const conversa = e.resultado_ref ? cs.get(e.resultado_ref) : undefined
    if (conversa) return { ...base, ...conversa, tipo: 'atividade' }
    // Mexer numa tarefa sem iniciá-la conta como trabalho no cliente dela, não como a tarefa.
    const cliente = tarefa?.cliente_id ?? e.cliente_id
    return { ...base, tipo: 'atividade', cliente_id: cliente, tarefa_id: null, conversa_id: null, setor_id: tarefa?.setor_id ?? e.setor_id, atividade_id: null, rotulo: 'Trabalho sem tarefa' }
  }

  const doPulso = (p: Pulso, ordem: number): Ponto => {
    const base = { t: Date.parse(p.em), ordem, evidencia: `${p.fonte === 'extensao' ? `extensao:${p.portal}` : 'presenca'}` }
    if (p.fonte === 'extensao') return { ...base, tipo: 'extensao', cliente_id: p.cliente_id, tarefa_id: null, conversa_id: null, setor_id: null, atividade_id: null, rotulo: p.portal ?? 'portal', portal: p.portal, alheio: !!p.cliente_nao_resolvido, atrasado: !!p.atrasado }
    const tarefa = p.tarefa_id ? ts.get(p.tarefa_id) : undefined
    if (tarefa) return { ...base, ...daTarefa(tarefa), tipo: 'sinal' }
    const conversa = p.conversa_id ? cs.get(p.conversa_id) : undefined
    if (conversa) return { ...base, ...conversa, tipo: 'sinal' }
    const [modulo, aba] = (p.tela ?? '').split('/')
    // A aba Gestão do Painel é o resumo de quem estiver nela: vale o setor da pessoa, não o da aba.
    return { ...base, tipo: 'sinal', cliente_id: p.cliente_id, tarefa_id: null, conversa_id: null, setor_id: aba === 'gestao' ? null : (SETOR_DA_ABA[aba ?? ''] ?? null), atividade_id: null, rotulo: `${modulo === 'crm' ? 'CRM' : 'Painel'}${aba ? ` › ${aba}` : ''} (sem tarefa)` }
  }

  return [...eventos.map((e, i) => doEvento(e, i)), ...pulsos.map((p, i) => doPulso(p, eventos.length + i))]
}

interface Linha {
  id: string
  cliente_id: string | null
  tarefa_id: string | null
  conversa_id: string | null
  setor_id: string
  atividade_id: string | null
  rotulo: string
  origem: string
  inicio: string
  fim: string
  confianca: string
  evidencias: string[]
  pacote: string
  fora_da_jornada: boolean | null
  substituida_por: string | null
  anomalia: { tipo: string; texto: string; revisada_em?: string | null } | null
  ao_vivo: boolean | null
  derivacao: string | null
  contestacao: unknown
  cortada_por_sessao_id: string | null
}

const chaveDe = (c: { tarefa_id: string | null; conversa_id: string | null; cliente_id: string | null }) => c.tarefa_id ?? (c.conversa_id ? `v:${c.conversa_id}` : `c:${c.cliente_id}`)

/** Deriva uma pessoa nos dias `de`..`ate` (no fuso do escritório). */
export async function derivarPessoa(tx: Tx, usuarioId: string, de: string, ate: string, agora = Date.now(), esc?: Escritorio_): Promise<ResultadoDerivacao> {
  const e = esc ?? (await escritorioDoTimesheet(tx))
  // Uma derivação por pessoa de cada vez, na mesma trava das escritas dela.
  await travarPessoa(tx, usuarioId)
  const fechadas = await competenciasFechadas(tx)
  // Dia sem os sinais inteiros (apagados aos 90 dias) não se refaz: a medida gravada não se rebaixa.
  const primeiro = primeiroDiaDerivavel(agora, e.fuso)
  const aberto = (dia: string) => dia >= primeiro && !fechadas.has(dia.slice(0, 7))
  if (ate < primeiro) return vazio()
  if (de < primeiro) de = primeiro
  const dias = diasEntre(de, ate)
  if (!dias.some(aberto)) return vazio()

  const desde = new Date(instante(somarDias(de, -1), '00:00', e.fuso)).toISOString()
  const limite = new Date(Math.min(instante(somarDias(ate, 2), '00:00', e.fuso), agora + 1)).toISOString()
  const pontos = await pontosDaPessoa(tx, usuarioId, desde, limite)
  const teto = (e.cfg as { teto_medido_horas?: number }).teto_medido_horas ?? TETO_MEDIDO_HORAS
  const derivado = derivarTrechos(pontos, { fuso: e.fuso, inatividadeMs: e.inatividadeMs, almoco: { inicio: e.cfg.intervalo_inicio, fim: e.cfg.intervalo_fim }, tetoMedidoMs: teto * 3600_000 }, await tarefaAberta(tx, usuarioId, desde))
  const noPeriodo = (ms: number) => {
    const d = diaLocal(ms, e.fuso)
    return d >= de && d <= ate && aberto(d)
  }

  const r = await reconciliar(tx, e, usuarioId, de, ate, derivado.trechos.filter((t) => noPeriodo(t.inicio)), noPeriodo, agora)
  await marcarDiasLongos(tx, e, usuarioId, dias.filter(aberto), teto * 3600)
  const itens = await itensDeConfirmacao(tx, e, usuarioId, dias.filter(aberto), derivado, noPeriodo, agora)
  await agregarPortais(tx, e, usuarioId, dias.filter(aberto))
  return { ...r, relidas: pontos.length, ...itens }
}

async function reconciliar(tx: Tx, e: Escritorio_, usuarioId: string, de: string, ate: string, trechos: Trecho[], noPeriodo: (ms: number) => boolean, agora: number): Promise<ResultadoDerivacao> {
  const r = vazio()
  // A véspera entra: o que foi decidido e atravessa a meia-noite também não se refaz por cima.
  const todas = (await tx`
    select * from sessao_trabalho
    where usuario_dono_id = ${usuarioId} and ator_tipo = 'pessoa'
      and inicio >= ${new Date(instante(somarDias(de, -1), '00:00', e.fuso)).toISOString()} and inicio < ${new Date(instante(somarDias(ate, 1), '00:00', e.fuso)).toISOString()}
    order by inicio, id
    for update`) as unknown as Linha[]
  const linhas = todas.filter((l) => noPeriodo(Date.parse(l.inicio)))

  const derivada = (l: Linha) => l.derivacao === 'eventos'
  // Contestada (mesmo já recusada) é decisão: a derivação não mexe.
  const aberta = (l: Linha) => derivada(l) && !l.substituida_por && !l.contestacao && (l.confianca === 'automatica' || l.confianca === 'estimada')
  // O que já foi decidido ou lançado não volta a ser criado por cima. A capturada que um "manter as
  // duas" cortou é só registro: o que a cobre é que segura o horário.
  const congelados = todas
    .filter((l) => (derivada(l) ? !aberta(l) && l.substituida_por !== 'recalculada' && !l.cortada_por_sessao_id : !l.substituida_por))
    .map((l) => ({ inicio: Date.parse(l.inicio), fim: Date.parse(l.fim) }))

  const novos = trechos.flatMap((t) => subtrair(t, congelados)).sort((a, b) => a.inicio - b.inicio || chaveDe(a).localeCompare(chaveDe(b)))
  const meuSetor = await setorDaPessoa(tx, usuarioId)
  const candidatas = linhas.filter(aberta)
  const usadas = new Set<string>()
  const hoje = diaLocal(agora, e.fuso)

  for (const t of novos) {
    const atual = candidatas.find((l) => !usadas.has(l.id) && chaveDe(l) === chaveDe(t) && Date.parse(l.inicio) <= t.fim && Date.parse(l.fim) >= t.inicio)
    const longa = t.fim - t.inicio > LONGA_MS
    const anomalia =
      atual?.anomalia ??
      (t.acimaDoTeto
        ? { tipo: 'dia_longo', texto: 'acima do teto diário de tempo medido: confirme' }
        : longa
          ? { tipo: 'sessao_longa', texto: `${Math.round((t.fim - t.inicio) / 3600_000)}h seguidas na mesma sessão` }
          : null)
    const linha = {
      cliente_id: t.cliente_id,
      tarefa_id: t.tarefa_id,
      conversa_id: t.conversa_id,
      setor_id: t.setor_id ?? meuSetor,
      atividade_id: t.atividade_id,
      rotulo: t.rotulo,
      inicio: new Date(t.inicio).toISOString(),
      fim: new Date(t.fim).toISOString(),
      // Com as sessões automáticas desligadas, o escritório quer que a pessoa confirme tudo.
      confianca: t.medido && (e.cfg as { sessoes_automaticas?: boolean }).sessoes_automaticas !== false ? 'automatica' : 'estimada',
      pacote: pacoteDe(t.atividade_id, t.setor_id),
      fora_da_jornada: foraDaJornada(t.inicio, t.fim, e),
      ao_vivo: agora - t.fim <= e.inatividadeMs && diaLocal(t.inicio, e.fuso) === hoje,
    }
    if (atual) {
      usadas.add(atual.id)
      const mudou = (Object.keys(linha) as (keyof typeof linha)[]).some((k) => (atual[k] ?? null) !== (linha[k] ?? null)) || JSON.stringify(atual.evidencias) !== JSON.stringify(t.evidencias)
      if (!mudou) continue
      await tx`update sessao_trabalho set ${tx(linha as never)}, evidencias = ${tx.json(t.evidencias)}, anomalia = ${anomalia ? tx.json(anomalia as never) : null} where id = ${atual.id}`
      r.ajustadas++
    } else {
      await tx`insert into sessao_trabalho ${tx({ ...linha, escritorio_id: e.id, ator_tipo: 'pessoa', ator_id: usuarioId, usuario_dono_id: usuarioId, origem: 'plataforma', derivacao: 'eventos', evidencias: tx.json(t.evidencias), anomalia: anomalia ? tx.json(anomalia as never) : null } as never)}`
      r.novas++
    }
    if (anomalia && !atual?.anomalia) r.anomalias++
  }

  const sobras = candidatas.filter((l) => !usadas.has(l.id)).map((l) => l.id)
  if (sobras.length) {
    await tx`update sessao_trabalho set substituida_por = 'recalculada', ao_vivo = false where id in ${tx(sobras)}`
    r.substituidas = sobras.length
  }
  return r
}

/**
 * O teto é do dia inteiro: o medido que chega depois de um lançamento soma com ele. Passando, a
 * última sessão medida fica marcada para outra pessoa conferir. Revisto, só pede de novo se o dia
 * passar do total que foi revisto.
 */
async function marcarDiasLongos(tx: Tx, e: Escritorio_, usuarioId: string, dias: string[], tetoSeg: number) {
  for (const dia of dias) {
    const de = new Date(instante(dia, '00:00', e.fuso)).toISOString()
    const ate = new Date(instante(somarDias(dia, 1), '00:00', e.fuso)).toISOString()
    const doDia = tx`usuario_dono_id = ${usuarioId} and ator_tipo = 'pessoa' and substituida_por is null and inicio >= ${de} and inicio < ${ate}`
    await tx`
      update sessao_trabalho set anomalia = (coalesce(anomalia, '{}'::jsonb) - '{revisada_em,revisao,total_revisto_seg}'::text[]) || ${tx.json({ tipo: 'dia_longo', texto: 'o dia passa do teto de horas: outra pessoa confere' })}
      where id = (select id from sessao_trabalho where ${doDia} and derivacao = 'eventos' and confianca = 'automatica' and (anomalia is null or anomalia ->> 'revisada_em' is not null) order by (anomalia is not null), inicio desc limit 1)
        and (select coalesce(sum(extract(epoch from fim - inicio)), 0) from sessao_trabalho where ${doDia} and confianca <> 'estimada')
          > greatest(${tetoSeg}::numeric, coalesce((select max((anomalia ->> 'total_revisto_seg')::numeric) from sessao_trabalho where ${doDia}), 0))
        and not exists (select 1 from sessao_trabalho where ${doDia} and anomalia ->> 'tipo' = 'dia_longo' and anomalia ->> 'revisada_em' is null)`
  }
}

interface ItemNovo {
  dia: string
  inicio: number
  fim: number
  tipo: 'buraco' | 'portal' | 'sessao_longa'
  chave: string
  texto: string
  pista: string
  setor_id: string
  sugestao: { cliente_id?: string | null; atividade_id?: string | null; rotulo?: string; tarefa_id?: string | null; minutos: number }
}

const faixa = (i: number, f: number, fuso: string) => `${horaLocal(i, fuso)}–${horaLocal(f, fuso)}`

/** Intervalos de 10 min ou mais, na jornada e fora do almoço, sem nenhuma sessão (05, 11). */
export function buracos(ocupados: { inicio: number; fim: number }[], dia: string, e: Pick<Escritorio_, 'fuso' | 'cfg'>): { inicio: number; fim: number }[] {
  const h = (x: string) => instante(dia, x, e.fuso)
  const jornada = [
    { inicio: h(e.cfg.jornada_inicio), fim: h(e.cfg.intervalo_inicio) },
    { inicio: h(e.cfg.intervalo_fim), fim: h(e.cfg.jornada_fim) },
  ]
  return jornada.flatMap((j) => subtrair(j, ocupados)).filter((b) => b.fim - b.inicio >= BURACO_MS)
}

const aberto = (situacao: unknown) => situacao === 'pendente' || situacao === 'marcado'

/** O trecho de que um item fala; sem fim (artefato), o tempo sugerido, como na confirmação. */
function trechoDoItem(i: Record<string, unknown>) {
  const inicio = Date.parse(String(i.inicio))
  const minutos = Number((i.sugestao as { minutos?: number } | null)?.minutos ?? 15)
  return { inicio, fim: i.fim ? Date.parse(String(i.fim)) : inicio + minutos * 60_000 }
}

async function itensDeConfirmacao(tx: Tx, e: Escritorio_, usuarioId: string, dias: string[], derivado: Derivado, noPeriodo: (ms: number) => boolean, agora: number) {
  const hoje = hojeDoTimesheet(agora, e.fuso)
  const nomes = new Map<string, string>()
  const clientes = unicos([...derivado.portais.map((p) => p.cliente_id), ...derivado.longas.map((l) => l.cliente_id)])
  if (clientes.length) for (const c of await tx`select id, nome from cliente where id in ${tx(clientes)}`) nomes.set(String(c.id), String(c.nome))
  const sugestoes = new Map<string, string>()
  if (derivado.portais.length) for (const p of await tx`select portal, atividade_sugerida from portal_extensao`) sugestoes.set(String(p.portal), String(p.atividade_sugerida))

  const meuSetor = await setorDaPessoa(tx, usuarioId)
  const novos: ItemNovo[] = []
  // O que a sessão medida do mesmo cliente já conta não vira candidato de novo. No portal de outro
  // cliente, o que já foi medido em qualquer um também não.
  const soDoPortal = derivado.portais.flatMap((p) =>
    subtrair(p, derivado.trechos.filter((t) => t.medido && (p.alheio || !p.cliente_id || t.cliente_id === p.cliente_id))).filter((x) => x.fim - x.inicio >= PORTAL_MINIMO_MS),
  )
  for (const p of soDoPortal.filter((x) => noPeriodo(x.inicio))) {
    const dia = diaLocal(p.inicio, e.fuso)
    const nome = p.cliente_id ? (nomes.get(p.cliente_id) ?? p.cliente_id) : null
    novos.push({
      dia,
      inicio: p.inicio,
      fim: p.fim,
      tipo: 'portal',
      chave: `portal:${new Date(p.inicio).toISOString()}:${p.portal}`,
      texto: `${faixa(p.inicio, p.fim, e.fuso)} · ${p.portal}${nome ? ` · ${nome}` : ''}`,
      pista: 'trabalho em portal sem tarefa aberta',
      setor_id: meuSetor,
      sugestao: { cliente_id: p.cliente_id, atividade_id: sugestoes.get(p.portal)?.match(/^[A-Z]{3}-\d{3}/)?.[0] ?? null, rotulo: p.portal, minutos: Math.round((p.fim - p.inicio) / 60_000) },
    })
  }
  for (const l of derivado.longas.filter((x) => noPeriodo(x.inicio))) {
    const dia = diaLocal(l.inicio, e.fuso)
    novos.push({
      dia,
      inicio: l.inicio,
      fim: l.fim,
      tipo: 'sessao_longa',
      chave: `longa:${l.tarefa_id}:${new Date(l.inicio).toISOString()}`,
      texto: `${l.rotulo}: aberta às ${horaLocal(l.inicio, e.fuso)} e encerrada ${diaLocal(l.fim, e.fuso) === dia ? '' : 'noutro dia '}às ${horaLocal(l.fim, e.fuso)}`,
      pista: 'sem sinal de atividade no meio: quanto tempo foi?',
      setor_id: l.setor_id ?? meuSetor,
      sugestao: { cliente_id: l.cliente_id, atividade_id: l.atividade_id, rotulo: l.rotulo, tarefa_id: l.tarefa_id, minutos: 15 },
    })
  }

  const antigos = dias.length
    ? await tx`select id, dia, inicio, fim, tipo, sugestao, chave_derivacao, situacao, resultado, expira_em, sessao_ref_id from item_confirmacao where usuario_id = ${usuarioId} and dia in ${tx(dias)} order by inicio, id for update`
    : []
  // O que já conta e o que a pessoa disse não ser trabalho. Lançamento apagado não é resposta.
  const sessoes = dias.length
    ? await tx`
      select inicio, fim, substituida_por, origem, confianca from sessao_trabalho
      where usuario_dono_id = ${usuarioId} and ator_tipo = 'pessoa' and (substituida_por is null or (substituida_por = 'descartada' and origem <> 'manual'))
        and inicio >= ${new Date(instante(dias[0], '00:00', e.fuso)).toISOString()} and inicio < ${new Date(instante(somarDias(dias.at(-1)!, 1), '00:00', e.fuso)).toISOString()}
      order by inicio`
    : []
  const ocupados = sessoes.map((l) => ({
    inicio: Date.parse(String(l.inicio)),
    fim: Date.parse(String(l.fim)),
    descartada: l.substituida_por === 'descartada',
    // O que a própria pessoa lançou ou confirmou: nem o portal volta a perguntar.
    dela: !l.substituida_por && (l.origem === 'manual' || l.confianca === 'confirmada' || l.confianca === 'contestada'),
  }))

  // Não se pergunta de novo o que a pessoa respondeu ("não era trabalho" em qualquer item ou na
  // sessão, "sem registro" confirmado) nem o que venceu no prazo. Vencido por recálculo não é resposta.
  // Confirmar um item com pista de atividade (portal e os demais) vale só para as partes confirmadas,
  // que já estão nas sessões: o resto volta a ser perguntado.
  const relogio = agoraDoTimesheet(agora, e.fuso)
  const venceuNoPrazo = (a: Record<string, unknown>) => a.situacao === 'expirado' && !saiuSemResposta(a.resultado) && Date.parse(String(a.expira_em)) <= relogio
  const confirmadoInteiro = (a: Record<string, unknown>) => a.situacao === 'confirmado' && (a.tipo === 'buraco' || a.tipo === 'sem_pista')
  const encerrados = [...antigos.filter((a) => confirmadoInteiro(a) || a.situacao === 'descartado' || venceuNoPrazo(a)).map(trechoDoItem), ...ocupados.filter((o) => o.descartada)]
  const respondidos = [...encerrados, ...ocupados.filter((o) => o.dela)]
  // O resto de um portal confirmado em parte pode começar onde o item respondido começava: a chave
  // dele está ocupada, e o resto usa a seguinte da mesma família.
  const confirmadas = new Set(antigos.filter((a) => a.situacao === 'confirmado').map((a) => String(a.chave_derivacao)))
  const naFamilia = (n: ItemNovo) => {
    let chave = n.chave
    while (n.tipo === 'portal' && confirmadas.has(chave)) chave += '+'
    return { ...n, chave }
  }
  const candidatos = novos.flatMap((n) => {
    // A sessão longa é uma pergunta sobre a tarefa, não sobre cada minuto: só some respondida inteira.
    if (n.tipo === 'sessao_longa') return subtrair(n, encerrados).length ? [n] : []
    const sobra = subtrair(n, respondidos)
    return sobra
      .filter((x) => x.fim - x.inicio >= PORTAL_MINIMO_MS)
      .map((x) => (x.inicio === n.inicio && x.fim === n.fim ? n : { ...x, chave: `portal:${new Date(x.inicio).toISOString()}:${n.sugestao.rotulo}`, texto: `${faixa(x.inicio, x.fim, e.fuso)} · ${n.sugestao.rotulo}`, sugestao: { ...n.sugestao, minutos: Math.round((x.fim - x.inicio) / 60_000) } }))
      .map(naFamilia)
  })

  let itens = 0
  let expirados = 0
  const derivadoDeBuraco = (a: Record<string, unknown>) => String(a.chave_derivacao ?? '').startsWith('buraco:')
  const semSessao = (a: Record<string, unknown>) => a.tipo === 'buraco' || a.tipo === 'sem_pista' || a.tipo === 'portal'
  const retirados = antigos.filter((a) => semSessao(a) && a.situacao === 'expirado' && a.resultado === 'recalculado')
  // Vencido por recálculo solta a chave: o mesmo começo pode voltar a ser perguntado.
  const retirar = async (lista: Record<string, unknown>[], resultado = 'recalculado') => {
    if (!lista.length) return
    await tx`update item_confirmacao set situacao = 'expirado', resultado = ${resultado}, chave_derivacao = null where id in ${tx(lista.map((m) => String(m.id)))}`
    expirados += lista.length
    retirados.push(...lista.filter(semSessao))
  }
  const vivas = new Set(candidatos.map((n) => n.chave))
  // Item derivado que deixou de fazer sentido (chegou o pulso atrasado) sai da lista.
  const mortos = antigos.filter((a) => a.chave_derivacao && !derivadoDeBuraco(a) && !vivas.has(String(a.chave_derivacao)) && aberto(a.situacao))
  // A pergunta sobre um lançamento que a pessoa mudou de horário ficou sobre o horário antigo, e
  // respondê-la alcançaria o novo: sai da lista, e o que sobrou do antigo volta a ser perguntado.
  const sobreSessao = antigos.filter((a) => a.sessao_ref_id && a.fim && aberto(a.situacao))
  const editadas: Record<string, unknown>[] = []
  if (sobreSessao.length) {
    const lancamentos = await tx`select id, inicio, fim from sessao_trabalho where id in ${tx(sobreSessao.map((a) => String(a.sessao_ref_id)))} and origem = 'manual' and substituida_por is null and not coalesce(ao_vivo, false)`
    const mudou = (a: Record<string, unknown>) => lancamentos.some((s) => s.id === a.sessao_ref_id && (Date.parse(String(s.inicio)) !== Date.parse(String(a.inicio)) || Date.parse(String(s.fim)) !== Date.parse(String(a.fim))))
    const movidas = sobreSessao.filter((a) => !mortos.includes(a) && mudou(a))
    // O pedido sobre o lançamento sai com o motivo; o que ele cobria é resto de pergunta que já
    // existia: volta sem passar pelo teto, com o mesmo prazo.
    for (const a of movidas) (semSessao(a) ? mortos : editadas).push(a)
    retirados.push(...editadas)
  }
  await retirar(mortos)
  await retirar(editadas, LANCAMENTO_EDITADO)
  const vivos = antigos.filter((a) => !mortos.includes(a) && !editadas.includes(a))
  const porChave = new Map(vivos.filter((a) => a.chave_derivacao).map((a) => [String(a.chave_derivacao), a]))

  const abertos = new Map<string, number>()
  for (const a of vivos) if (aberto(a.situacao)) abertos.set(String(a.dia), (abertos.get(String(a.dia)) ?? 0) + 1)
  const cruzam = (a: { inicio: number; fim: number }, b: { inicio: number; fim: number }) => a.inicio < b.fim && b.inicio < a.fim
  /** A pergunta retirada, ainda no prazo, de que este trecho é resto. */
  const retirada = (n: { inicio: number; fim: number }) => retirados.find((a) => Date.parse(String(a.expira_em)) > relogio && cruzam(trechoDoItem(a), n))
  /** O item com pista respondido em parte, ainda no prazo, de que este trecho é resto. */
  const emParte = (n: { inicio: number; fim: number }) => antigos.find((a) => a.tipo !== 'buraco' && a.tipo !== 'sem_pista' && a.situacao === 'confirmado' && Date.parse(String(a.expira_em)) > relogio && cruzam(trechoDoItem(a), n))
  /** O resto de uma pergunta que já existia não passa pelo teto do dia e herda o prazo dela. */
  const inserir = async (n: ItemNovo, herda?: Record<string, unknown>) => {
    if (!herda && (abertos.get(n.dia) ?? 0) >= e.cfg.itens_dia) return false
    const expira = herda ? String(herda.expira_em) : new Date(relogio + 7 * 86_400_000).toISOString()
    const [novo] = await tx`
      insert into item_confirmacao (escritorio_id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, sugestao, situacao, expira_em, chave_derivacao)
      values (${e.id}, ${usuarioId}, ${n.setor_id}, ${n.dia}, ${new Date(n.inicio).toISOString()}, ${new Date(n.fim).toISOString()}, ${n.tipo}, ${n.texto}, ${n.pista}, ${tx.json(n.sugestao as never)}, 'pendente', ${expira}, ${n.chave})
      on conflict (escritorio_id, usuario_id, chave_derivacao) where chave_derivacao is not null do nothing
      returning id`
    if (!novo) return false
    abertos.set(n.dia, (abertos.get(n.dia) ?? 0) + 1)
    itens++
    return true
  }

  // Primeiro os outros itens: o "sem registro" cobre o que sobrar deles, e só dos que entraram.
  const perguntas = vivos.filter((a) => aberto(a.situacao) && !derivadoDeBuraco(a) && !vivas.has(String(a.chave_derivacao))).map(trechoDoItem)
  // Os maiores primeiro: a lista do dia tem teto (05: no máximo 8 por dia).
  for (const n of [...candidatos].sort((a, b) => b.fim - b.inicio - (a.fim - a.inicio) || a.inicio - b.inicio)) {
    const antigo = porChave.get(n.chave)
    if (antigo) {
      if (!aberto(antigo.situacao)) continue
      // Encolheu no lugar: o pedaço que ele soltou também é resto de pergunta que já existia.
      if (semSessao(antigo) && Date.parse(String(antigo.fim)) > n.fim) retirados.push(antigo)
      // Cresceu: a marca para o lote valia para o que a pessoa leu.
      if (Date.parse(String(antigo.fim)) !== n.fim)
        await tx`update item_confirmacao set fim = ${new Date(n.fim).toISOString()}, texto = ${n.texto}, sugestao = ${tx.json(n.sugestao as never)}, situacao = case when ${n.fim > Date.parse(String(antigo.fim))}::boolean then 'pendente' else situacao end where id = ${antigo.id}`
      perguntas.push(n)
      continue
    }
    const herda = vivos.find((a) => aberto(a.situacao) && derivadoDeBuraco(a) && cruzam(trechoDoItem(a), n)) ?? retirada(n) ?? (n.tipo === 'portal' ? emParte(n) : undefined)
    if (await inserir(n, herda)) perguntas.push(n)
  }

  // Buracos: de dia que já passou e em que houve alguma sessão (ou já se perguntou). Cada pergunta aberta encolhe ou
  // cresce no lugar (mesmo item, mesmo prazo): não há troca que possa perder um intervalo.
  for (const dia of dias.filter((d) => d < hoje && util(d))) {
    const velhos = vivos.filter((a) => aberto(a.situacao) && derivadoDeBuraco(a) && String(a.dia) === dia)
    if (!antigos.some((a) => a.tipo === 'buraco' && String(a.dia) === dia) && !ocupados.some((o) => diaLocal(o.inicio, e.fuso) === dia)) continue
    const livres = buracos([...ocupados, ...perguntas, ...encerrados], dia, e)
    const sobreposto = (a: { inicio: number; fim: number }, b: { inicio: number; fim: number }) => Math.min(a.fim, b.fim) - Math.max(a.inicio, b.inicio)
    const destino = new Map<Record<string, unknown>, { inicio: number; fim: number }>()
    for (const v of velhos) {
      const t = trechoDoItem(v)
      const [melhor] = livres.filter((b) => cruzam(t, b) && ![...destino.values()].includes(b)).sort((a, b) => sobreposto(b, t) - sobreposto(a, t))
      if (melhor) destino.set(v, melhor)
    }
    const sobras = velhos.filter((v) => !destino.has(v))
    await retirar(sobras)
    abertos.set(dia, (abertos.get(dia) ?? 0) - sobras.length)
    const chaveLivre = (inicio: number, minha?: unknown) => {
      let chave = `buraco:${new Date(inicio).toISOString()}`
      while (chave !== minha && porChave.has(chave)) chave += '+'
      return chave
    }
    const doBuraco = (b: { inicio: number; fim: number }, chave: string): ItemNovo => ({
      dia,
      inicio: b.inicio,
      fim: b.fim,
      tipo: 'buraco',
      chave,
      texto: `${faixa(b.inicio, b.fim, e.fuso)} sem registro`,
      pista: 'intervalo na jornada sem nenhuma sessão',
      setor_id: meuSetor,
      sugestao: { minutos: Math.round((b.fim - b.inicio) / 60_000) },
    })
    for (const [v, b] of destino) {
      const t = trechoDoItem(v)
      if (t.inicio === b.inicio && t.fim === b.fim) continue
      const n = doBuraco(b, t.inicio === b.inicio ? String(v.chave_derivacao) : chaveLivre(b.inicio, v.chave_derivacao))
      porChave.set(n.chave, v)
      await tx`update item_confirmacao set inicio = ${new Date(b.inicio).toISOString()}, fim = ${new Date(b.fim).toISOString()}, texto = ${n.texto}, sugestao = ${tx.json(n.sugestao as never)}, chave_derivacao = ${n.chave}, situacao = case when ${b.inicio < t.inicio || b.fim > t.fim}::boolean then 'pendente' else situacao end where id = ${String(v.id)}`
    }
    for (const b of livres.filter((b) => ![...destino.values()].includes(b)).sort((a, b) => b.fim - b.inicio - (a.fim - a.inicio) || a.inicio - b.inicio)) {
      const n = doBuraco(b, chaveLivre(b.inicio))
      // O pedaço que sai de um item que já existia (partido ao meio, ou ainda não coberto) é resto dele.
      if (await inserir(n, velhos.find((v) => cruzam(trechoDoItem(v), b)) ?? retirada(b) ?? emParte(b))) porChave.set(n.chave, {})
    }
  }
  return { itens, expirados }
}

/** Pulsos da extensão agregados por dia, portal e cliente (o bruto some em 90 dias). */
async function agregarPortais(tx: Tx, e: Escritorio_, usuarioId: string, dias: string[]) {
  if (!dias.length) return
  const de = new Date(instante(dias[0], '00:00', e.fuso)).toISOString()
  const ate = new Date(instante(somarDias(dias.at(-1)!, 1), '00:00', e.fuso)).toISOString()
  const grupos = await tx`
    select dia, portal, cliente_id, metodo, count(distinct minuto)::int as minutos, min(em) as primeiro, max(em) as ultimo
    from (
      select (em at time zone ${e.fuso})::date as dia, portal, cliente_id, coalesce(metodo, 'nenhum') as metodo, minuto, em
      from atividade_pulso
      where usuario_id = ${usuarioId} and fonte = 'extensao' and portal is not null and em >= ${de} and em < ${ate}
    ) x
    group by dia, portal, cliente_id, metodo`
  // O id é opaco: a linha se acha pelo que ela é, sob a trava por pessoa da derivação.
  for (const g of grupos) {
    const [atual] = await tx`
      select id, minutos, ultimo from pulso_portal
      where usuario_id = ${usuarioId} and dia = ${g.dia as string} and portal = ${g.portal as string} and metodo = ${g.metodo as string} and cliente_id is not distinct from ${g.cliente_id as string | null}`
    if (!atual)
      await tx`
        insert into pulso_portal (escritorio_id, id, usuario_id, dia, portal, cliente_id, metodo, minutos, primeiro, ultimo)
        values (${e.id}, ${`pp-${randomUUID()}`}, ${usuarioId}, ${g.dia as string}, ${g.portal as string}, ${g.cliente_id as string | null}, ${g.metodo as string}, ${g.minutos as number}, ${g.primeiro as string}, ${g.ultimo as string})`
    else if (Number(atual.minutos) !== Number(g.minutos) || String(atual.ultimo) !== String(g.ultimo))
      await tx`update pulso_portal set minutos = ${g.minutos as number}, primeiro = ${g.primeiro as string}, ultimo = ${g.ultimo as string} where id = ${atual.id}`
  }
}

/**
 * O que um integrante fez (GES-056): cada execução concluída vira uma sessão dele, numa série à
 * parte que nunca soma às horas humanas.
 */
export async function derivarIntegrante(tx: Tx, integranteId: string, de: string, ate: string, esc?: Escritorio_): Promise<ResultadoDerivacao> {
  const e = esc ?? (await escritorioDoTimesheet(tx))
  const fechadas = await competenciasFechadas(tx)
  const desde = new Date(instante(de, '00:00', e.fuso)).toISOString()
  const antes = new Date(instante(somarDias(ate, 1), '00:00', e.fuso)).toISOString()
  const execucoes = await tx`
    select x.id, x.setor, x.cliente_id, x.tarefa_id, x.admitida_em, x.criado_em, x.concluida_em, x.gasto_centavos, x.passo_atual, x.responsavel_id, x.solicitante_id,
           i.usuario_dono_id, t.atividade_id, t.titulo, coalesce(d.adotada_min, d.catalogo_min, 0) as poupadas
    from execucao x
    join integrante i on i.id = x.integrante_id
    left join tarefa t on t.id = x.tarefa_id
    left join duracao_padrao d on d.atividade_id = t.atividade_id
    where x.integrante_id = ${integranteId} and x.estado in ('concluida', 'parcial') and not x.sombra
      and x.concluida_em >= ${desde} and x.concluida_em < ${antes}
    order by x.concluida_em, x.id`
  const r = vazio()
  r.relidas = execucoes.length
  for (const x of execucoes) {
    const fim = Date.parse(String(x.concluida_em))
    if (fechadas.has(diaLocal(fim, e.fuso).slice(0, 7))) continue
    const inicio = Math.min(fim, Date.parse(String(x.admitida_em ?? x.criado_em)))
    const custo = { maquina_seg: Math.round((fim - inicio) / 1000), centavos: Number(x.gasto_centavos), passos: Number(x.passo_atual), poupadas_min: Number(x.poupadas) }
    const novo = await tx`
      insert into sessao_trabalho (escritorio_id, ator_tipo, ator_id, usuario_dono_id, cliente_id, setor_id, atividade_id, rotulo, tarefa_id, origem, inicio, fim, confianca, evidencias, pacote, custo, derivacao)
      values (${e.id}, 'integrante', ${integranteId}, ${(x.responsavel_id ?? x.solicitante_id ?? x.usuario_dono_id ?? '') as string}, ${x.cliente_id as string | null}, ${String(x.setor)},
        ${x.atividade_id as string | null}, ${String(x.titulo ?? 'Execução do integrante')}, ${x.tarefa_id as string | null}, 'plataforma', ${new Date(inicio).toISOString()}, ${new Date(fim).toISOString()},
        'automatica', ${tx.json([`execucao:${x.id}`])}, ${pacoteDe(x.atividade_id as string | null, String(x.setor))}, ${tx.json(custo)}, ${`execucao:${x.id}`})
      on conflict (escritorio_id, derivacao) where derivacao like 'execucao:%' do nothing
      returning id`
    r.novas += novo.length
  }
  return r
}

/**
 * A fila: cada evento de trabalho e cada lote de pulsos marca (pessoa, dia). O job consome por
 * pessoa, numa transação só: se a derivação falhar, a marca fica.
 */
export async function derivarPendentes(comEscritorio: ComEscritorio, escritorioId: string, agora?: number, limite = 500): Promise<ResultadoDerivacao> {
  let total = vazio()
  const quem = await comEscritorio(escritorioId, (tx) => tx`select usuario_id from derivacao_pendente group by usuario_id order by min(marcado_em) limit ${limite}`)
  // Cada pessoa na sua transação: a que falha deixa a marca e não segura as outras.
  let falha: unknown = null
  for (const { usuario_id } of quem) {
    const r = await comEscritorio(escritorioId, async (tx) => {
      // A trava da pessoa antes de tirar as marcas, na mesma ordem de quem escreve (que trava a
      // pessoa e só depois marca o dia): na ordem oposta, os dois esperariam um pelo outro. O
      // integrante trava igual, para quem reescreve o escritório inteiro (a restauração) o esperar.
      await travarPessoa(tx, String(usuario_id))
      const marcas = await tx`
        delete from derivacao_pendente where (usuario_id, dia) in (
          select usuario_id, dia from derivacao_pendente where usuario_id = ${usuario_id} for update skip locked)
        returning dia`
      if (!marcas.length) return vazio()
      const dias = marcas.map((m) => String(m.dia)).sort()
      const u = String(usuario_id)
      if (u.startsWith('integrante:')) return derivarIntegrante(tx, u.slice('integrante:'.length), somarDias(dias[0], -1), dias.at(-1)!)
      // Dia a dia, não a faixa: marcar um dia antigo não refaz tudo o que há no meio.
      // O relógio é o do momento em que as marcas saem: um passo demorado não deriva com hora velha.
      const quando = agora ?? Date.now()
      let r = vazio()
      for (const dia of comAVespera(dias)) r = somarResultados(r, await derivarPessoa(tx, u, dia, dia, quando))
      return r
    }).catch((erro: unknown) => {
      falha ??= erro
      return vazio()
    })
    total = somarResultados(total, r)
  }
  if (falha) throw falha
  return total
}

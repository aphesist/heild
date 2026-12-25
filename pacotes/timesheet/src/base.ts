import { autorizar, configTimesheet, type ConfigTimesheet, type Contexto, type Escritorio } from '@heild/dominio'
import type postgres from 'postgres'
import { diaLocal, horaLocal, instante, somarDias } from './tempo.ts'

/** A transação do pedido ou do job, já com o escritório fixado (RLS). */
export type Tx = postgres.TransactionSql<Record<string, unknown>>

/** Quem abre a transação de um escritório é o servidor (papel `api_executor` sob RLS). */
export type ComEscritorio = <T>(escritorioId: string, fazer: (tx: Tx) => Promise<T>) => Promise<T>

export interface Escritorio_ {
  id: string
  fuso: string
  inatividadeMs: number
  cfg: ConfigTimesheet
  /** Competências fechadas ('AAAA-MM'): o que está nelas não se escreve. */
  fechadas: Set<string>
}

export async function escritorioDoTimesheet(tx: Tx): Promise<Escritorio_> {
  const [e] = await tx`select id, fuso_horario, inatividade_min, configuracao from escritorio limit 1`
  return {
    id: String(e.id),
    fuso: String(e.fuso_horario || 'America/Sao_Paulo'),
    // O desenho fixa de 2 a 5 minutos (05, H3).
    inatividadeMs: Math.min(5, Math.max(2, Number(e.inatividade_min) || 3)) * 60_000,
    cfg: configTimesheet(e as unknown as Escritorio),
    fechadas: await competenciasFechadas(tx),
  }
}

/* ---------- o "hoje" das regras de dia passado ---------- */

let hojeFixo: string | null = null
/** Na demonstração o dia de referência é o mesmo da tela, e não o do relógio; `null` volta ao relógio. */
export const fixarHoje = (dia: string | null) => void (hojeFixo = dia)
/** Hoje, para decidir o que já passou: só o dia anterior a ele vira "sem registro". */
export const hojeDoTimesheet = (agora: number, fuso: string) => hojeFixo ?? diaLocal(agora, fuso)
/** O instante do prazo dos itens: na demonstração, a hora do relógio no dia da tela. */
export const agoraDoTimesheet = (agora: number, fuso: string) => (hojeFixo ? instante(hojeFixo, horaLocal(agora, fuso), fuso) : agora)

/** O pulso cru some depois disto (05, 10.5): reconstruir antes daria outro resultado, só estimado. */
export const RETENCAO_PULSO_DIAS = 90
/** O primeiro dia cujos sinais ainda estão inteiros: antes dele não se deriva de novo. */
export const primeiroDiaDerivavel = (agora: number, fuso: string) => somarDias(diaLocal(agora, fuso), -RETENCAO_PULSO_DIAS + 1)
/** Cada dia marcado e a véspera: um sinal logo depois da meia-noite muda o fim dela. */
export const comAVespera = (dias: string[]) => [...new Set(dias.flatMap((d) => [somarDias(d, -1), d]))].sort()
/** A trava de uma pessoa, uma só: a escrita e a derivação no tempo dela se esperam. */
export const travarPessoa = (tx: Tx, usuarioId: string) => tx`select pg_advisory_xact_lock(hashtextextended('timesheet:' || public.escritorio_atual() || ':' || ${usuarioId}, 0))`

/** Várias pessoas, na ordem do banco: quem trava mais de uma não as pega em ordem trocada. */
export async function travarPessoas(tx: Tx, ids: (string | null | undefined)[]) {
  const lista = ids.filter((x): x is string => !!x)
  if (!lista.length) return
  for (const d of await tx`select id from unnest(${lista}::text[]) as x(id) group by id order by id`) await travarPessoa(tx, String(d.id))
}
/** Um fechamento ou uma reconstrução por vez no escritório. Vem antes das pessoas: os dois travam várias. */
export const travarFechamento = (tx: Tx) => tx`select pg_advisory_xact_lock(hashtextextended('timesheet:fechar:' || public.escritorio_atual(), 0))`

/** A idade máxima do pulso que o servidor aceita (a fila da extensão sem conexão). */
export const PULSO_MAIS_ANTIGO_MS = 24 * 3600_000

/** O recorte de quem pede: a mesma regra com que a pessoa lê o cliente e a tarefa. */
export const podeVerCliente = (ctx: Contexto, clienteId: string) => autorizar(ctx, 'cliente.listar', { cliente_id: clienteId }, 'ler').permitido
export const podeVerTarefa = (ctx: Contexto, t: { setor_id?: unknown; cliente_id?: unknown }) =>
  autorizar(ctx, 'tarefa.listar', { setor_id: (t.setor_id as string | null) ?? null, cliente_id: (t.cliente_id as string | null) ?? undefined }, 'ler').permitido

export async function competenciasFechadas(tx: Tx): Promise<Set<string>> {
  const r = await tx`select distinct competencia from fechamento_timesheet`
  return new Set(r.map((x) => String(x.competencia)))
}

const minutos = (hm: string) => {
  const [h, m] = hm.split(':').map(Number)
  return h * 60 + (m || 0)
}

/** A mesma regra da tela (`foraDaJornada`), no fuso do escritório. */
export function foraDaJornada(inicio: number, fim: number, e: Escritorio_): boolean {
  const i = minutos(horaLocal(inicio, e.fuso))
  // Terminar na meia-noite é terminar no fim do dia.
  const f = diaLocal(fim, e.fuso) !== diaLocal(inicio, e.fuso) ? 24 * 60 : minutos(horaLocal(fim, e.fuso))
  return i < minutos(e.cfg.jornada_inicio) || f > minutos(e.cfg.jornada_fim) || i > f
}

export const pacoteDe = (atividadeId: string | null | undefined, setorId: string | null | undefined): 'contabil' | 'bpo' =>
  /^(FIN|BPO)-/.test(atividadeId ?? '') || setorId === 'bpo_financeiro' ? 'bpo' : 'contabil'

/** Setor de uma aba do Painel, como a captura da tela (05, 3). */
export const SETOR_DA_ABA: Record<string, string> = {
  societario: 'societario',
  obrigacoes: 'fiscal',
  notas: 'notas',
  fiscal: 'fiscal',
  dp: 'dp',
  contabil: 'contabil',
  consultoria: 'consultor',
  gestao: 'gestao_atendimento',
}
export const SETOR_PADRAO = 'gestao_atendimento'

/** Vínculo que vale hoje, a mesma regra do @heild/processos: já começado, sem fim ou com fim de hoje em diante. */
export const vinculoVigente = (tx: Tx) => tx`arquivado_em is null and vigente_de <= current_date and (vigente_ate is null or vigente_ate >= current_date)`

/** O setor da pessoa (o em que executa, antes do que só gere): é o do Gestor que precisa ver o tempo dela. */
export async function setorDaPessoa(tx: Tx, usuarioId: string): Promise<string> {
  const [v] = await tx`select setor_id from vinculo_setor where usuario_id = ${usuarioId} and ${vinculoVigente(tx)} order by (modo = 'execucao') desc, vigente_de, id limit 1`
  return v ? String(v.setor_id) : SETOR_PADRAO
}

/** Tempo medido que um dia aceita por pessoa, se o escritório não disser outro. */
export const TETO_MEDIDO_HORAS = 14

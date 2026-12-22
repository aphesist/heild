import { configTimesheet, type ConfigTimesheet, type Escritorio } from '@heild/dominio'
import type postgres from 'postgres'
import { diaLocal, horaLocal } from './tempo.ts'

/** A transação do pedido ou do job, já com o escritório fixado (RLS). */
export type Tx = postgres.TransactionSql<Record<string, unknown>>

/** Quem abre a transação de um escritório é o servidor (papel `api_executor` sob RLS). */
export type ComEscritorio = <T>(escritorioId: string, fazer: (tx: Tx) => Promise<T>) => Promise<T>

export interface Escritorio_ {
  id: string
  fuso: string
  inatividadeMs: number
  cfg: ConfigTimesheet
}

export async function escritorioDoTimesheet(tx: Tx): Promise<Escritorio_> {
  const [e] = await tx`select id, fuso_horario, inatividade_min, configuracao from escritorio limit 1`
  return {
    id: String(e.id),
    fuso: String(e.fuso_horario || 'America/Sao_Paulo'),
    // O desenho fixa de 2 a 5 minutos (05, H3).
    inatividadeMs: Math.min(5, Math.max(2, Number(e.inatividade_min) || 3)) * 60_000,
    cfg: configTimesheet(e as unknown as Escritorio),
  }
}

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

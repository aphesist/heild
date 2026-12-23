/**
 * Datas no fuso do escritório. O banco guarda instantes (UTC); o dia, a virada da meia-noite,
 * a jornada e a competência são sempre os do fuso do escritório.
 */

const formatos = new Map<string, Intl.DateTimeFormat>()
function formato(fuso: string) {
  let f = formatos.get(fuso)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: fuso, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    formatos.set(fuso, f)
  }
  return f
}

function partes(ms: number, fuso: string) {
  const p: Record<string, string> = {}
  for (const x of formato(fuso).formatToParts(ms)) p[x.type] = x.value
  return p as { year: string; month: string; day: string; hour: string; minute: string; second: string }
}

/** `AAAA-MM-DD` do instante no fuso. */
export function diaLocal(ms: number, fuso: string): string {
  const p = partes(ms, fuso)
  return `${p.year}-${p.month}-${p.day}`
}

/** `HH:MM` do instante no fuso. */
export function horaLocal(ms: number, fuso: string): string {
  const p = partes(ms, fuso)
  return `${p.hour}:${p.minute}`
}

/** Deslocamento do fuso (ms) naquele instante: local = utc + deslocamento. */
function deslocamento(ms: number, fuso: string) {
  const p = partes(ms, fuso)
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000
}

/** O instante de `dia HH:MM` no fuso (duas passadas resolvem a troca de horário). */
export function instante(dia: string, hora: string, fuso: string): number {
  const [a, m, d] = dia.split('-').map(Number)
  const [h, min] = hora.split(':').map(Number)
  const local = Date.UTC(a, m - 1, d, h, min)
  const primeira = local - deslocamento(local, fuso)
  return local - deslocamento(primeira, fuso)
}

export function somarDias(dia: string, n: number): string {
  return new Date(Date.parse(`${dia}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
}

/** 0 = domingo. */
export const diaDaSemana = (dia: string) => new Date(`${dia}T00:00:00Z`).getUTCDay()

export const util = (dia: string) => diaDaSemana(dia) % 6 !== 0

/** Os dias de `de` a `ate`, inclusive (com teto, para ninguém pedir um século). */
export function diasEntre(de: string, ate: string, teto = 400): string[] {
  const r: string[] = []
  for (let d = de; d <= ate && r.length < teto; d = somarDias(d, 1)) r.push(d)
  return r
}

export const inicioDaCompetencia = (competencia: string) => `${competencia}-01`
export function fimDaCompetencia(competencia: string): string {
  const [a, m] = competencia.split('-').map(Number)
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10)
}

/** `MM/AAAA` ou `AAAA-MM` → `AAAA-MM`. */
export const competenciaIso = (c: string) => (c.includes('/') ? `${c.slice(3)}-${c.slice(0, 2)}` : c)

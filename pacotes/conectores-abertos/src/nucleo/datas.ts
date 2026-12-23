/** Datas de calendário em `AAAA-MM-DD`, calculadas em UTC (sem fuso e sem hora). */
const DIA = 86_400_000

export const DataIso = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
export const CompetenciaIso = /^\d{4}-(0[1-9]|1[0-2])$/

export const paraMs = (d: string) => Date.parse(`${d}T00:00:00Z`)
export const deMs = (ms: number) => new Date(ms).toISOString().slice(0, 10)
export const somarDias = (d: string, n: number) => deMs(paraMs(d) + n * DIA)
export const diasEntre = (de: string, ate: string) => Math.round((paraMs(ate) - paraMs(de)) / DIA)
export const diaDaSemana = (d: string) => new Date(paraMs(d)).getUTCDay()
export const existe = (d: string) => DataIso.test(d) && deMs(paraMs(d)) === d
export const mesDe = (d: string) => d.slice(0, 7)
export const somarMeses = (competencia: string, n: number) => {
  const total = Number(competencia.slice(0, 4)) * 12 + Number(competencia.slice(5, 7)) - 1 + n
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`
}
/** O dia de hoje em Brasília (as fontes publicam nesse fuso). */
export const hojeEmBrasilia = (agora: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora)

import { usePersistente } from '@/ambiente/loja'
import { diasSemana, feriados as feriadosIniciais, horarios as horariosIniciais, type DiaSemana, type HorarioSetor } from '@/dados/crm'
import type { SetorIntegrante } from '@/theme/tipos'

/**
 * Horário de atendimento do escritório (04, A.12): desligado por padrão, e aí o
 * atendimento vale a qualquer hora. Ligado, a mensagem fora do horário recebe
 * uma resposta fixa, sem IA, e nada de triagem até abrir. O horário por setor
 * (04, 4.5) só vale depois de ligado.
 */
export interface HorarioEscritorio {
  ligado: boolean
  dias: DiaSemana[]
  inicio: string
  fim: string
  /** Resposta fixa (`fora_de_horario`); aceita {nome} e {horario}. */
  mensagem: string
  /** Cada setor com o seu horário (a lista de sempre). */
  por_setor: boolean
}

/** O padrão sugerido ao ligar: segunda a sexta, das 8h às 18h. */
export const horarioInicial: HorarioEscritorio = {
  ligado: false,
  dias: ['seg', 'ter', 'qua', 'qui', 'sex'],
  inicio: '08:00',
  fim: '18:00',
  mensagem: 'Olá, {nome}! Recebemos a sua mensagem. Nosso atendimento é {horario}, e a gente responde assim que abrir.',
  por_setor: false,
}

export const useHorarioEscritorio = () => usePersistente<HorarioEscritorio>('crm.horario', horarioInicial)

const nomeDia: Record<DiaSemana, string> = { seg: 'segunda', ter: 'terça', qua: 'quarta', qui: 'quinta', sex: 'sexta', sab: 'sábado', dom: 'domingo' }
// numero: hora do relógio ("9h"), e não duração.
const horaFalada = (h: string) => `${Number(h.slice(0, 2))}h${h.endsWith(':00') ? '' : h.slice(3)}`

/** "de segunda a sexta", "sábado e domingo". */
export function diasPorExtenso(dias: DiaSemana[]): string {
  const idx = dias.map((d) => diasSemana.indexOf(d)).sort((a, b) => a - b)
  const seguidos = idx.length > 2 && idx.every((v, i) => i === 0 || v === idx[i - 1] + 1)
  const nomes = idx.map((i) => nomeDia[diasSemana[i]])
  if (seguidos) return `de ${nomes[0]} a ${nomes.at(-1)}`
  return nomes.length < 2 ? (nomes[0] ?? '') : `${nomes.slice(0, -1).join(', ')} e ${nomes.at(-1)}`
}

type Janela = Pick<HorarioEscritorio, 'dias' | 'inicio' | 'fim'> & { intervalo?: [string, string] }
export const horarioPorExtenso = (h: Janela) => `${diasPorExtenso(h.dias)}, das ${horaFalada(h.inicio)} às ${horaFalada(h.fim)}`

/** A janela que vale para um setor: a dele, quando o escritório liga o horário por setor; senão, a do escritório. */
export function janelaDoSetor(h: HorarioEscritorio, setor: SetorIntegrante, porSetor: HorarioSetor[] = horariosIniciais): Janela {
  const s = h.por_setor ? porSetor.find((x) => x.setor === setor) : undefined
  return s ? { dias: s.dias as DiaSemana[], inicio: s.inicio, fim: s.fim } : h
}

/** Está aberto agora? Com o horário desligado, sempre. Feriado ("dd/mm") conta como fechado. */
export function estaAberto(h: HorarioEscritorio, quando: Date, setor?: SetorIntegrante, porSetor?: HorarioSetor[], feriados: { data: string }[] = []): boolean {
  if (!h.ligado) return true
  const j = setor ? janelaDoSetor(h, setor, porSetor) : h
  const dia = diasSemana[(quando.getDay() + 6) % 7]
  const hhmm = `${String(quando.getHours()).padStart(2, '0')}:${String(quando.getMinutes()).padStart(2, '0')}`
  const ddmm = `${String(quando.getDate()).padStart(2, '0')}/${String(quando.getMonth() + 1).padStart(2, '0')}`
  if (feriados.some((f) => f.data.slice(0, 5) === ddmm)) return false
  return j.dias.includes(dia) && hhmm >= j.inicio && hhmm < j.fim
}

/** Quando abre de novo ("segunda, às 8h"), contado de `quando`. */
export function proximaAbertura(...a: Parameters<typeof quandoAbre>): string {
  const [, quando] = a
  const d = quandoAbre(...a)
  if (!d) return 'no próximo dia útil'
  const dias = Math.round((new Date(d).setHours(12, 0, 0, 0) - new Date(quando).setHours(12, 0, 0, 0)) / 864e5)
  return `${dias === 0 ? 'no mesmo dia' : dias === 1 ? 'no dia seguinte' : nomeDia[diasSemana[(d.getDay() + 6) % 7]]}, às ${horaFalada(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)}`
}

/** A próxima abertura depois de `quando`; null se não abre em duas semanas. */
export function quandoAbre(h: HorarioEscritorio, quando: Date, setor?: SetorIntegrante, porSetor?: HorarioSetor[], feriados: { data: string }[] = []): Date | null {
  const j = setor ? janelaDoSetor(h, setor, porSetor) : h
  for (let i = 0; i < 15; i++) {
    const d = new Date(quando)
    d.setDate(d.getDate() + i)
    const [hh, mm] = j.inicio.split(':').map(Number)
    d.setHours(hh, mm, 0, 0)
    if (d > quando && estaAberto({ ...h, ligado: true }, d, setor, porSetor, feriados)) return d
  }
  return null
}

/* ---------- Aviso automático: só entre 8h e 20h, todo dia ---------- */

const AVISOS = { inicio: 8, fim: 20 }

/** Quando um aviso automático pode sair: null se pode já; senão, as próximas 8h. */
export function saidaDoAviso(quando: Date): Date | null {
  const h = quando.getHours()
  if (h >= AVISOS.inicio && h < AVISOS.fim) return null
  const d = new Date(quando)
  if (h >= AVISOS.fim) d.setDate(d.getDate() + 1)
  d.setHours(AVISOS.inicio, 0, 0, 0)
  return d
}

/** "sai às 8h"; com o dia, se não for hoje: "sai em 19/11, às 8h". */
export function textoDaSaida(sairEm: string, agora: Date): string {
  const d = new Date(sairEm)
  const hora = `às ${horaFalada(d.toTimeString().slice(0, 5))}`
  return d.toDateString() === agora.toDateString() ? `sai ${hora}` : `sai em ${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}, ${hora}`
}

export const textoForaDoHorario = (h: HorarioEscritorio, nome: string, janela: Janela = h) => preencher(h.mensagem, { nome, horario: horarioPorExtenso(janela) })

/** Troca as variáveis do texto ({nome}, {escritorio}, {horario}); sem nome, some a vírgula de antes. */
export function preencher(texto: string, v: { nome?: string; escritorio?: string; horario?: string }) {
  return texto
    .replace(/,?\s*\{nome\}/g, (m) => (v.nome ? m.replace('{nome}', v.nome) : ''))
    .replace(/\{escrit[oó]rio\}/g, v.escritorio ?? 'escritório')
    .replace(/\{horario\}|\{horário\}/g, v.horario ?? '')
}

export { feriadosIniciais, horariosIniciais }

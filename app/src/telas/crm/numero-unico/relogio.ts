import { usePersistente } from '@/ambiente/loja'
import { agoraDemo, HOJE_TS } from '@/dados/timesheet-tempo'
import { banco } from '@/nucleo/banco'
import { horarioInicial, type HorarioEscritorio } from './horario'

/**
 * O relógio do CRM na demonstração. O dia é o da demonstração (18/11/2026,
 * DECISOES), nunca o da máquina. Para saber se o escritório está aberto, a hora
 * também não vem da máquina: vale o momento escolhido no "Testar" do horário
 * (ou às 10h), e assim os dois casos aparecem a qualquer hora do dia.
 */
export const CHAVE_MOMENTO = 'crm.momento'
export interface Momento {
  /** '2026-11-18' */
  dia: string
  /** '10:00' */
  hora: string
}
export const momentoInicial: Momento = { dia: HOJE_TS, hora: '10:00' }

export const useMomento = () => usePersistente<Momento>(CHAVE_MOMENTO, momentoInicial)
const guardado = <T,>(chave: string, padrao: T): T => (banco.obter('registro_tela', chave)?.valor as T | undefined) ?? padrao

/** O momento como data, no fuso de quem vê (o horário é comparado em hora local). */
export const dataDoMomento = (m: Momento) => new Date(`${m.dia}T${m.hora}:00`)
export const lerMomento = () => dataDoMomento(guardado(CHAVE_MOMENTO, momentoInicial))

/** Registro novo: o dia da demonstração com a hora do relógio, como no resto do sistema. */
export const agoraCrm = () => agoraDemo()
export const hojeCrm = () => new Date(`${HOJE_TS}T12:00:00`)

/** Hora de uma mensagem nova: a do relógio; com o horário de atendimento ligado, a do momento testado, para a hora e o "fora do horário" não se contradizerem. */
export const horaDoCrm = () => (guardado<HorarioEscritorio>('crm.horario', horarioInicial).ligado ? guardado(CHAVE_MOMENTO, momentoInicial).hora : new Date().toTimeString().slice(0, 5))

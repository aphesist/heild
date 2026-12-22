/** Os estados que a pessoa vê, em ordem de precedência. */
import type { Configuracao } from '../contrato.ts'
import { emPausa, type Pausa } from './pausa.ts'

export type Estado = 'desvinculada' | 'revogada' | 'desatualizada' | 'aguardando_ciencia' | 'pausada' | 'sem_conexao' | 'capturando'

export interface Vinculo {
  dispositivo_id: string
  pessoa: string
  escritorio: string
  ciencia: { termo_versao: string; aceito_em: string | null }
}

export interface Fatos {
  vinculo: Vinculo | null
  revogada: boolean
  desatualizada: boolean
  /** A página de vínculo foi aberta e ainda não respondeu. */
  vinculandoDesde: number | null
  semConexao: boolean
  pausa: Pausa | null
  configuracao: Configuracao | null
  agora: number
}

export const ESPERA_VINCULO_MS = 10 * 60_000

export function cienciaEmDia(v: Vinculo, c: Configuracao | null): boolean {
  return !!v.ciencia.aceito_em && (!c || c.termo_versao === v.ciencia.termo_versao)
}

export function estadoDe(f: Fatos): Estado {
  if (f.revogada) return 'revogada'
  if (!f.vinculo)
    return f.vinculandoDesde !== null && f.agora - f.vinculandoDesde < ESPERA_VINCULO_MS ? 'aguardando_ciencia' : 'desvinculada'
  if (f.desatualizada) return 'desatualizada'
  if (!cienciaEmDia(f.vinculo, f.configuracao)) return 'aguardando_ciencia'
  if (emPausa(f.pausa, f.agora)) return 'pausada'
  return f.semConexao ? 'sem_conexao' : 'capturando'
}

/** Sem conexão continua capturando (vai para a fila). */
export const estaCapturando = (e: Estado) => e === 'capturando' || e === 'sem_conexao'

export const downloadsLigados = (f: Fatos) =>
  estaCapturando(estadoDe(f)) && !!f.configuracao?.captura_downloads.ligada && !!f.configuracao.captura_downloads.ciencia_aceita_em

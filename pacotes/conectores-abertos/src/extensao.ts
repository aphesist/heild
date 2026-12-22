import type { BaseExtensao, ExtensaoProcessos } from '@heild/processos'
import type { Sql } from 'postgres'
import { ferramentasAbertas } from './ferramentas.ts'
import { criarFontes, type Fontes } from './fontes/todas.ts'
import { CacheMemoria, CachePostgres } from './nucleo/cache.ts'
import { ambientePadrao, type Ambiente, type PoliticaHttp } from './nucleo/http.ts'
import type { NomeFonte } from './fontes/todas.ts'

export interface OpcoesAbertos {
  ambiente?: Ambiente
  ajustes?: Partial<Record<NomeFonte, Partial<PoliticaHttp>>>
  reservaCnpj?: boolean
  calculadoraBase?: string
  tempoMs?: number
}

/**
 * As fontes abertas como extensão do `criarProcessos` (B2): as ferramentas entram no mesmo
 * registro, saem pela mesma rota `/v1/ferramentas/{nome}` e pelo MCP, com a mesma `autorizar`.
 */
export function extensaoConectoresAbertos(o: OpcoesAbertos = {}): ExtensaoProcessos {
  return {
    nome: 'conectores-abertos',
    ferramentas: (b: BaseExtensao) => {
      let fontes: Fontes | null = null
      const sql = () => (b.sql as unknown as Sql | null) ?? null
      return ferramentasAbertas({
        // Só na primeira chamada: os contratos montam as definições sem banco.
        fontes: () => (fontes ??= criarFontes(sql() ? new CachePostgres(sql()!) : new CacheMemoria(), o.ambiente ?? ambientePadrao, o.ajustes)),
        sql,
        reservaCnpj: o.reservaCnpj ?? process.env.HEILD_ABERTOS_BRASILAPI !== '0',
        calculadoraBase: (o.calculadoraBase ?? process.env.HEILD_CALCULADORA_RFB_URL ?? 'https://piloto-cbs.tributos.gov.br/servico/calculadora-consumo/api').replace(/\/$/, ''),
        tempoMs: o.tempoMs ?? 13_000,
      })
    },
  }
}

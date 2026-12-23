import type { Cache } from '../nucleo/cache.ts'
import { Fonte } from '../nucleo/fonte.ts'
import { ambientePadrao, type Ambiente, type PoliticaHttp } from '../nucleo/http.ts'

/**
 * Uma fonte por serviço, com a política de cada uma. Intervalos folgados: são serviços públicos,
 * e o cache é o que atende o volume.
 */
export const POLITICAS = {
  bcb_sgs: { hosts: ['api.bcb.gov.br'], intervaloMs: 200 },
  bcb_ptax: { hosts: ['olinda.bcb.gov.br'], intervaloMs: 200 },
  ibge: { hosts: ['servicodados.ibge.gov.br'], intervaloMs: 500, maxBytes: 16 * 1024 * 1024 },
  siscomex_ncm: { hosts: ['portalunico.siscomex.gov.br'], intervaloMs: 2_000, maxBytes: 24 * 1024 * 1024, tempoTentativaMs: 9_000 },
  brasilapi_cep: { hosts: ['brasilapi.com.br'], intervaloMs: 500, tempoTotalMs: 7_000, tentativas: 2 },
  viacep: { hosts: ['viacep.com.br'], intervaloMs: 500, tempoTotalMs: 5_000, tentativas: 2 },
  brasilapi_feriados: { hosts: ['brasilapi.com.br'], intervaloMs: 500, tempoTotalMs: 6_000, tentativas: 2 },
  brasilapi_cnpj: { hosts: ['brasilapi.com.br'], intervaloMs: 1_000 },
  calculadora_rfb: { hosts: ['piloto-cbs.tributos.gov.br'], intervaloMs: 300 },
  senado: { hosts: ['legis.senado.leg.br'], intervaloMs: 500 },
} satisfies Record<string, Partial<PoliticaHttp> & { hosts: string[] }>

export type NomeFonte = keyof typeof POLITICAS
export type Fontes = Record<NomeFonte, Fonte>

/** Listas grandes que ficam também em memória. */
const EM_MEMORIA = new Set<NomeFonte>(['ibge', 'siscomex_ncm'])

export function criarFontes(cache: Cache, amb: Ambiente = ambientePadrao, ajustes: Partial<Record<NomeFonte, Partial<PoliticaHttp>>> = {}): Fontes {
  return Object.fromEntries(
    (Object.keys(POLITICAS) as NomeFonte[]).map((n) => [n, new Fonte(n, { ...POLITICAS[n], ...ajustes[n] }, cache, amb, EM_MEMORIA.has(n))]),
  ) as Fontes
}

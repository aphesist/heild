import { readFileSync } from 'node:fs'
import path from 'node:path'
import { CacheMemoria } from '../src/nucleo/cache.ts'
import type { Ambiente } from '../src/nucleo/http.ts'
import { ferramentasAbertas, type OpcoesFerramentas } from '../src/ferramentas.ts'
import { criarFontes } from '../src/fontes/todas.ts'

export const gravada = (nome: string) => readFileSync(path.join(import.meta.dirname, 'respostas', nome), 'utf8')

export type Rota = [RegExp, () => Response | Promise<Response>]
export const json = (corpo: string, status = 200, cabecalhos: Record<string, string> = {}) => () => new Response(corpo, { status, headers: cabecalhos })
export const caiu = () => (): Response => {
  throw new TypeError('fetch failed')
}

/** As respostas gravadas de verdade em 22/12/2026, por endereço. */
export const rotasGravadas = (): Rota[] => [
  [/bcdata\.sgs\.4390\/.*2026$/, json(gravada('sgs-4390-2026.json'))],
  [/bcdata\.sgs\.433\/.*2026$/, json(gravada('sgs-433-2026.json'))],
  [/bcdata\.sgs\.11\/.*2026$/, json(gravada('sgs-11-2026.json'))],
  // O SGS responde "sem valores no período" com 404.
  [/bcdata\.sgs\./, json('{"erro":{"statusCode":404,"detail":"Value(s) not found"}}', 404)],
  [/CotacaoMoedaPeriodo/, json(gravada('ptax-usd-2026-12-18.json'))],
  [/feriados\/v1\/2026$/, json(gravada('feriados-2026.json'))],
  [/localidades\/municipios$/, json(gravada('ibge-municipios.json'))],
  [/cnae\/subclasses$/, json(gravada('ibge-cnaes.json'))],
  [/nomenclatura\/download/, json(gravada('siscomex-ncm.json'))],
  [/api\/cep\/v2\/01001000$/, json(gravada('brasilapi-cep-01001000.json'))],
  [/api\/cnpj\/v1\/00000000000191$/, json(gravada('brasilapi-cnpj-00000000000191.json'))],
  [/dados-abertos\/versao$/, json(gravada('calculadora-versao.json'))],
  [/regime-geral$/, json(gravada('calculadora-regime-geral.json'))],
  [/legislacao\/lista/, json(gravada('senado-lcp-123-2006.json'))],
  [/./, json('', 404)],
]

/** Relógio de mentira: dormir avança o tempo na hora (nenhum teste espera). */
export function ambiente(rotas: Rota[], inicio = '2026-12-22T15:00:00Z') {
  let ms = Date.parse(inicio)
  const chamadas: { url: string; metodo: string; corpo: string | undefined; cabecalhos: Record<string, string>; em: number }[] = []
  const esperas: number[] = []
  const amb: Ambiente = {
    agora: () => new Date(ms),
    dormir: async (n) => {
      esperas.push(n)
      ms += n
    },
    fetch: async (url, o) => {
      chamadas.push({ url: String(url), metodo: o?.method ?? 'GET', corpo: o?.body as string | undefined, cabecalhos: (o?.headers ?? {}) as Record<string, string>, em: ms })
      const rota = rotas.find(([r]) => r.test(decodeURIComponent(String(url))))
      if (!rota) throw new Error(`sem rota: ${String(url)}`)
      return rota[1]()
    },
  }
  return { amb, chamadas, esperas, passar: (n: number) => (ms += n) }
}

export function ferramentas(rotas: Rota[] = rotasGravadas(), o: Partial<OpcoesFerramentas> = {}) {
  const a = ambiente(rotas)
  const cache = new CacheMemoria()
  const fontes = criarFontes(cache, a.amb)
  const defs = ferramentasAbertas({ fontes: () => fontes, sql: () => null, reservaCnpj: true, calculadoraBase: 'https://piloto-cbs.tributos.gov.br/servico/calculadora-consumo/api', tempoMs: 5_000, ...o })
  const chamar = async (nome: string, entrada: unknown): Promise<any> => {
    const d = defs.find((x) => x.nome === nome)!
    const r = await d.executar(d.entrada.parse(entrada) as never, undefined as never)
    return (r as { dados: unknown }).dados
  }
  return { ...a, cache, fontes, defs, chamar }
}

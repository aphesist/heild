import type { Fotografia } from '../../modelo/entidades'
import type { Cenario } from '../cenario'

/**
 * O que um módulo acrescenta aos cenários (um arquivo por módulo nesta pasta,
 * registrado com uma linha em ../cenario.ts). A transformação geral (quantidade,
 * texto, valores, datas, opcionais) já roda antes; aqui entra o que ela não
 * alcança: o banco de casos que o módulo precisa (pasta cheia, árvore funda,
 * cada provedor) e o ponto de partida do estado de tela (`usePersistente`).
 */
export interface Ajuda {
  /** Repete os itens até `n` (o clone ganha identificadores novos) ou corta. */
  redimensionar: <T>(lista: T[], n: number) => T[]
  /** Todos os eixos do cenário no dado (inclusive a quantidade das listas de primeiro nível). */
  transformar: <T>(dado: T) => T
  /** Texto, valores, datas e opcionais, sem mudar o tamanho das listas (configuração fixa). */
  semQuantidade: <T>(dado: T) => T
  /** O texto no eixo `texto` do cenário (curto, longo ou sem espaço). */
  texto: (s: string) => string
}

export interface ModuloDeCenario {
  /** Ajusta o banco do cenário. */
  foto?: (foto: Fotografia, c: Cenario, escritorioId: string, a: Ajuda) => void
  /** Ponto de partida de uma chave de `usePersistente`; `undefined` quando a chave não é do módulo. */
  tela?: (chave: string, inicial: unknown, c: Cenario, a: Ajuda) => unknown
}

/** Data dd/mm/aaaa a `dias` do "hoje" da demonstração (18/11/2026). */
export function dia(dias: number) {
  const d = new Date(Date.UTC(2026, 10, 18 + dias, 12))
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`
}

export const carimbo = (i: number) => new Date(Date.UTC(2026, 10, 18, 8, 0, 0) + i * 1000).toISOString()

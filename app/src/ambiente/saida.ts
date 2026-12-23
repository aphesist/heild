/**
 * O "Sair" revoga a extensão da pessoa (EXTENSAO.md, 3.2) em segundo plano: a sessão é limpa na
 * hora, e a revogação não espera a fila de escrita. O que falha fica guardado neste navegador e é
 * tentado de novo.
 */
import type { AdaptadorApi } from '@/nucleo/banco/api'

export type ApiDaSaida = Partial<Pick<AdaptadorApi, 'nome' | 'chamarFerramenta'>>

const CHAVE = 'heild:revogar-extensao'
/** Prazo de cada tentativa, contando o token: sem resposta, é falha e tenta depois. */
export const PRAZO_DA_REVOGACAO_MS = 10_000

export function revogacoesPendentes(): string[] {
  try {
    const lidas: unknown = JSON.parse(window.localStorage.getItem(CHAVE) ?? '[]')
    return Array.isArray(lidas) ? lidas.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function guardar(pendentes: string[]) {
  try {
    if (pendentes.length) window.localStorage.setItem(CHAVE, JSON.stringify(pendentes))
    else window.localStorage.removeItem(CHAVE)
  } catch {
    /* sem armazenamento */
  }
}

/** `true`: não sobrou nada a revogar para a pessoa (ou não há servidor a quem pedir). */
export async function revogarExtensao(api: ApiDaSaida, usuarioId: string, prazo = PRAZO_DA_REVOGACAO_MS): Promise<boolean> {
  if (api.nome !== 'api') return true
  guardar([...new Set([...revogacoesPendentes(), usuarioId])])
  const sinal = AbortSignal.timeout(prazo)
  try {
    // A corrida cobre o que o sinal não alcança: o pedido do token.
    const r = await Promise.race([
      api.chamarFerramenta!('extensao.revogar', {}, { escreve: true, foraDaFila: true, usuarioId, sinal }),
      new Promise<never>((_, recusar) => sinal.addEventListener('abort', () => recusar(sinal.reason))),
    ])
    // Limite de taxa e erro do servidor voltam depois; recusa definitiva não adianta repetir.
    if (r.status === 408 || r.status === 429 || r.status >= 500) return false
    guardar(revogacoesPendentes().filter((x) => x !== usuarioId))
    return r.status < 300
  } catch {
    return false
  }
}

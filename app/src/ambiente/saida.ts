/**
 * O "Sair" revoga a extensão da pessoa (EXTENSAO.md, 3.2) em segundo plano: a sessão é limpa na
 * hora, e a revogação não espera a fila de escrita. O que falha fica guardado neste navegador e é
 * tentado de novo.
 */
import { banco } from '@/nucleo/banco'
import type { AdaptadorApi } from '@/nucleo/banco/api'
import { avisarSaida, contaGuardada, guardarConta } from '@/nucleo/sessao-guardada'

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

/** Sem credencial para pedir agora: fica anotado, e vai quando a pessoa entrar de novo. */
export const deixarParaRevogar = (usuarioId: string) => guardar([...new Set([...revogacoesPendentes(), usuarioId])])

/** `true`: não sobrou nada a revogar para a pessoa (ou não há servidor a quem pedir). */
export async function revogarExtensao(api: ApiDaSaida, usuarioId: string, prazo = PRAZO_DA_REVOGACAO_MS): Promise<boolean> {
  if (api.nome !== 'api') return true
  deixarParaRevogar(usuarioId)
  const sinal = AbortSignal.timeout(prazo)
  try {
    // A corrida cobre o que o sinal não alcança: o pedido do token.
    // não é da sessão: quem pede é o "Sair", e a falha dele tem de ficar anotada
    const r = await Promise.race([
      api.chamarFerramenta!('extensao.revogar', {}, { escreve: true, foraDaFila: true, usuarioId, sinal }),
      // não é da sessão: o desligamento continua depois do "Sair"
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

/** Sair sem o escritório aberto (o servidor não respondeu ao recarregar): só nesta máquina. A extensão se desliga quando a pessoa voltar. */
export function sairSemTela() {
  const eu = contaGuardada()
  if (!eu) return
  avisarSaida(eu)
  if (banco.adaptador.nome === 'api') deixarParaRevogar(eu.conta)
  guardarConta(null)
}

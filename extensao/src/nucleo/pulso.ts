/** As condições do pulso (subplano 05, 3.4). */
export const JANELA_ENTRADA_MS = 60_000

export interface Condicoes {
  capturando: boolean
  abaAtiva: boolean
  janelaEmFoco: boolean
  ultimaEntrada: number | null
  ultimoMinutoEnviado: string | null
  agora: number
}

/** O minuto em UTC, `AAAA-MM-DDTHH:MM`: a chave de idempotência do pulso. */
export const minutoDe = (ms: number) => new Date(ms).toISOString().slice(0, 16)

export function devePulsar(c: Condicoes): boolean {
  if (!c.capturando || !c.abaAtiva || !c.janelaEmFoco) return false
  if (c.ultimaEntrada === null || c.agora - c.ultimaEntrada > JANELA_ENTRADA_MS) return false
  return c.ultimoMinutoEnviado !== minutoDe(c.agora)
}

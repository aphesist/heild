/** A fila local de envio: o que sobrevive a queda de rede. 24 h e tamanho máximo (05, 10.5). */
export const FILA_HORAS = 24
export const FILA_MAXIMO = 1500

export interface ItemFila {
  ferramenta: 'extensao.pulso' | 'extensao.pausar'
  entrada: Record<string, unknown>
  chave: string
  criado_em: number
}

export function podar(fila: ItemFila[], agora: number): ItemFila[] {
  const vivos = fila.filter((i) => agora - i.criado_em < FILA_HORAS * 3_600_000)
  return vivos.slice(Math.max(0, vivos.length - FILA_MAXIMO))
}

export function enfileirar(fila: ItemFila[], item: ItemFila, agora: number): ItemFila[] {
  return podar([...fila.filter((i) => i.chave !== item.chave), item], agora)
}

export type Desfecho = 'enviado' | 'descartar' | 'tentar_depois'

/** O que fazer com o item pela resposta: erro que não vai mudar sai da fila; o resto espera. */
export function desfecho(status: number | null): Desfecho {
  if (status === null) return 'tentar_depois' // sem rede
  if (status >= 200 && status < 300) return 'enviado'
  if (status === 401 || status === 408 || status === 429 || status >= 500) return 'tentar_depois'
  return 'descartar'
}

/** Espera crescente depois de erro: 1, 2, 4, 8 e no máximo 15 minutos. */
export const esperaDoRecuo = (falhas: number) => Math.min(60_000 * 2 ** Math.max(0, falhas - 1), 15 * 60_000)
/** Um lote por minuto (com folga para o alarme, que não é exato). */
export const ENTRE_LOTES_MS = 58_000

export type ModoDaCategoria = 'cartao' | 'automatico' | 'desligado'

/** Os clientes que podem receber envio automático (D-31): `escritorio.configuracao.envio_pilotos`. */
export function pilotosDe(configuracao: unknown): string[] {
  const l = (configuracao as { envio_pilotos?: unknown } | null)?.envio_pilotos
  return Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
}

/**
 * O modo que vale para este cliente. `automatico` só sai para quem está na lista de clientes-piloto;
 * para os outros, para conversa sem cliente e para escritório sem lista, vale o cartão.
 */
export function modoDaCategoria(configuracao: unknown, categoria: string, cliente_id: string | null): ModoDaCategoria {
  const modo = (configuracao as { envio_ao_cliente?: Record<string, unknown> } | null)?.envio_ao_cliente?.[categoria]
  if (modo === 'desligado') return 'desligado'
  return modo === 'automatico' && cliente_id !== null && pilotosDe(configuracao).includes(cliente_id) ? 'automatico' : 'cartao'
}

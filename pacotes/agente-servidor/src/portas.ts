import type postgres from 'postgres'

/**
 * O que este pacote precisa do servidor (a API liga em `servidor/src/agente.ts`). Assim o
 * pacote não importa `servidor/`, e os testes podem trocar as portas.
 */
export type Sql = postgres.Sql<Record<string, unknown>>
export type Tx = postgres.TransactionSql<Record<string, unknown>>

export interface Portas {
  sql: Sql
  /** Transação sob a RLS do escritório, como `api_executor`. */
  noEscritorio<T>(claims: { sub: string; escritorio_id: string }, fazer: (tx: Tx) => Promise<T>): Promise<T>
  /** Evento na cadeia do escritório, na transação do efeito. O ator é o sistema (o agente). */
  evento(tx: Tx, escritorioId: string, e: { nome: string; texto: string; ref: string }): Promise<void>
  /** Devolve o instante em que dá para tentar de novo, ou null se pode. */
  limite(chave: string, tipo: 'vinculo' | 'dispositivo' | 'endereco'): string | null
}

/** Erro do protocolo do agente, no mesmo formato de envelope da API. */
export class ErroAgente extends Error {
  constructor(
    readonly status: number,
    readonly codigo: string,
    mensagem: string,
    readonly detalhes?: Record<string, unknown>,
  ) {
    super(mensagem)
  }
  corpo() {
    return { resultado: this.status === 403 || this.status === 401 ? 'negado' : 'erro', codigo: this.codigo, mensagem: this.message, ...(this.detalhes ? { detalhes: this.detalhes } : {}) }
  }
}

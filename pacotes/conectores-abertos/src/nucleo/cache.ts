import type { Sql } from 'postgres'

/**
 * Cache das fontes: dado público, sem recorte de escritório. Cada linha guarda quando foi obtida
 * e até quando vale; vencida, ainda serve se a fonte cair (com a data).
 */
export interface Guardado {
  dados: unknown
  obtido_em: string
  expira_em: string
}

export interface Cache {
  ler(fonte: string, chave: string): Promise<Guardado | null>
  gravar(fonte: string, chave: string, g: Guardado): Promise<void>
}

export class CacheMemoria implements Cache {
  readonly linhas = new Map<string, Guardado>()
  async ler(fonte: string, chave: string) {
    return this.linhas.get(`${fonte}\n${chave}`) ?? null
  }
  async gravar(fonte: string, chave: string, g: Guardado) {
    this.linhas.set(`${fonte}\n${chave}`, g)
  }
}

/** No Postgres, como `api_executor` (o login `app_api` sozinho não lê nada). Transações curtas. */
export class CachePostgres implements Cache {
  constructor(private readonly sql: Sql) {}

  async ler(fonte: string, chave: string) {
    const [l] = await this.sql.begin(async (tx) => {
      await tx`set local role api_executor`
      return tx`select dados, obtido_em, expira_em from fontes.cache where fonte = ${fonte} and chave = ${chave}`
    })
    return l ? { dados: l.dados as unknown, obtido_em: new Date(l.obtido_em).toISOString(), expira_em: new Date(l.expira_em).toISOString() } : null
  }

  async gravar(fonte: string, chave: string, g: Guardado) {
    await this.sql.begin(async (tx) => {
      await tx`set local role api_executor`
      await tx`insert into fontes.cache (fonte, chave, dados, obtido_em, expira_em)
        values (${fonte}, ${chave}, ${tx.json(g.dados as never)}, ${g.obtido_em}, ${g.expira_em})
        on conflict (fonte, chave) do update set dados = excluded.dados, obtido_em = excluded.obtido_em, expira_em = excluded.expira_em`
    })
  }
}

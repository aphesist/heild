import postgres from 'postgres'
import { comPrazoDoPedido as comPrazo, comTls, papelDe, transacaoNoPrazo } from '@heild/processos'
import { config } from '../config.ts'

/**
 * Conexões com o Postgres.
 *
 * - `api`: o papel de login `app_api` (sem BYPASSRLS, sem privilégio em tabela). Toda
 *   transação de pedido fixa as claims do JWT e assume `api_executor` com uma ida só ao
 *   banco; as políticas `escritorio_atual()` das migrações valem sem mudança (STACK 3.1).
 * - `admin`: superusuário, só para migração, semente e testes. Nunca no caminho de um pedido.
 *
 * Tipos: datas e horas voltam como texto ISO (como o PostgREST entrega ao wireframe),
 * `bigint` como número (a versão de linha cabe com folga) e `bytea` como hexadecimal.
 */

export type Sql = postgres.Sql<Record<string, unknown>>
export type Tx = postgres.TransactionSql<Record<string, unknown>>

const tipos = {
  data: { to: 1082, from: [1082], serialize: (x: unknown) => String(x), parse: (x: string) => x },
  hora: {
    to: 1184,
    from: [1114, 1184],
    serialize: (x: unknown) => (x instanceof Date ? x.toISOString() : String(x)),
    parse: (x: string) => new Date(x.includes('T') || /[+-]\d\d(:?\d\d)?$/.test(x) ? x : `${x}Z`).toISOString(),
  },
  inteiroGrande: { to: 20, from: [20], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
  numerico: { to: 1700, from: [1700], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
}

/** Fora da máquina (Supabase), a conexão é sempre com TLS. */
const local = (url: string) => ['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname)

/** A mesma regra para quem recebe só a URL (a fila, os conectores, o worker e a publicação). */
export { comTls }

export function conectar(url: string, nome: string, max = 10): Sql {
  return postgres(url, {
    max,
    ...(local(url) ? {} : { ssl: 'require' as const }),
    onnotice: () => {},
    // Nada espera para sempre: consulta, trava e transação aberta têm teto (padrões, PADROES.md).
    connection: { application_name: nome, TimeZone: 'UTC', statement_timeout: config.pgTempoConsultaMs, lock_timeout: config.pgTempoTravaMs, idle_in_transaction_session_timeout: config.pgTempoTransacaoOciosaMs },
    connect_timeout: 10,
    idle_timeout: 60,
    max_lifetime: 60 * 30,
    types: tipos,
    transform: { undefined: null },
  }) as unknown as Sql
}

let api: Sql | null = null
let admin: Sql | null = null
export const sqlApi = (): Sql => (api ??= conectar(config.pgApi, 'heild-api'))
export const sqlAdmin = (): Sql => (admin ??= conectar(config.pgAdmin, 'heild-admin', 4))

export async function fecharConexoes() {
  await Promise.all([api?.end(), admin?.end()])
  api = admin = null
}

/** Claims que as políticas de RLS leem (`auth.jwt() -> 'app_metadata' ->> 'escritorio_id'`). */
export interface ClaimsBanco {
  sub: string
  escritorio_id: string
}

/** O pedido que está rodando (`@heild/processos`, `prazo.ts`): toda transação dele desiste antes de o servidor cortar a conexão. */
export const comPrazoDoPedido = (p: { inicio: number; livre: () => boolean }, fazer: () => void) =>
  comPrazo({ ate: p.inicio + limiteDaTransacao(), consulta_ms: config.pgTempoConsultaMs, livre: p.livre }, fazer)
/** A última consulta ainda pode levar o teto dela; sobra um segundo para confirmar e responder. */
const limiteDaTransacao = () => Math.max(config.tempoPedidoMs - config.pgTempoConsultaMs - 1_000, config.tempoPedidoMs / 3)

/**
 * Uma transação de pedido: fixa o escritório (RLS) e o papel numa ida só e roda `fazer`.
 * Se `fazer` lançar, tudo volta (efeito, evento, idempotência e jobs juntos).
 */
export async function noEscritorio<T>(sql: Sql, claims: ClaimsBanco, fazer: (tx: Tx) => Promise<T>): Promise<T> {
  const jwt = JSON.stringify({ sub: claims.sub, role: 'authenticated', app_metadata: { escritorio_id: claims.escritorio_id } })
  return transacaoNoPrazo(sql as never, async (t) => {
    const tx = t as unknown as Tx
    await tx`select set_config('request.jwt.claims', ${jwt}, true), set_config('role', ${papelDe(sql)}, true)`
    return fazer(tx)
  })
}

/** Impasse (40P01) e conflito de transação (40001): o Postgres desfez tudo, e repetir a transação inteira é seguro. */
export const desfeitaPeloBanco = (e: unknown) => ['40P01', '40001'].includes(String((e as { code?: string } | null)?.code))

/** Repete a transação que o banco desfez por impasse. Só serve à que não deixa nada fora do banco. */
export async function repetirNoImpasse<T>(transacao: () => Promise<T>, o: { vezes?: number; espera?: number; dizer?: (m: string) => void; quando?: (e: unknown) => boolean } = {}): Promise<T> {
  const { vezes = 3, espera = 40, dizer = console.warn, quando = desfeitaPeloBanco } = o
  for (let vez = 1; ; vez++) {
    try {
      return await transacao()
    } catch (e) {
      if (!quando(e) || vez >= vezes) throw e
      dizer(`O banco desfez a transação (${(e as { code: string }).code}); tentando de novo, ${vez + 1} de ${vezes}.`)
      // Com sorteio, para as duas que se travaram não voltarem juntas.
      await new Promise((ok) => setTimeout(ok, espera * vez * (0.5 + Math.random())))
    }
  }
}

/** A escrita de uma pessoa: quem perde o impasse é o servidor, que tenta de novo, e não ela. */
export const gravarNoEscritorio = <T>(sql: Sql, claims: ClaimsBanco, fazer: (tx: Tx) => Promise<T>): Promise<T> => repetirNoImpasse(() => noEscritorio(sql, claims, fazer))

/** Converte bytea (Buffer) em hexadecimal para a resposta JSON. */
export function paraJson<T extends Record<string, unknown>>(linha: T): T {
  const r: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(linha)) r[k] = v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v
  return r as T
}

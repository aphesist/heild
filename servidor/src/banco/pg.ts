import { AsyncLocalStorage } from 'node:async_hooks'
import postgres from 'postgres'
import { comTls, papelDe } from '@heild/processos'
import { config } from '../config.ts'
import { ErroApi } from '../executor/erro.ts'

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

/**
 * O pedido que está rodando. O servidor corta a conexão parada em `HEILD_TEMPO_PEDIDO_MS`, e a transação cortada
 * continuaria: a pessoa leria um erro e o dado mudaria depois. Por isso ela desiste antes, com tempo de responder.
 */
interface PrazoDoPedido {
  /** Depois disto, a transação não faz mais consulta: volta tudo e o pedido responde. */
  ate: number
  /** A resposta já começou (ou a conexão não tem corte, como o SSE): não há o que proteger. */
  livre: () => boolean
}
const prazo = new AsyncLocalStorage<PrazoDoPedido>()
export const comPrazoDoPedido = (p: { inicio: number; livre: () => boolean }, fazer: () => void) => prazo.run({ ate: p.inicio + limiteDaTransacao(), livre: p.livre }, fazer)
/** A última consulta ainda pode levar o teto dela; sobra um segundo para confirmar e responder. */
const limiteDaTransacao = () => Math.max(config.tempoPedidoMs - config.pgTempoConsultaMs - 1_000, config.tempoPedidoMs / 3)

const passou = (p: PrazoDoPedido, folga = 0) => {
  if (Date.now() > p.ate + folga && !p.livre()) throw new ErroApi('SERVICO_INDISPONIVEL', { mensagem: 'Isto demorou mais do que o servidor espera, e nada foi gravado: tente de novo.' })
}

/** A transação que confere o prazo a cada consulta. */
function comPrazo(tx: Tx, p: PrazoDoPedido): Tx {
  return new Proxy(tx, {
    apply(alvo, _isto, args) {
      passou(p)
      return Reflect.apply(alvo as never, undefined, args)
    },
    get(alvo, nome) {
      const v = Reflect.get(alvo, nome) as unknown
      if (nome === 'unsafe') return (...args: unknown[]) => (passou(p), (v as (...a: unknown[]) => unknown)(...args))
      if (nome === 'savepoint')
        return (...args: unknown[]) => {
          passou(p)
          const fazer = args.pop() as (sp: Tx) => unknown
          return (v as (...a: unknown[]) => unknown)(...args, (sp: Tx) => fazer(comPrazo(sp, p)))
        }
      return v
    },
  })
}

/**
 * Uma transação de pedido: fixa o escritório (RLS) e o papel numa ida só e roda `fazer`.
 * Se `fazer` lançar, tudo volta (efeito, evento, idempotência e jobs juntos).
 */
export async function noEscritorio<T>(sql: Sql, claims: ClaimsBanco, fazer: (tx: Tx) => Promise<T>): Promise<T> {
  const jwt = JSON.stringify({ sub: claims.sub, role: 'authenticated', app_metadata: { escritorio_id: claims.escritorio_id } })
  const p = prazo.getStore()
  return (await sql.begin(async (crua) => {
    const tx = p ? comPrazo(crua, p) : crua
    await tx`select set_config('request.jwt.claims', ${jwt}, true), set_config('role', ${papelDe(sql)}, true)`
    const r = await fazer(tx)
    // Quem gastou o tempo fora do banco também não confirma o que a pessoa não vai ficar sabendo.
    if (p) passou(p, config.pgTempoConsultaMs)
    return r
  })) as T
}

/** Impasse (40P01) e conflito de transação (40001): o Postgres desfez tudo, e repetir a transação inteira é seguro. */
export const desfeitaPeloBanco = (e: unknown) => ['40P01', '40001'].includes(String((e as { code?: string } | null)?.code))

/** Repete a transação que o banco desfez por impasse. Só serve à que não deixa nada fora do banco. */
export async function repetirNoImpasse<T>(transacao: () => Promise<T>, o: { vezes?: number; espera?: number; dizer?: (m: string) => void } = {}): Promise<T> {
  const { vezes = 3, espera = 40, dizer = console.warn } = o
  for (let vez = 1; ; vez++) {
    try {
      return await transacao()
    } catch (e) {
      if (!desfeitaPeloBanco(e) || vez >= vezes) throw e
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

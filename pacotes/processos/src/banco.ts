import postgres from 'postgres'
import { createHash } from 'node:crypto'
import { transacaoNoPrazo, transacaoSemCorte } from './prazo.ts'

export type Sql = postgres.Sql
/** Transação já presa a um escritório (RLS) e ao papel de escrita da conexão. */
export type Tx = postgres.TransactionSql

/** Fora da máquina, a conexão é sempre com TLS: a URL sem `sslmode` ganha `require`. Vale para a fila também. */
export function comTls(url: string): string {
  const u = new URL(url)
  if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname) || u.searchParams.has('sslmode')) return url
  u.searchParams.set('sslmode', 'require')
  return u.toString()
}

export function conectar(url = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/heild_b2', max = 10): Sql {
  return postgres(url, {
    max,
    onnotice: () => {},
    // jsonb volta como objeto; bigint como número (contadores pequenos).
    // numeric (os centavos com frações, B3) volta como número: valores pequenos, seis casas.
    types: { bigint: postgres.BigInt, numeric: { to: 1700, from: [1700], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) } },
    transform: { undefined: null },
  })
}

/**
 * O papel de escrita da B1 (migração 20261115200000_backend_b1.sql): sem BYPASSRLS; `anon` e
 * `authenticated` só leem. O motor grava com ele, como o executor da API.
 */
export const PAPEL_ESCRITA = 'api_executor'
/** O do worker: herda o da API e grava o que só a rotina grava (migração 20261223120000_e4a). */
export const PAPEL_WORKER = 'worker_executor'
/** O do cofre: não herda de ninguém. */
export const PAPEL_COFRE = 'cofre_executor'
/** O da metade do cofre que recebe arquivo de fora: só inclui credencial nova. */
export const PAPEL_DEPOSITO = 'deposito_executor'

const papeis = new WeakMap<object, string>()
/** A mesma conexão, com outro papel de escrita: cada processo assume o seu, mesmo dividindo o pool nos testes. */
export function comPapel<S extends object>(sql: S, papel: string): S {
  const vista = new Proxy(sql, {})
  papeis.set(vista, papel)
  return vista
}
export const papelDe = (sql: object) => papeis.get(sql) ?? PAPEL_ESCRITA

/** Tempo máximo de uma consulta, de espera por trava e de transação parada (configurável por ambiente). */
export const LIMITES_TX = {
  // Os mesmos tetos da API (docs/backend/PADROES.md). Chamada a modelo e a órgão nunca roda com transação aberta.
  consulta: process.env.HEILD_TX_CONSULTA ?? '5s',
  trava: process.env.HEILD_TX_TRAVA ?? '3s',
  ocioso: process.env.HEILD_TX_OCIOSO ?? '10s',
}

/**
 * Roda `fn` numa transação presa ao escritório: fixa `request.jwt.claims` e o papel de escrita
 * da conexão com SET LOCAL, como o executor da B1 (STACK 3.1). As políticas
 * (`escritorio_atual()`) valem sem mudança: uma execução nunca enxerga outro escritório.
 */
export async function comEscritorio<T>(sql: Sql, escritorio_id: string, fn: (tx: Tx) => Promise<T>, abrir: <R>(sql: Sql, fazer: (tx: Tx) => Promise<R>) => Promise<R> = transacaoSemCorte): Promise<T> {
  if (!escritorio_id) throw new Error('Escritório obrigatório para abrir a transação.')
  const claims = JSON.stringify({ role: 'authenticated', app_metadata: { escritorio_id } })
  return abrir(sql, async (tx) => {
    // Limites por transação: nenhuma consulta presa segura o worker nem a trava do efeito.
    await tx`select set_config('request.jwt.claims', ${claims}, true), set_config('role', ${papelDe(sql)}, true),
             set_config('statement_timeout', ${LIMITES_TX.consulta}, true), set_config('lock_timeout', ${LIMITES_TX.trava}, true),
             set_config('idle_in_transaction_session_timeout', ${LIMITES_TX.ocioso}, true)`
    return fn(tx)
  })
}

/**
 * A mesma transação, dentro do prazo do pedido (`prazo.ts`): para a escrita que uma pessoa espera na tela. Não
 * serve ao registro do que já saiu para fora: esse tem de ser gravado mesmo atrasado.
 */
export const comEscritorioNoPrazo = <T>(sql: Sql, escritorio_id: string, fn: (tx: Tx) => Promise<T>): Promise<T> => comEscritorio(sql, escritorio_id, fn, transacaoNoPrazo)

/**
 * Adaptador do pg-boss para a transação atual: o job entra na MESMA transação do efeito e do
 * evento (o outbox é a própria fila, STACK 4). É a implementação de `enfileirarNaTransacao` que a B1 deixou combinada (servidor/src/executor/jobs.ts).
 */
export function bossNaTransacao(tx: Tx) {
  return {
    async executeSql(text: string, values: unknown[] = []) {
      // Roda com o papel da transação (api_executor), que recebeu só DML nas tabelas da fila (concederFila).
      const rows = await tx.unsafe(text, values as never[])
      return { rows: rows as unknown as any[] }
    },
  }
}

/** JSON canônico (chaves ordenadas): base do hash de entrada e de argumentos de cartão. */
export function canonico(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null)
  if (Array.isArray(v)) return `[${v.map(canonico).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonico(o[k])}`)
    .join(',')}}`
}

export const hashDe = (v: unknown) => createHash('sha256').update(canonico(v)).digest('hex')

/** Trava curta por (setor, cliente, processo), só na transação do efeito (AGENTICO 4.6). */
export async function travarEfeito(tx: Tx, escritorio_id: string, setor: string, cliente_id: string | null, processo: string) {
  const chave = `${escritorio_id}|${setor}|${cliente_id ?? '-'}|${processo}`
  await tx`select pg_advisory_xact_lock(hashtextextended(${chave}, 0))`
}

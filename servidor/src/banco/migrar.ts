import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'
import { config } from '../config.ts'
import { sqlDoLogin } from './logins.ts'
import { opcoesConexao, TROCAR_MARCA } from './conexao.ts'

/**
 * Aplica o esquema no Postgres local: primeiro o que o Supabase já traz (papéis e
 * esquema auth, servidor/sql/00_supabase_local.sql), depois as migrações de
 * app/supabase/migrations em ordem de nome (a fonte do esquema, as mesmas do
 * Supabase). Cada migração roda numa transação e fica anotada em
 * heild_interno.migracao; rodar de novo só aplica as novas.
 *
 * Uso: npm run migrar (banco `heild`) · HEILD_PG_BANCO=heild_teste npm run migrar
 */

const RAIZ = path.resolve(import.meta.dirname, '../../..')
const MIGRACOES = path.join(RAIZ, 'app/supabase/migrations')
const LOCAL = path.join(RAIZ, 'servidor/sql/00_supabase_local.sql')

export async function migrar(urlAdmin = config.pgAdmin, opcoes: { silencioso?: boolean } = {}): Promise<string[]> {
  const dizer = (m: string) => opcoes.silencioso || console.log(m)
  const url = new URL(urlAdmin)
  const nome = url.pathname.slice(1)
  // Cria o banco se faltar (conectando no `postgres`).
  const raiz = postgres({ ...opcoesConexao(), host: url.hostname, port: Number(url.port), user: decodeURIComponent(url.username), database: 'postgres' })
  try {
    const [existe] = await raiz`select 1 from pg_database where datname = ${nome}`
    if (!existe) {
      await raiz.unsafe(`create database "${nome.replace(/"/g, '')}"`)
      dizer(`Banco ${nome} criado.`)
    }
  } finally {
    await raiz.end()
  }

  const sql = postgres(urlAdmin, opcoesConexao())
  const aplicadas: string[] = []
  try {
    await sql.unsafe(readFileSync(LOCAL, 'utf8'))
    await sql`create schema if not exists heild_interno`
    await sql`create table if not exists heild_interno.migracao (nome text primary key, aplicada_em timestamptz not null default now())`
    const feitas = new Set((await sql<{ nome: string }[]>`select nome from heild_interno.migracao`).map((r) => r.nome))
    const arquivos = readdirSync(MIGRACOES).filter((a) => a.endsWith('.sql')).sort()
    for (const arquivo of arquivos) {
      if (feitas.has(arquivo)) continue
      const texto = readFileSync(path.join(MIGRACOES, arquivo), 'utf8')
      await sql.begin(async (tx) => {
        await tx.unsafe(texto)
        await tx`insert into heild_interno.migracao (nome) values (${arquivo})`
      })
      aplicadas.push(arquivo)
      dizer(`aplicada ${arquivo}`)
    }
    // Migração de módulo pode trazer a marca crua da restauração (20261223090000_sync_restauracao.sql).
    await sql.unsafe(TROCAR_MARCA)
    // Um login para cada processo; cada um só assume o papel dele (e só o papel grava).
    for (const [processo, url] of [['api', config.pgApi], ['worker', config.pgWorker], ['cofre', config.pgCofre], ['deposito', config.pgDeposito]] as const) {
      const u = new URL(url)
      await sql.unsafe(sqlDoLogin(processo, decodeURIComponent(u.password), { usuario: decodeURIComponent(u.username), trocar_senha: false }))
    }
    // Só o banco marcado como demonstração se restaura (20261223090000_sync_restauracao.sql).
    await sql`insert into heild_interno.ambiente (demonstracao) values (${config.demonstracao}) on conflict (unico) do update set demonstracao = excluded.demonstracao`
    if (!aplicadas.length) dizer('Esquema em dia.')
  } finally {
    await sql.end()
  }
  return aplicadas
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrar().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'
import { opcoesConexao, TROCAR_MARCA } from './conexao.ts'

/**
 * Aplica o esquema no projeto Supabase NOVO do backend (sa-east-1; P4 do backend). NÃO é
 * para o projeto do wireframe (HEILD-PROD): ele grava pelo navegador e pararia de funcionar.
 *
 *   HEILD_PG_URL_ADMIN=postgres://postgres.<ref>:<senha>@aws-0-sa-east-1.pooler.supabase.com:5432/postgres \
 *   HEILD_CONFIRMAR_PROJETO=<ref> HEILD_PG_SENHA_API=<senha do login da API> \
 *   npm run aplicar-projeto -w @heild/servidor              # mostra o que faria (nada muda)
 *   ... npm run aplicar-projeto -w @heild/servidor -- --aplicar
 *
 * Travas:
 *  - o `<ref>` da URL tem de ser o de HEILD_CONFIRMAR_PROJETO (ninguém aplica no projeto errado por engano);
 *  - recusa banco que já tem o esquema do app sem o registro desta ferramenta
 *    (`heild_interno.migracao`): é a marca de um projeto migrado de outro jeito, como o do wireframe;
 *  - sem `--aplicar`, só lista as migrações que faltam;
 *  - `--demonstracao`, junto com `--aplicar`, marca o banco como de demonstração: só assim ele se
 *    restaura e se semeia. Vale por aplicação: sem ela, a marca volta a falso, e o ambiente de
 *    demonstração precisa levá-la toda vez. Banco com dado de verdade nunca leva essa opção;
 *  - não aplica `servidor/sql/00_supabase_local.sql` (papéis e esquema `auth` já existem no Supabase).
 *
 * Sem acesso ao Postgres (o container só sai por HTTPS), `--http` aplica pela API de gestão do
 * Supabase (`POST /v1/projects/<ref>/database/query`), com as mesmas travas:
 *   HEILD_CONFIRMAR_PROJETO=<ref> npm run aplicar-projeto -w @heild/servidor -- --http [--aplicar]
 * O token da API de gestão vem do ambiente (SUPABASE_ACCESS_TOKEN) ou do proxy que o injeta.
 *
 * Depois: o gancho de token (Authentication › Hooks › Custom Access Token →
 * `heild_interno.gancho_token`) e a Data API desligada (Settings › API) no painel do projeto.
 * O passo a passo está em docs/backend/IMPLEMENTACAO.md (B5).
 */

const RAIZ = path.resolve(import.meta.dirname, '../../..')
const MIGRACOES = path.join(RAIZ, 'app/supabase/migrations')

/** O `<ref>` do projeto pela URL (conexão direta `db.<ref>.supabase.co` ou pooler `postgres.<ref>`). */
export function refDoProjeto(url: string): string | null {
  const u = new URL(url)
  return /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname)?.[1] ?? /^postgres\.([a-z0-9]{20})$/.exec(decodeURIComponent(u.username))?.[1] ?? null
}

/** Quem roda o SQL: a conexão Postgres ou a API de gestão do Supabase. */
export interface Consulta {
  (sql: string): Promise<Record<string, unknown>[]>
  fim(): Promise<void>
}

/** A API de gestão do Supabase como transporte (HTTPS; o SQL roda como `postgres`). */
export function consultaHttp(ref: string): Consulta {
  const token = process.env.SUPABASE_ACCESS_TOKEN
  const c = (async (sql: string) => {
    const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ query: sql }),
      signal: AbortSignal.timeout(120_000),
    })
    const texto = await r.text()
    if (!r.ok) throw new Error(`A API de gestão recusou o SQL (${r.status}): ${texto.slice(0, 500)}`)
    return (texto ? JSON.parse(texto) : []) as Record<string, unknown>[]
  }) as Consulta
  c.fim = async () => {}
  return c
}

/**
 * Diz se o banco aceita `restaurar_demonstracao()`. Só o dono grava esta linha. Vai a cada aplicação: sem
 * `--demonstracao` a marca volta a falso, senão um projeto marcado uma vez podia ser apagado para sempre.
 */
const marcarDemonstracao = (sim: boolean) => `insert into heild_interno.ambiente (demonstracao) values (${sim}) on conflict (unico) do update set demonstracao = excluded.demonstracao`

/** Texto como literal SQL (só para valores nossos: nomes de migração, a senha gerada). */
const literal = (v: string) => `'${v.replace(/'/g, "''")}'`

/** Pela API de gestão: as mesmas travas e os mesmos passos de `aplicarProjeto`, sem conexão Postgres. */
export async function aplicarProjetoHttp(o: { ref: string; confirmar: string | undefined; senhaApi: string | undefined; aplicar: boolean; demonstracao?: boolean; dizer?: (m: string) => void; consulta?: Consulta }) {
  const dizer = o.dizer ?? console.log
  if (o.confirmar !== o.ref) throw new Error(`HEILD_CONFIRMAR_PROJETO precisa ser ${o.ref}. Confira que é o projeto NOVO do backend, em sa-east-1.`)
  if (o.aplicar && (!o.senhaApi || o.senhaApi.length < 24)) throw new Error('HEILD_PG_SENHA_API: a senha do login app_api, com 24 caracteres ou mais.')
  const q = o.consulta ?? consultaHttp(o.ref)
  if (!o.consulta) {
    // Só o projeto do backend em São Paulo (P4): a região vem da própria API de gestão.
    const token = process.env.SUPABASE_ACCESS_TOKEN
    const info = (await (await fetch(`https://api.supabase.com/v1/projects/${o.ref}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })).json()) as { region?: string; name?: string }
    if (info.region !== 'sa-east-1') throw new Error(`O projeto ${o.ref} (${info.name ?? '?'}) não está em sa-east-1 (${info.region ?? 'região desconhecida'}). Nada foi aplicado.`)
    dizer(`Projeto ${info.name} (${o.ref}), ${info.region}.`)
  }
  const [marca] = await q(`select to_regclass('public.escritorio') is not null as tem_app, to_regclass('heild_interno.migracao') is not null as tem_registro`)
  if (marca.tem_app && !marca.tem_registro) throw new Error('Este banco já tem o esquema do app sem o registro desta ferramenta: parece o projeto do wireframe. Nada foi aplicado.')
  const feitas = new Set(marca.tem_registro ? (await q('select nome from heild_interno.migracao')).map((r) => String(r.nome)) : [])
  const faltam = readdirSync(MIGRACOES).filter((a) => a.endsWith('.sql')).sort().filter((a) => !feitas.has(a))
  dizer(`Projeto ${o.ref}: ${feitas.size} migrações já aplicadas, ${faltam.length} faltando.`)
  for (const a of faltam) dizer(`  ${o.aplicar ? 'aplicando' : 'faltaria'} ${a}`)
  if (!o.aplicar) {
    dizer('Nada mudou (rode de novo com --aplicar).')
    return { ref: o.ref, faltam }
  }
  await q('create schema if not exists heild_interno; create table if not exists heild_interno.migracao (nome text primary key, aplicada_em timestamptz not null default now())')
  for (const a of faltam) {
    const texto = readFileSync(path.join(MIGRACOES, a), 'utf8')
    // Uma migração por pedido, numa transação só com o registro dela.
    await q(`begin;\n${texto}\n;insert into heild_interno.migracao (nome) values (${literal(a)});\ncommit;`)
    dizer(`  aplicada ${a}`)
  }
  await q(TROCAR_MARCA)
  await q(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'app_api') then create role app_api login noinherit nobypassrls; end if;
  end $$; alter role app_api with password ${literal(o.senhaApi!)}; grant api_executor to app_api; grant usage on schema public to app_api;`)
  await q(marcarDemonstracao(o.demonstracao === true))
  dizer('Pronto. Falta: gancho de token (heild_interno.gancho_token) e Data API desligada.')
  return { ref: o.ref, faltam }
}

export async function aplicarProjeto(o: { url: string; confirmar: string | undefined; senhaApi: string | undefined; aplicar: boolean; demonstracao?: boolean; dizer?: (m: string) => void }) {
  const dizer = o.dizer ?? console.log
  const ref = refDoProjeto(o.url)
  if (!ref) throw new Error('A URL não é de um projeto Supabase (db.<ref>.supabase.co ou postgres.<ref> no pooler).')
  if (o.confirmar !== ref) throw new Error(`HEILD_CONFIRMAR_PROJETO precisa ser ${ref} (o projeto desta URL). Confira que é o projeto NOVO do backend, em sa-east-1.`)
  if (o.aplicar && (!o.senhaApi || o.senhaApi.length < 24)) throw new Error('HEILD_PG_SENHA_API: a senha do login app_api, com 24 caracteres ou mais (gere uma; ela vai para o cofre de segredos da hospedagem).')
  const sql = postgres(o.url, { ...opcoesConexao(), ssl: 'require', max: 1 })
  try {
    const [marca] = await sql`select to_regclass('public.escritorio') is not null as tem_app, to_regclass('heild_interno.migracao') is not null as tem_registro`
    if (marca.tem_app && !marca.tem_registro) throw new Error('Este banco já tem o esquema do app sem o registro desta ferramenta: parece o projeto do wireframe. Nada foi aplicado.')
    const feitas = new Set(marca.tem_registro ? (await sql<{ nome: string }[]>`select nome from heild_interno.migracao`).map((r) => r.nome) : [])
    const faltam = readdirSync(MIGRACOES).filter((a) => a.endsWith('.sql')).sort().filter((a) => !feitas.has(a))
    dizer(`Projeto ${ref}: ${feitas.size} migrações já aplicadas, ${faltam.length} faltando.`)
    for (const a of faltam) dizer(`  ${o.aplicar ? 'aplicando' : 'faltaria'} ${a}`)
    if (!o.aplicar) {
      dizer('Nada mudou (rode de novo com --aplicar).')
      return { ref, faltam }
    }
    await sql`create schema if not exists heild_interno`
    await sql`create table if not exists heild_interno.migracao (nome text primary key, aplicada_em timestamptz not null default now())`
    for (const a of faltam) {
      const texto = readFileSync(path.join(MIGRACOES, a), 'utf8')
      await sql.begin(async (tx) => {
        await tx.unsafe(texto)
        await tx`insert into heild_interno.migracao (nome) values (${a})`
      })
    }
    await sql.unsafe(TROCAR_MARCA)
    // O login da API: sem BYPASSRLS, sem privilégio em tabela; só assume api_executor.
    await sql.unsafe(`do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'app_api') then create role app_api login noinherit nobypassrls; end if;
    end $$`)
    await sql.unsafe(`alter role app_api with password '${o.senhaApi!.replace(/'/g, "''")}'`)
    await sql.unsafe('grant api_executor to app_api')
    await sql.unsafe('grant usage on schema public to app_api')
    await sql.unsafe(marcarDemonstracao(o.demonstracao === true))
    dizer('Pronto. Falta no painel: gancho de token (heild_interno.gancho_token) e Data API desligada.')
    return { ref, faltam }
  } finally {
    await sql.end()
  }
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes('--http')) {
  const ref = process.env.HEILD_CONFIRMAR_PROJETO ?? ''
  aplicarProjetoHttp({ ref, confirmar: ref, senhaApi: process.env.HEILD_PG_SENHA_API, aplicar: process.argv.includes('--aplicar'), demonstracao: process.argv.includes('--demonstracao') }).catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.HEILD_PG_URL_ADMIN
  if (!url) {
    console.error('Defina HEILD_PG_URL_ADMIN com a conexão do projeto novo (painel › Connect).')
    process.exit(1)
  }
  aplicarProjeto({ url, confirmar: process.env.HEILD_CONFIRMAR_PROJETO, senhaApi: process.env.HEILD_PG_SENHA_API, aplicar: process.argv.includes('--aplicar'), demonstracao: process.argv.includes('--demonstracao') }).catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}

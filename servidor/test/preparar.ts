import { execFileSync } from 'node:child_process'
import path from 'node:path'
import postgres from 'postgres'

/**
 * Monta o banco de teste da rodada: Postgres local no ar, banco novo, migrações e semente. O nome é
 * sorteado (vitest.config.ts), e só se apaga o que esta rodada criou: o servidor pode já estar no ar,
 * com o trabalho de outra pessoa ou de outra rodada.
 *
 * Modo remoto (critério da E1: vazamento contra o Supabase de São Paulo): com
 * HEILD_TESTE_URL_ADMIN apontando para um projeto de HOMOLOGAÇÃO (ou um branch dele), aplica
 * as migrações pelo caminho seguro (`aplicar-projeto`, com HEILD_CONFIRMAR_PROJETO e
 * HEILD_PG_SENHA_API), recusa banco com escritório que não seja de demonstração e semeia os
 * dois escritórios de exemplo. Nunca no projeto de produção nem no do wireframe.
 */
export default async function preparar() {
  const remoto = process.env.HEILD_TESTE_URL_ADMIN
  if (remoto) return prepararRemoto(remoto)
  const raiz = path.resolve(import.meta.dirname, '..')
  execFileSync(path.join(raiz, 'scripts/pg-local.sh'), ['iniciar'], { stdio: 'inherit' })
  const porta = process.env.HEILD_PG_PORTA ?? '54329'
  const adm = postgres(`postgres://postgres@127.0.0.1:${porta}/postgres`, { onnotice: () => {} })
  const banco = process.env.HEILD_TESTE_BANCO ?? ''
  if (!/^heild_teste_[a-z0-9]+$/.test(banco)) throw new Error('HEILD_TESTE_BANCO tem de ser heild_teste_<nome>.')
  try {
    // Sem apagar antes: se o nome existe, o banco é de outro, e a rodada para aqui.
    await adm.unsafe(`create database ${banco}`)
  } finally {
    await adm.end()
  }
  // Daqui em diante ele é desta rodada, com os de cada arquivo (banco-por-arquivo.ts), que levam o nome dele.
  const limpar = async () => {
    const sql = postgres(`postgres://postgres@127.0.0.1:${porta}/postgres`, { onnotice: () => {}, max: 1 })
    for (const { datname } of await sql`select datname from pg_database where datname = ${banco} or starts_with(datname, ${`${banco}__`})`) await sql.unsafe(`drop database if exists "${datname}" with (force)`)
    await sql.end()
  }
  try {
    await montar(porta, banco)
  } catch (e) {
    await limpar()
    throw e
  }
  return limpar
}

async function montar(porta: string, banco: string) {
  process.env.HEILD_PG_BANCO = banco
  const { migrar } = await import('../src/banco/migrar.ts')
  await migrar(`postgres://postgres@127.0.0.1:${porta}/${banco}`, { silencioso: true })
  const { semearTodos } = await import('../src/banco/semear.ts')
  const { fecharConexoes } = await import('../src/banco/pg.ts')
  const log = console.log
  console.log = () => {}
  try {
    await semearTodos()
  } finally {
    console.log = log
    await fecharConexoes()
  }
}

async function prepararRemoto(url: string) {
  const { aplicarProjeto, refDoProjeto } = await import('../src/banco/aplicar-projeto.ts')
  const ref = refDoProjeto(url)
  // Sem trava extra, o modo remoto não migra: só confere (migrar é o aplicar-projeto, à mão).
  const migrar = process.env.HEILD_TESTE_REMOTO_MIGRAR === '1'
  const r = await aplicarProjeto({ url, confirmar: process.env.HEILD_CONFIRMAR_PROJETO, senhaApi: process.env.HEILD_PG_SENHA_API, aplicar: migrar, dizer: () => {} })
  if (!migrar && r.faltam.length) throw new Error(`Faltam migrações no projeto ${ref}: ${r.faltam.join(', ')}.`)
  const adm = postgres(url, { onnotice: () => {}, ssl: 'require', max: 1 })
  try {
    const reais = await adm`select id from escritorio where id not in ('esc-andrade', 'esc-horizonte') limit 1`
    if (reais.length) throw new Error(`O projeto ${ref} tem escritório que não é de demonstração: os testes semeiam e restauram, e não rodam aqui.`)
    if (migrar) await adm`insert into heild_interno.ambiente (demonstracao) values (true) on conflict (unico) do update set demonstracao = true`
  } finally {
    await adm.end()
  }
  // A API dos testes conecta como app_api (sem BYPASSRLS) no mesmo projeto. O CI já exporta as
  // duas conexões (nuvem-ci.ts); à mão, elas saem daqui.
  if (!process.env.HEILD_PG_URL_API) {
    const u = new URL(url)
    u.username = u.hostname.includes('pooler') ? `app_api.${ref}` : 'app_api'
    u.password = encodeURIComponent(process.env.HEILD_PG_SENHA_API ?? '')
    process.env.HEILD_PG_URL_API = u.toString()
  }
  process.env.HEILD_PG_URL_ADMIN = url
  // A configuração já foi lida (o aplicar-projeto a importa): acerta as conexões deste processo.
  const { config } = await import('../src/config.ts')
  config.pgAdmin = url
  config.pgApi = process.env.HEILD_PG_URL_API
  const { semearTodos } = await import('../src/banco/semear.ts')
  const { fecharConexoes } = await import('../src/banco/pg.ts')
  try {
    await semearTodos()
  } finally {
    await fecharConexoes()
  }
}

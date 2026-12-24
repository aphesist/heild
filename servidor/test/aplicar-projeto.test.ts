import { describe, expect, it, vi } from 'vitest'
import { aplicarProjeto, aplicarProjetoHttp, refDoProjeto, type Consulta } from '../src/banco/aplicar-projeto.ts'
import { TROCAR_MARCA } from '../src/banco/conexao.ts'

/** O caminho de aplicar no projeto novo (B5): as travas que valem antes de qualquer conexão. */

const ref = 'abcdefghijklmnopqrst'

describe('aplicar no projeto Supabase novo', () => {
  it('acha o projeto pela URL (conexão direta e pooler)', () => {
    expect(refDoProjeto(`postgres://postgres:x@db.${ref}.supabase.co:5432/postgres`)).toBe(ref)
    expect(refDoProjeto(`postgres://postgres.${ref}:x@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`)).toBe(ref)
    expect(refDoProjeto('postgres://postgres@127.0.0.1:54329/heild')).toBeNull()
  })

  it('não aplica sem confirmar o projeto, nem fora do Supabase, nem sem a senha do login da API', async () => {
    await expect(aplicarProjeto({ url: 'postgres://postgres@127.0.0.1:54329/heild', confirmar: ref, senhaApi: 'x'.repeat(30), aplicar: true })).rejects.toThrow(/não é de um projeto Supabase/)
    await expect(aplicarProjeto({ url: `postgres://postgres:x@db.${ref}.supabase.co:5432/postgres`, confirmar: 'outroprojetoqualquer', senhaApi: 'x'.repeat(30), aplicar: true })).rejects.toThrow(/HEILD_CONFIRMAR_PROJETO/)
    await expect(aplicarProjeto({ url: `postgres://postgres:x@db.${ref}.supabase.co:5432/postgres`, confirmar: ref, senhaApi: 'curta', aplicar: true })).rejects.toThrow(/HEILD_PG_SENHA_API/)
  })

  it('depois das migrações, troca a marca crua da restauração, mesmo sem nenhuma migração a aplicar', async () => {
    const mandados: string[] = []
    const consulta = Object.assign(
      async (sql: string) => {
        mandados.push(sql)
        return sql.includes('to_regclass') ? [{ tem_app: true, tem_registro: true }] : sql.startsWith('select nome') ? [{ nome: '20261223090000_sync_restauracao.sql' }] : []
      },
      { fim: async () => {} },
    ) as Consulta
    const r = await aplicarProjetoHttp({ ref, confirmar: ref, senhaApi: 'x'.repeat(30), aplicar: true, dizer: () => {}, consulta })
    const ultima = mandados.findLastIndex((m) => m.includes('insert into heild_interno.migracao'))
    expect(r.faltam.length).toBeGreaterThan(0)
    expect(mandados.indexOf(TROCAR_MARCA)).toBeGreaterThan(ultima)
    // Sem a opção, a marca de demonstração volta a falso: um projeto marcado uma vez não fica marcado.
    const marcas = () => mandados.filter((m) => m.startsWith('insert into heild_interno.ambiente'))
    expect(marcas()).toEqual([expect.stringContaining('values (false) on conflict (unico) do update')])
    await aplicarProjetoHttp({ ref, confirmar: ref, senhaApi: 'x'.repeat(30), aplicar: true, demonstracao: true, dizer: () => {}, consulta })
    expect(marcas()[1]).toContain('values (true) on conflict (unico) do update')
  })

  it('roda só com a conexão do projeto: não pede as variáveis da API', async () => {
    vi.resetModules()
    vi.stubEnv('HEILD_PG_URL_ADMIN', `postgres://postgres:x@db.${ref}.supabase.co:5432/postgres`)
    for (const v of ['HEILD_DEMONSTRACAO', 'HEILD_SEGREDO_TOKEN']) vi.stubEnv(v, undefined)
    try {
      await expect(import('../src/config.ts')).rejects.toThrow(/Defina HEILD_/)
      await expect(import('../src/banco/aplicar-projeto.ts')).resolves.toHaveProperty('aplicarProjeto')
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })
})

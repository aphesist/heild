import { describe, expect, it } from 'vitest'
import { modoDemonstracao, segredoDoToken, SEGREDO_LOCAL } from '../src/config.ts'

describe('modo de demonstração', () => {
  it('com banco em outra máquina, projeto Supabase ou NODE_ENV=production, precisa estar escrito', () => {
    for (const e of [{ HEILD_PG_URL_API: 'postgres://app_api:s@banco.exemplo.com:5432/heild' }, { HEILD_PG_URL_ADMIN: 'postgres://postgres:s@10.0.0.5/heild' }, { HEILD_SUPABASE_URL: 'https://x.supabase.co' }, { HEILD_SUPABASE_JWKS_URL: 'https://x/jwks' }, { NODE_ENV: 'production' }]) {
      expect(() => modoDemonstracao(e), JSON.stringify(e)).toThrow(/Defina HEILD_DEMONSTRACAO/)
      expect(() => modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '' })).toThrow(/Defina HEILD_DEMONSTRACAO/)
      expect(modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '0' })).toBe(false)
      expect(modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '1' })).toBe(true)
    }
  })
  it('só o banco local assume demonstração, e valor desconhecido não vira nenhum dos dois', () => {
    for (const e of [{}, { HEILD_PG_URL_API: 'postgres://app_api:x@127.0.0.1:54329/heild' }, { HEILD_PG_URL_ADMIN: 'postgres://postgres@localhost:54329/heild' }]) expect(modoDemonstracao(e), JSON.stringify(e)).toBe(true)
    expect(() => modoDemonstracao({ HEILD_DEMONSTRACAO: 'false' })).toThrow(/0 ou 1/)
  })
})

describe('segredo do token de demonstração', () => {
  const bom = 'x'.repeat(40)
  it('fora do ambiente local, o padrão do repositório e o curto não sobem', () => {
    for (const e of [{ HEILD_SUPABASE_URL: 'https://x.supabase.co' }, { NODE_ENV: 'production' }, { HEILD_PG_URL_API: 'postgres://app_api:s@banco.exemplo.com:5432/heild' }, { HEILD_PG_URL_ADMIN: 'postgres://postgres:s@10.0.0.5/heild' }]) {
      for (const s of [undefined, '', SEGREDO_LOCAL, 'curto']) expect(() => segredoDoToken({ ...e, HEILD_SEGREDO_TOKEN: s }), JSON.stringify([e, s])).toThrow(/HEILD_SEGREDO_TOKEN/)
      expect(segredoDoToken({ ...e, HEILD_SEGREDO_TOKEN: bom })).toBe(bom)
    }
  })
  it('na máquina de quem desenvolve, o padrão vale', () => {
    expect(segredoDoToken({})).toBe(SEGREDO_LOCAL)
    expect(segredoDoToken({ HEILD_PG_URL_API: 'postgres://app_api:x@127.0.0.1:54329/heild' })).toBe(SEGREDO_LOCAL)
  })
})

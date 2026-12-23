import { describe, expect, it } from 'vitest'
import { modoDemonstracao } from '../src/config.ts'

describe('modo de demonstração', () => {
  it('com projeto Supabase ou NODE_ENV=production, precisa estar escrito', () => {
    for (const e of [{ HEILD_SUPABASE_URL: 'https://x.supabase.co' }, { HEILD_SUPABASE_JWKS_URL: 'https://x/jwks' }, { NODE_ENV: 'production' }]) {
      expect(() => modoDemonstracao(e), JSON.stringify(e)).toThrow(/Defina HEILD_DEMONSTRACAO/)
      expect(() => modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '' })).toThrow(/Defina HEILD_DEMONSTRACAO/)
      expect(modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '0' })).toBe(false)
      expect(modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '1' })).toBe(true)
    }
  })
  it('só o banco local assume demonstração, e valor desconhecido não vira nenhum dos dois', () => {
    expect(modoDemonstracao({})).toBe(true)
    expect(() => modoDemonstracao({ HEILD_DEMONSTRACAO: 'false' })).toThrow(/0 ou 1/)
  })
})

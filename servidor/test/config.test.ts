import { describe, expect, it } from 'vitest'
import { modoDemonstracao, segredoDoToken, SEGREDO_LOCAL } from '../src/config.ts'

type Ambiente = Record<string, string>
const LOCAL = 'postgres://app_api:x@127.0.0.1:54329/heild'
/** Cada um basta para o ambiente não ser local. */
const FORA: Ambiente[] = [
  { HEILD_PG_URL_API: 'postgres://app_api:s@banco.exemplo.com:5432/heild' },
  { HEILD_PG_URL_ADMIN: 'postgres://postgres:s@10.0.0.5/heild' },
  { HEILD_PG_URL_API: 'postgres://app_api:s@127.0.0.1,10.0.0.5/heild' },
  { HEILD_PG_URL_API: 'postgres:///heild', PGHOST: 'banco.exemplo.com' },
  { HEILD_PG_URL_API: '', PGHOST: '10.0.0.5' },
  { HEILD_PG_URL_ADMIN: 'postgres:///heild', PGHOST: 'localhost,10.0.0.5' },
  { HEILD_PG_URL_API: 'isto não é um endereço' },
  { HEILD_SUPABASE_URL: 'https://x.supabase.co' },
  { HEILD_SUPABASE_JWKS_URL: 'https://x/jwks' },
  { NODE_ENV: 'production' },
  // O banco é daqui, mas a API atende a rede.
  ...['0.0.0.0', '::', '192.168.0.10', ''].map((h): Ambiente => ({ HEILD_API_HOST: h, HEILD_PG_URL_API: LOCAL })),
]
const DAQUI: Ambiente[] = [
  {},
  { HEILD_PG_URL_API: LOCAL },
  { HEILD_PG_URL_ADMIN: 'postgres://postgres@localhost:54329/heild' },
  { HEILD_PG_URL_API: 'postgres://app_api:x@[::1]:54329/heild' },
  { HEILD_PG_URL_API: 'postgres:///heild' },
  { HEILD_PG_URL_API: 'postgres:///heild', PGHOST: '::1' },
  { HEILD_PG_URL_API: 'postgres:///heild', PGHOST: '/var/run/postgresql' },
  // Com o host na URL, o PGHOST não é usado.
  { HEILD_PG_URL_API: LOCAL, PGHOST: 'banco.exemplo.com' },
  ...['127.0.0.1', 'localhost', '::1'].map((h): Ambiente => ({ HEILD_API_HOST: h })),
]

describe('modo de demonstração', () => {
  it('com a API aberta à rede, banco em outra máquina, projeto Supabase ou NODE_ENV=production, precisa estar escrito', () => {
    for (const e of FORA) {
      expect(() => modoDemonstracao(e), JSON.stringify(e)).toThrow(/Defina HEILD_DEMONSTRACAO/)
      expect(() => modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '' })).toThrow(/Defina HEILD_DEMONSTRACAO/)
      expect(modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '0' })).toBe(false)
      expect(modoDemonstracao({ ...e, HEILD_DEMONSTRACAO: '1' })).toBe(true)
    }
  })
  it('só a própria máquina assume demonstração, e valor desconhecido não vira nenhum dos dois', () => {
    for (const e of DAQUI) expect(modoDemonstracao(e), JSON.stringify(e)).toBe(true)
    expect(() => modoDemonstracao({ HEILD_DEMONSTRACAO: 'false' })).toThrow(/0 ou 1/)
  })
})

describe('segredo do token de demonstração', () => {
  const bom = 'x'.repeat(40)
  it('fora do ambiente local, o padrão do repositório e o curto não sobem', () => {
    for (const e of FORA) {
      for (const s of [undefined, '', SEGREDO_LOCAL, 'curto']) expect(() => segredoDoToken({ ...e, HEILD_SEGREDO_TOKEN: s }), JSON.stringify([e, s])).toThrow(/HEILD_SEGREDO_TOKEN/)
      expect(segredoDoToken({ ...e, HEILD_SEGREDO_TOKEN: bom })).toBe(bom)
    }
  })
  it('na máquina de quem desenvolve, o padrão vale', () => {
    for (const e of DAQUI) expect(segredoDoToken(e), JSON.stringify(e)).toBe(SEGREDO_LOCAL)
  })
})

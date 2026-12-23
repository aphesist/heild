import { generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
      for (const s of [undefined, '', SEGREDO_LOCAL, 'curto', 'segredo-local-dos-cartoes-nao-usar-fora-daqui', 'segredo-local-do-mcp-aberto-so-para-demonstracao', ' '.repeat(32)]) expect(() => segredoDoToken({ ...e, HEILD_SEGREDO_TOKEN: s }), JSON.stringify([e, s])).toThrow(/HEILD_SEGREDO_TOKEN/)
      expect(segredoDoToken({ ...e, HEILD_SEGREDO_TOKEN: bom })).toBe(bom)
    }
  })
  it('na máquina de quem desenvolve, o padrão vale', () => {
    for (const e of DAQUI) expect(segredoDoToken(e), JSON.stringify(e)).toBe(SEGREDO_LOCAL)
  })
})

describe('segredo dos cartões, na partida', () => {
  const bom = 'x'.repeat(40)
  const doSistema = 'y'.repeat(40)
  const chave = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  /** A configuração lida de novo com este ambiente, como na partida. Sempre em demonstração. */
  const comAmbiente = (e: Record<string, string | undefined>) => {
    vi.resetModules()
    for (const k of ['HEILD_PG_URL_API', 'HEILD_PG_URL_ADMIN', 'PGHOST', 'HEILD_SUPABASE_URL', 'HEILD_SUPABASE_JWKS_URL', 'NODE_ENV', 'HEILD_API_HOST', 'HEILD_SEGREDO_CARTAO', 'HEILD_SEGREDO_CARTAO_SISTEMA', 'HEILD_CARTAO_CHAVE_PRIVADA']) vi.stubEnv(k, e[k])
    vi.stubEnv('HEILD_DEMONSTRACAO', '1')
    vi.stubEnv('HEILD_SEGREDO_TOKEN', bom)
  }
  const subir = async (e: Record<string, string | undefined>) => {
    comAmbiente(e)
    await (await import('../src/app.ts')).criarApp({ logs: false }).close()
  }
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('demonstração com banco remoto ou API aberta à rede não sobe com o do repositório nem com um curto', async () => {
    for (const e of [{ HEILD_PG_URL_API: 'postgres://app_api:s@banco.exemplo.com:5432/heild' }, { HEILD_API_HOST: '0.0.0.0' }]) {
      for (const s of [undefined, '', 'curto', SEGREDO_LOCAL, 'segredo-local-dos-cartoes-nao-usar-fora-daqui', 'segredo-local-do-mcp-aberto-so-para-demonstracao', ' '.repeat(32)]) await expect(subir({ ...e, HEILD_SEGREDO_CARTAO: s }), JSON.stringify([e, s])).rejects.toThrow(/HEILD_SEGREDO_CARTAO/)
      // O que o worker recebe é outro: igual ao dos demais cartões, também não sobe.
      for (const s of [undefined, 'curto', 'segredo-local-dos-cartoes-do-sistema-nao-usar-fora-daqui', bom]) await expect(subir({ ...e, HEILD_SEGREDO_CARTAO: bom, HEILD_SEGREDO_CARTAO_SISTEMA: s }), JSON.stringify([e, s])).rejects.toThrow(/Defina HEILD_SEGREDO_CARTAO_SISTEMA/)
      await expect(subir({ ...e, HEILD_SEGREDO_CARTAO: bom, HEILD_SEGREDO_CARTAO_SISTEMA: doSistema }), JSON.stringify(e)).rejects.toThrow(/Defina HEILD_CARTAO_CHAVE_PRIVADA/)
      // Torta, nem a configuração carrega, e a mensagem não repete o valor.
      await expect(subir({ ...e, HEILD_SEGREDO_CARTAO: bom, HEILD_SEGREDO_CARTAO_SISTEMA: doSistema, HEILD_CARTAO_CHAVE_PRIVADA: 'torta' })).rejects.toThrow(/^HEILD_CARTAO_CHAVE_PRIVADA não pôde ser lida(?!.*torta)/)
      await subir({ ...e, HEILD_SEGREDO_CARTAO: bom, HEILD_SEGREDO_CARTAO_SISTEMA: doSistema, HEILD_CARTAO_CHAVE_PRIVADA: chave })
    }
  })
  it('na máquina de quem desenvolve, sobe sem ele', async () => {
    await subir({})
  })
  it('fora do local é o mesmo do token, caso a caso', async () => {
    for (const e of [...FORA, ...DAQUI]) {
      comAmbiente(e)
      const { exigirSegredos } = await import('../src/config.ts')
      if (FORA.includes(e)) expect(() => exigirSegredos(), JSON.stringify(e)).toThrow(/HEILD_SEGREDO_CARTAO/)
      else expect(() => exigirSegredos(), JSON.stringify(e)).not.toThrow()
    }
  })
})

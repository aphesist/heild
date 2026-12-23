/** O service worker com um `chrome` de mentira: o que apaga o vínculo, o que só espera e o que se devolve. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/fundo/cofre.ts', () => ({
  cifrar: async (t: string) => ({ iv: [], dados: [...Buffer.from(t)] }),
  decifrar: async (g: { dados: number[] }) => Buffer.from(g.dados).toString(),
  apagarChave: async () => {},
}))

const area = () => {
  const dados = new Map<string, unknown>()
  return {
    dados,
    get: async (chaves: string | string[]) => Object.fromEntries([chaves].flat().flatMap((k) => (dados.has(k) ? [[k, structuredClone(dados.get(k))]] : []))),
    set: async (v: Record<string, unknown>) => void Object.entries(v).forEach(([k, x]) => dados.set(k, structuredClone(x))),
    clear: async () => dados.clear(),
    remove: async (k: string) => void dados.delete(k),
    setAccessLevel: vi.fn(async () => {}),
  }
}

let local: ReturnType<typeof area>
let permissoes: string[]
const manifesto = { version: '1.0.0', host_permissions: ['https://api.heild.test/*'], content_scripts: [{ matches: [] }] }

beforeEach(() => {
  vi.resetModules()
  local = area()
  permissoes = ['https://api.heild.test/*', 'https://saiu.exemplo.com.br/*']
  vi.stubGlobal('chrome', {
    storage: { local, session: area() },
    runtime: { getManifest: () => manifesto },
    permissions: {
      getAll: async () => ({ origins: permissoes }),
      contains: async () => true,
      remove: async ({ origins }: { origins: string[] }) => void (permissoes = permissoes.filter((o) => !origins.includes(o))),
    },
    scripting: { getRegisteredContentScripts: async () => [], registerContentScripts: async () => {}, unregisterContentScripts: async () => {} },
  })
})

const responder = (status: number, corpo: unknown, cabecalhos: Record<string, string> = {}) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status, headers: cabecalhos })))
const erro = (codigo: string) => ({ resultado: 'erro', codigo, mensagem: codigo })

async function vinculada() {
  const api = await import('../../src/fundo/api.ts')
  await local.set({ vinculo: { dispositivo_id: 'd' }, renovacao: { iv: [], dados: [1], expira_em: '' }, fila: [{ chave: 'x' }] })
  return api
}

describe('renovação', () => {
  it('um 401 ou 403 que não é da API não apaga o vínculo, e o item espera', async () => {
    const api = await vinculada()
    for (const [status, corpo] of [[403, '<html>bloqueado pelo proxy</html>'], [401, ''], [403, erro('NEGADO')]] as const) {
      responder(status, corpo)
      const e = await api.renovar().catch((x: unknown) => x)
      expect((e as { status: number }).status).toBe(503)
      expect(local.dados.get('revogada')).toBeUndefined()
      expect(local.dados.get('renovacao')).toBeTruthy()
    }
  })
  it('SESSAO_INVALIDA da API apaga', async () => {
    const api = await vinculada()
    const remover = vi.spyOn(chrome.permissions, 'remove')
    responder(401, erro('SESSAO_INVALIDA'))
    await api.renovar().catch(() => {})
    expect([local.dados.get('revogada'), local.dados.get('renovacao'), local.dados.get('fila')]).toEqual([true, null, []])
    expect(remover).toHaveBeenCalledWith({ permissions: ['downloads'] })
  })
  it('resposta de um vínculo que já mudou não é gravada', async () => {
    const api = await vinculada()
    vi.stubGlobal('fetch', vi.fn(async () => {
      await local.set({ geracao: 1 })
      return new Response(JSON.stringify({ resultado: 'ok', dados: { token: 't', expira_em: '2030-01-01T00:00:00Z', renovacao: 'nova', renovacao_expira_em: '2030-01-01T00:00:00Z' } }))
    }))
    await api.renovar().catch(() => {})
    expect((local.dados.get('renovacao') as { dados: number[] }).dados).toEqual([1])
  })
})

describe('respostas da API', () => {
  it('a primeira boa tira o "desatualizada"', async () => {
    const api = await vinculada()
    await local.set({ desatualizada: true })
    responder(200, { resultado: 'ok', dados: {} })
    await api.chamarAberta('x', {})
    expect(local.dados.get('desatualizada')).toBe(false)
  })
  it('acerta a diferença de relógio pelo cabeçalho Date', async () => {
    const api = await vinculada()
    responder(200, { resultado: 'ok', dados: {} }, { date: new Date(Date.now() - 3_600_000).toUTCString() })
    await api.chamarAberta('x', {})
    expect(Math.round((local.dados.get('desvio') as number) / 60_000)).toBe(-60)
    responder(200, { resultado: 'ok', dados: {} }, { date: new Date().toUTCString() })
    await api.chamarAberta('x', {})
    expect(local.dados.get('desvio')).toBe(0)
  })
})

describe('navegador', () => {
  it('trava do armazenamento recusada não interrompe', async () => {
    const { trancarArmazem } = await import('../../src/fundo/armazem.ts')
    local.setAccessLevel.mockRejectedValue(new Error('não suportado'))
    await expect(trancarArmazem()).resolves.toBeUndefined()
  })
  it('devolve a permissão do portal que saiu da lista, nunca a fixa', async () => {
    const { registrarPortaisExtras } = await import('../../src/fundo/configuracao.ts')
    await registrarPortaisExtras()
    expect(permissoes).toEqual(['https://api.heild.test/*'])
  })
})

/** O service worker inteiro, com um `chrome` de mentira: o que um passo grava e o outro lê. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const chamadas: { nome: string; entrada: Record<string, unknown> }[] = []
let responder: (nome: string) => unknown
const desligados: [string, string][] = []

vi.mock('../../src/fundo/api.ts', () => {
  class FalhaApi extends Error {
    constructor(readonly status: number | null, readonly codigo: string, m: string) {
      super(m)
    }
  }
  return {
    FalhaApi,
    SERIE_DO_VINCULO: 'renovacao',
    chamar: vi.fn(async (nome: string, entrada: Record<string, unknown>) => {
      chamadas.push({ nome, entrada })
      return responder(nome)
    }),
    chamarAberta: async () => ({ dispositivo_id: 'novo', token: 't', expira_em: '2030-01-01T00:00:00Z', renovacao: 'r', renovacao_expira_em: '2030-01-01T00:00:00Z' }),
    renovar: async () => 'token-antigo',
    desligarDispositivo: async (token: string, id: string) => void desligados.push([token, id]),
    esquecerAcesso: () => {},
    guardarTokens: async () => {},
  }
})
vi.mock('../../src/fundo/cofre.ts', () => ({ apagarChave: async () => {} }))

const ouvinte = () => {
  const fs: ((...a: never[]) => unknown)[] = []
  return { addListener: (f: (...a: never[]) => unknown) => void fs.push(f), removeListener: (f: (...a: never[]) => unknown) => void fs.splice(fs.indexOf(f), 1), disparar: (...a: unknown[]) => fs.map((f) => f(...(a as never[]))) }
}
const area = () => {
  const dados = new Map<string, unknown>()
  return {
    dados,
    get: async (k: string | string[]) => Object.fromEntries([k].flat().flatMap((x) => (dados.has(x) ? [[x, structuredClone(dados.get(x))]] : []))),
    set: async (v: Record<string, unknown>) => void Object.entries(v).forEach(([x, y]) => dados.set(x, structuredClone(y))),
    clear: async () => dados.clear(),
    remove: async (k: string | string[]) => void [k].flat().forEach((x) => dados.delete(x)),
    setAccessLevel: async () => {},
  }
}

const PORTAL = 'https://cav.receita.fazenda.gov.br/ecac/'
const CLIENTE = { id: 'c1', nome: 'A', documento: '11.222.333/0001-81' }
let local: ReturnType<typeof area>
let sessao: ReturnType<typeof area>
let eventos: Record<'criado' | 'mudou' | 'externa' | 'removida' | 'interna', ReturnType<typeof ouvinte>>
let download: { id: number; state: string; filename: string; fileSize: number; url: string; finalUrl: string }
let daAba: unknown

beforeEach(async () => {
  vi.resetModules()
  chamadas.length = 0
  desligados.length = 0
  local = area()
  sessao = area()
  eventos = { criado: ouvinte(), mudou: ouvinte(), externa: ouvinte(), removida: ouvinte(), interna: ouvinte() }
  daAba = { metodo_deteccao: 'identificacao', cnpj_detectado: '45723174000110' }
  download = { id: 7, state: 'complete', filename: '/x/guia.pdf', fileSize: 10, url: `${PORTAL}guia.pdf`, finalUrl: `${PORTAL}guia.pdf` }
  responder = () => ({ tarefa: { id: 't', titulo: 'T' }, cliente: CLIENTE })
  vi.stubGlobal('__COR_AVISO__', '#000')
  const nada = ouvinte()
  vi.stubGlobal('chrome', {
    storage: { local, session: sessao },
    runtime: { id: 'x', getURL: (p: string) => `chrome-extension://x/${p}`, getManifest: () => ({ version: '1.0.0', content_scripts: [{ matches: [] }] }), onMessage: eventos.interna, onMessageExternal: eventos.externa, onInstalled: nada, onStartup: nada },
    alarms: { get: async () => ({}), create: async () => {}, onAlarm: nada },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {}, openPopup: async () => {} },
    tabs: { query: async () => [{ id: 3, url: PORTAL }], sendMessage: async () => daAba, onActivated: nada, onUpdated: nada },
    downloads: { onCreated: eventos.criado, onChanged: eventos.mudou, search: async () => [download] },
    permissions: { onAdded: nada, onRemoved: eventos.removida, getAll: async () => ({ origins: [] }), contains: async () => true, remove: async () => true },
    scripting: { getRegisteredContentScripts: async () => [], registerContentScripts: async () => {}, unregisterContentScripts: async () => {} },
    windows: { get: async () => ({ focused: true }) },
  })
  const { PORTAIS_PADRAO } = await import('../../src/nucleo/portais.ts')
  await local.set({ vinculo: { dispositivo_id: 'velho' }, configuracao: { versao: 1, hash: '', ligada: true, portais: PORTAIS_PADRAO, captura_downloads: { ligada: true, termo_versao: 'd1', ciencia_aceita_em: '2026-01-01T00:00:00Z' } } })
})

const pendentes = () => (sessao.dados.get('pendentes') ?? []) as { id: number; cliente: { id: string } | null; cnpjPortal: string | null; cnpjsAntes: string[]; semCliente?: string }[]
const esperar = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy())

describe('download', () => {
  const baixar = async () => {
    await import('../../src/fundo/index.ts')
    eventos.criado.disparar(download)
  }
  it('o pendente grava o cliente e o CNPJ que a aba mostra agora, e o contexto os repassa', async () => {
    await sessao.set({ deteccoes: { ecac: [{ cnpj: '11222333000181', em: Date.now(), aba: 3 }] } })
    await baixar()
    await esperar(() => pendentes().length)
    const esperado = { cliente: { id: 'c1' }, cnpjPortal: '45723174000110', cnpjsAntes: ['11222333000181'] }
    expect(pendentes()[0]).toMatchObject(esperado)
    const { contexto } = await import('../../src/fundo/downloads.ts')
    expect(await contexto(7)).toMatchObject({ ...esperado, agora: { id: 'c1' } })
  })
  it('aba que não mostra CNPJ não herda a pista velha como confirmação', async () => {
    await sessao.set({ deteccoes: { ecac: [{ cnpj: '11222333000181', em: Date.now() - 29 * 60_000, aba: 3 }] } })
    daAba = { metodo_deteccao: 'nenhum' }
    await baixar()
    await esperar(() => pendentes().length)
    expect(pendentes()[0]).toMatchObject({ cnpjPortal: null, cnpjsAntes: ['11222333000181'] })
  })
  it('com outra aba ativa, nada do portal confirma', async () => {
    await sessao.set({ deteccoes: { ecac: [{ cnpj: '11222333000181', em: Date.now(), aba: 9 }] } })
    chrome.tabs.query = (async () => [{ id: 4, url: 'https://exemplo.com/' }]) as unknown as typeof chrome.tabs.query
    await baixar()
    await esperar(() => pendentes().length)
    expect(pendentes()[0]!.cnpjPortal).toBeNull()
  })
  it('com duas abas do mesmo portal, nenhuma confirma', async () => {
    const pedidos: unknown[] = []
    chrome.tabs.query = (async (q: { url?: string[] }) => {
      pedidos.push(q)
      return q.url ? [{ id: 3, url: PORTAL }, { id: 4, url: PORTAL }] : [{ id: 3, url: PORTAL }]
    }) as unknown as typeof chrome.tabs.query
    await baixar()
    await esperar(() => pendentes().length)
    expect(pendentes()[0]!.cnpjPortal).toBeNull()
    // Só pelos endereços do portal: nunca uma consulta a todas as abas.
    expect(pedidos).toContainEqual({ url: ['https://cav.receita.fazenda.gov.br/*'] })
  })
  it('sem saber quantas abas há, nenhuma confirma', async () => {
    chrome.tabs.query = (async (q: { url?: string[] }) => {
      if (q.url) throw new Error('falhou')
      return [{ id: 3, url: PORTAL }]
    }) as unknown as typeof chrome.tabs.query
    await baixar()
    await esperar(() => pendentes().length)
    expect(pendentes()[0]!.cnpjPortal).toBeNull()
  })
  it('a busca manda só os campos do contrato, e a escolha fica no pendente', async () => {
    const { buscarClientes, escolher } = await import('../../src/fundo/downloads.ts')
    responder = () => ({ linhas: [{ id: 'c9', nome: 'Maria', documento: null }], tem_mais: true })
    expect(await buscarClientes('  mar  ')).toEqual({ clientes: [{ id: 'c9', nome: 'Maria', cnpj: null }], temMais: true })
    expect(chamadas.at(-1)).toEqual({ nome: 'extensao.clientes', entrada: { versao_extensao: '1.0.0', busca: 'mar' } })
    await expect(buscarClientes('ma')).rejects.toThrow('3 caracteres')
    await sessao.set({ pendentes: [{ id: 7, em: Date.now() }] })
    await escolher(7, { id: 'c9', nome: 'Maria', cnpj: null })
    expect((sessao.dados.get('pendentes') as { escolhido?: { id: string } }[])[0]!.escolhido?.id).toBe('c9')
  })
  it('página travada não segura o download', async () => {
    chrome.tabs.sendMessage = (() => new Promise(() => {})) as typeof chrome.tabs.sendMessage
    await baixar()
    await vi.waitFor(() => expect(pendentes()).toHaveLength(1), { timeout: 4_000 })
    expect(pendentes()[0]!.cnpjPortal).toBeNull()
  })
  it('sem tarefa aberta, o último cliente visto não vale como destino', async () => {
    responder = () => ({ tarefa: null, cliente: CLIENTE })
    await baixar()
    await esperar(() => pendentes().length)
    expect(pendentes()[0]).toMatchObject({ cliente: null, semCliente: 'sem_tarefa' })
  })
  it('sem resposta da Heild, diz que não soube, não que não havia tarefa', async () => {
    responder = () => {
      throw new Error('sem conexão')
    }
    await baixar()
    await esperar(() => pendentes().length)
    expect(pendentes()[0]).toMatchObject({ cliente: null, semCliente: 'sem_resposta' })
  })
  it('cópia vencida sai mesmo com a captura pausada', async () => {
    await sessao.set({ pendentes: [{ id: 1, em: Date.now() - 48 * 3_600_000 }], 'arquivo:1': { dados: '' } })
    await local.set({ pausa: { modo: 'ate_religar', ate: null } })
    const { listarPendentes } = await import('../../src/fundo/downloads.ts')
    expect(await listarPendentes()).toEqual([])
    expect([pendentes(), sessao.dados.has('arquivo:1')]).toEqual([[], false])
  })
  it('permissão devolvida e dada de novo: os ouvintes voltam', async () => {
    await import('../../src/fundo/index.ts')
    const { escutarDownloads } = await import('../../src/fundo/downloads.ts')
    const adicionar = vi.spyOn(eventos.criado, 'addListener')
    escutarDownloads()
    expect(adicionar).not.toHaveBeenCalled()
    eventos.removida.disparar({ permissions: ['downloads'] })
    escutarDownloads()
    expect(adicionar).toHaveBeenCalledTimes(1)
  })
  it('o que termina durante a pausa não vira pendente', async () => {
    responder = () => {
      // A pessoa pausa enquanto o download ainda está em curso.
      void local.set({ pausa: { modo: 'ate_religar', ate: null } })
      return { tarefa: null, cliente: null }
    }
    await baixar()
    await esperar(() => chamadas.length)
    await new Promise((r) => setTimeout(r, 50))
    expect(pendentes()).toEqual([])
  })
  it('o envio só aceita a URL do armazenamento', async () => {
    const { preparar } = await import('../../src/fundo/downloads.ts')
    const entrada = { cliente_id: 'c1', nome_arquivo: 'a.pdf', tipo_conteudo: 'application/pdf', tamanho_bytes: 1, sha256: 'a'.repeat(64) }
    const com = (url: string) => () => ({ envio_id: 'e', metodo: 'PUT', url, cabecalhos: {}, expira_em: '2030-01-01T00:00:00Z' })
    responder = com('https://exemplo.com/k')
    await expect(preparar(entrada)).rejects.toThrow('endereço de envio')
    responder = com('https://balde.s3.sa-east-1.amazonaws.com/k')
    await expect(preparar(entrada)).resolves.toMatchObject({ envio_id: 'e' })
  })
})

describe('fila e vínculo', () => {
  it('o pulso leva a hora da Heild, e o descarte fica à vista sem perder o que entrou no meio', async () => {
    const { tique } = await import('../../src/fundo/captura.ts')
    const { colocarNaFila } = await import('../../src/fundo/envio.ts')
    await local.set({ desvio: -3_600_000 })
    await sessao.set({ entradas: { 3: Date.now() } })
    responder = () => {
      void colocarNaFila({ ferramenta: 'extensao.pausar', entrada: { ate: 'retomar' }, chave: 'no-meio', criado_em: Date.now() })
      return { recebidos: 0, descartados: { antigo: 2, repetido: 5 }, pausada_ate: null }
    }
    await tique({ tab: { id: 3, active: true, windowId: 1 } as chrome.tabs.Tab, frameId: 0, url: PORTAL }, { metodo_deteccao: 'nenhum' })
    const em = Date.parse(String(chamadas[0]!.entrada.em))
    expect(Math.round((Date.now() - em) / 60_000)).toBe(60)
    expect(local.dados.get('descartes')).toMatchObject({ total: 2, relogio: true })
    expect((local.dados.get('fila') as { chave: string }[]).map((i) => i.chave)).toEqual(['no-meio'])
  })
  it('resposta de um vínculo que mudou no meio não mexe na fila', async () => {
    const { colocarNaFila, escoar } = await import('../../src/fundo/envio.ts')
    await colocarNaFila({ ferramenta: 'extensao.pausar', entrada: { ate: 'retomar' }, chave: 'antiga', criado_em: Date.now() })
    responder = () => {
      void local.set({ geracao: 1 })
      return {}
    }
    await escoar()
    expect((local.dados.get('fila') as unknown[]).length).toBe(1)
  })
  it('desvincular devolve a permissão de downloads', async () => {
    const remover = vi.spyOn(chrome.permissions, 'remove')
    await import('../../src/fundo/index.ts')
    await new Promise<unknown>((ok) => eventos.interna.disparar({ tipo: 'desvincular' }, { id: 'x', url: 'chrome-extension://x/opcoes.html' }, ok))
    expect(remover).toHaveBeenCalledWith({ permissions: ['downloads'] })
  })
  it('vincular de novo desliga o dispositivo anterior', async () => {
    await import('../../src/fundo/index.ts')
    await local.set({ vinculandoDesde: Date.now() })
    responder = () => {
      throw new Error('sem configuração neste teste')
    }
    await new Promise<unknown>((ok) => eventos.externa.disparar({ tipo: 'heild:vincular', codigo: 'c'.repeat(24) }, { url: 'https://app.heild.test/x' }, ok))
    expect(desligados).toEqual([['token-antigo', 'velho']])
    expect(local.dados.get('vinculo')).toEqual({ dispositivo_id: 'novo' })
  })
})

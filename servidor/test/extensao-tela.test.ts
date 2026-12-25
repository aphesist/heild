/**
 * A parte da extensão que mora no aplicativo: o "Sair" que revoga sem ficar preso atrás da fila de
 * escrita nem do token, e a trava dos ids que recebem o código de vínculo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { revogacoesPendentes, revogarExtensao } from '../../app/src/ambiente/saida'
import { adaptadorApi } from '../../app/src/nucleo/banco/api'
import { idPermitido } from '../../app/src/telas/extensao/ids'

const guardados = new Map<string, string>()
const pedidos: string[] = []
const nunca = () => new Promise<Response>(() => {})
const json = (status: number, corpo: unknown) => Promise.resolve(new Response(JSON.stringify(corpo), { status }))
let servidor: (caminho: string, corpo: string) => Promise<Response>

beforeEach(() => {
  guardados.clear()
  pedidos.length = 0
  vi.stubGlobal('window', {
    localStorage: { getItem: (k: string) => guardados.get(k) ?? null, setItem: (k: string, v: string) => void guardados.set(k, v), removeItem: (k: string) => void guardados.delete(k) },
    setInterval: () => 0,
  })
  vi.stubGlobal('fetch', (url: string, o: { method?: string; body?: string }) => {
    // O fluxo de eventos (GET) fica calado: não faz parte do que se mede.
    if (o.method === 'GET') return nunca()
    const caminho = new URL(url).pathname
    pedidos.push(caminho)
    return servidor(caminho, o.body ?? '')
  })
})
afterEach(() => vi.unstubAllGlobals())

const abrir = () => {
  const api = adaptadorApi({ url: 'https://api.heild.test' })
  ;(api as unknown as { ligar(b: unknown): void }).ligar({ escritorioId: 'e1', estado: 'pronto', obter: () => undefined, aplicarDoServidor: () => {} })
  // Só sai escrita de quem está na tela.
  api.definirLeitor(() => ({ tipo: 'pessoa', usuario_id: 'u7' }))
  return api
}
const REVOGAR = '/v1/ferramentas/extensao.revogar'
const token = (caminho: string) => caminho === '/v1/auth/demonstracao'
const ok = () => json(200, { resultado: 'ok', dados: {} })

describe('o "Sair" revoga a extensão', () => {
  it.each([
    ['sem resposta', nunca],
    ['em 429, em laço', () => json(429, { codigo: 'LIMITE_TAXA' })],
    ['com erro 500', () => json(500, { codigo: 'ERRO' })],
  ])('não espera a fila de escrita %s', async (_, daFila) => {
    servidor = (c) => (token(c) ? json(200, { token: 't' }) : c === REVOGAR ? ok() : daFila())
    const api = abrir()
    api.enfileirar('e1', { tipo: 'ferramenta', ferramenta: 'tarefa.criar', entrada: {}, ids: [] } as never, { tipo: 'pessoa', usuario_id: 'u7' })
    void api.persistir('e1', {} as never, {} as never).catch(() => {})
    await vi.waitFor(() => expect(pedidos).toContain('/v1/ferramentas/tarefa.criar'))
    expect(await revogarExtensao(api, 'u7', 1_000)).toBe(true)
    expect(pedidos).toContain(REVOGAR)
    expect(revogacoesPendentes()).toEqual([])
  })

  it('com o token preso, desiste no prazo, guarda a pessoa e tenta de novo depois', async () => {
    servidor = nunca
    expect(await revogarExtensao(abrir(), 'u7', 50)).toBe(false)
    expect(revogacoesPendentes()).toEqual(['u7'])
    servidor = (c) => (token(c) ? json(200, { token: 't' }) : ok())
    expect(await revogarExtensao(abrir(), 'u7', 1_000)).toBe(true)
    expect(revogacoesPendentes()).toEqual([])
  })

  it('erro do servidor fica pendente; recusa definitiva não se repete', async () => {
    let status = 503
    servidor = (c) => (token(c) ? json(200, { token: 't' }) : json(status, { codigo: 'X' }))
    const api = abrir()
    expect(await revogarExtensao(api, 'u7', 1_000)).toBe(false)
    expect(revogacoesPendentes()).toEqual(['u7'])
    status = 403
    expect(await revogarExtensao(api, 'u7', 1_000)).toBe(false)
    expect(revogacoesPendentes()).toEqual([])
  })

  it('na demonstração, sem servidor, não há o que revogar', async () => {
    expect(await revogarExtensao({ nome: 'navegador' } as never, 'u7')).toBe(true)
    expect(revogacoesPendentes()).toEqual([])
  })
})

describe('quem recebe o código de vínculo', () => {
  const chrome = 'a'.repeat(32)
  const edge = 'p'.repeat(32)
  it('só os ids da lista', () => {
    expect(idPermitido(chrome, ` ${chrome}, ${edge}`)).toBe(true)
    expect(idPermitido(edge, `${chrome},${edge}`)).toBe(true)
    expect(idPermitido('b'.repeat(32), chrome)).toBe(false)
    expect(idPermitido(chrome.slice(1), chrome)).toBe(false)
  })
  it('com a variável vazia ou ausente, ninguém', () => {
    for (const lista of ['', undefined, ',']) expect(idPermitido(chrome, lista)).toBe(false)
    expect(idPermitido('', '')).toBe(false)
    expect(idPermitido('', `${chrome},`)).toBe(false)
  })
})

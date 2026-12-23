/** A tela do aviso num Chromium sem janela, com o service worker e o armazenamento de mentira. */
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const A = { id: 'a', nome: 'Empresa A', cnpj: '11222333000181' }
const B = '45723174000110'
const base = { id: 1, portal: 'px-1', portalNome: 'e-CAC', nome: 'guia.xml', url: 'blob:x', tamanho: 0, em: 0, cliente: A, agora: A, cnpjPortal: A.cnpj, cnpjsAntes: [] as string[], repetivel: false }

describe('aviso do download (abre um Chromium sem janela)', () => {
  let navegador: Browser
  let codigo: string
  beforeAll(async () => {
    const r = await build({
      stdin: {
        contents: "import { aviso } from './aviso.ts'; window.abrir = (p, arrastando) => document.body.replaceChildren(aviso(p, async () => {}, arrastando))",
        resolveDir: new URL('../../src/ui/', import.meta.url).pathname,
      },
      bundle: true, format: 'iife', write: false,
      define: { __ACEITA_TEST__: 'false' },
    })
    codigo = r.outputFiles[0]!.text
    navegador = await chromium.launch()
  })
  afterAll(() => navegador?.close())

  const abrir = async (contexto: object, arrastando: boolean): Promise<Page> => {
    const p = await navegador.newPage()
    await p.route('https://ext.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
    await p.goto('https://ext.test/')
    await p.evaluate((c) => {
      const w = window as unknown as Record<string, unknown>
      w.envios = []
      w.chrome = {
        runtime: {
          sendMessage: async (m: { tipo: string }) => ({ ok: true, dados: m.tipo === 'contexto' ? c : m.tipo === 'preparar' ? { envio_id: 'e', url: 'https://balde/k', cabecalhos: {} } : null }),
          getURL: (x: string) => x,
        },
        storage: { session: { get: async () => ({}), set: async () => {}, getBytesInUse: async () => 0 } },
      }
      window.fetch = (async (url: string, init: RequestInit) => ((w.envios as unknown[]).push({ url, redirect: init.redirect }), new Response(''))) as typeof fetch
    }, contexto)
    await p.addScriptTag({ content: codigo })
    await p.evaluate(([c, a]) => (window as unknown as { abrir: (p: unknown, a: unknown) => void }).abrir(c, a), [contexto, arrastando] as const)
    return p
  }
  const soltar = (p: Page, texto: string, nome = 'guia.xml') => p.setInputFiles('input[type="file"]', { name: nome, mimeType: 'application/xml', buffer: Buffer.from(texto) })
  const xml = (...c: string[]) => c.map((x) => `<CNPJ>${x}</CNPJ>`).join('')

  it('arrastar recusa outro tamanho, e o envio não segue redirecionamento', async () => {
    const certo = xml(A.cnpj)
    const p = await abrir({ ...base, tamanho: certo.length }, true)
    await p.waitForSelector('input[type="file"]', { state: 'attached' })
    await soltar(p, `${certo} a mais`, 'outro.xml')
    await p.waitForSelector('[data-outro-arquivo]')
    await soltar(p, certo)
    await p.click('button:has-text("Guardar")')
    await p.waitForSelector('.sucesso')
    expect(await p.evaluate(() => (window as unknown as { envios: unknown[] }).envios)).toEqual([{ url: 'https://balde/k', redirect: 'error' }])
    await p.close()
  })

  const bloqueios: [string, object, string, string][] = [
    ['tamanho desconhecido exige o CNPJ no arquivo', {}, 'sem cnpj', 'sem_confirmacao'],
    ['o que o portal mostrou antes bloqueia', { cnpjsAntes: [B] }, 'sem cnpj', 'varias_empresas'],
    ['sem o CNPJ da aba, a pista não confirma', { tamanho: 8, cnpjPortal: null, cnpjsAntes: [A.cnpj] }, 'sem cnpj', 'sem_confirmacao'],
  ]
  it.each(bloqueios)('%s', async (_nome, muda, texto, bloqueio) => {
    const p = await abrir({ ...base, ...muda }, true)
    await soltar(p, texto)
    await p.waitForSelector(`[data-divergencia="${bloqueio}"]`)
    expect(await p.locator('button:has-text("Guardar")').count()).toBe(0)
    await p.close()
  })

  it('vários CNPJ, nenhum do cliente: mostra todos', async () => {
    const p = await abrir(base, true)
    await soltar(p, xml(B, '12ABC34501DE35'))
    await p.waitForSelector('[data-divergencia="arquivo_diverge"]')
    const texto = (await p.textContent('[data-divergencia]'))!
    for (const c of ['45.723.174/0001-10', '12.ABC.345/01DE-35']) expect(texto).toContain(c)
    await p.close()
  })

  it('pessoa física vai direto ao Arquivos, sem Conferir nem arrastar', async () => {
    const pf = { id: 'p', nome: 'Pessoa', cnpj: null }
    const p = await abrir({ ...base, cliente: pf, agora: pf, repetivel: true }, false)
    await p.waitForSelector('[data-divergencia="sem_cnpj"]')
    expect(await p.locator('button:has-text("Conferir"), button:has-text("Arrastar"), input').count()).toBe(0)
    await p.close()
  })
})

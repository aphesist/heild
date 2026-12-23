/** A leitura da página num navegador de verdade: nenhum campo de formulário é lido. */
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('leitura da página (abre um Chromium sem janela)', () => {
  let navegador: Browser
  let codigo: string
  beforeAll(async () => {
    const r = await build({ entryPoints: [new URL('../../src/nucleo/deteccao.ts', import.meta.url).pathname], bundle: true, format: 'iife', globalName: 'D', write: false })
    codigo = r.outputFiles[0]!.text
    navegador = await chromium.launch()
  })
  afterAll(() => navegador?.close())

  const ler = async (html: string, identificacao: { seletores: string[]; rotulos: string[] }) => {
    const p = await navegador.newPage()
    await p.setContent(html)
    await p.addScriptTag({ content: codigo })
    const r = await p.evaluate((i) => (window as unknown as { D: { daPagina: (d: Document, p: unknown) => unknown } }).D.daPagina(document, { identificacao: i }), identificacao)
    await p.close()
    return r
  }

  it('ignora input, textarea, select e área editável', async () => {
    const campos = `<p>empregador <input value="11.222.333/0001-81"><textarea>11.222.333/0001-81</textarea>
      <select><option>11.222.333/0001-81</option></select><span contenteditable>11.222.333/0001-81</span></p>`
    expect(await ler(campos, { seletores: ['p', 'input', 'textarea', '[contenteditable]'], rotulos: ['empregador'] })).toBeNull()
  })

  it('usa o seletor e segue quando ele é inválido', async () => {
    const r = await ler('<div id="quem">ACME 11.222.333/0001-81</div>', { seletores: ['###', '#quem'], rotulos: [] })
    expect(r).toEqual({ metodo_deteccao: 'identificacao', cnpj_detectado: '11222333000181' })
  })
})

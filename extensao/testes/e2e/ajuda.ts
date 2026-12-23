import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright'
// @ts-expect-error script de construção sem tipos
import { construir } from '../../scripts/construir.mjs'
import { subirServidor } from './servidor.ts'

export async function montar(apiReal?: string) {
  const pacote = (await (construir as (a: string, s: string) => Promise<string>)('teste', mkdtempSync(join(tmpdir(), 'heild-ext-')))) as string
  const servidor = await subirServidor(apiReal)
  const destino = `127.0.0.1:${servidor.porta}`
  const contexto = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'heild-perfil-')), {
    // `HEILD_CHROME` roda os testes noutro executável (a versão mínima, por exemplo).
    ...(process.env.HEILD_CHROME ? { executablePath: process.env.HEILD_CHROME } : { channel: 'chromium' }),
    ignoreHTTPSErrors: true,
    downloadsPath: mkdtempSync(join(tmpdir(), 'heild-baixados-')),
    args: [
      `--disable-extensions-except=${pacote}`,
      `--load-extension=${pacote}`,
      `--host-resolver-rules=MAP *.test ${destino}, MAP *.gov.br ${destino}`,
      '--ignore-certificate-errors',
      '--no-proxy-server',
    ],
  })
  // O Playwright renomeia todo download para um identificador; aqui vale o nome do arquivo, como na vida.
  const cdp = await contexto.newCDPSession(contexto.pages()[0]!)
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' })
  const sw = contexto.serviceWorkers()[0] ?? (await contexto.waitForEvent('serviceworker'))
  const id = new URL(sw.url()).host
  return { contexto, servidor, id, fechar: async () => { await contexto.close(); await servidor.fechar() } }
}

export async function paginaDaExtensao(contexto: BrowserContext, id: string, arquivo: string): Promise<Page> {
  const p = await contexto.newPage()
  await p.goto(`chrome-extension://${id}/${arquivo}`)
  return p
}

export async function ateQue<T>(f: () => T | Promise<T>, oQue: string, ms = 40_000): Promise<NonNullable<T>> {
  const fim = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > fim) throw new Error(`Não aconteceu a tempo: ${oQue}`)
    await new Promise((r) => setTimeout(r, 200))
  }
}

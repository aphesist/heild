/**
 * As duas partes de verdade: a extensão e a página `#/extensao/vincular` do aplicativo, construído
 * no modo `api`, contra o servidor local. Só roda com `HEILD_APP=1` e `HEILD_API_REAL` (ver o
 * README), e o servidor precisa das ferramentas da extensão (BE-E7A).
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ateQue, montar, paginaDaExtensao } from './ajuda.ts'

const API = process.env.HEILD_API_REAL
const temFerramentas = !!API && !!process.env.HEILD_APP && (await fetch(`${API}/v1/ferramentas/extensao.vincular`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status !== 404

describe.skipIf(!temFerramentas)('a página de vínculo do aplicativo', () => {
  let a: Awaited<ReturnType<typeof montar>>

  beforeAll(async () => {
    a = await montar(API)
    const dist = mkdtempSync(join(tmpdir(), 'heild-app-'))
    execFileSync('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: new URL('../../../app', import.meta.url).pathname,
      env: { ...process.env, VITE_HEILD_BANCO: 'api', VITE_HEILD_API_URL: API!, VITE_HEILD_EXTENSAO_IDS: a.id },
      stdio: 'inherit',
    })
    a.servidor.estado.appDist = dist
  }, 240_000)
  afterAll(async () => a?.fechar())

  it('vincula depois do login e da ciência, e o "Sair" revoga o dispositivo', async () => {
    const popup = await paginaDaExtensao(a.contexto, a.id, 'popup.html')
    const armazem = () => popup.evaluate(() => chrome.storage.local.get(null))
    await popup.evaluate(() => chrome.runtime.sendMessage({ tipo: 'vincular_abrir' }))
    const pagina = await ateQue(() => a.contexto.pages().find((x) => x.url().startsWith('https://app.heild.test/#/extensao')), 'página de vínculo')

    const quem: string[] = []
    pagina.on('request', (r) => {
      if (r.method() !== 'POST' || !r.url().endsWith('/extensao.vincular')) return
      quem.push((JSON.parse(Buffer.from(r.headers().authorization!.split('.')[1]!, 'base64url').toString()) as { sub: string }).sub)
    })
    // A conta que entrou é a dona da extensão (o formulário de login tem os testes dele).
    await pagina.waitForSelector('text=Entrar')
    await pagina.evaluate(() => sessionStorage.setItem('heild:sessao', 'u7'))
    await pagina.reload()
    await pagina.waitForSelector('[data-portais] li')
    // Quem está sendo vinculado, o termo inteiro e os endereços um a um, como o servidor os manda.
    expect(await pagina.locator('[data-conta]').innerText()).toMatch(/A extensão será vinculada a .+ \(.+@.+\), de .+\./)
    for (const trecho of ['Quem vê', '90 dias', 'contestar']) expect(await pagina.locator('body').innerText()).toContain(trecho)
    expect(await pagina.locator('[data-portais]').innerText()).toContain('cav.receita.fazenda.gov.br')
    await pagina.click('button:has-text("Li e estou ciente")')
    await pagina.waitForSelector('[data-vinculada]')
    // O vínculo é da conta que entrou (u7), não de quem o contexto global apontar.
    expect(quem).toEqual(['u7'])
    await ateQue(async () => (await armazem()).vinculo, 'vínculo gravado')
    await ateQue(async () => (await armazem()).configuracao, 'configuração')
    // A extensão mede exatamente o que a página mostrou.
    const medidos = ((await armazem()).configuracao as { portais: { dominios: string[] }[] }).portais.flatMap((p) => p.dominios).sort()
    const mostrados = (await pagina.locator('[data-portais] li').allInnerTexts()).flatMap((t) => t.slice(t.lastIndexOf(': ') + 2).split(', ')).sort()
    expect(medidos).toEqual(mostrados)

    await pagina.goto('https://app.heild.test/#/inicio')
    await pagina.getByRole('button', { name: 'Conta', exact: true }).click()
    await pagina.click('text=Sair')
    await pagina.waitForSelector('text=Entrar')
    await popup.evaluate(() => chrome.runtime.sendMessage({ tipo: 'atualizar' }))
    await ateQue(async () => (await armazem()).revogada === true, 'extensão revogada')
  })

  it('um ID que não é o da Heild não recebe código', async () => {
    const pagina = await a.contexto.newPage()
    await pagina.goto(`https://app.heild.test/#/extensao/vincular?extensao=${'a'.repeat(32)}`)
    await pagina.waitForSelector('text=Entrar')
    await pagina.evaluate(() => sessionStorage.setItem('heild:sessao', 'u7'))
    await pagina.reload()
    await pagina.waitForSelector('[data-impedimento]')
    expect(await pagina.locator('button:has-text("Li e estou ciente")').count()).toBe(0)
  })
})

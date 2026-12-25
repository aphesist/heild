/*
 * QA da manipulação direta dos widgets (03-Painel, adendo de 15/11/2026), na
 * Visão geral de verdade: alça de mover, alça do canto, menu do widget,
 * teclado, toque longo, desfazer e celular sem arrastar.
 *   URL_APP=http://localhost:6402/ NODE_PATH=$(npm root -g) node scripts/qa-grade.cjs
 */
const { chromium } = require('./lib/navegador.cjs')
const { entrar } = require('./lib/entrar.cjs')
const base = process.env.URL_APP || 'http://localhost:5173/'

let falhas = 0
const ok = (c, t) => {
  console.log(`${c ? 'ok   ' : 'FALHA'} ${t}`)
  if (!c) falhas++
}
const espera = (p, ms = 400) => p.waitForTimeout(ms)
const ids = (p) => p.locator('[data-item-grade]').evaluateAll((xs) => xs.map((x) => x.dataset.itemGrade).join('|'))
const item = (p, id) => p.locator(`[data-item-grade="${id}"]`)
const desfazer = async (p) => {
  await p.getByRole('button', { name: 'Desfazer' }).last().click()
  await espera(p)
}
async function tela(b, opcoes) {
  const ctx = await b.newContext({ locale: 'pt-BR', reducedMotion: 'reduce', ...opcoes })
  const p = await ctx.newPage()
  await entrar(p, base)
  await p.goto(`${base}#/inicio/visao`)
  await p.locator('[data-item-grade]').first().waitFor()
  await espera(p, 1200)
  return p
}
const doisTamanhos = (p) => p.locator('[data-item-grade]:has([role="slider"])').first().getAttribute('data-item-grade')

async function computador(b) {
  const p = await tela(b, { viewport: { width: 1440, height: 1000 } })
  const antes = await ids(p)
  const [a] = antes.split('|')

  await item(p, a).hover()
  await item(p, a).getByRole('button', { name: /^Opções de/ }).click()
  ok(await p.getByRole('menuitem', { name: 'Mover para antes' }).isDisabled(), 'menu: o primeiro não vai para antes')
  await p.getByRole('menuitem', { name: 'Mover para depois' }).click()
  await espera(p)
  ok((await ids(p)).split('|')[1] === a, 'menu: mover para depois troca um lugar')
  await desfazer(p)
  ok((await ids(p)) === antes, 'desfazer: volta a ordem')

  await item(p, a).hover()
  await item(p, a).getByRole('button', { name: /^Opções de/ }).click()
  await p.getByRole('menuitem', { name: 'Esconder' }).click()
  await espera(p)
  ok(!(await ids(p)).split('|').includes(a), 'menu: esconder tira da tela')
  ok(await p.evaluate(() => !!document.activeElement?.closest('[data-item-grade]')), 'esconder: o foco vai para o widget vizinho')
  await desfazer(p)
  ok((await ids(p)) === antes, 'desfazer: o escondido volta ao lugar')

  // Galeria: o escondido entra de novo no fim da grade
  await item(p, a).hover()
  await item(p, a).getByRole('button', { name: /^Opções de/ }).click()
  await p.getByRole('menuitem', { name: 'Esconder' }).click()
  await espera(p)
  const semEle = await ids(p)
  await p.locator('button[title^="Mover pelo teclado"]').first().click()
  await espera(p)
  await p.getByRole('button', { name: 'Adicionar widget' }).first().click()
  await espera(p)
  await p.locator('[role=dialog]').last().locator('li').first().getByRole('button').first().click()
  await espera(p)
  if (await p.getByRole('dialog').count()) await p.keyboard.press('Escape')
  await espera(p)
  ok((await ids(p)).split('|').length === semEle.split('|').length + 1, 'galeria: o widget escolhido entra na grade')
  await desfazer(p)
  ok((await ids(p)) === semEle, 'desfazer: o widget da galeria sai')
  await p.getByRole('button', { name: 'Restaurar padrão' }).click()
  await espera(p)
  await p.getByRole('button', { name: /^(?:Concluir|Pronto)/ }).first().click()
  await espera(p)

  // Alça de mover com o mouse
  const [, c] = antes.split('|')
  await item(p, a).hover()
  const alca = await item(p, a).locator('[data-alca-mover]').boundingBox()
  const destino = await item(p, c).boundingBox()
  await p.mouse.move(alca.x + alca.width / 2, alca.y + alca.height / 2)
  await p.mouse.down()
  await p.mouse.move(destino.x + destino.width / 2, destino.y + destino.height / 2, { steps: 12 })
  await espera(p)
  await p.mouse.up()
  await espera(p, 600)
  ok((await ids(p)) !== antes, 'mouse: arrastar pela alça troca de lugar')
  await desfazer(p)
  ok((await ids(p)) === antes, 'desfazer: volta depois do arrasto')

  // Teclado: mover e cancelar
  await item(p, a).locator('[data-alca-mover]').focus()
  await p.keyboard.press('Space')
  await espera(p)
  ok(/pego/.test(await p.locator('[aria-live]').allInnerTexts().then((x) => x.join(' '))), 'leitor de tela: anuncia que pegou')
  await p.keyboard.press('ArrowRight')
  await espera(p)
  const movido = await ids(p)
  await p.keyboard.press('Escape')
  await espera(p)
  ok(movido !== antes && (await ids(p)) === antes, 'teclado: setas movem e Esc devolve')

  // Duas mudanças seguidas e desfazer a primeira: a segunda fica
  const menu = async (id, acao) => {
    await item(p, id).hover()
    await item(p, id).getByRole('button', { name: /^Opções de/ }).click()
    await p.getByRole('menuitem', { name: acao }).click()
    await espera(p)
  }
  await menu(a, 'Mover para depois')
  const doPrimeiro = await p.getByRole('button', { name: 'Desfazer' }).last().elementHandle()
  const ultimo = antes.split('|').at(-1)
  await menu(ultimo, 'Esconder')
  await doPrimeiro.dispatchEvent('click')
  await espera(p)
  ok((await ids(p)) === antes.split('|').slice(0, -1).join('|'), 'mover um, esconder outro e desfazer o mover: a ordem volta e o escondido segue escondido')
  await desfazer(p)
  ok((await ids(p)) === antes, 'e o esconder também se desfaz')

  // Alça do canto: setas e desfazer
  const t = await doisTamanhos(p)
  const canto = item(p, t).getByRole('slider', { name: /^Mudar o tamanho/ })
  await canto.focus()
  const v0 = Number(await canto.getAttribute('aria-valuenow'))
  await p.keyboard.press(v0 > 1 ? 'ArrowLeft' : 'ArrowRight')
  await espera(p)
  ok(Number(await canto.getAttribute('aria-valuenow')) !== v0, 'canto: a seta troca o tamanho')
  await desfazer(p)
  ok(Number(await canto.getAttribute('aria-valuenow')) === v0, 'desfazer: volta o tamanho')

  // O mesmo em dois passos para o tamanho e para o "Restaurar padrão": o que mudou depois fica
  const primeiroDesfazer = async () => (await p.getByRole('button', { name: 'Desfazer' }).last().elementHandle()).evaluateHandle((x) => x)
  const outro = (await ids(p)).split('|').filter((x) => x !== t).at(-1)
  await canto.focus()
  await p.keyboard.press(v0 > 1 ? 'ArrowLeft' : 'ArrowRight')
  await espera(p)
  const doTamanho = await primeiroDesfazer()
  await menu(outro, 'Esconder')
  await doTamanho.evaluate((x) => x.click())
  await espera(p)
  ok(Number(await canto.getAttribute('aria-valuenow')) === v0 && !(await ids(p)).split('|').includes(outro), 'mudar um tamanho, esconder outro e desfazer o tamanho: o tamanho volta e o escondido segue escondido')
  await p.getByRole('button', { name: 'Organizar' }).click()
  await p.getByRole('button', { name: 'Restaurar padrão' }).click()
  await espera(p)
  const doRestaurar = await primeiroDesfazer()
  await p.keyboard.press('Escape')
  await espera(p)
  await canto.focus()
  await p.keyboard.press(v0 > 1 ? 'ArrowLeft' : 'ArrowRight')
  await espera(p)
  await doRestaurar.evaluate((x) => x.click())
  await espera(p)
  ok(Number(await canto.getAttribute('aria-valuenow')) !== v0 && !(await ids(p)).split('|').includes(outro), 'restaurar o padrão, mudar um tamanho e desfazer o restaurar: o escondido volta a ficar escondido e o tamanho novo fica')
  await p.getByRole('button', { name: 'Organizar' }).click()
  await p.getByRole('button', { name: 'Restaurar padrão' }).click()
  await espera(p)
  await p.keyboard.press('Escape')
  await espera(p)

  // Canto com o mouse
  await item(p, t).hover()
  const cb = await canto.boundingBox()
  const max = Number(await canto.getAttribute('aria-valuemax'))
  const sinal = v0 === max ? -1 : 1
  await p.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2)
  await p.mouse.down()
  await p.mouse.move(cb.x + sinal * 420, cb.y + sinal * 320, { steps: 10 })
  await espera(p)
  await p.mouse.up()
  await espera(p)
  ok(Number(await canto.getAttribute('aria-valuenow')) !== v0, 'canto: arrastar encaixa em outro tamanho aceito')
  await desfazer(p)

  // Organizar: alternativa por teclado
  await p.getByRole('button', { name: 'Organizar' }).click()
  const grupo = item(p, t).getByRole('radiogroup', { name: /^Tamanho de/ })
  const marcado = () => grupo.locator('[aria-checked="true"]').innerText()
  const m0 = await marcado()
  await grupo.locator('[aria-checked="true"]').focus()
  await p.keyboard.press(v0 > 1 ? 'ArrowLeft' : 'ArrowRight')
  await espera(p)
  ok((await marcado()) !== m0, 'Organizar: setas trocam o tamanho')
  await p.getByRole('button', { name: 'Restaurar padrão' }).click()
  await espera(p)
  ok((await ids(p)) === antes && (await marcado()) === m0, 'Organizar: restaurar volta ao padrão')
  await desfazer(p)
  ok((await marcado()) !== m0, 'desfazer: vale para o restaurar')
  await p.keyboard.press('Escape')
  await espera(p)
  ok(await p.getByRole('button', { name: 'Organizar' }).count(), 'Organizar: Esc conclui')
}

async function toque(b, largura) {
  const p = await tela(b, { viewport: { width: largura, height: 900 }, hasTouch: true, isMobile: true })
  const antes = await ids(p)
  const [a, c] = antes.split('|')
  const cdp = await p.context().newCDPSession(p)
  const de = await item(p, a).boundingBox()
  const para = await item(p, c).boundingBox()
  const pt = (x, y) => [{ x: Math.round(x), y: Math.round(y) }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(de.x + 30, de.y + 40) })
  await espera(p, 600)
  for (let i = 1; i <= 10; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(de.x + 30 + ((para.x + para.width / 2 - de.x - 30) * i) / 10, de.y + 40 + ((para.y + para.height / 2 - de.y - 40) * i) / 10) })
    await espera(p, 40)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await espera(p, 600)
  if (largura >= 640) {
    ok((await ids(p)) !== antes, `toque longo (${largura}): arrasta`)
    ok(await item(p, a).locator('article[data-alcas]').count(), `toque longo (${largura}): as alças ficam à mostra`)
    await desfazer(p)
    ok((await ids(p)) === antes, `toque longo (${largura}): desfazer`)
    return
  }
  ok((await ids(p)) === antes, `celular (${largura}): o toque longo não arrasta`)
  await p.getByRole('button', { name: 'Organizar' }).tap()
  await espera(p)
  ok((await item(p, a).locator('article').evaluate((e) => getComputedStyle(e).touchAction)) !== 'none', 'celular: no Organizar a página ainda rola sobre o widget')
  const menu = item(p, a).getByRole('button', { name: /^Opções de/ })
  const cx = await menu.boundingBox()
  ok(cx.width >= 44 && cx.height >= 44, 'celular: o menu tem 44px de toque')
  await menu.tap()
  await p.getByRole('menuitem', { name: 'Mover para depois' }).tap()
  await espera(p)
  ok((await ids(p)).split('|')[1] === a, 'celular: o menu move o widget')
  await desfazer(p)
  ok((await ids(p)) === antes, 'celular: desfazer')
  // Só pelo teclado: Organizar, Tab até o menu do widget, mover, mudar o tamanho, e o foco volta para o menu.
  const foco = () => p.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.innerText || '')
  const tabAte = async (certo, n = 40) => {
    for (let i = 0; i < n; i++) {
      if (certo(await foco())) return true
      await p.keyboard.press('Tab')
    }
    return false
  }
  if (!(await p.getByRole('button', { name: /^Opções de/ }).count())) await p.getByRole('button', { name: 'Organizar' }).tap()
  await p.evaluate(() => (document.activeElement?.blur(), document.querySelector('main').focus()))
  ok(await tabAte((f) => f.startsWith('Opções de')), 'celular, teclado: o Tab chega ao menu do widget, que diz de qual widget é')
  const qual = await foco()
  await p.keyboard.press('Enter')
  await espera(p)
  ok((await p.getByRole('menuitem').count()) >= 4 && (await p.evaluate(() => !!document.activeElement?.closest('[role=menu]'))), 'celular, teclado: Enter abre o menu e põe o foco nele')
  await p.getByRole('menuitem', { name: 'Mover para depois' }).focus()
  await p.keyboard.press('Enter')
  await espera(p)
  ok((await ids(p)) !== antes, 'celular, teclado: o menu move o widget')
  ok((await foco()) === qual, `celular, teclado: o foco volta para o menu (${await foco()})`)
}

;(async () => {
  const b = await chromium.launch()
  const partes = await Promise.allSettled([computador(b), toque(b, 820), toque(b, 390)])
  for (const x of partes) if (x.status === 'rejected') ok(false, String(x.reason).slice(0, 400))
  await b.close()
  console.log(falhas ? `\n${falhas} falha(s)` : '\ntudo certo')
  process.exit(falhas ? 1 : 0)
})()

// Prova de movimento da grade de widgets: em nenhum quadro um widget cobre o outro. Amostra a posição de todos a cada quadro
// enquanto o conteúdo cresce e encolhe, e enquanto a pessoa move, redimensiona, esconde, desfaz e arrasta, com e sem
// movimento reduzido. Ao soltar o arrasto, o cartão levantado some onde está, sem deslizar por cima dos vizinhos; e quem foi
// movido pelo menu fica com o foco do teclado. A régua (ui-lab-qa.cjs) mede a tela parada; esta mede o caminho até ela.
//
// Uso: URL_APP=http://localhost:6300/ node scripts/prova-movimento.cjs
const { chromium } = require('./lib/navegador.cjs')
const { entrar } = require('./lib/entrar.cjs')
const base = process.env.URL_APP || 'http://localhost:5173/'
let falhas = 0
const ok = (c, t) => {
  console.log(`${c ? 'ok   ' : 'FALHA'} ${t}`)
  if (!c) falhas++
}

/** Roda na página: a cada quadro, a maior área coberta entre dois widgets, e quantas vezes alguém mudou de lugar ou de tamanho. */
function filmar() {
  const filme = { quadros: 0, cobertos: 0, pior: '', maior: 0, mudancas: 0, levantado: 0, deslizou: 0, rodando: true }
  window.__filme = filme
  let antes = ''
  // Soltar conta do botão do mouse para cima: dali em diante o levantado não pode mais mudar de lugar.
  let soltou = false
  let solto = ''
  window.addEventListener('pointerup', () => (soltou = true), { once: true, capture: true })
  const quadro = () => {
    if (!filme.rodando) return
    const xs = [...document.querySelectorAll('[data-item-grade] > article')].map((e) => ({ id: e.parentElement.dataset.itemGrade, r: e.getBoundingClientRect() }))
    let cobriu = false
    for (let i = 0; i < xs.length; i++)
      for (let j = i + 1; j < xs.length; j++) {
        const [a, b] = [xs[i].r, xs[j].r]
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        if (x <= 2 || y <= 2) continue
        cobriu = true
        if (Math.min(x, y) > filme.maior) Object.assign(filme, { maior: Math.min(x, y), pior: `${xs[i].id} e ${xs[j].id}, ${Math.round(x)}x${Math.round(y)}px` })
      }
    const topo = document.querySelector('[data-item-grade]')?.parentElement.getBoundingClientRect().top ?? 0
    const foto = xs.map(({ id, r }) => [id, r.x, r.y - topo, r.width, r.height].map((v) => (typeof v === 'number' ? Math.round(v) : v)).join()).sort().join('|')
    if (antes && foto !== antes) filme.mudancas++
    antes = foto
    const levantado = document.querySelector('[data-levantado]')?.getBoundingClientRect()
    if (levantado) {
      filme.levantado++
      const lugar = `${Math.round(levantado.x)},${Math.round(levantado.y)}`
      if (soltou && solto && solto !== lugar) filme.deslizou++
      if (soltou) solto = lugar
    }
    filme.quadros++
    if (cobriu) filme.cobertos++
    // Depois do quadro pintado: o que se mede é o que a pessoa viu.
    requestAnimationFrame(() => setTimeout(quadro, 0))
  }
  quadro()
}

;(async () => {
  const b = await chromium.launch()
  const so = process.argv[2] // uma largura só
  for (const [largura, altura] of [[1440, 1000], [1024, 768], [768, 1024], [390, 844]].filter(([l]) => !so || l === +so))
    for (const reduzido of [false, true]) {
      const p = await (await b.newContext({ locale: 'pt-BR', viewport: { width: largura, height: altura }, reducedMotion: reduzido ? 'reduce' : 'no-preference' })).newPage()
      p.setDefaultTimeout(9000)
      const espera = (ms) => p.waitForTimeout(ms)
      await entrar(p, base)
      for (const rota of ['#/inicio/visao', '#/painel/fiscal?cliente=c2']) {
        await p.goto(base + rota)
        await p.locator('[data-item-grade]').first().waitFor()
        await espera(1500)
        const onde = `${rota.split('?')[0]} a ${largura}${reduzido ? ', movimento reduzido' : ''}`
        const cena = async (nome, agir) => {
          await p.evaluate(filmar)
          await agir()
          await espera(900)
          const f = await p.evaluate(() => ((window.__filme.rodando = false), window.__filme))
          if (nome === 'arrastar pela alça') ok(f.levantado > 0 && f.deslizou === 0, `${onde}: ao soltar, o cartão levantado ${f.levantado ? (f.deslizou ? `desliza por ${f.deslizou} quadros` : 'some onde está') : 'não foi visto, a cena não provou nada'}`)
          ok(f.cobertos === 0 && f.mudancas > 0, `${onde}: ${nome}, ${f.quadros} quadros, ${f.mudancas} com mudança${f.cobertos ? `; ${f.cobertos} com um widget por cima do outro (${f.pior})` : f.mudancas ? '' : '; nada mudou, a cena não provou nada'}`)
        }
        // Um item entra em cada widget, um de cada vez, e depois sai: quem ainda não chegou ao teto cresce e encolhe.
        const entra = (n) => p.evaluate(async (vezes) => {
          for (const corpo of document.querySelectorAll('[data-item-grade] [data-corpo-widget]')) {
            const novos = Array.from({ length: vezes }, () => Object.assign(document.createElement('p'), { textContent: 'Item que chegou agora', style: 'min-height:24px;flex:none' }))
            ;(corpo.firstElementChild ?? corpo).append(...novos)
            await new Promise((r) => setTimeout(r, 450))
            novos.forEach((x) => x.remove())
            await new Promise((r) => setTimeout(r, 450))
          }
        }, n)
        await cena('um item entra e sai de cada widget', () => entra(2))
        const celular = largura < 700
        if (celular) await p.locator('button[title^="Mover pelo teclado"]').first().click()
        let idDe = ''
        let movido = ''
        const menu = async (i, item) => {
          const w = p.locator('[data-item-grade]').nth(i)
          idDe = await w.getAttribute('data-item-grade')
          await w.scrollIntoViewIfNeeded()
          if (!celular) await w.hover()
          await w.locator('[data-menu-widget]').click()
          await p.getByRole('menuitem', { name: item }).first().click()
        }
        // Trocar dois pequenos de ordem pode dar no mesmo arranjo: tenta o seguinte até a grade mudar.
        const mover = async (i, item) => {
          for (let k = i; k < i + 4; k++) {
            await menu(k, item)
            await espera(300)
            if (await p.evaluate(() => window.__filme.mudancas > 0)) return (movido = idDe)
          }
        }
        await cena('mover para depois', () => mover(0, 'Mover para depois'))
        await cena('mover para antes', () => mover(2, 'Mover para antes'))
        const comFoco = await p.evaluate(() => document.activeElement?.closest('[data-item-grade]')?.dataset.itemGrade ?? document.activeElement?.tagName)
        ok(movido && comFoco === movido, `${onde}: depois de mover, o foco do teclado fica no movido (${movido}; está em ${comFoco})`)
        await cena('esconder', () => menu(1, 'Esconder'))
        await cena('desfazer', async () => {
          // O aviso de um integrante pode chegar na frente: como a pessoa, abre a pilha e clica no aviso certo. No celular só
          // o mais novo aparece; se ele tomou o lugar, esconde outro e desfaz esse.
          for (let i = 0; i < 3; i++) {
            if (!celular) await p.locator('[data-aviso=inteiro]').last().hover({ timeout: 2500 }).catch(() => {})
            const botao = p.locator('[data-aviso=inteiro]').filter({ hasText: /escondid[oa]\. Volta/ }).last().getByRole('button', { name: 'Desfazer' })
            if (await botao.click({ timeout: 2500 }).then(() => true, () => false)) return
            await menu(1, 'Esconder')
          }
          throw new Error('o aviso com "Desfazer" não ficou à mão em três tentativas')
        })
        const comTamanho = await p.locator('[data-item-grade]').evaluateAll((xs) => xs.findIndex((x) => x.querySelector('[role=slider]')))
        if (comTamanho >= 0) {
          await cena('mudar o tamanho', async () => {
            const alca = p.locator('[data-item-grade]').nth(comTamanho).getByRole('slider').first()
            await alca.focus()
            const eram = await alca.getAttribute('aria-valuenow')
            await alca.press('ArrowRight')
            await espera(300)
            if ((await alca.getAttribute('aria-valuenow')) === eram) await alca.press('ArrowLeft')
          })
        }
        if (!celular) {
          await cena('arrastar pela alça', async () => {
            const de = p.locator('[data-item-grade]').nth(0)
            await de.scrollIntoViewIfNeeded()
            await de.hover()
            const a = await de.locator('[data-alca-mover]').boundingBox()
            // Até o centro de um vizinho, do mais perto ao mais longe, até a grade mudar: é pelo centro que ela decide a troca.
            const alvos = await de.evaluate((e) => {
              const centro = (x) => { const r = x.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] }
              const [x, y] = centro(e)
              return [...e.parentElement.children].filter((o) => o !== e).map(centro).map(([a, b]) => [a - x, b - y]).sort((a, b) => Math.hypot(...a) - Math.hypot(...b))
            })
            await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
            await p.mouse.down()
            for (const [dx, dy] of alvos.slice(0, 5)) {
              await p.mouse.move(a.x + a.width / 2 + dx, a.y + a.height / 2 + dy, { steps: 25 })
              await espera(350)
              if (await p.evaluate(() => window.__filme.mudancas > 0)) break
            }
            await p.mouse.up()
          })
        }
      }
      await p.context().close()
    }
  await b.close()
  console.log(falhas ? `${falhas} ${falhas === 1 ? 'falha' : 'falhas'}` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})().catch((e) => {
  console.log(`FALHA parou: ${e.message.split('\n')[0]}`)
  process.exit(1)
})

// Varre os botões de cada rota (a lista do QA) e aponta os que não fazem nada:
// sem mudança na tela, no endereço, sem download, escolha de arquivo ou janela.
// Uso: node scripts/varrer.cjs [filtro-de-rota]   (URL_APP, padrão http://localhost:6300/)
// Ex.: node scripts/varrer.cjs '^#/(arquivos|config)'. Sai com código 1 se achar botão sem efeito.
const { chromium } = require('playwright')
const { entrar } = require('./lib/entrar.cjs')
const { rotas } = require('./lib/rotas-qa.cjs')

const base = process.env.URL_APP || 'http://localhost:6300/'
const filtro = new RegExp(process.argv[2] || '.')

;(async () => {
  const b = await chromium.launch()
  const contexto = await b.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
  const p = await contexto.newPage()
  const erros = []
  p.on('pageerror', (e) => erros.push(e.message))
  let saiu = 0
  p.on('download', () => saiu++)
  p.on('filechooser', () => saiu++)
  p.on('popup', (j) => (saiu++, j.close()))
  await entrar(p, base)
  const vigiar = () =>
    p.evaluate(() => {
      window.__mudou = 0
      if (window.__vigia) return
      window.__vigia = new MutationObserver((ms) => {
        for (const m of ms) {
          const el = m.target.nodeType === 1 ? m.target : m.target.parentElement
          if (el?.closest('[role=tooltip],[data-slot=tooltip-content],orb-avatar')) continue
          window.__mudou++
        }
      })
      window.__vigia.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    })
  const mortos = []
  for (const { rota } of rotas.filter((r) => filtro.test(r.rota))) {
    const ir = async () => {
      await p.goto(base + '#/inicio/assistente')
      await p.goto(base + rota)
      await p.waitForTimeout(900)
    }
    await ir()
    const botoes = p.locator('main button:visible')
    const total = await botoes.count()
    for (let i = 0; i < total; i++) {
      const bt = botoes.nth(i)
      if (!(await bt.count())) break
      // Desligado, já escolhido (aba, ficha, segmento) ou fora de ordem: não mudar nada é o certo.
      const info = await bt
        .evaluate((el) => ({
          nome: (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
          parado: el.disabled || el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-current') !== null || el.getAttribute('aria-disabled') === 'true',
        }))
        .catch(() => null)
      if (!info || info.parado) continue
      await p.mouse.move(5, 5)
      await vigiar()
      const antes = { url: p.url(), saiu }
      const clicou = await bt.click({ timeout: 1500 }).then(() => true, () => false)
      if (!clicou) continue
      await p.waitForTimeout(250)
      const mudou = await p.evaluate(() => window.__mudou).catch(() => 1)
      if (!mudou && p.url() === antes.url && saiu === antes.saiu) mortos.push(`${rota}: "${info.nome}"`)
      // Volta à rota limpa quando o clique abriu algo ou saiu dela.
      if (p.url() !== antes.url || (await p.locator('[role=dialog], [role=menu], [data-radix-popper-content-wrapper]').count())) await ir()
    }
    const daqui = mortos.filter((m) => m.startsWith(`${rota}:`))
    console.log(`varrida ${rota} (${total} botões)${daqui.length ? `, sem efeito:\n  ${daqui.join('\n  ')}` : ''}`)
  }
  console.log(mortos.length ? `\nSEM EFEITO (${mortos.length}):\n${mortos.join('\n')}` : '\nNenhum botão sem efeito.')
  console.log('erros', JSON.stringify([...new Set(erros)].slice(0, 5)))
  process.exitCode = mortos.length || erros.length ? 1 : 0
  await b.close()
})()

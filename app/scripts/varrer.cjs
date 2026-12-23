// Varre os botões de cada rota (a lista do QA) e aponta os que não fazem nada:
// sem mudança na tela, no endereço, sem download, escolha de arquivo ou janela.
// Uso: node scripts/varrer.cjs [filtro-de-rota] [cliente]   (URL_APP, padrão http://localhost:6300/)
// Ex.: node scripts/varrer.cjs '^#/(arquivos|config)'. Com `cliente`, as telas que têm carteira abrem
// na Metalúrgica (?cliente=c1). Sai com código 1 se achar botão sem efeito ou que não recebe o clique.
const { chromium } = require('playwright')
const { entrar } = require('./lib/entrar.cjs')
const { rotas } = require('./lib/rotas-qa.cjs')

const base = process.env.URL_APP || 'http://localhost:6300/'
const filtro = new RegExp(process.argv[2] || '.')
const comCliente = process.argv[3] === 'cliente'
/** No modo `cliente`, a rota abre no cliente da demonstração (CRM, Financeiro e Configurações não têm carteira). */
const noCliente = (rota) => (!comCliente || /^#\/(crm|financeiro|config)/.test(rota) ? rota : `${rota.split('?')[0]}?cliente=c1`)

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
  for (const rota of [...new Set(rotas.filter((r) => filtro.test(r.rota)).map((r) => noCliente(r.rota)))]) {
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
      // Não mudar nada só é o certo em botão desligado, na aba em que se está e na opção única já escolhida.
      // Ligado/desligado (interruptor, marcação solta) tem de mudar ao clicar.
      const info = await bt
        .evaluate((el) => ({
          nome: (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
          parado:
            el.disabled ||
            el.getAttribute('aria-disabled') === 'true' ||
            el.getAttribute('aria-current') !== null ||
            el.getAttribute('aria-selected') === 'true' ||
            (el.getAttribute('role') === 'radio' && el.getAttribute('aria-checked') === 'true') ||
            // Ficha ou segmento de escolha única: entre os irmãos com aria-pressed, só este está apertado.
            (el.getAttribute('aria-pressed') === 'true' &&
              (() => {
                const grupo = [...el.parentElement.querySelectorAll(':scope > [aria-pressed]')]
                return grupo.length > 1 && grupo.filter((x) => x.getAttribute('aria-pressed') === 'true').length === 1
              })()),
        }))
        .catch(() => null)
      if (!info || info.parado) continue
      await p.mouse.move(5, 5)
      await vigiar()
      const antes = { url: p.url(), saiu }
      const clicar = () => bt.click({ timeout: 1500 }).then(() => true, () => false)
      let clicou = await clicar()
      // Pode ser sobra de um clique anterior (painel aberto por cima): tenta outra vez com a página recarregada.
      // Se ainda assim o botão visível não receber o clique (coberto, fora da tela), é achado: não se pula.
      if (!clicou) {
        await p.reload()
        await ir()
        if (!(await bt.count())) continue
        await vigiar()
        antes.url = p.url()
        clicou = await clicar()
        if (!clicou) {
          mortos.push(`${rota}: "${info.nome}" não recebe o clique`)
          continue
        }
      }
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

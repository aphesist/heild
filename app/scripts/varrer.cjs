// Varre os botões de cada rota (a lista do QA) e aponta os que não fazem nada:
// sem mudança na tela, no endereço, sem download, escolha de arquivo ou janela.
// Uso: node scripts/varrer.cjs [filtro-de-rota] [cliente]   (URL_APP, padrão http://localhost:6300/)
// Ex.: node scripts/varrer.cjs '^#/(arquivos|config)'. Com `cliente`, as telas que têm carteira abrem
// na Metalúrgica (?cliente=c1). Sai com código 1 se achar botão sem efeito (só mudar o endereço não conta) ou que não recebe o
// clique de primeira. O que sumiu antes do teste é listado à parte.
const { chromium } = require('./lib/navegador.cjs')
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
  // O que mudou de verdade: nó ou texto novo, ou atributo que terminou diferente do que era. A biblioteca
  // de animação regrava o estilo parado dos indicadores a cada renderização, e isso não é efeito.
  const vigiar = () =>
    p.evaluate(() => {
      window.__mudou = 0
      window.__atributos = new Map()
      if (window.__vigia) return
      window.__vigia = new MutationObserver((ms) => {
        for (const m of ms) {
          const el = m.target.nodeType === 1 ? m.target : m.target.parentElement
          if (el?.closest('[role=tooltip],[data-slot=tooltip-content],orb-avatar')) continue
          if (m.type !== 'attributes') {
            window.__mudou++
            continue
          }
          const antes = window.__atributos.get(el) ?? new Map()
          if (!antes.has(m.attributeName)) antes.set(m.attributeName, m.oldValue)
          window.__atributos.set(el, antes)
        }
      })
      window.__vigia.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true })
    })
  const mudancas = () =>
    p.evaluate(() => {
      const parado = /^\s*(transform: none|transform-origin:|opacity: 1\b)/
      const limpo = (atributo, v) => (atributo === 'style' ? (v ?? '').split(';').filter((d) => d.trim() && !parado.test(d)).join(';') : v)
      let n = window.__mudou
      for (const [el, antes] of window.__atributos) for (const [atributo, velho] of antes) if (limpo(atributo, el.getAttribute(atributo)) !== limpo(atributo, velho)) n++
      return n
    })
  const mortos = []
  const sumidos = []
  for (const rota of [...new Set(rotas.filter((r) => filtro.test(r.rota)).map((r) => noCliente(r.rota)))]) {
    const ir = async () => {
      await p.goto(base + '#/inicio/assistente')
      await p.goto(base + rota)
      await p.waitForTimeout(900)
    }
    await ir()
    // Recarregar volta também o que os cliques gravaram (seção escolhida, item confirmado):
    // sem isso, o botão seguinte "some" por causa do anterior.
    const inicial = await p.evaluate(() => [Object.entries(localStorage), Object.entries(sessionStorage)])
    const recarregar = async () => {
      await p.evaluate((guardado) => {
        for (const [i, onde] of [localStorage, sessionStorage].entries()) {
          onde.clear()
          for (const [k, v] of guardado[i]) onde.setItem(k, v)
        }
      }, inicial)
      await p.reload()
      await ir()
    }
    const botoes = p.locator('main button:visible')
    const ler = () => botoes.evaluateAll((els) => els.map((el) => (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60)))
    // Cada botão é achado de novo pelo nome (números à parte) e pela vez entre os de mesmo nome:
    // recarregar ou um clique anterior pode mudar a ordem, e nada é testado com o nome de outro.
    const chave = (nome) => nome.replace(/\d+/g, '#')
    const alvos = (await ler()).map((nome, i, todos) => ({ nome, vez: todos.slice(0, i).filter((x) => chave(x) === chave(nome)).length }))
    const achar = async ({ nome, vez }) => (await ler()).map((n, i) => [n, i]).filter(([n]) => chave(n) === chave(nome))[vez]?.[1]
    const procurar = async (alvo) => {
      let i = await achar(alvo)
      if (i === undefined) {
        await recarregar()
        i = await achar(alvo)
      }
      return i === undefined ? undefined : botoes.nth(i)
    }
    for (const alvo of alvos) {
      const quem = `${rota}: "${alvo.nome}"`
      let bt = await procurar(alvo)
      // Sumiu depois de um clique anterior (item confirmado, lista que mudou): não dá para testar, e isso é dito.
      if (!bt) {
        sumidos.push(quem)
        continue
      }
      // Não mudar nada só é o certo em botão desligado, na aba em que se está e na opção única já escolhida
      // (esta, conferida abaixo). Ligado/desligado tem de mudar ao clicar.
      const parado = await bt.evaluate(
        (el) => el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-current') !== null || el.getAttribute('aria-selected') === 'true' || (el.getAttribute('role') === 'radio' && el.getAttribute('aria-checked') === 'true'),
      )
      if (parado) continue
      await p.mouse.move(5, 5)
      await vigiar()
      let antes = { url: p.url(), saiu }
      const clicar = () => bt.click({ timeout: 1500 }).then(() => true, () => false)
      if (!(await clicar())) {
        const coberto = await bt
          .evaluate((el) => {
            const r = el.getBoundingClientRect()
            const x = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
            if (!x || el === x || el.contains(x)) return ''
            const texto = (x.closest('button,[role]')?.textContent || x.textContent || '').trim().slice(0, 40)
            const onde = x.closest('[data-sonner-toast],[role=status],[role=alert],[role=dialog],aside,nav,header') ?? x
            // Sem texto (véu de painel, fundo de diálogo), quem identifica é a classe.
            return ` (por cima: ${onde.tagName.toLowerCase()} "${texto || String(x.getAttribute('class') ?? '').slice(0, 80)}")`
          })
          .catch(() => '')
        // Pode ser sobra de um clique anterior (painel ou aviso por cima): tenta com a página recarregada.
        // Chegar só na segunda é achado (algo ficou cobrindo o botão); não chegar, também.
        await recarregar()
        bt = await procurar(alvo)
        if (!bt) {
          sumidos.push(quem)
          continue
        }
        await vigiar()
        antes = { url: p.url(), saiu }
        if (!(await clicar())) {
          mortos.push(`${quem} não recebe o clique${coberto}`)
          continue
        }
        mortos.push(`${quem} só recebeu o clique na segunda tentativa${coberto}`)
      }
      await p.waitForTimeout(250)
      const mudou = await mudancas().catch(() => 1)
      // Só o endereço mudar não é efeito: a tela tem de responder.
      if (!mudou && saiu === antes.saiu) {
        const ficha = await bt.elementHandle()
        const outra = bt.locator('xpath=../*[@aria-pressed="false"]').first()
        let unica = false
        // Ficha apertada que não faz nada só está certa em escolha única: apertar a irmã a solta.
        if (ficha && (await ficha.getAttribute('aria-pressed')) === 'true' && (await outra.count())) {
          await outra.click({ timeout: 1500 }).catch(() => {})
          await p.waitForTimeout(250)
          unica = (await ficha.getAttribute('aria-pressed')) !== 'true'
        }
        if (!unica) mortos.push(p.url() === antes.url ? quem : `${quem} só muda o endereço`)
        await ir()
        continue
      }
      // Volta à rota limpa quando o clique abriu algo ou saiu dela.
      if (p.url() !== antes.url || (await p.locator('[role=dialog], [role=menu], [data-radix-popper-content-wrapper]').count())) await ir()
    }
    const daqui = mortos.filter((m) => m.startsWith(`${rota}:`))
    console.log(`varrida ${rota} (${alvos.length} botões)${daqui.length ? `, sem efeito:\n  ${daqui.join('\n  ')}` : ''}`)
  }
  console.log(mortos.length ? `\nSEM EFEITO (${mortos.length}):\n${mortos.join('\n')}` : '\nNenhum botão sem efeito.')
  if (sumidos.length) console.log(`\nSUMIRAM ANTES DO TESTE (${sumidos.length}):\n${sumidos.join('\n')}`)
  console.log('erros', JSON.stringify([...new Set(erros)].slice(0, 5)))
  process.exitCode = mortos.length || erros.length ? 1 : 0
  await b.close()
})()

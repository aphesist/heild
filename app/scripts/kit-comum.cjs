// Prova das peças que todas as telas usam: gaveta × endereço, pilha de camadas, aba ativa à vista, contador e pilha de avisos.
//   URL_APP=http://localhost:6300/ node scripts/kit-comum.cjs
const { chromium } = require('./lib/navegador.cjs')
const { entrar, entrarApp, espera } = require('./lib/entrar.cjs')
const base = process.env.URL_APP || 'http://localhost:6300/'
let falhas = 0
const ok = (certo, texto) => {
  if (!certo) falhas++
  console.log(`${certo ? 'ok   ' : 'FALHA'} ${texto}`)
}

;(async () => {
  const b = await chromium.launch()
  const erros = []
  const nova = async (width, height, extra = {}) => {
    const p = await (await b.newContext({ viewport: { width, height }, reducedMotion: 'reduce', ...extra })).newPage()
    p.setDefaultTimeout(15000)
    p.on('pageerror', (e) => erros.push(e.message))
    await entrar(p, base)
    return p
  }
  const p = await nova(1440, 900)
  const gaveta = p.getByRole('dialog')
  const titulo = async () => (await gaveta.count() ? ((await gaveta.first().innerText()).split('\n').filter(Boolean).slice(0, 4).join(' ')) : '')
  const mudar = async (hash) => {
    await p.evaluate((h) => (window.location.hash = h), hash)
    await espera(p, 900)
  }

  // 1. Gaveta × endereço
  await p.goto(base + '#/painel/fiscal?cliente=todos')
  await espera(p, 1200)
  await mudar('#/painel/fiscal?cliente=todos&tarefa=t1')
  const t1 = await titulo()
  ok(!!t1, 'endereço com tarefa abre a ficha')
  await mudar('#/painel/fiscal?cliente=todos&tarefa=t2')
  const t2 = await titulo()
  ok(!!t2 && t2 !== t1, 'outra tarefa no endereço troca a ficha aberta')
  await p.goBack()
  await espera(p, 900)
  ok((await titulo()) === t1, 'Voltar reabre a ficha anterior')
  await mudar('#/painel/fiscal?cliente=todos')
  ok((await gaveta.count()) === 0, 'endereço sem tarefa fecha a gaveta')
  await mudar('#/painel/societario?cliente=todos&trilha=c2')
  ok((await gaveta.count()) === 1, 'endereço com trilha abre a trilha')
  await mudar('#/timesheet/meu')
  ok((await gaveta.count()) === 0, 'ir para outro módulo pelo endereço fecha a trilha')
  // Pela tela: abrir, fechar no X e continuar fechada.
  await mudar('#/painel/fiscal?cliente=todos&tarefa=t1')
  await p.keyboard.press('Escape')
  await espera(p, 700)
  ok((await gaveta.count()) === 0 && !p.url().includes('tarefa='), 'fechar a gaveta tira a tarefa do endereço')

  // 2. Camadas: a ordem está nos tokens, e o seletor aberto numa gaveta fica acima do aviso.
  const camadas = await p.evaluate(() => {
    const v = getComputedStyle(document.documentElement)
    return ['tela-cheia', 'gaveta', 'espera', 'documento', 'acao-documento', 'confirmacao', 'aviso', 'faixa', 'flutuante'].map((n) => +v.getPropertyValue(`--camada-${n}`))
  })
  ok(camadas.every((c, i) => c > 0 && (!i || c > camadas[i - 1])), `pilha de camadas em ordem: ${camadas.join(' < ')}`)
  await mudar('#/painel/fiscal?cliente=todos&tarefa=t1')
  const z = await p.evaluate(() => {
    const zDe = (e) => +getComputedStyle(e).zIndex
    return { gaveta: zDe(document.querySelector('[role=dialog]')), aviso: zDe(document.querySelector('[aria-label="Notificações"][aria-live]')) }
  })
  ok(z.aviso > z.gaveta, `aviso (${z.aviso}) acima da gaveta (${z.gaveta})`)
  await p.keyboard.press('Escape')

  // 3. Aba ativa à vista no celular, ao abrir pelo endereço e ao trocar
  const c = await nova(390, 844, { hasTouch: true, isMobile: true })
  const aVista = () =>
    c.evaluate(() =>
      [...document.querySelectorAll('[role=tablist]')].filter((l) => l.scrollWidth > l.clientWidth + 1).map((l) => {
        const a = l.querySelector('[aria-selected=true]')?.getBoundingClientRect()
        const r = l.getBoundingClientRect()
        return !!a && a.left >= r.left - 1 && a.right <= r.right + 1
      }),
    )
  for (const rota of ['#/painel/gestao?cliente=todos', '#/financeiro/resultado', '#/bpo/configuracao', '#/painel/societario?cliente=todos']) {
    await c.goto(base + rota)
    await espera(c, 1100)
    const r = await aVista()
    ok(r.every(Boolean), `aba ativa à vista em ${rota} (${r.length} faixa(s) que rolam)`)
  }
  // A janela encolhe com a última aba aberta: ela continua à vista
  await c.setViewportSize({ width: 1000, height: 844 })
  await c.goto(base + '#/bpo/configuracao')
  await espera(c, 1100)
  await c.setViewportSize({ width: 390, height: 844 })
  await espera(c, 600)
  const encolhida = await aVista()
  ok(encolhida.length > 0 && encolhida.every(Boolean), `aba ativa à vista depois de a janela encolher (${encolhida.length} faixa(s) que rolam)`)

  // 4. Contador: numa linha só 
  await p.goto(base + '#/inicio/visao')
  await espera(p, 1200)
  const bolinhas = await p.evaluate(() => [...document.querySelectorAll('span.bg-destructive.rounded-full.tabular-nums')].filter((e) => e.offsetWidth).map((e) => ({ t: e.textContent, h: e.offsetHeight, nw: getComputedStyle(e).whiteSpace })))
  ok(bolinhas.length > 0 && bolinhas.every((x) => x.h <= 21 && x.nw === 'nowrap'), `contadores numa linha (${bolinhas.length})`)

  // 5. Pilha de avisos: em repouso, a altura de um; abre com o mouse e com o teclado; fecha ao sair.
  const pilha = () =>
    p.evaluate(() => {
      const e = document.querySelector('[data-pilha-avisos]')
      const vivos = [...e.querySelectorAll('[data-aviso]:not([data-aviso=saindo])')]
      const r = vivos.map((v) => v.getBoundingClientRect())
      return { estado: e.dataset.pilhaAvisos, n: vivos.length, altura: Math.max(...r.map((x) => x.bottom)) - Math.min(...r.map((x) => x.top)), frente: r.at(-1)?.height ?? 0, foco: vivos.findIndex((v) => v.contains(document.activeElement)) }
    })
  for (const [itens, quantos] of [['1', 1], ['poucos', 3], ['muitos', 3]]) {
    await p.mouse.move(200, 200)
    await p.goto('about:blank')
    await p.goto(`${base}#/lab/ui/avisos?isolado=1&estado=selecionado&itens=${itens}`)
    await p.locator('[data-aviso=inteiro]').first().waitFor()
    await espera(p, 900)
    const r = await pilha()
    ok(r.n === quantos && r.estado === 'repouso' && r.altura <= r.frente + 20, `avisos (${itens}): ${r.n} vivo(s), pilha de ${Math.round(r.altura)}px com um aviso de ${Math.round(r.frente)}px`)
    if (quantos === 1) continue
    const meio = await p.locator('[data-aviso=inteiro]').last().boundingBox()
    ok(!(await p.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-pilha-avisos]'), [meio.x + 20, meio.y - 6])), `avisos (${itens}): a borda recolhida não recebe clique`)
    await p.mouse.move(meio.x + 60, meio.y + 20)
    await espera(p, 700)
    const a = await pilha()
    ok(a.estado === 'aberta' && a.altura > r.frente * 2.5, `avisos (${itens}): abre com o mouse (${Math.round(a.altura)}px)`)
    await p.mouse.move(200, 200)
    await espera(p, 700)
    ok((await pilha()).estado === 'repouso', `avisos (${itens}): fecha ao sair`)
    await p.locator('[data-aviso=inteiro]').last().getByRole('button', { name: 'Desfazer' }).focus()
    await espera(p, 500)
    const f = await pilha()
    await p.keyboard.press('Shift+Tab')
    const g = await pilha()
    ok(f.estado === 'aberta' && f.foco === 2 && g.foco === 1, `avisos (${itens}): abre com o foco, e o teclado chega ao de trás`)
    await p.evaluate(() => document.activeElement.blur())
  }

  // 6. Acesso negado: a pessoa fica onde pode, o endereço diz onde ela está, e o Voltar não cai no negado.
  const m = await nova(1440, 900)
  await m.waitForFunction(() => window.__demonstracao && window.__demonstracao.verComo)
  await m.evaluate(() => window.__demonstracao.verComo({ papel: 'colaborador', vinculos: [{ setor: 'fiscal', modo: 'execucao' }] }))
  await espera(m, 500)
  const rota = () => m.evaluate(() => window.location.hash)
  await m.evaluate(() => (window.location.hash = '#/inicio/visao'))
  await espera(m, 700)
  await m.evaluate(() => (window.location.hash = '#/timesheet/meu'))
  await espera(m, 900)
  const antes = await rota()
  await m.evaluate(() => (window.location.hash = '#/config/usuarios'))
  await espera(m, 700)
  ok((await rota()) === antes, `módulo negado pelo endereço: volta a ${antes} (está em ${await rota()})`)
  await m.evaluate(() => (window.location.hash = '#/timesheet/rentabilidade'))
  await espera(m, 700)
  ok((await rota()) === antes, `aba negada pelo endereço: o endereço diz a aba que está na tela (${await rota()})`)
  await m.goBack()
  await espera(m, 700)
  await m.goBack()
  await espera(m, 700)
  await m.goBack()
  await espera(m, 700)
  ok(/inicio\/visao/.test(await rota()), `Voltar depois do negado chega à tela anterior (${await rota()})`)

  // 7. Menu perto do pé da tela: abre para cima; na tela baixa, rola por dentro. Nunca sai da vista.
  for (const [largura, altura] of [[1440, 900], [1440, 260], [390, 844], [390, 300]]) {
    const n = await nova(largura, altura)
    for (const [rota, nome] of [['#/painel/obrigacoes?cliente=c1', /^Ações de /], ...(largura > 640 ? [['#/config/conectores', /^Mais ações/]] : [])]) {
      // (No celular, Configurações é só leitura.)
      await n.goto(base + rota)
      await espera(n, 1200)
      const botoes = n.getByRole('button', { name: nome })
      await botoes.first().waitFor({ timeout: 10000 }).catch(() => {})
      const total = await botoes.count()
      if (!total) {
        ok(false, `menu no pé (${largura}×${altura}, ${rota}): não achei o botão`)
        continue
      }
      const botao = botoes.nth(Math.min(total - 1, 5))
      // Encosta o botão no pé da área que rola.
      await botao.evaluate((e) => e.scrollIntoView({ block: 'end' }))
      await espera(n, 300)
      await botao.click()
      await espera(n, 400)
      const r = await n.getByRole('menu').last().evaluate((m) => {
        const c = m.getBoundingClientRect()
        const itens = [...m.querySelectorAll('[role=menuitem]')]
        itens.at(-1).scrollIntoView({ block: 'nearest' })
        const u = itens.at(-1).getBoundingClientRect()
        return { dentro: c.top >= 0 && c.bottom <= innerHeight && c.left >= 0 && c.right <= innerWidth, ultimo: u.top >= 0 && u.bottom <= innerHeight, de: Math.round(c.top), ate: Math.round(c.bottom), itens: itens.length }
      })
      ok(r.dentro && r.ultimo, `menu no pé (${largura}×${altura}, ${rota}): inteiro na tela, e o último de ${r.itens} se alcança (${r.de} a ${r.ate})`)
      await n.keyboard.press('Escape')
    }
    await n.close()
  }

  // 8. O menu da conta diz o papel e os setores uma vez só.
  const g = await nova(1440, 900)
  await g.waitForFunction(() => window.__demonstracao && window.__demonstracao.verComo)
  await g.evaluate(() => window.__demonstracao.verComo({ papel: 'gestor', vinculos: [{ setor: 'contabil', modo: 'gestao' }, { setor: 'fiscal', modo: 'execucao' }] }))
  await espera(g, 500)
  await g.getByRole('button', { name: 'Conta', exact: true }).click()
  await espera(g, 300)
  const conta = await g.getByText(/^Gestor · /).last().innerText()
  ok((conta.match(/Contábil/g) || []).length === 1 && /Fiscal/.test(conta), `menu da conta: "${conta}"`)

  // 9. A lista completa na gaveta desenha só a janela visível, sem buraco ao rolar, também em grade.
  const v = await nova(1024, 800)
  for (const variante of ['1', '3', 'filhos']) {
    await v.goto(`${base}#/lab/ui/lista-virtual?variante=${variante}&isolado=1`)
    await v.locator('[data-lista-virtual] li').first().waitFor()
    await espera(v, 400)
    const r = await v.locator('[data-lista-virtual]').evaluate(async (raiz) => {
      const ul = raiz.querySelector('ul')
      const area = ul.parentElement
      const quadro = () => new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)))
      let buracos = 0
      let desenhados = 0
      for (const parte of [0, 0.25, 0.5, 0.75, 1]) {
        area.scrollTop = parte * (area.scrollHeight - area.clientHeight)
        await quadro()
        await quadro()
        const a = area.getBoundingClientRect()
        const u = ul.getBoundingClientRect()
        const lis = [...ul.children]
        desenhados = Math.max(desenhados, lis.length)
        // Folga de 20px: o recuo de dentro da área.
        if (u.top > a.top + 20 || u.bottom < a.bottom - 20) buracos++
      }
      return { buracos, desenhados, ultimo: ul.lastElementChild.textContent.includes('item 400 de 400') }
    })
    ok(r.buracos === 0 && r.ultimo && r.desenhados < 400, `lista completa (${variante}): ${r.buracos} buraco(s) ao rolar, até ${r.desenhados} de 400 desenhados, ${r.ultimo ? 'chega ao último' : 'não chega ao último'}`)
  }
  await v.close()

  // 10. Avisos × botão Chat, campo de escrever e janela flutuante: nenhum fica coberto, em nenhuma largura.
  for (const [w, h] of [[390, 844], [768, 1024], [1024, 768], [1440, 900]]) {
    const c = await nova(w, h)
    const conferir = async (onde) => {
      const r = await c.evaluate(() => {
        const visivel = (e) => e.getBoundingClientRect().width > 0
        const avisos = [...document.querySelectorAll('[data-pilha-avisos] > *')].map((e) => e.getBoundingClientRect())
        const alvos = [...document.querySelectorAll('button[aria-label^="Chat"], textarea, button[aria-label^="Enviar"], [aria-label="Restaurar janela"]')].filter(visivel)
        const cobre = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5
        return { avisos: avisos.length, alvos: alvos.length, cobertos: alvos.filter((e) => avisos.some((a) => cobre(a, e.getBoundingClientRect()))).map((e) => e.getAttribute('aria-label') || e.placeholder) }
      })
      ok(r.avisos > 0 && r.alvos > 0 && !r.cobertos.length, `avisos em ${w}px, ${onde}: ${r.cobertos.length ? `cobre ${r.cobertos.join(', ')}` : `${r.alvos} alvo(s) livres`}`)
    }
    const avisar = async () => {
      await c.getByRole('button', { name: /^Notificações/ }).first().click()
      await c.getByRole('button', { name: /^Descartar/ }).first().click()
      await c.keyboard.press('Escape')
      await espera(c, 500)
    }
    const abrirConversa = async () => {
      await c.evaluate(() => window.dispatchEvent(new CustomEvent('heild:abrir-chat', { detail: { aba: 'equipe' } })))
      await espera(c, 500)
      const entendi = c.getByRole('button', { name: 'Entendi' })
      if (await entendi.count()) await entendi.click()
      await c.getByRole('dialog').getByText('Fechamento de novembro').first().click()
      await espera(c, 500)
    }
    await c.goto(base + '#/inicio/visao')
    await espera(c, 900)
    await avisar()
    await conferir('só o botão')
    await abrirConversa()
    await conferir('conversa na gaveta')
    if (w >= 768) {
      await c.getByRole('button', { name: /janela flutuante/i }).first().click()
      await espera(c, 500)
      await avisar()
      await conferir('janela flutuante')
      await c.getByRole('button', { name: 'Minimizar janela' }).click()
      await espera(c, 500)
      await conferir('janela minimizada')
    }
    await c.close()
  }

  // 11. Com aviso no canto, o fim de tudo que rola passa para cima dele: página, janela flutuante, gavetas, portal e app.
  for (const [w, h] of [[390, 844], [1080, 760], [1440, 900]]) {
    const c = await nova(w, h)
    const aoFim = (onde, avisoEm = '[data-pilha-avisos] [data-aviso=inteiro]') =>
      c.evaluate(async ([onde, avisoEm]) => {
        const area = [...document.querySelectorAll('.pe-pagina, .pe-aviso')].filter((e) => e.getClientRects().length && (onde === 'main' ? !e.closest('[role=dialog]') : e.closest('[role=dialog]'))).at(-1)
        if (!area) return 'não achei a área que rola'
        area.scrollTop = area.scrollHeight
        await new Promise((r) => setTimeout(r, 300))
        area.scrollTop = area.scrollHeight
        await new Promise((r) => setTimeout(r, 100))
        const aviso = [...document.querySelectorAll(avisoEm)].at(-1)?.getBoundingClientRect()
        if (!aviso) return 'sem aviso na tela'
        const caixa = area.getBoundingClientRect()
        // O que aparece de cada elemento: o widget que rola por dentro esconde as linhas de baixo dele.
        const aVista = (e) => {
          let { top, bottom, left, right } = e.getBoundingClientRect()
          for (let x = e.parentElement; x && x !== area; x = x.parentElement) {
            if (getComputedStyle(x).overflowY === 'visible') continue
            const b = x.getBoundingClientRect()
            ;[top, bottom, left, right] = [Math.max(top, b.top), Math.min(bottom, b.bottom), Math.max(left, b.left), Math.min(right, b.right)]
          }
          return { top, bottom, left, right, width: right - left, height: bottom - top }
        }
        const fim = [...area.querySelectorAll('*')].filter((e) => !e.closest('.sr-only') && (e.matches('button, a, input, textarea, svg') || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))).map((e) => [e, aVista(e)]).filter(([, r]) => r.width > 0 && r.height > 0 && r.top >= caixa.top && r.top < caixa.bottom)
        const coberto = fim.find(([, r]) => r.left < aviso.right && r.right > aviso.left && r.top < aviso.bottom - 0.5 && r.bottom > aviso.top + 0.5)
        return coberto ? `cobre "${(coberto[0].innerText || coberto[0].getAttribute('aria-label') || coberto[0].tagName).trim().slice(0, 40)}"` : fim.length ? '' : 'área vazia'
      }, [onde, avisoEm])
    const avisar = async () => {
      await c.getByRole('button', { name: /^Notificações/ }).first().click()
      await c.getByRole('button', { name: /^Descartar/ }).first().click()
      await c.keyboard.press('Escape')
      await espera(c, 300)
    }
    const conferir = async (nome, onde, avisoEm) => {
      const r = await aoFim(onde, avisoEm)
      ok(!r, `fim com aviso em ${w}px, ${nome}: ${r || 'tudo acima do aviso'}`)
    }
    const ir = async (hash) => {
      await c.evaluate((x) => (window.location.hash = x), hash)
      await espera(c, 1000)
    }
    await ir('#/inicio/visao')
    await avisar()
    await conferir('a página', 'main')
    await ir('#/painel/societario?cliente=todos')
    await avisar()
    await ir('#/painel/societario?cliente=todos&ficha=c2')
    await conferir('a ficha do cliente', 'gaveta')
    await ir('#/painel/fiscal?cliente=todos')
    await avisar()
    await ir('#/painel/fiscal?cliente=todos&tarefa=t1')
    await conferir('a ficha da tarefa', 'gaveta')
    await ir('#/inicio/visao')
    await avisar()
    await c.getByRole('button', { name: /^Aprovações \(/ }).first().click()
    await espera(c, 600)
    await conferir('as aprovações', 'gaveta')
    await c.keyboard.press('Escape')
    await espera(c, 400)
    if (w >= 768) {
      await c.evaluate(() => window.dispatchEvent(new CustomEvent('heild:abrir-chat', { detail: { aba: 'equipe' } })))
      await espera(c, 500)
      const entendi = c.getByRole('button', { name: 'Entendi' })
      if (await entendi.count()) await entendi.click()
      await c.getByRole('dialog').getByText('Fechamento de novembro').first().click()
      await espera(c, 500)
      await c.getByRole('button', { name: /janela flutuante/i }).first().click()
      await espera(c, 500)
      await avisar()
      await conferir('a página com a janela flutuante', 'main')
    }
    await c.close()
  }
  for (const [w, h] of [[390, 844], [1440, 900]]) {
    const c = await nova(w, h)
    await entrarApp(c, base)
    await c.goto(base + '#/app/servico/agenda_tributaria')
    await espera(c, 900)
    const botao = c.getByRole('button', { name: /calendário/i }).first()
    await botao.scrollIntoViewIfNeeded()
    await botao.click()
    await espera(c, 300)
    const r = await c.evaluate(async () => {
      const area = [...document.querySelectorAll('.pe-aviso')].at(-1)
      area.scrollTop = area.scrollHeight
      await new Promise((f) => setTimeout(f, 200))
      const aviso = area.parentElement.querySelector(':scope > [role=status]')?.getBoundingClientRect()
      if (!aviso) return 'sem aviso na tela'
      const fim = Math.max(...[...area.querySelectorAll('*')].map((e) => e.getBoundingClientRect().bottom))
      return fim <= aviso.top + 0.5 ? '' : `o conteúdo termina ${Math.round(fim - aviso.top)}px abaixo do topo do aviso`
    })
    ok(!r, `fim com aviso em ${w}px, o app do cliente: ${r || 'tudo acima do aviso'}`)
    await c.close()
  }

  await b.close()
  for (const e of erros) falhas++, console.log(`FALHA erro de JavaScript: ${e}`)
  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo')
  process.exit(falhas ? 1 : 0)
})()

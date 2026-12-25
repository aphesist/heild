// QA interativo da edição no lugar (fase 6): abre o seletor de cada tipo de
// ValorEditavel no Lab e confere o que um print parado não pega:
//   - o popover (ou a folha de baixo) cabe na tela, também com o gatilho no canto;
//   - nada estoura na horizontal (página e conteúdo do seletor), com texto longo e muitas opções;
//   - no toque, a área do gatilho tem 44 px;
//   - Esc fecha e o foco volta ao gatilho;
//   - sem erro no console;
//   - hora, limpar na data e cor livre gravam o que devem por teclado, toque e escrita.
// E, nas telas reais, em todo valor editável do sistema (lib/desfazer-e-voltar.cjs):
//   - editar e desfazer deixa as linhas idênticas às de antes, o registro inteiro;
//   - editar, sair da tela, recarregar e voltar mostra o valor novo.
// Uso: node scripts/qa-edicao.cjs [--larguras=390,768,1440] [--saida=pasta] [--so=lab|telas] [--filtro=<regex da tela>]
// Variável URL_APP (padrão http://localhost:6300/). Sai com código 1 se achar falha.
const fs = require('fs')
const path = require('path')
const { chromium } = require('./lib/navegador.cjs')
const { entrar } = require('./lib/entrar.cjs')
const { conferirRoteiro } = require('./lib/desfazer-e-voltar.cjs')

const opcao = (n, padrao) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${padrao}`).slice(n.length + 3)
const base = process.env.URL_APP || 'http://localhost:6300/'
const alturas = { 390: 844, 768: 1024, 1024: 768, 1080: 810, 1440: 900 }
const larguras = opcao('larguras', '390,768,1440').split(',').map(Number).filter((l) => alturas[l])
const saida = opcao('saida', path.join(__dirname, '..', '..', 'docs', 'wireframe', 'qa-edicao'))
const tipos = ['escolha', 'multipla', 'intervalo', 'numero', 'dinheiro', 'data', 'competencia', 'entidade', 'cor', 'texto', 'plano', 'hora', 'data-limpar', 'cor-livre']
const textos = ['curto', 'muito-longo', 'sem-espaco']
const itens = ['poucos', 'dobro']
const posicoes = ['no-texto', 'canto']

/** As três peças da onda 2, usadas como a pessoa usa: o valor que fica no lugar é o que ela escolheu. */
async function comportamento(p, largura, registrar) {
  const ir = async (variante) => {
    const hash = `#/lab/ui/valor-editavel?${new URLSearchParams({ isolado: '1', variante })}`
    await p.goto(base + hash)
    await p.waitForFunction((h) => window.__labDesenhado === h, hash, { timeout: 30000 })
  }
  const abrir = async (variante) => {
    // Passa por outra variante para o valor voltar ao de partida.
    await ir('escolha')
    await ir(variante)
    const gatilho = p.locator('button.valor-editavel').first()
    await gatilho.click()
    await p.waitForTimeout(350)
    return gatilho
  }
  const conferir = async (nome, gatilho, esperado) => {
    await p.waitForTimeout(350)
    const lido = (await gatilho.innerText()).trim()
    registrar(nome, lido === esperado ? null : `ficou "${lido}", esperado "${esperado}"`)
  }
  const caso = async (nome, variante, fazer, esperado) => {
    try {
      const g = await abrir(variante)
      await fazer(g)
      await conferir(nome, g, esperado)
    } catch (e) {
      registrar(nome, e.message.split('\n')[0])
    }
  }
  const caixa = () => p.locator('[data-radix-popper-content-wrapper], [role=dialog]').last()
  const enter = () => p.keyboard.press('Enter')
  // Quem grava arruma o digitado: o campo mostra o que ficou gravado (o mesmo de antes também conta).
  for (const variante of ['', 'demora'])
    for (const [nome, campo, digitado, esperado] of [
      ['mascara', 1, '11912345678', '(11) 91234-5678'],
      ['volta-igual', 1, '11 98765 4321', '(11) 98765-4321'],
      ['espacos', 0, '  Padaria   do Centro ', 'Padaria do Centro'],
    ]) {
      const caso = `gravado-${nome}${variante ? '-demora' : ''}`
      try {
        await ir('escolha')
        const hash = `#/lab/ui/valor-gravado?${new URLSearchParams({ isolado: '1', variante })}`
        await p.goto(base + hash)
        await p.waitForFunction((h) => window.__labDesenhado === h, hash, { timeout: 30000 })
        const g = p.locator('button.valor-editavel').nth(campo)
        await g.click()
        await p.waitForTimeout(350)
        await caixa().getByRole('textbox').fill(digitado)
        await enter()
        await p.waitForTimeout(variante ? 700 : 0)
        await conferir(caso, g, esperado)
      } catch (e) {
        registrar(caso, e.message.split('\n')[0])
      }
    }
  // O campo que grava ao sair, sem caixa por cima: Escape cancela e volta o valor guardado; sair depois não grava.
  for (const digitado of ['90', '', 'abc']) {
    const nome = `numero-escape-${digitado || 'vazio'}`
    try {
      const hash = '#/lab/ui/numero?isolado=1'
      await ir('escolha')
      await p.goto(base + hash)
      await p.waitForFunction((h) => window.__labDesenhado === h, hash, { timeout: 30000 })
      const campo = p.locator('input[data-grava]').first()
      const era = [await campo.inputValue(), await campo.getAttribute('data-valor')]
      await campo.fill(digitado)
      await p.keyboard.press('Escape')
      const voltou = await campo.inputValue()
      await campo.press('Tab')
      await p.waitForTimeout(150)
      const ficou = [await campo.inputValue(), await campo.getAttribute('data-valor')]
      registrar(nome, voltou === era[0] && ficou.join() === era.join() ? null : `era ${era}, Escape deu ${voltou}, ao sair ficou ${ficou}`)
    } catch (e) {
      registrar(nome, e.message.split('\n')[0])
    }
  }
  await caso('hora-escrita-8h45', 'hora', async () => (await caixa().getByRole('textbox').fill('8h45'), await enter()), '08:45')
  await caso('hora-escrita-1730', 'hora', async () => (await caixa().getByRole('textbox').fill('1730'), await enter()), '17:30')
  await caso('hora-invalida-nao-grava', 'hora', async () => {
    await caixa().getByRole('textbox').fill('25:00')
    await enter()
    if (!(await caixa().getByRole('alert').count())) throw new Error('hora inválida sem aviso')
    await p.keyboard.press('Escape')
  }, '08:30')
  await caso('hora-setas-no-campo', 'hora', async () => (await p.keyboard.press('ArrowUp'), await p.keyboard.press('Shift+ArrowUp'), await enter()), '09:45')
  await caso('hora-toque', 'hora', async () => {
    await caixa().getByRole('radio', { name: '14 horas' }).click()
    await caixa().getByRole('radio', { name: '15 minutos' }).click()
    await caixa().getByRole('button', { name: 'Aplicar' }).click()
  }, '14:15')
  await caso('hora-setas-na-grade', 'hora', async () => {
    await caixa().getByRole('radio', { name: '8 horas', exact: true }).focus()
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('ArrowRight')
    await enter()
    await caixa().getByRole('button', { name: 'Aplicar' }).click()
  }, '15:30')
  await caso('hora-limpar', 'hora', () => caixa().getByRole('button', { name: 'Sem horário' }).click(), 'definir')
  await caso('data-limpar', 'data-limpar', () => caixa().getByRole('button', { name: 'Fora do paralelo' }).click(), 'definir')
  await caso('data-limpar-desfazer', 'data-limpar', async () => {
    await caixa().getByRole('button', { name: 'Fora do paralelo' }).click()
    await p.waitForTimeout(300)
    await p.getByRole('button', { name: 'Desfazer' }).last().click()
  }, '31/12/2026')
  await caso('cor-paleta', 'cor-livre', () => caixa().getByRole('radio', { name: 'Laranja' }).click(), 'Laranja')
  await caso('cor-codigo-curto', 'cor-livre', async () => (await caixa().getByRole('textbox').fill('38f'), await enter()), '#3388FF')
  await caso('cor-arrastar', 'cor-livre', async () => {
    const r = await caixa().getByRole('slider', { name: /saturação/ }).boundingBox()
    await p.mouse.move(r.x + 40, r.y + 40)
    await p.mouse.down()
    await p.mouse.move(r.x + r.width + 30, r.y - 30, { steps: 5 })
    await p.mouse.up()
    await caixa().getByRole('slider', { name: /matiz/ }).fill('0')
    await caixa().getByRole('button', { name: 'Aplicar' }).click()
  }, '#FF0000')
  await caso('cor-teclado', 'cor-livre', async () => {
    await caixa().getByRole('slider', { name: /saturação/ }).focus()
    for (let i = 0; i < 10; i++) await p.keyboard.press('Shift+ArrowDown')
    await caixa().getByRole('textbox').focus()
    await enter()
  }, '#000000')
  await caso('cor-limpar', 'cor-livre', () => caixa().getByRole('button', { name: 'Cor padrão' }).click(), 'definir')
}

;(async () => {
  fs.mkdirSync(saida, { recursive: true })
  const navegador = await chromium.launch()
  const falhas = []
  let casos = 0
  // Uma largura por aba, em paralelo: cada contexto tem o seu banco.
  const contexto = (largura) => navegador.newContext({ viewport: { width: largura, height: alturas[largura] }, ...(largura < 1024 ? { hasTouch: true, isMobile: true } : {}) })
  const usar = async (largura) => {
    const ctx = await contexto(largura)
    const p = await ctx.newPage()
    p.setDefaultTimeout(20000)
    await entrar(p, base)
    await comportamento(p, largura, (nome, problema) => {
      casos++
      if (problema) {
        falhas.push({ nome: `${nome}__${largura}`, problemas: [problema] })
        console.log(`- ${nome}__${largura}: ${problema}`)
      }
    })
    await ctx.close()
  }
  const medir = async (largura) => {
    const toque = largura < 1024
    const ctx = await contexto(largura)
    const p = await ctx.newPage()
    p.setDefaultTimeout(20000)
    const erros = []
    p.on('pageerror', (e) => erros.push(e.message))
    p.on('console', (m) => m.type() === 'error' && erros.push(m.text()))
    await entrar(p, base)
    for (const tipo of tipos)
      for (const texto of textos)
        for (const qtd of itens)
          for (const posicao of posicoes) {
            // Texto e quantidade só mudam os tipos com rótulo/opções; nos outros, um caso basta.
            const comOpcoes = ['escolha', 'multipla', 'entidade', 'cor'].includes(tipo)
            if (!comOpcoes && qtd !== 'poucos') continue
            if (!comOpcoes && tipo !== 'texto' && texto !== 'curto') continue
            casos++
            const nome = `${tipo}__${texto}__${qtd}__${posicao}__${largura}`
            erros.length = 0
            const q = new URLSearchParams({ isolado: '1', variante: tipo, texto, itens: qtd })
            const hash = `#/lab/ui/valor-editavel?${q}`
            await p.goto(base + hash)
            await p.waitForFunction((h) => window.__labDesenhado === h, hash, { timeout: 30000 }).catch(() => {})
            await p.waitForTimeout(200)
            const gatilho = p.locator('[data-qa-raiz] button.valor-editavel, button.valor-editavel').first()
            const problemas = []
            if (!(await gatilho.count())) {
              falhas.push({ nome, problemas: ['sem gatilho .valor-editavel'] })
              continue
            }
            if (posicao === 'canto') await gatilho.evaluate((el) => Object.assign(el.style, { position: 'fixed', right: '4px', bottom: '4px', zIndex: '1' }))
            if (toque) {
              const area = await gatilho.evaluate((el) => {
                const r = el.getBoundingClientRect()
                const d = getComputedStyle(el, '::after')
                const h = d.content !== 'none' ? parseFloat(d.height) || 0 : 0
                return { alto: Math.max(r.height, h), grosso: matchMedia('(pointer: coarse)').matches }
              })
              if (area.grosso && area.alto < 44) problemas.push(`área de toque ${Math.round(area.alto)}px (<44)`)
            }
            await gatilho.click({ timeout: 10000 }).catch(() => problemas.push('gatilho coberto (não deu para clicar)'))
            await p.waitForTimeout(450)
            const medida = await p.evaluate(() => {
              const vw = innerWidth
              const vh = innerHeight
              const caixa = document.querySelector('[data-radix-popper-content-wrapper] > *') ?? [...document.querySelectorAll('[role=dialog]')].at(-1)
              if (!caixa) return { aberto: false }
              const r = caixa.getBoundingClientRect()
              const fora = r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1
              // Filhos que passam da borda da caixa (ignora quem rola ou corta de propósito).
              const vaza = [...caixa.querySelectorAll('*')].filter((el) => {
                const e = el.getBoundingClientRect()
                if (!e.width || !e.height) return false
                let pai = el.parentElement
                while (pai && pai !== caixa) {
                  const cs = getComputedStyle(pai)
                  if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflow)) return false
                  pai = pai.parentElement
                }
                return e.right > r.right + 1 || e.left < r.left - 1
              }).length
              return { aberto: true, fora, vaza, paginaLarga: document.documentElement.scrollWidth > vw + 1, r: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] }
            })
            if (!medida.aberto) problemas.push('seletor não abriu')
            else {
              if (medida.fora) problemas.push(`seletor fora da tela ${JSON.stringify(medida.r)}`)
              if (medida.vaza) problemas.push(`${medida.vaza} elemento(s) vazam do seletor`)
              if (medida.paginaLarga) problemas.push('página com rolagem horizontal')
            }
            await p.keyboard.press('Escape')
            await p.waitForTimeout(250)
            const fechou = await p.evaluate(() => !document.querySelector('[data-radix-popper-content-wrapper]') && ![...document.querySelectorAll('[role=dialog]')].some((d) => d.getAttribute('data-state') === 'open'))
            if (!fechou) problemas.push('Esc não fechou')
            else if (!(await gatilho.evaluate((el) => document.activeElement === el))) problemas.push('foco não voltou ao gatilho')
            if (erros.length) problemas.push(`console: ${erros[0].slice(0, 120)}`)
            if (problemas.length) {
              await gatilho.click().catch(() => {})
              await p.waitForTimeout(400)
              await p.screenshot({ path: path.join(saida, `${nome}.png`) })
              await p.keyboard.press('Escape')
              await p.waitForTimeout(250)
              falhas.push({ nome, problemas })
              console.log(`- ${nome}: ${problemas.join('; ')}`)
            }
          }
    await ctx.close()
  }
  const so = opcao('so', '')
  if (so !== 'telas') await Promise.all(larguras.flatMap((largura) => [usar(largura), medir(largura)]))
  if (so !== 'lab') {
    let telas = 0
    const notas = []
    await conferirRoteiro({
      navegador,
      base,
      filtro: opcao('filtro', '') ? new RegExp(opcao('filtro', '')) : null,
      registrar: (nome, problema, nota) => {
        casos++
        telas++
        if (nota) notas.push(`${nome}: ${nota}`)
        if (!problema) return
        falhas.push({ nome, problemas: [problema] })
        console.log(`- ${nome}: ${problema}`)
      },
    })
    console.log(`Desfazer e voltar nas telas: ${telas} casos`)
    if (process.argv.includes('--notas')) for (const n of notas) console.log(`  nota: ${n}`)
  }
  await navegador.close()
  // O resumo só existe se a rodada chegou ao fim, e o `resumo.json` só se ela foi inteira: rodada cortada ou parcial não
  // vira número em documento. Ele diz em que commit foi medido.
  const git = (...a) => require('child_process').execFileSync('git', a, { cwd: __dirname, encoding: 'utf8' }).trim()
  const inteira = !process.argv.some((a) => /^--(?:so|filtro|larguras)=/.test(a))
  const resumo = { geradoEm: new Date().toISOString(), hash: git('rev-parse', 'HEAD'), inteira, casos, falhas: falhas.length, lista: falhas }
  if (inteira || process.argv.some((a) => a.startsWith('--saida='))) {
    fs.mkdirSync(saida, { recursive: true })
    fs.writeFileSync(path.join(saida, inteira ? 'resumo.json' : 'resumo-parcial.json'), JSON.stringify(resumo, null, 2))
  }
  console.log(`${casos} casos, ${falhas.length} com falha`)
  process.exit(falhas.length ? 1 : 0)
})()

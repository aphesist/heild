// Teste da onda 2 (WF-QA-C): Arquivos, Configurações e app do cliente com volume
// (escritórios `esc-cenario:…`, os mesmos do `cen:<nome>` do QA), Configurações no celular (só leitura de verdade), CNPJ com letras e a prova de data.
// Uso: app servido em http://localhost:6100/ e
//      node scripts/s09d-volume-e-celular.cjs <pasta-das-capturas>
const fs = require('fs')
const { chromium } = require('playwright')
const { entrar, entrarApp } = require('./lib/entrar.cjs')
const { relogios, lerRotas, diferencas } = require('./lib/prova-de-data-arquivos-config-app.cjs')

;(async () => {
  const out = process.argv[2] || '.'
  fs.mkdirSync(out, { recursive: true })
  const base = process.env.URL_APP || 'http://localhost:6100/'
  const b = await chromium.launch()
  const erros = []
  let falhas = 0
  const ok = (r, m) => {
    if (!r) falhas++
    console.log((r ? 'ok   ' : 'FALHA') + ' ' + m)
  }
  const nova = async (opcoes) => {
    const p = await (await b.newContext(opcoes)).newPage()
    p.setDefaultTimeout(10000)
    p.on('pageerror', (e) => erros.push(e.message))
    return p
  }
  const espera = (p, ms = 900) => p.waitForTimeout(ms)
  // Entra num escritório de cenário. O banco dele não vai para o navegador: não cabe.
  const noCenario = async (nome) => {
    const p = await nova({ viewport: { width: 1440, height: 900 } })
    await p.addInitScript(() => {
      const guardar = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) {
        if (!String(k).startsWith('heild:banco:esc-cenario:')) guardar.call(this, k, v)
      }
    })
    await entrar(p, base, { escritorio: `esc-cenario:${nome}`, pessoa: /Fernanda ?Lima/ })
    return p
  }
  const sobra = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

  // Volume, no computador.
  const p = await noCenario('i50.tl.ve')
  await p.goto(`${base}#/arquivos/pastas`)
  await espera(p, 4500)
  await p.screenshot({ path: `${out}/s09d-pastas.png` })
  ok((await p.getByRole('button', { name: /^Ver todos \(/ }).count()) > 0, 'Arquivos com 50 itens: lista com teto e "Ver todos"')
  ok((await sobra(p)) <= 0, 'Arquivos com nomes enormes: sem rolagem lateral')
  for (const rota of ['config/conectores', 'config/armazenamento', 'config/integrantes', 'config/assinatura']) {
    await p.goto(`${base}#/${rota}`)
    await espera(p, 2000)
    ok((await sobra(p)) <= 0, `${rota} com volume: sem rolagem lateral`)
  }
  await entrarApp(p, base)
  await p.goto(`${base}#/app/documentos`)
  await espera(p, 2000)
  await p.screenshot({ path: `${out}/s09d-app.png` })
  ok((await sobra(p)) <= 0, 'app do cliente com volume: sem rolagem lateral')

  // Eixos próprios dos módulos: um provedor só e todos os conectores num estado.
  const x = await noCenario('i3.arm-dropbox.con-captcha')
  await x.goto(`${base}#/config/armazenamento`)
  await espera(x, 2000)
  ok((await x.getByText('Dropbox').count()) > 0 && (await x.getByText('OneDrive / SharePoint').count()) === 0, 'cenário arm-dropbox: só o Dropbox conectado')
  await x.goto(`${base}#/config/conectores`)
  await espera(x, 2000)
  ok((await x.getByText(/captcha/i).count()) > 0, 'cenário con-captcha: os conectores pedem captcha')

  // Clientes-piloto: a lista de Integrantes, editada no próprio valor, é a mesma de CRM › Números.
  const d = await nova({ viewport: { width: 1440, height: 900 } })
  await entrar(d, base)
  await d.goto(`${base}#/config/integrantes`)
  await espera(d, 1800)
  await d.getByRole('button', { name: /^Clientes-piloto:/ }).click()
  const fichas = d.getByRole('group', { name: 'Clientes-piloto' }).getByRole('button')
  for (const i of [0, 1, 2, 3, 4]) if ((await fichas.nth(i).getAttribute('aria-pressed')) !== 'true') await fichas.nth(i).click()
  const marcadas = await d.getByRole('group', { name: 'Clientes-piloto' }).locator('button[aria-pressed="true"]').count()
  await d.getByRole('button', { name: /^Pronto/ }).click()
  await espera(d)
  await d.goto(`${base}#/crm/numeros`)
  await espera(d, 1800)
  ok((await d.locator('[data-lista-pilotos] button[aria-pressed="true"]').count()) === marcadas, 'clientes-piloto escolhidos em Integrantes aparecem marcados em CRM › Números')

  // CNPJ alfanumérico: dígito errado é recusado; o certo grava pontuado.
  await d.goto(`${base}#/config/escritorio`)
  await espera(d, 1800)
  const digitarCnpj = async (texto) => {
    await d.getByRole('button', { name: /^CNPJ:/ }).click()
    const campo = d.getByRole('textbox', { name: 'CNPJ' })
    await campo.fill(texto)
    await campo.press('Enter')
    await espera(d, 600)
  }
  await digitarCnpj('12.ABC.345/01DE-36')
  ok((await d.getByText('Os dígitos do CNPJ não conferem.').count()) > 0, 'CNPJ com letras e dígito errado é recusado')
  await d.keyboard.press('Escape')
  await d.reload()
  await espera(d, 1800)
  await digitarCnpj('12abc34501de35')
  ok((await d.getByRole('button', { name: /^CNPJ: 12\.ABC\.345\/01DE-35/ }).count()) > 0, 'CNPJ alfanumérico é aceito e gravado pontuado')

  // Prova de data: o que aparece não muda com o relógio da máquina.
  const porRelogio = {}
  for (const [nome, quando] of Object.entries(relogios)) porRelogio[nome] = await lerRotas(b, base, quando, { entrar, entrarApp })
  for (const nome of ['adiantado', 'noite']) {
    const mudou = Object.keys(porRelogio.demonstracao).filter((rota) => {
      const x = diferencas(porRelogio.demonstracao[rota], porRelogio[nome][rota])
      if (x.some.length || x.aparece.length) console.log('  ', rota, JSON.stringify(x).slice(0, 300))
      return x.some.length || x.aparece.length
    })
    ok(mudou.length === 0, `relógio ${nome}: ${Object.keys(porRelogio.demonstracao).length} telas iguais às do dia da demonstração`)
  }

  // Celular.
  const c = await nova({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await entrar(c, base)
  await c.goto(`${base}#/arquivos/pastas`)
  await espera(c, 1800)
  await c.goto(`${base}#/config/assinatura`)
  await espera(c, 1800)
  ok(c.url().includes('#/config/assinatura'), 'celular: sair de Arquivos para Configurações pelo endereço fica em Configurações')
  const ativa = c.getByRole('tab', { selected: true }).filter({ hasText: 'Assinatura' })
  const caixa = (await ativa.count()) ? await ativa.first().boundingBox() : null
  ok(caixa && caixa.x >= 0 && caixa.x + caixa.width <= 390, 'celular: a aba ativa aparece inteira na faixa')
  await c.screenshot({ path: `${out}/s09d-celular-assinatura.png` })
  const valor = c.locator('.valor-editavel').first()
  const estilo = await valor.evaluate((e) => ({ linha: getComputedStyle(e).textDecorationLine, toque: getComputedStyle(e).pointerEvents }))
  ok(estilo.linha === 'none' && estilo.toque === 'none', 'celular: o valor não parece nem é editável')
  await c.goto(`${base}#/config/conectores`)
  await espera(c, 1800)
  const cofre = c.getByRole('button', { name: /^Cofre/ }).first()
  await cofre.tap()
  await espera(c, 600)
  ok((await cofre.getAttribute('aria-pressed')) === 'true', 'celular: o filtro de seção continua funcionando')
  const todos = c.getByRole('button', { name: /^Ver todos \(/ }).first()
  await todos.tap()
  await espera(c, 800)
  ok((await c.getByRole('dialog').count()) > 0, 'celular: "Ver todos" abre a lista completa')
  await c.keyboard.press('Escape')

  // "Simular" é consulta e funciona no celular; quem não entra em Configurações não leva a trava junto.
  await c.goto(`${base}#/config/permissoes`)
  await espera(c, 1800)
  await c.getByRole('row').filter({ hasText: 'Ana Souza' }).getByRole('button', { name: 'Simular' }).tap()
  await espera(c, 1200)
  const voltar = c.getByRole('status').getByRole('button', { name: 'Voltar' })
  ok(((await voltar.boundingBox())?.height ?? 99) < 32, 'celular: "Voltar" da faixa de simulação numa linha só')
  await c.goto(`${base}#/config/assinatura`)
  await espera(c, 1800)
  await c.screenshot({ path: `${out}/s09d-celular-membro.png` })
  ok((await c.locator('[data-so-leitura]').count()) === 0, 'celular: sem acesso a Configurações, a tela em que se fica não é travada')

  console.log('erros', JSON.stringify([...new Set(erros)].slice(0, 5)))
  console.log(falhas || erros.length ? `${falhas} falha(s), ${erros.length} erro(s) de página` : 'tudo certo')
  process.exitCode = falhas || erros.length ? 1 : 0
  await b.close()
})()

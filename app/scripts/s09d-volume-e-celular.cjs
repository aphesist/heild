// Teste da onda 2 (WF-QA-C): Arquivos, Configurações e app do cliente com volume
// (escritórios `esc-cenario:…`, os mesmos do `cen:<nome>` do QA), Configurações no celular (só leitura de verdade), CNPJ com letras e a prova de data.
// Uso: app servido em http://localhost:6100/ e
//      node scripts/s09d-volume-e-celular.cjs <pasta-das-capturas>
const fs = require('fs')
const { chromium, vigiar } = require('./lib/navegador.cjs')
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
    vigiar(p, erros)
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
  // A trava vale para teclado e leitor de tela: controle desligado de verdade, não só apagado.
  const travados = await c.evaluate(() => {
    const todos = [...document.querySelectorAll('[aria-readonly="true"] button, [aria-readonly="true"] input')].filter((e) => !e.closest('[data-leitura-livre]'))
    return { total: todos.length, soltos: todos.filter((e) => !e.disabled || e.getAttribute('aria-disabled') !== 'true').length }
  })
  ok(travados.total > 0 && travados.soltos === 0, `celular: os ${travados.total} controles travados estão desligados para o teclado`)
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

  await c.getByRole('button', { name: /^Cobertura por cliente/ }).tap()
  await espera(c, 600)
  const soFalta = c.getByRole('switch', { name: 'Só com falta' })
  await soFalta.tap()
  await espera(c, 300)
  ok((await soFalta.isEnabled()) && (await soFalta.getAttribute('aria-checked')) === 'true', 'celular: o filtro "Só com falta" continua ligando')
  await c.goto(`${base}#/config/tema`)
  await espera(c, 1800)
  const campos = await c.evaluate(() => [...document.querySelectorAll('[aria-readonly="true"] input:not([type=hidden]), [aria-readonly="true"] select')].filter((e) => e.offsetParent).map((e) => getComputedStyle(e).opacity))
  ok(campos.length > 0 && campos.every((o) => o === '1'), `celular: os ${campos.length} campos travados de Tema ficam com a opacidade inteira`)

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

  // "Pastas sem cliente" com 200: a gaveta virtualizada chega à última linha, sem metade em branco.
  const g = await noCenario('i200')
  const antesDaGaveta = erros.length
  await g.goto(`${base}#/config/armazenamento`)
  await espera(g, 3000)
  const semCliente = g.locator('[data-total="200"]').first()
  await semCliente.locator('xpath=..').getByRole('button', { name: /^Ver todos \(200\)/ }).click()
  await espera(g, 1000)
  const gaveta = g.getByRole('dialog')
  // Três passadas do topo ao fim, e vale a melhor: a máquina carregada só atrasa, e uma tela travada demora nas três. O tempo é
  // contado dentro da página, sem a espera entre o roteiro e o navegador. Cada passada diz a rolagem mais lenta das oito.
  const passada = () =>
    gaveta.locator('ul[aria-rowcount]').evaluate(async (ul, trava) => {
      let e = ul.parentElement
      while (e && e.scrollHeight <= e.clientHeight + 1) e = e.parentElement
      if (!e) return Infinity
      // Só para conferir que a checagem ainda reprova: TRAVAR=1200 prende a página a cada rolagem.
      if (trava && !e.dataset.travada) {
        e.dataset.travada = '1'
        e.addEventListener('scroll', () => { for (const t = performance.now(); performance.now() - t < trava; ); })
      }
      // Respondeu quando a tela pintou depois da rolagem.
      const pintou = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
      e.scrollTop = 0
      await pintou()
      await new Promise((r) => setTimeout(r, 250))
      let pior = 0
      for (let k = 1; k <= 8; k++) {
        const inicio = performance.now()
        e.scrollTop = k === 8 ? e.scrollHeight : (e.scrollHeight - e.clientHeight) * (k / 8)
        await pintou()
        pior = Math.max(pior, performance.now() - inicio)
        await new Promise((r) => setTimeout(r, 150))
      }
      // A lista cresce ao desenhar as últimas linhas: vai até o fim de verdade.
      for (let k = 0; k < 4; k++) {
        e.scrollTop = e.scrollHeight
        await pintou()
      }
      return Math.round(pior)
    }, Number(process.env.TRAVAR || 0))
  const passadas = [await passada(), await passada(), await passada()]
  const melhor = Math.min(...passadas)
  await espera(g, 400)
  const fim = await gaveta.locator('ul[aria-rowcount]').evaluate((ul) => {
    const ultima = ul.lastElementChild
    const r = ultima.getBoundingClientRect()
    return { indice: Number(ultima.dataset.indice), visivel: r.bottom <= window.innerHeight + 1 && r.top > 0, baixo: Math.round(window.innerHeight - r.bottom) }
  })
  ok(fim.indice === 199 && fim.visivel && fim.baixo < 120, `gaveta com 200 rolada até o fim mostra a última linha (${JSON.stringify(fim)})`)
  ok(melhor < 1000, `gaveta com 200: a rolagem responde em menos de 1 s (a mais lenta de cada passada: ${passadas.join(', ')} ms; vale a melhor)`)
  const daGaveta = erros.length - antesDaGaveta
  ok(daGaveta === 0, `gaveta com 200: nenhum erro de console (${daGaveta})`)
  await g.screenshot({ path: `${out}/s09d-gaveta-200.png` })

  // "Ver na pasta" dentro do "Ver todos" fecha a gaveta.
  const v = await noCenario('i200')
  await v.goto(`${base}#/arquivos/pastas`)
  await espera(v, 4500)
  let conferido = false
  for (const nome of [/^Sem bytes/, /^Repetidos/]) {
    const fila = v.getByRole('button', { name: nome }).first()
    if (!(await fila.count())) continue
    await fila.click()
    await espera(v, 500)
    const daFila = v.locator('ul:has([data-fila]) + button', { hasText: 'Ver todos' })
    if (!(await daFila.count())) continue
    await daFila.first().click()
    await espera(v, 800)
    await v.getByRole('dialog').getByRole('button', { name: 'Ver na pasta' }).first().click()
    await espera(v, 1000)
    ok((await v.getByRole('dialog').count()) === 0, '"Ver na pasta" dentro do "Ver todos" fecha a gaveta')
    conferido = true
    break
  }
  if (!conferido) ok(false, 'há uma fila com "Ver todos" e "Ver na pasta" no cenário')

  // Teto dos conectores: abaixo do gasto pergunta antes; recusar mantém; "Desfazer" devolve.
  const t = await nova({ viewport: { width: 1440, height: 900 } })
  await entrar(t, base)
  await t.goto(`${base}#/config/conectores`)
  await espera(t, 1800)
  await t.getByRole('button', { name: /^Custo e teto/ }).click()
  await espera(t, 500)
  const teto = t.getByRole('button', { name: /^Teto de custo do mês:/ })
  const antesDoTeto = await teto.textContent()
  const aplicar = async (n) => {
    await teto.click()
    await t.getByRole('textbox', { name: 'Teto de custo do mês' }).fill(n)
    await t.getByRole('button', { name: 'Aplicar', exact: true }).click()
    await espera(t, 500)
  }
  await aplicar('1')
  await t.getByRole('dialog').getByRole('button', { name: 'Voltar', exact: true }).click()
  await espera(t, 500)
  ok((await teto.textContent()) === antesDoTeto, 'teto abaixo do gasto, recusado: o valor gravado continua')
  await aplicar('1')
  await t.getByRole('dialog').getByRole('button', { name: 'Salvar e pausar' }).click()
  await espera(t, 500)
  await t.getByRole('button', { name: 'Desfazer' }).first().click()
  await espera(t, 600)
  ok((await teto.textContent()) === antesDoTeto, 'teto: "Desfazer" devolve o valor')

  // Clientes-piloto: o aviso mostra a lista nova; "Desfazer" devolve a anterior.
  await t.goto(`${base}#/config/integrantes`)
  await espera(t, 1800)
  const pilotos = t.locator('[data-pilotos] .valor-editavel')
  const listaAntes = await pilotos.textContent()
  const marcar = async (nome) => {
    await pilotos.click()
    await t.getByRole('group', { name: 'Clientes-piloto' }).getByRole('button', { name: nome }).click()
    await t.getByRole('dialog').getByRole('button', { name: /^Pronto/ }).click()
    await espera(t, 600)
  }
  await marcar('Padaria Pão Quente ME')
  const avisoPiloto = await t.getByText(/^Clientes-piloto: /).first().textContent()
  ok(avisoPiloto.includes('Padaria'), `clientes-piloto: o aviso traz a lista nova (${avisoPiloto})`)
  await t.getByRole('button', { name: 'Desfazer' }).first().click()
  await espera(t, 600)
  ok((await pilotos.textContent()) === listaAntes, 'clientes-piloto: "Desfazer" devolve a lista')

  // Com a carteira de 200: busca, "Pronto" à vista e as fichas rolando por dentro.
  const m = await noCenario('i200')
  await m.goto(`${base}#/config/integrantes`)
  await espera(m, 2500)
  await m.locator('[data-pilotos] .valor-editavel').click()
  await espera(m, 500)
  const escolha = m.getByRole('dialog')
  const pronto = await escolha.getByRole('button', { name: /^Pronto \(200\)/ }).boundingBox()
  ok(!!pronto && pronto.y + pronto.height <= m.viewportSize().height, 'clientes-piloto com 200: "Pronto" à vista sem rolar')
  await escolha.getByLabel(/^Buscar/).fill('café central')
  await espera(m, 300)
  const achadas = await escolha.getByRole('group').getByRole('button').count()
  ok(achadas > 0 && achadas < 30, `clientes-piloto com 200: a busca reduz as fichas (${achadas})`)

  // Recentes: o caminho de um arquivo leva à pasta dele, na aba Pastas.
  await t.goto(`${base}#/arquivos/recentes`)
  await espera(t, 1800)
  const trilha = t.locator('[data-doc] button.hover\\:underline:visible').first()
  const destino = (await trilha.textContent()).split(' / ').pop()
  await trilha.click()
  await espera(t, 900)
  const atual = t.getByRole('navigation', { name: 'Pasta atual' })
  ok(t.url().includes('#/arquivos/pastas') && (await atual.count()) > 0 && (await atual.textContent()).endsWith(destino) , `Recentes: o caminho do arquivo abre a pasta dele (${destino})`)

  // "Faz sozinho" com a lista vazia: não diz "nada ligado" e logo abaixo que há atividades ligadas.
  const z = await noCenario('i0')
  await z.goto(`${base}#/config/integrantes`)
  await espera(z, 2500)
  await z.getByRole('button', { name: 'Faz sozinho', exact: true }).first().click()
  await espera(z, 500)
  const listaDele = await z.getByRole('dialog').textContent()
  ok(!(listaDele.includes('Nada ligado') && /atividades? ligadas?/.test(listaDele.split('conclui.')[1] ?? '')), '"Faz sozinho" com a lista vazia não se contradiz')

  // Um de cada no app do cliente: o singular aparece e nada sai como "1 documentos".
  const um = await noCenario('i1.app-so')
  const errados = []
  for (const r of ['inicio', 'pendencias', 'documentos', 'financeiro', 'servicos', 'empresa']) {
    await um.goto(`${base}#/app/${r}`)
    await espera(um, 2000)
    errados.push(...(await um.evaluate(() => document.body.innerText)).split('\n').filter((l) => /(^|[^\d.,/])1 (documentos|pendências|itens|pedidos|faturas|arquivos|avisos|dias|empregados|vencimentos)\b/.test(l)))
  }
  ok(errados.length === 0, `app com um de cada: nenhum plural depois de 1 (${errados.slice(0, 3).join(' | ')})`)

  // Pastas do agente: tirar todas não grava; o valor volta e o motivo aparece.
  const a = await noCenario('i3.arm-servidor')
  await a.goto(`${base}#/config/armazenamento`)
  await espera(a, 3000)
  const pastasDoAgente = a.getByRole('button', { name: /^Pastas compartilhadas de / }).first()
  if (await pastasDoAgente.count()) {
    const antesDasPastas = await pastasDoAgente.textContent()
    await pastasDoAgente.click()
    const marcadas = a.getByRole('dialog').locator('button[aria-pressed="true"]')
    for (let k = 0; k < 20 && (await marcadas.count()); k++) await marcadas.first().click()
    await a.getByRole('dialog').getByRole('button', { name: /^Pronto/ }).click()
    await espera(a, 600)
    ok((await pastasDoAgente.textContent()) === antesDasPastas && (await a.getByRole('alert').filter({ hasText: 'pelo menos uma pasta' }).count()) > 0, 'pastas do agente: desmarcar todas não grava e diz por quê')
  } else ok(false, 'o cenário tem o agente local com as pastas editáveis')

  console.log('erros', JSON.stringify([...new Set(erros)].slice(0, 5)))
  console.log(falhas || erros.length ? `${falhas} falha(s), ${erros.length} erro(s) de página ou de console` : 'tudo certo')
  process.exitCode = falhas || erros.length ? 1 : 0
  await b.close()
})()

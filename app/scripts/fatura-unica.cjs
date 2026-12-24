// Uma fatura, um número. Para cada cobrança da demonstração, abre a fatura no Financeiro do escritório e a mesma
// fatura no app do cliente, e compara valor, vencimento, situação, linhas e parcelas. Confere também o Início do app,
// a ficha do cliente e os textos de exemplo que citam o valor de uma fatura, e que o "já paguei" e a contestação
// feitos no app chegam na fatura do Financeiro. Depois troca o que o escritório contratou no painel Demonstração
// (só BPO, só contabilidade, os dois) e confere que nada do pacote que ele não tem aparece no Financeiro nem no app,
// que as abas dão a mesma receita, e que voltar ao cenário devolve o que a pessoa tinha feito. Por fim, numa conta à
// parte, põe centavos na fatura, na parcela e no contrato e confere que o valor exato chega a tudo o que o cliente lê.
// Uso: app servido em URL_APP (padrão http://localhost:6100/) e node scripts/fatura-unica.cjs <pasta-das-capturas>
const { chromium } = require('playwright')
const { readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { entrar } = require('./lib/entrar.cjs')

const out = process.argv[2] || '.'
const base = process.env.URL_APP || 'http://localhost:6100/'
const T = 'heild:banco:esc-andrade:'
let falhas = 0
const ok = (certo, m) => {
  if (!certo) falhas++
  console.log(`${certo ? 'ok   ' : 'FALHA'} ${m}`)
}

/** Quem vê o financeiro no app de cada cliente (ambiente/clientes.ts). */
const PESSOA = { c1: 'Rita Campos', c2: 'João Batista', c3: 'Sérgio Prates', c4: 'Dra. Lívia Mendes', c5: 'Otávio Rocha', c8: 'Rogério Almeida', c9: 'Beatriz Forma', c10: 'Wagner Lima' }
/** A mesma situação, com a palavra de cada lado. */
const NO_APP = { 'aguardando confirmação': 'pagamento informado' }
/** Os textos de exemplo que citam o valor de uma fatura, e a fatura que citam. */
const TEXTOS = [
  ['exemplo.ts', /fatura de novembro da Loja Bela Vista \((R\$ [\d.,]+\d)/, 'cb-c3-11'],
  ['simulacao.ts', /Loja Bela Vista \((R\$ [\d.,]+\d)/, 'cb-c3-11'],
]

/** Valores que são da empresa do cliente com os clientes dela, não da fatura do escritório. */
const DO_CLIENTE = [['exemplo.ts', /Seis boletos vencem até sexta/]]

const numero = (s) => Number(s.replace(/[^\d,]/g, '').replace(',', '.'))
const reais = (s) => (s.match(/R\$\s?[\d.]+(?:,\d{2})?/g) ?? []).map(numero)
const tabela = (p, t) => p.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]'), T + t)
/** O que o valor exato vira na tela: "R$ 6.116,60". */
const exato = (v) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
const limpo = (s) => s.replace(/\s+/g, ' ')
/** Os valores sem centavos de um texto. */
const semCentavos = (s) => limpo(s).match(/R\$ ?\d[\d.]*(?![\d.]*,\d{2})(?![\d.])/g) ?? []
const curta = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`

async function noFinanceiro(p, id) {
  await p.goto(`${base}#/financeiro/cobranca?fatura=${id}`)
  const g = p.getByRole('dialog').first()
  await g.getByText('Linhas (uma cobrança').waitFor()
  await p.waitForTimeout(300)
  return (await g.innerText()).replace(/\s+/g, ' ')
}

async function noApp(p, cliente, tela = 'financeiro', pessoa = PESSOA[cliente]) {
  await p.goto(`${base}#/app/${tela}`)
  await p.waitForTimeout(300)
  // Com o app já aberto: ao montar, ele regrava a sessão de quem estava antes.
  await p.evaluate(([nome, cliente]) => {
    localStorage.setItem('ui-lab:s10:sessao', nome)
    localStorage.setItem(`ui-lab:s10:empresa:${nome}`, JSON.stringify(cliente))
  }, [pessoa, cliente])
  await p.reload()
  if (tela !== 'financeiro') return p.waitForTimeout(1500)
  await p.getByRole('button', { name: 'Todas', exact: true }).click()
  await p.waitForTimeout(300)
}

/** Cada fatura, no Financeiro e no app do cliente: valor, vencimento, situação e linhas. */
async function comparar(p, cobrancas, escritorio, depois) {
  for (const cliente of Object.keys(PESSOA)) {
    await noApp(p, cliente)
    const minhas = cobrancas.filter((c) => c.cliente_id === cliente)
    const blocos = await p.locator('[id^="fatura-"]').evaluateAll((xs) => Object.fromEntries(xs.map((x) => [x.id.replace('fatura-', ''), x.innerText.replace(/\s+/g, ' ')])))
    ok(Object.keys(blocos).length === minhas.length, `${cliente}: ${minhas.length} no Financeiro, ${Object.keys(blocos).length} no app`)
    for (const c of minhas) {
      const la = escritorio[c.id]
      const aqui = blocos[c.id] ?? ''
      const total = reais(aqui)[0]
      const situacao = ['aguardando confirmação', 'a vencer', 'vencida', 'em acordo', 'paga em parte', 'paga', 'cancelada'].find((s) => la.includes(s))
      const linhas = c.linhas.every((l) => reais(la).includes(l.valor) && reais(aqui).includes(l.valor) && la.includes(l.descricao) && aqui.includes(l.descricao))
      const difere = [
        total !== c.valor || !reais(la).includes(total) ? `valor (app ${total}, Financeiro ${reais(la)[0]})` : '',
        !aqui.includes(curta(c.vencimento)) || !la.includes(curta(c.vencimento)) ? 'vencimento' : '',
        !aqui.includes(NO_APP[situacao] ?? situacao) ? `situação (${situacao})` : '',
        linhas ? '' : 'linhas',
      ].filter(Boolean)
      ok(!difere.length, `${c.numero}: ${difere.length ? `diverge em ${difere.join(', ')} · app: ${aqui.slice(0, 160)}` : `R$ ${total} dos dois lados, ${NO_APP[situacao] ?? situacao}`}`)
    }
    await depois?.(cliente, blocos)
  }
}

/** O que cada escritório vende, e o que não pode aparecer no Financeiro nem no app dele. */
const CENARIOS = {
  'só BPO': { receita: 9_220, faturas: 6, proibido: /honor[áa]rio cont[áa]bil|13º honorário|13º dos clientes|Integra Contador|Societ[áa]rio|\bFiscal\b|\bDP\b|Metal[úu]rgica|Rota Sul|Caf[ée] Central|Carlos Menezes|notas acima da faixa|carteira só nos totais/i, servico: (x) => x === 'bpo_financeiro' },
  'só contabilidade': { receita: 198_400, faturas: 5, proibido: /\bBPO\b|Mercado Bom Pre|Studio Forma|AutoPe[çc]as Rota/, servico: (x) => x !== 'bpo_financeiro' },
  'os dois': { receita: 207_620, faturas: 8, proibido: null, servico: () => true },
}

/** Troca o escritório no painel Demonstração, como a pessoa faz. */
async function trocar(p, nome) {
  await p.goto(`${base}#/inicio/visao`)
  await p.waitForTimeout(500)
  await p.keyboard.press('Control+Shift+D')
  await p.getByRole('button', { name: /Demonstração/ }).first().click()
  const pacote = p.getByRole('switch', { name: /Pacote BPO ligado/ })
  await pacote.waitFor()
  await p.getByRole('radio', { name: nome === 'só BPO' ? 'Só BPO' : 'Contábil com BPO' }).click()
  const ligar = nome !== 'só contabilidade'
  if (((await pacote.getAttribute('aria-checked')) === 'true') !== ligar) await pacote.click()
  await p.waitForTimeout(500)
  await p.keyboard.press('Escape')
  await p.keyboard.press('Control+Shift+D')
  await p.waitForTimeout(300)
}

const ABAS = ['visao', 'contratos', 'cobranca', 'pagar', 'conciliacao', 'caixa', 'resultado']

async function conferirCenario(p, nome) {
  const { receita, faturas, proibido, servico } = CENARIOS[nome]
  const sobra = (onde, texto) => proibido && ok(!proibido.test(texto), `${nome}, ${onde}: nada do que o escritório não vende${proibido.test(texto) ? ` (achei "${texto.match(proibido)[0]}")` : ''}`)
  for (const aba of ABAS) {
    await p.goto(`${base}#/financeiro/${aba}`)
    await p.waitForTimeout(900)
    const texto = await p.evaluate(() => (document.querySelector('main') ?? document.body).innerText)
    sobra(aba, texto)
    if (['visao', 'contratos', 'resultado'].includes(aba)) ok(reais(texto)[0] === receita, `${nome}, ${aba}: receita de ${reais(texto)[0]} por mês (esperado ${receita})`)
    if (aba === 'resultado') ok(new RegExp(`Total\\s+R\\$\\s${receita.toLocaleString('pt-BR').replace('.', '\\.')}`).test(texto), `${nome}: a DRE soma a mesma receita`)
    await p.screenshot({ path: `${out}/${nome.replace(/ /g, '-').replace('ó', 'o')}-${aba}.png` })
  }
  const itens = await tabela(p, 'item_contrato')
  ok(itens.length && itens.every((i) => servico(i.servico)), `${nome}: ${itens.length} itens de contrato, todos do que o escritório vende`)
  const cobrancas = await tabela(p, 'cobranca')
  ok(cobrancas.filter((c) => c.competencia === '2026-11').length === faturas, `${nome}: ${cobrancas.filter((c) => c.competencia === '2026-11').length} faturas em novembro (esperado ${faturas})`)
  ok(cobrancas.every((c) => +c.linhas.reduce((s, l) => s + l.valor, 0).toFixed(2) === c.valor), `${nome}: o valor de cada fatura é a soma das linhas`)
  const la = {}
  for (const c of cobrancas) {
    la[c.id] = await noFinanceiro(p, c.id)
    if (proibido?.test(la[c.id])) sobra(c.numero, la[c.id])
  }
  await comparar(p, cobrancas, la, async (cliente) => sobra(`app de ${PESSOA[cliente]}`, await p.locator('main').last().innerText()))
}

/** O valor é o exato, com os centavos, em tudo o que o cliente lê (e na fatura e no contrato de quem cobra). */
async function conferirCentavos(b) {
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' })).newPage()
  p.on('pageerror', (e) => ok(false, `centavos: erro de página ${e.message}`))
  await entrar(p, base)
  await p.goto(`${base}#/financeiro/cobranca`)
  await p.waitForTimeout(1200)
  // A demonstração tem quase tudo em reais inteiros: 60 centavos a mais bastam para um arredondamento aparecer.
  await p.goto(`${base}favicon.svg`)
  await p.evaluate((T) => {
    const mudar = (t, f) => localStorage.setItem(T + t, JSON.stringify(JSON.parse(localStorage.getItem(T + t)).map(f)))
    const mais = (v) => +(v + 0.6).toFixed(2)
    const naPrimeira = (linhas) => linhas.map((l, i) => (i ? l : { ...l, valor: mais(l.valor) }))
    mudar('cobranca', (c) => (['cb-c3-11', 'cb-c2-10'].includes(c.id) ? { ...c, valor: mais(c.valor), linhas: naPrimeira(c.linhas), ...(c.id === 'cb-c3-11' ? { vencimento: '2026-11-05' } : {}) } : c)) // vencida há 13 dias: já cabe a cobrança firme
    mudar('parcela', (x) => (x.id === 'pc-c2-10-2' ? { ...x, valor: mais(x.valor) } : x))
    let feito = false
    const doContrato = JSON.parse(localStorage.getItem(T + 'contrato_honorarios')).find((c) => c.cliente_id === 'c3').id
    mudar('item_contrato', (i) => (i.contrato_id === doContrato && !i.vigente_ate && !feito ? ((feito = true), { ...i, valor: mais(i.valor) }) : i))
  }, T)
  const jaHavia = new Set((await tabela(p, 'mensagem')).map((m) => m.id))
  const fatura = (await tabela(p, 'cobranca')).find((c) => c.id === 'cb-c3-11')
  const parcela = (await tabela(p, 'parcela')).find((x) => x.id === 'pc-c2-10-2')
  const tem = (onde, texto, valor) => {
    const falta = semCentavos(texto)
    ok(limpo(texto).includes(exato(valor)) && !falta.length, `centavos, ${onde}: ${exato(valor)}${falta.length ? ` (sem centavos: ${falta.slice(0, 3).join(', ')})` : ''}`)
  }

  await noApp(p, 'c3', 'inicio')
  tem('Início do app', await p.locator('main').last().innerText(), fatura.valor)
  await noApp(p, 'c3')
  const daLoja = p.locator('[id="fatura-cb-c3-11"]')
  tem('fatura no app', await daLoja.innerText(), fatura.valor)
  ok(!semCentavos(await p.locator('main').last().innerText()).length, 'centavos: nenhum valor arredondado em Pagamentos do escritório')
  await daLoja.getByRole('button', { name: 'Pagar' }).click()
  const via = p.getByRole('dialog').last()
  const [, multa, juros, total] = reais(await via.innerText())
  ok(total === +(fatura.valor + multa + juros).toFixed(2), `centavos, 2ª via no app: ${fatura.valor} + ${multa} + ${juros} = ${total}`)
  for (const meio of ['Pix', 'Boleto']) {
    await via.getByRole('radio', { name: meio }).or(via.getByRole('tab', { name: meio })).or(via.getByRole('button', { name: meio, exact: true })).first().click()
    tem(`${meio} da 2ª via`, await via.innerText(), total)
  }
  await p.screenshot({ path: `${out}/centavos-segunda-via.png` })
  await p.keyboard.press('Escape')

  await noApp(p, 'c2')
  const daPadaria = p.locator('[id="fatura-cb-c2-10"]')
  tem('parcela do acordo no app', await daPadaria.innerText(), parcela.valor)
  await daPadaria.getByRole('button', { name: 'Já paguei' }).click()
  await p.waitForTimeout(400)
  await noFinanceiro(p, 'cb-c2-10')
  await p.getByRole('button', { name: 'Confirmar pelo extrato' }).click()
  const recibo = p.getByRole('dialog').filter({ has: p.getByRole('button', { name: 'Confirmar e enviar' }) }).last()
  tem('recibo da parcela', await recibo.innerText(), parcela.valor)
  await recibo.getByRole('button', { name: 'Confirmar e enviar' }).click()
  await p.waitForTimeout(900)

  // A cobrança: o cartão que a pessoa aprova e a mensagem que o cliente recebe.
  tem('fatura no Financeiro', await noFinanceiro(p, 'cb-c3-11'), fatura.valor)
  await p.getByRole('button', { name: 'Ações da fatura' }).click()
  await p.getByRole('menuitem', { name: /Mandar a cobrança firme/ }).click()
  await p.waitForTimeout(600)
  await p.goto(`${base}#/financeiro/cobranca?aprovacoes=todas`)
  const cartao = p.locator('[id^="aprovacao-"]').filter({ hasText: 'Mandar a cobrança firme' }).first()
  await cartao.waitFor()
  tem('cartão de cobrança', await cartao.innerText(), fatura.valor)
  await p.screenshot({ path: `${out}/centavos-cartao.png` })
  await cartao.getByRole('button', { name: /^Aprovar/ }).click()
  await p.waitForTimeout(900)
  const novas = (await tabela(p, 'mensagem')).filter((m) => m.direcao === 'saida' && !jaHavia.has(m.id)).map((m) => limpo(JSON.stringify([m.corpo, m.extras?.item])))
  tem('mensagem do recibo', novas.find((m) => /Recebemos o pagamento/.test(m)) ?? '', parcela.valor)
  tem('mensagem de cobrança', novas.find((m) => /segue em aberto/.test(m)) ?? '', fatura.valor)

  // O titular lê a cobrança na conversa e no sino do app; quem é do RH não vê honorário nem pelo endereço.
  await noApp(p, 'c3', 'conversa/financeiro_escritorio')
  tem('conversa no app', await p.locator('[data-cobranca-envio]').last().innerText().catch(() => ''), fatura.valor)
  await p.screenshot({ path: `${out}/centavos-conversa-no-app.png` })
  await noApp(p, 'c3', 'avisos')
  ok(/A fatura de nov\/26 segue em aberto/.test(await p.locator('main').last().innerText()), 'o sino do app traz a cobrança')
  await noApp(p, 'c3', 'conversa/financeiro_escritorio', 'Ana Prates')
  const doRh = await p.locator('main').last().innerText()
  ok(/Departamento Pessoal/.test(doRh) && !/segue em aberto|assistente do Financeiro|R\$/.test(doRh), 'o RH do cliente não vê a conversa do Financeiro')

  const contrato = (await tabela(p, 'contrato_honorarios')).find((c) => c.cliente_id === 'c3')
  const mensal = +(await tabela(p, 'item_contrato')).filter((i) => i.contrato_id === contrato.id && !i.vigente_ate).reduce((s, i) => s + i.valor, 0).toFixed(2)
  await p.goto(`${base}#/financeiro/contratos`)
  await p.waitForTimeout(900)
  ok(limpo(await p.locator('main').last().innerText()).includes(exato(mensal)), `centavos, lista de contratos: ${exato(mensal)}`)
  await p.context().close()
}

;(async () => {
  const b = await chromium.launch()
  await conferirCentavos(b)
  if (process.env.SO_CENTAVOS) {
    await b.close()
    process.exit(falhas ? 1 : 0)
  }
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' })).newPage()
  const erros = []
  p.on('pageerror', (e) => erros.push(e.message))
  await entrar(p, base)
  // A semente do Financeiro entra no banco na primeira abertura.
  await p.goto(`${base}#/financeiro/cobranca`)
  await p.waitForTimeout(1200)
  const cobrancas = await tabela(p, 'cobranca')
  ok(cobrancas.length >= 12, `${cobrancas.length} cobranças na demonstração`)
  ok(cobrancas.every((c) => PESSOA[c.cliente_id]), 'todo cliente com fatura tem alguém no app para conferir')

  const escritorio = {}
  for (const c of cobrancas) escritorio[c.id] = await noFinanceiro(p, c.id)
  await p.screenshot({ path: `${out}/fatura-no-financeiro.png` })

  await comparar(p, cobrancas, escritorio, async (cliente, blocos) => {
    if (cliente === 'c2') {
      const parcelas = (await tabela(p, 'parcela')).filter((x) => x.cobranca_id === 'cb-c2-10')
      ok(parcelas.length === 2 && parcelas.every((x) => reais(blocos['cb-c2-10']).includes(x.valor) && reais(escritorio['cb-c2-10']).includes(x.valor)), 'as parcelas do acordo da Padaria são as mesmas')
      await p.locator('[id="fatura-cb-c2-10"]').scrollIntoViewIfNeeded()
      await p.screenshot({ path: `${out}/fatura-acordo-no-app.png` })
    }
  })

  // O Início do app pede o que falta pagar: a fatura toda ou a parcela que vence.
  await noApp(p, 'c3', 'inicio')
  ok(/Fatura nov\/26\s+R\$\s6\.116,00 · venceu 15\/11/.test(await p.locator('body').innerText()), 'Início do app: a fatura vencida da Loja, com o valor do Financeiro')
  await p.screenshot({ path: `${out}/fatura-no-inicio.png` })

  // A ficha do cliente (escritório).
  await p.goto(`${base}#/painel/societario?cliente=c3&ficha=c3`)
  await p.reload()
  const aba = p.getByRole('tab', { name: 'Relação' }).or(p.getByRole('button', { name: 'Relação' }))
  await aba.first().click()
  await p.waitForTimeout(400)
  const relacao = await p.getByRole('region', { name: 'Resumo da relação' }).innerText()
  ok(/nov\/26 · R\$\s6\.116/.test(relacao) && /vencida há 3 d/.test(relacao) && /R\$\s5\.780/.test(relacao), 'ficha do cliente: a fatura vencida e o contrato, com os valores do Financeiro')
  await p.screenshot({ path: `${out}/fatura-na-ficha.png` })

  // Textos de exemplo que citam o valor de uma fatura.
  const pasta = join(__dirname, '../src/dados')
  for (const [arquivo, re, id] of TEXTOS) {
    const m = readFileSync(join(pasta, arquivo), 'utf8').match(re)
    ok(m && numero(m[1]) === cobrancas.find((c) => c.id === id).valor, `${arquivo}: o texto cita ${m?.[1] ?? 'nada'}, o valor da fatura`)
  }
  for (const f of readdirSync(pasta).filter((f) => f.endsWith('.ts')))
    readFileSync(join(pasta, f), 'utf8').split('\n').forEach((l, i) => {
      if (/(fatura|honor[áa]rio vencido|2ª via|boleto)[^'`]{0,80}R\$ ?\d/i.test(l) && ![...TEXTOS, ...DO_CLIENTE].some(([a, re]) => a === f && re.test(l))) ok(false, `${f}:${i + 1} cita valor de fatura e não está em TEXTOS`)
    })

  // O que o cliente faz no app chega na fatura do Financeiro.
  await noApp(p, 'c1')
  const daRita = p.locator('[id="fatura-cb-c1-11"]')
  await daRita.getByRole('button', { name: 'Já paguei' }).click()
  await p.waitForTimeout(400)
  ok(/pagamento informado/.test(await daRita.innerText()), 'app: "já paguei" muda a fatura para pagamento informado')
  let la = await noFinanceiro(p, 'cb-c1-11')
  ok(/aguardando confirmação/.test(la) && /Rita Campos tocou em "já paguei"/.test(la) && /Confirmar pelo extrato/.test(la), 'Financeiro: a mesma fatura aguarda confirmação, com quem informou')
  await p.screenshot({ path: `${out}/informado-no-financeiro.png` })

  await noApp(p, 'c3')
  const doSergio = p.locator('[id="fatura-cb-c3-11"]')
  await doSergio.getByRole('button', { name: 'Pagar' }).click()
  const via = reais(await p.getByRole('dialog').last().innerText())
  const cb = cobrancas.find((c) => c.id === 'cb-c3-11')
  ok(via[0] === cb.valor && via[3] === +(via[0] + via[1] + via[2]).toFixed(2), `app: a 2ª via parte do valor da fatura (${via.slice(0, 4).join(' + ')})`)
  await p.keyboard.press('Escape')
  await doSergio.getByRole('button', { name: 'Contestar' }).click()
  await p.getByLabel('Motivo').fill('As 48 notas acima da faixa não foram combinadas')
  await p.getByRole('button', { name: 'Enviar contestação' }).click()
  await p.waitForTimeout(500)
  const contestada = (await doSergio.innerText()).replace(/\s+/g, ' ')
  ok(/a cobrança desta fatura inteira fica parada até o escritório responder/.test(contestada) && /As 48 notas acima da faixa/.test(contestada) && !/Pausa parcial|em espera|responde até/.test(contestada), 'app: a contestação para a cobrança da fatura inteira, sem prazo que a encerre')
  ok(!(await doSergio.getByRole('button', { name: 'Contestar' }).count()), 'app: enquanto espera a resposta, não contesta de novo')
  await p.screenshot({ path: `${out}/contestada-no-app.png` })
  la = await noFinanceiro(p, 'cb-c3-11')
  ok(/régua pausada até a gestão responder/.test(la) && /Régua pausada: contestada pelo cliente/.test(la) && /escreveu: “As 48 notas/.test(la) && /Sérgio Prates contestou pelo app/.test(la), 'Financeiro: a régua da mesma fatura parou, com o que o cliente escreveu')
  const gravada = (await tabela(p, 'cobranca')).find((c) => c.id === 'cb-c3-11')
  ok(gravada.contestacao?.em === '2026-11-18' && gravada.contestacao.motivo.startsWith('As 48 notas') && !gravada.regua_pausada_ate, 'a contestação é dado próprio (data e motivo), e a pausa não tem data')
  await p.getByRole('button', { name: 'Ações da fatura' }).click()
  const parados = await p.getByRole('menuitem').filter({ hasText: 'espera a resposta da gestão' }).allInnerTexts()
  ok(['Retomar a régua', 'cobrança firme', 'Aviso formal', 'Pausa parcial'].every((a) => parados.some((t) => t.includes(a))), 'nem retomar a régua nem mandar cobrança enquanto a gestão não responde')
  await p.keyboard.press('Escape')
  // A 2ª via do Financeiro, para a mesma data, dá o mesmo total.
  await p.getByRole('button', { name: 'Ações da fatura' }).click()
  await p.getByRole('menuitem', { name: '2ª via atualizada' }).click()
  await p.getByLabel('Pagar em').selectOption('2026-11-21')
  await p.waitForTimeout(300)
  ok(reais(await p.getByRole('dialog').last().innerText()).includes(via[3]), `2ª via para 21/11: ${via[3]} dos dois lados`)

  // O pagamento não encerra a contestação; e, aceita numa fatura já paga, falta o desfecho.
  const mudar = (patch) => p.evaluate(([k, patch]) => localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k)).map((c) => (c.id === 'cb-c3-11' ? { ...c, ...patch, contestacao: { ...c.contestacao, ...patch.contestacao } } : c)))), [`${T}cobranca`, patch])
  const visao = async () => {
    await p.goto(`${base}#/financeiro/visao`)
    await p.reload()
    await p.waitForTimeout(900)
    return (await p.locator('main').last().innerText()).replace(/\s+/g, ' ')
  }
  ok(/Loja Bela Vista Eireli contestou a fatura de nov\/26 contestada hoje · próximo lembrete em 21\/11/.test(await visao()), 'Visão geral: a contestação pede resposta, com o próximo lembrete')
  for (const [em, dias, proximo] of [['2026-11-14', 4, '21/11'], ['2026-11-08', 10, '23/11'], ['2026-10-19', 30, '03/12']]) {
    await mudar({ contestacao: { em } })
    ok(new RegExp(`sem resposta há ${dias} dias · próximo lembrete em ${proximo}`).test(await visao()), `sem resposta há ${dias} dias: o próximo lembrete à gestão é em ${proximo}`)
  }
  await mudar({ contestacao: { em: '2026-11-18' } })
  await p.reload()
  await noFinanceiro(p, 'cb-c3-11')
  await p.getByRole('button', { name: 'Ações da fatura' }).click()
  await p.getByRole('menuitem', { name: 'Registrar pagamento fora do provedor' }).click()
  await p.getByRole('button', { name: 'Anexar' }).click()
  await p.getByRole('button', { name: 'Dar baixa' }).click()
  await p.getByRole('button', { name: 'Registrar e enviar' }).click()
  await p.waitForTimeout(900)
  la = await noFinanceiro(p, 'cb-c3-11')
  ok(/paga/.test(la) && /o pagamento não encerra\. Em 18\/11/.test(la), 'Financeiro: paga por inteiro, a contestação continua sem resposta')
  await p.screenshot({ path: `${out}/contestada-e-paga.png` })
  ok((await tabela(p, 'cobranca')).find((c) => c.id === 'cb-c3-11').situacao === 'paga', 'a baixa fechou a fatura')
  await noApp(p, 'c3')
  ok(/O pagamento não encerra a contestação/.test(await doSergio.innerText()), 'app: paga, a contestação continua em análise')
  await mudar({ contestacao: { aceita_em: '2026-11-18' } })
  ok(/contestação aceita da fatura de nov\/26, já paga .*falta registrar: devolvido, abatido na próxima ou mantido/.test(await visao()), 'aceita numa fatura já paga: pendência aberta até registrar o desfecho')
  await p.screenshot({ path: `${out}/desfecho-pendente.png` })
  await mudar({ contestacao: { desfecho: 'abatido' } })
  ok(!/contestação aceita da fatura/.test(await visao()), 'com o desfecho registrado, a pendência fecha')

  // Cartão de cobrança pronto antes da contestação: ela o tira da fila (central, sino e conversa), e o clique atrasado não faz nada.
  const daLoja = (patch) => p.evaluate(([k, patch]) => localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k)).map((c) => (c.id === 'cb-c3-11' ? { ...c, ...patch } : c)))), [`${T}cobranca`, patch])
  const paga = (await tabela(p, 'cobranca')).find((c) => c.id === 'cb-c3-11')
  await daLoja({ situacao: 'emitida', vencimento: '2026-11-05', contestacao: null })
  await p.reload()
  await noFinanceiro(p, 'cb-c3-11')
  await p.getByRole('button', { name: 'Ações da fatura' }).click()
  await p.getByRole('menuitem', { name: /Mandar a cobrança firme/ }).click()
  await p.waitForTimeout(600)
  const naCentral = async () => Number((await p.locator('[aria-label^="Aprovações ("]').first().getAttribute('aria-label')).match(/\d+/)[0])
  const noTime = async () => {
    await p.goto(`${base}#/inicio/time`)
    await p.locator('main').getByText('Financeiro do escritório', { exact: true }).first().click()
    await p.locator('main').getByText('Mandar a cobrança firme').first().waitFor()
    await p.waitForTimeout(500)
  }
  const noSino = async () => {
    await p.getByRole('button', { name: /[Nn]otificaç/ }).first().click()
    const aviso = p.getByRole('dialog').last().locator('li').filter({ hasText: 'Mandar a cobrança firme' }).last()
    await aviso.waitFor()
    const botoes = await aviso.getByRole('button', { name: 'Ver e aprovar' }).count()
    await p.screenshot({ path: `${out}/firme-sino-${botoes}.png` })
    await p.keyboard.press('Escape')
    await p.waitForTimeout(400)
    return botoes
  }
  await noTime()
  const pendentes = await naCentral()
  const firme = p.locator('main [data-cartao-pendente]').filter({ hasText: 'Mandar a cobrança firme' })
  ok((await firme.getByRole('button', { name: /^Aprovar/ }).count()) === 1 && (await noSino()) === 1, 'cartão de cobrança pronto: espera decisão na conversa e no sino')
  // O clique de uma conversa que ficou aberta: guarda a ação do botão de agora, para usar depois.
  await firme.getByRole('button', { name: /^Aprovar/ }).evaluate((x) => (window.__clique = x[Object.keys(x).find((k) => k.startsWith('__reactProps'))].onClick))
  const idFirme = (await tabela(p, 'cartao_aprovacao')).find((c) => c.argumentos?.tipo === 'regua_firme' && c.status === 'pendente').id
  await noFinanceiro(p, 'cb-c3-11')
  await p.getByRole('button', { name: 'Ações da fatura' }).click()
  await p.getByRole('menuitem', { name: /Pausar a régua/ }).click()
  await p.getByLabel('O que o cliente contestou').fill('Já conversei com a Marina')
  await p.getByRole('button', { name: 'Pausar', exact: true }).click()
  await p.getByRole('button', { name: 'Pausar e avisar' }).click()
  await p.waitForTimeout(900)
  la = await noFinanceiro(p, 'cb-c3-11')
  ok(/Cartão cancelado, o cliente contestou a fatura: Mandar a cobrança firme/.test(la), 'contestada pelo Financeiro: o cancelamento do cartão fica no histórico da fatura')
  ok((await naCentral()) === pendentes - 1, `central de aprovações: de ${pendentes} para ${pendentes - 1}`)
  const enviadas = async () => (await tabela(p, 'mensagem')).length
  const antesDoClique = await enviadas()
  await p.evaluate(() => window.__clique())
  await p.getByText('Cancelado: o cliente contestou a fatura.').first().waitFor({ timeout: 5000 }).catch(() => {})
  ok((await p.getByText('Cancelado: o cliente contestou a fatura.').count()) > 0 && (await enviadas()) === antesDoClique && (await tabela(p, 'cartao_aprovacao')).find((c) => c.id === idFirme).status === 'cancelado', 'o clique atrasado é recusado com o motivo, e nada é enviado')
  await p.goto(`${base}#/inicio/visao`)
  await p.reload()
  await p.waitForTimeout(1200)
  ok((await noSino()) === 0, 'sino: o aviso do cartão cancelado não leva a aprovar')
  await noTime()
  const encerrado = p.locator('main').getByText('Cancelado: o cliente contestou a fatura', { exact: true })
  ok((await encerrado.count()) === 1 && !(await firme.count()), 'conversa do integrante: o motivo no lugar dos botões')
  await encerrado.scrollIntoViewIfNeeded()
  await p.screenshot({ path: `${out}/cartao-firme-cancelado.png` })
  await daLoja(paga)
  await p.reload()

  // No acordo, o cliente paga a parcela: confirmar baixa a parcela, e a fatura fecha porque era a última.
  await noApp(p, 'c2')
  const doJoao = p.locator('[id="fatura-cb-c2-10"]')
  await doJoao.getByRole('button', { name: 'Já paguei' }).click()
  await p.waitForTimeout(400)
  const informado = (await tabela(p, 'recebimento')).find((r) => r.parcela_id === 'pc-c2-10-2')
  ok(informado?.valor === 1675 && informado.situacao === 'informado', `acordo: o cliente informou a parcela (${informado?.valor}), e não a fatura toda`)
  la = await noFinanceiro(p, 'cb-c2-10')
  await p.getByRole('button', { name: 'Confirmar pelo extrato' }).click()
  const previa = p.getByRole('dialog').filter({ has: p.getByRole('button', { name: 'Confirmar e enviar' }) }).last()
  ok(reais(await previa.innerText()).includes(1675), 'o recibo que vai ao cliente é o da parcela')
  await previa.getByRole('button', { name: 'Confirmar e enviar' }).click()
  await p.waitForTimeout(900)
  const [parcelas, faturas] = [await tabela(p, 'parcela'), await tabela(p, 'cobranca')]
  ok(parcelas.find((x) => x.id === 'pc-c2-10-2').situacao === 'paga' && faturas.find((x) => x.id === 'cb-c2-10').situacao === 'paga', 'confirmada no extrato: parcela paga e fatura fechada')

  // O que o escritório contratou, na origem. O que foi feito até aqui volta quando a pessoa volta ao cenário.
  const antes = JSON.stringify(await tabela(p, 'cobranca'))
  for (const nome of ['só BPO', 'só contabilidade']) {
    await trocar(p, nome)
    await conferirCenario(p, nome)
  }
  await trocar(p, 'os dois')
  const ordem = (t) => JSON.stringify(JSON.parse(t).sort((a, b) => a.id.localeCompare(b.id)).map((c) => ({ ...c, atualizado_em: '', versao_registro: 0 })))
  ok(ordem(JSON.stringify(await tabela(p, 'cobranca'))) === ordem(antes), 'voltar ao escritório completo devolve as faturas como estavam, com a contestação e as baixas')
  await conferirCenario(p, 'os dois')

  ok(!erros.length, `sem erro de página${erros.length ? ': ' + erros[0] : ''}`)
  await b.close()
  console.log(falhas ? `${falhas} falha(s)` : 'Tudo certo.')
  process.exit(falhas ? 1 : 0)
})()

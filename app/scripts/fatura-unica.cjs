// Uma fatura, um número. Para cada cobrança da demonstração, abre a fatura no Financeiro do escritório e a mesma
// fatura no app do cliente, e compara valor, vencimento, situação, linhas e parcelas. Confere também o Início do app,
// a ficha do cliente e os textos de exemplo que citam o valor de uma fatura, e que o "já paguei" e a contestação
// feitos no app chegam na fatura do Financeiro.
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
const curta = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`

async function noFinanceiro(p, id) {
  await p.goto(`${base}#/financeiro/cobranca?fatura=${id}`)
  const g = p.getByRole('dialog').first()
  await g.getByText('Linhas (uma cobrança').waitFor()
  await p.waitForTimeout(300)
  return (await g.innerText()).replace(/\s+/g, ' ')
}

async function noApp(p, cliente, tela = 'financeiro') {
  await p.goto(`${base}#/app/${tela}`)
  await p.waitForTimeout(300)
  // Com o app já aberto: ao montar, ele regrava a sessão de quem estava antes.
  await p.evaluate(([nome, cliente]) => {
    localStorage.setItem('ui-lab:s10:sessao', nome)
    localStorage.setItem(`ui-lab:s10:empresa:${nome}`, JSON.stringify(cliente))
  }, [PESSOA[cliente], cliente])
  await p.reload()
  if (tela !== 'financeiro') return p.waitForTimeout(1500)
  await p.getByRole('button', { name: 'Todas', exact: true }).click()
  await p.waitForTimeout(300)
}

;(async () => {
  const b = await chromium.launch()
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
    if (cliente === 'c2') {
      const parcelas = (await tabela(p, 'parcela')).filter((x) => x.cobranca_id === 'cb-c2-10')
      ok(parcelas.length === 2 && parcelas.every((x) => reais(blocos['cb-c2-10']).includes(x.valor) && reais(escritorio['cb-c2-10']).includes(x.valor)), 'as parcelas do acordo da Padaria são as mesmas')
      await p.locator('[id="fatura-cb-c2-10"]').scrollIntoViewIfNeeded()
      await p.screenshot({ path: `${out}/fatura-acordo-no-app.png` })
    }
  }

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
  ok(/As 48 notas acima da faixa/.test(await doSergio.innerText()), 'app: a contestação aparece na fatura')
  await p.screenshot({ path: `${out}/contestada-no-app.png` })
  la = await noFinanceiro(p, 'cb-c3-11')
  ok(/Régua pausada: contestação: As 48 notas/.test(la) && /Sérgio Prates contestou pelo app/.test(la), 'Financeiro: a régua da mesma fatura parou, com o motivo')
  // A 2ª via do Financeiro, para a mesma data, dá o mesmo total.
  await p.getByRole('button', { name: 'Ações da fatura' }).click()
  await p.getByRole('menuitem', { name: '2ª via atualizada' }).click()
  await p.getByLabel('Pagar em').selectOption('2026-11-21')
  await p.waitForTimeout(300)
  ok(reais(await p.getByRole('dialog').last().innerText()).includes(via[3]), `2ª via para 21/11: ${via[3]} dos dois lados`)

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

  ok(!erros.length, `sem erro de página${erros.length ? ': ' + erros[0] : ''}`)
  await b.close()
  console.log(falhas ? `${falhas} falha(s)` : 'Tudo certo.')
  process.exit(falhas ? 1 : 0)
})()

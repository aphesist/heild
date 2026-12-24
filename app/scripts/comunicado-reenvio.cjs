// Prova do reenvio de comunicado por e-mail: quem já recebeu fica gravado e fora do próximo, também depois de recarregar.
//
// Uso: URL_APP=http://localhost:6100/ node scripts/comunicado-reenvio.cjs [pasta das capturas]
const { chromium } = require('playwright')
const { entrar } = require('./lib/entrar.cjs')

const base = process.env.URL_APP || 'http://localhost:6100/'
const pasta = process.argv[2]
let falhas = 0
const ok = (r, m) => {
  if (!r) falhas++
  console.log(`${r ? 'ok   ' : 'FALHA'} ${m}`)
}

;(async () => {
  const b = await chromium.launch()
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage()
  p.on('pageerror', (e) => ok(false, `erro de página ${e.message}`))
  await entrar(p, base)
  const espera = (ms = 700) => p.waitForTimeout(ms)
  const saidas = () => p.evaluate(() => JSON.parse(localStorage.getItem('heild:banco:esc-andrade:mensagem') || '[]').filter((m) => m.canal === 'email' && m.direcao === 'saida').length)
  const cartao = p.locator('article').filter({ hasText: 'PGDAS-D de novembro' }).first()
  const botao = cartao.getByRole('button', { name: /^Reenviar por e-mail/ })
  const abrir = async () => {
    await p.goto(base + '#/crm/comunicados')
    await p.reload()
    await cartao.waitFor()
    await espera()
  }
  const confirmar = async () => {
    const d = p.getByRole('dialog').or(p.getByRole('alertdialog')).filter({ has: p.locator('[data-ao-cliente]') }).last()
    await d.waitFor()
    const texto = await d.innerText()
    await d.getByRole('button', { name: 'Reenviar', exact: true }).click()
    await espera(1200)
    return texto
  }

  // Os três precisam de e-mail na ficha: sem isso, a confirmação diz o que falta e não manda.
  await p.goto(base + 'favicon.svg')
  await p.evaluate(() => {
    const k = 'heild:banco:esc-andrade:cliente'
    const emails = { c2: ['Marcos Andrade', 'marcos@exemplo.com.br'], c3: ['João Batista', 'joao@exemplo.com.br'] }
    const contato = (id) => ({ id: `ct-prova-${id}`, nome: emails[id][0], papel: 'sócio', email: emails[id][1], assuntos: ['comunicados'] })
    localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k)).map((c) => (emails[c.id] ? { ...c, extras: { ...c.extras, ficha: { id: c.id, ...c.extras?.ficha, contatos: [contato(c.id)] } } } : c))))
  })

  await abrir()
  ok(/aos 3$/.test(await botao.innerText()), 'abre com três a reenviar')
  await cartao.getByRole('button', { name: 'Ver por destinatário' }).click()
  const gaveta = p.getByRole('dialog').filter({ hasText: 'Resultado por destinatário' })
  const antes = await saidas()
  await gaveta.getByRole('button', { name: /^Reenviar por e-mail a Rita Campos/ }).click()
  await confirmar()
  ok((await saidas()) === antes + 1, 'reenviar a uma pessoa manda um e-mail')
  ok((await gaveta.getByText('reenviado por e-mail').count()) === 1, 'e a lista marca só essa pessoa')
  await p.keyboard.press('Escape')
  await espera()
  ok(/aos 2$/.test(await botao.innerText()), 'o lote passa a oferecer os dois que faltam')

  await abrir()
  ok(/aos 2$/.test(await botao.innerText()), 'recarregada, continua oferecendo só os dois')
  await botao.click()
  const texto = await confirmar()
  ok(!/Rita Campos/.test(texto) && /Marcos Andrade/.test(texto), 'a confirmação do lote não traz quem já recebeu')
  ok((await saidas()) === antes + 3, 'saem dois, e não três')

  await abrir()
  ok(!(await botao.count()) && /3 reenviados por e-mail/.test(await cartao.innerText()), 'recarregada, diz “3 reenviados por e-mail” e não oferece de novo')
  if (pasta) await cartao.screenshot({ path: `${pasta}/comunicado-reenviado.png` })
  await cartao.getByRole('button', { name: 'Ver por destinatário' }).click()
  ok((await gaveta.getByText('reenviado por e-mail').count()) === 3 && !(await gaveta.getByRole('button', { name: /^Reenviar por e-mail a/ }).count()), 'e a lista por destinatário também')
  await b.close()
  console.log(falhas ? `${falhas} ${falhas === 1 ? 'falha' : 'falhas'}` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})()

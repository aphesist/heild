// O trabalho simulado dos integrantes no modo `api` (BE-SYNC): quem diz se ele vale é o servidor. Na demonstração
// ele roda, mas quem só abriu a tela não grava nada; com a porta genérica fechada (como fora da demonstração)
// ele não liga, a tela diz isso à pessoa e o pedido escrito vai ao Assistente do servidor.
// Uso: node scripts/suite-tela.cjs --modo=api --so=api-simulacao   (sobe banco, worker, API e app)
const { chromium } = require('playwright')
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const SERVIDOR = path.resolve(__dirname, '../../servidor')
let segunda = null

;(async () => {
  const out = process.argv[2] || '.'
  const base = process.env.URL_APP
  const api = process.env.URL_API
  if (!base || !api || !process.env.URL_BANCO) throw new Error('Rode pela suite-tela.cjs --modo=api: ela sobe o banco, o worker e a API deste teste.')
  let falhas = 0
  const ok = (r, m) => {
    if (!r) falhas++
    console.log((r ? 'ok   ' : 'FALHA') + ' ' + m)
  }

  /* A mesma base, por uma API com a porta genérica fechada. */
  const porta = Number(new URL(api).port) + 100
  const fechada = `http://127.0.0.1:${porta}`
  const log = fs.openSync(path.join(out, 'api-porta-fechada.log'), 'w')
  segunda = spawn(process.execPath, ['--import', 'tsx', 'src/servidor.ts'], {
    cwd: SERVIDOR,
    stdio: ['ignore', log, log],
    env: { ...process.env, HEILD_PG_BANCO: new URL(process.env.URL_BANCO).pathname.slice(1), HEILD_API_PORTA: String(porta), HEILD_ORIGENS: new URL(base).origin, HEILD_LOGS: 'warn', HEILD_PORTA_GENERICA_FECHADA: '1' },
  })
  const noAr = () => fetch(`${fechada}/v1/saude`).then((r) => r.ok, () => false)
  for (let t = 0; t < 150 && !(await noAr()); t++) await new Promise((r) => setTimeout(r, 200))

  const b = await chromium.launch()
  /** Abre o app como a pessoa e guarda toda escrita que sai dele. */
  const abrir = async (nome, destino) => {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } })
    const p = await ctx.newPage()
    p.setDefaultTimeout(12000)
    const escritas = []
    const erros = []
    p.on('pageerror', (e) => erros.push(e.message))
    p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && erros.push(m.text()))
    p.on('request', (r) => r.method() === 'POST' && /\/v1\/(ferramentas|operacoes)/.test(r.url()) && !/\.listar$/.test(r.url()) && escritas.push({ url: new URL(r.url()).pathname, corpo: r.postData() ?? '' }))
    if (destino !== api) await ctx.route(`${api}/**`, (rota) => rota.continue({ url: rota.request().url().replace(api, destino) }))
    await p.goto(base)
    await p.waitForFunction(() => document.body && !document.body.innerText.includes('Abrindo o escritório'), null, { timeout: 45000 })
    await p.getByRole('button', { name: new RegExp(nome) }).first().click()
    await p.getByRole('button', { name: 'Entrar', exact: true }).click()
    const codigo = p.getByLabel('Código')
    if (await codigo.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
      await codigo.fill('123456')
      await p.getByRole('button', { name: 'Confirmar' }).click()
    }
    await p.waitForTimeout(1500)
    return { p, escritas, erros }
  }
  const resumo = (l) => l.map((e) => `${e.url} ${e.corpo.slice(0, 90)}`).join(' | ')

  /* ---------- 1. Na demonstração: só olhar não grava ---------- */
  const d = await abrir('Fernanda', api)
  d.escritas.length = 0
  await d.p.waitForTimeout(12000)
  ok(d.escritas.length === 0, `quem só abriu a tela não grava nada (os trabalhos da semente são de outros)${d.escritas.length ? `: ${resumo(d.escritas)}` : ''}`)

  /* ---------- 2. Porta fechada: o simulado não liga ---------- */
  const f = await abrir('Fernanda', fechada)
  f.escritas.length = 0
  await f.p.waitForTimeout(12000)
  ok(f.escritas.length === 0, `com a porta fechada, nenhuma escrita sem ação da pessoa${f.escritas.length ? `: ${resumo(f.escritas)}` : ''}`)

  // O pedido pronto do Assistente, que na demonstração vira trabalho simulado, vai ao servidor.
  await f.p.goto(`${base}#/inicio/assistente`)
  const sugestoes = f.p.getByRole('button', { name: 'Abrir sugestões' })
  await sugestoes.click()
  await f.p.locator('#sugestoes-fluxos button').first().click()
  const foi = await f.p.waitForRequest((r) => /\/v1\/ferramentas\/assistente\.pedir$/.test(r.url()), { timeout: 8000 }).then(() => true, () => f.escritas.some((e) => /assistente\.pedir$/.test(e.url)))
  await f.p.waitForTimeout(8000)
  ok(foi && !f.escritas.some((e) => /item_fila|itensFila|"trabalho"/.test(e.corpo)), 'o pedido pronto vai ao Assistente do servidor e nenhum trabalho simulado é gravado')
  await f.p.screenshot({ path: `${out}/simulacao-fechada.png` })

  // Pedir ao integrante pela tarefa: a tela diz que por aqui ainda não.
  await f.p.goto(`${base}#/painel/dp?tarefa=t10`)
  const pedir = f.p.getByRole('dialog').getByRole('button', { name: /^Pedir ao |cobra o cliente$/ })
  await pedir.waitFor()
  await f.p.waitForTimeout(2500)
  f.escritas.length = 0
  await pedir.click()
  const avisou = await f.p.getByText('O time ainda não recebe este pedido por aqui. Peça ao Assistente.').first().waitFor({ timeout: 5000 }).then(() => true, () => false)
  await f.p.waitForTimeout(3000)
  ok(avisou && f.escritas.length === 0, `pedir pela tarefa: a tela diz que por aqui ainda não, e nada é gravado${f.escritas.length ? `: ${resumo(f.escritas)}` : ''}`)
  await f.p.screenshot({ path: `${out}/simulacao-tarefa.png` })

  ok(d.erros.length === 0 && f.erros.length === 0, `sem erros no console${[...d.erros, ...f.erros].length ? `: ${[...d.erros, ...f.erros].join(' | ')}` : ''}`)

  await b.close()
  segunda.kill('SIGTERM')
  process.exit(falhas ? 1 : 0)
})().catch((e) => {
  console.log('FALHA ' + (e.stack ?? e))
  segunda?.kill('SIGTERM')
  process.exit(1)
})

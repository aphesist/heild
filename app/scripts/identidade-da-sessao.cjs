// Quem o servidor registra como autor do que se faz na tela (BE-SYNC): entra como Membro, recarrega,
// escreve e confere no banco. Usa o app construído com o React de desenvolvimento, onde o StrictMode
// desmonta e monta de novo cada efeito: foi ali que o contexto voltava a "sistema" e a chamada saía
// como Administrador.
// Uso: node scripts/suite-tela.cjs --modo=api --so=identidade-da-sessao
const { chromium } = require('playwright')
const postgres = require('postgres')
const { spawnSync } = require('child_process')
const { randomUUID } = require('crypto')
const fs = require('fs')
const http = require('http')
const path = require('path')

const APP = path.resolve(__dirname, '..')
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' }

;(async () => {
  const out = path.resolve(process.argv[2] || '.')
  const portaDev = process.env.PORTA_APP_DEV
  const api = process.env.URL_API
  if (!process.env.URL_APP || !portaDev || !api || !process.env.URL_BANCO) throw new Error('Rode pela suite-tela.cjs --modo=api: ela sobe o banco, o worker e a API deste teste.')
  const pasta = path.join(out, 'app-dev')
  const r = spawnSync(process.execPath, [path.join(APP, 'node_modules/vite/bin/vite.js'), 'build', '--mode', 'development', '--outDir', pasta, '--emptyOutDir', '--logLevel', 'error'], { cwd: APP, env: { ...process.env, NODE_ENV: 'development', VITE_HEILD_BANCO: 'api', VITE_HEILD_API_URL: api }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`o app não construiu:\n${r.stdout}${r.stderr}`)

  const servidor = http.createServer((q, resposta) => {
    const alvo = path.join(pasta, decodeURIComponent(new URL(q.url, 'http://x').pathname))
    const arq = alvo.startsWith(pasta) && fs.existsSync(alvo) && fs.statSync(alvo).isFile() ? alvo : path.join(pasta, 'index.html')
    resposta.writeHead(200, { 'content-type': TIPOS[path.extname(arq)] ?? 'application/octet-stream' })
    fs.createReadStream(arq).pipe(resposta)
  })
  await new Promise((certo, falhou) => servidor.once('error', falhou).listen(Number(portaDev), '127.0.0.1', certo))

  const sql = postgres(process.env.URL_BANCO, { max: 2, onnotice: () => {} })
  const b = await chromium.launch()
  let falhas = 0
  const ok = (certo, m) => {
    if (!certo) falhas++
    console.log((certo ? 'ok   ' : 'FALHA') + ' ' + m)
  }

  for (const [qual, base] of [['construído', process.env.URL_APP], ['de desenvolvimento', `http://127.0.0.1:${portaDev}/`]]) {
    const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
    p.setDefaultTimeout(20000)
    const escrevem = []
    const leem = []
    p.on('request', (q) => {
      const corpo = (q.headers().authorization ?? '').split('.')[1]
      if (!corpo) return
      const quem = Buffer.from(corpo, 'base64url').toString()
      if (q.headers()['idempotency-key']) escrevem.push(quem)
      else if (/\/v1\/sincronizar/.test(q.url())) leem.push(quem)
    })
    const pronto = () => p.waitForFunction(() => document.body && !document.body.innerText.includes('Abrindo o escritório'), null, { timeout: 45000 })

    await p.goto(base)
    await pronto()
    await p.getByRole('button', { name: /Ana Souza/ }).first().click()
    await p.getByRole('button', { name: 'Entrar', exact: true }).click()
    await p.waitForTimeout(500)
    if (await p.getByLabel('Código').count()) {
      await p.getByLabel('Código').fill('123456')
      await p.keyboard.press('Enter')
    }
    await p.waitForFunction(() => sessionStorage.getItem('heild:sessao') === 'u3')
    // Recarregar com a conta guardada: a primeira coisa que ela faz já tem de sair em nome dela.
    await p.goto(`${base}#/kit`)
    await p.reload()
    await pronto()
    const texto = `Quem escreveu foi a Ana (${qual}, ${randomUUID().slice(0, 6)})`
    const interna = p.getByRole('region', { name: 'Conversa interna · Geral' })
    await interna.getByLabel('Mensagem para o canal Geral').fill(texto)
    await interna.getByRole('button', { name: 'Enviar' }).click()
    let linha = null
    for (let i = 0; i < 60 && !linha; i++) {
      ;[linha] = await sql`select id, autor_id from mensagem_interna where corpo = ${texto}`
      if (!linha) await p.waitForTimeout(200)
    }
    ok(linha?.autor_id === 'u3', `app ${qual}: a mensagem do Membro ficou em nome dele (${linha?.autor_id ?? 'não gravou'})`)
    const eventos = linha ? await sql`select ator_tipo, ator_id from evento where resultado_ref = ${linha.id}` : []
    ok(eventos.length > 0 && eventos.every((e) => e.ator_tipo === 'pessoa' && e.ator_id === 'u3'), `app ${qual}: o histórico registra o Membro como autor (${JSON.stringify(eventos)})`)
    ok(escrevem.length > 0 && escrevem.every((c) => c.includes('"u3"')), `app ${qual}: toda escrita saiu com a credencial dele (${escrevem.length})`)
    // Só a primeira leitura, antes de haver conta na tela, é a da lista de contas da demonstração.
    for (let i = 0; i < 25 && !leem.at(-1)?.includes('"u3"'); i++) await p.waitForTimeout(200)
    ok(!!leem.at(-1)?.includes('"u3"'), `app ${qual}: a tela lê com a credencial dele`)
    await p.screenshot({ path: `${out}/identidade-${qual.replaceAll(' ', '-')}.png` })
    await p.context().close()
  }
  await b.close()
  await sql.end()
  process.exit(falhas ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})

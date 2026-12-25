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
      if (q.headers()['idempotency-key']) escrevem.push({ quem, oque: `${new URL(q.url()).pathname} ${(q.postData() ?? '').slice(0, 160)}` })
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
    leem.length = 0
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
    const deOutro = escrevem.filter((c) => !c.quem.includes('"u3"'))
    ok(escrevem.length > 0 && !deOutro.length, `app ${qual}: toda escrita saiu com a credencial dele (${escrevem.length}${deOutro.length ? `; de outra conta: ${deOutro.map((c) => `${/"(u\d+|pc-[^"]*)"/.exec(c.quem)?.[1]} ${c.oque}`).join(' | ')}` : ''})`)
    // Desde a primeira: antes de a tela montar já se sabe quem é a pessoa, pela sessão guardada.
    for (let i = 0; i < 25 && !leem.at(-1)?.includes('"u3"'); i++) await p.waitForTimeout(200)
    ok(leem.length > 0 && leem.every((c) => c.includes('"u3"')), `app ${qual}: recarregada, a tela lê com a credencial dele desde a primeira leitura (${leem.length})`)
    await p.screenshot({ path: `${out}/identidade-${qual.replaceAll(' ', '-')}.png` })
    await p.context().close()
  }

  /* ---------- A pessoa troca, ou perde a conta, com a tela aberta ---------- */
  {
    const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
    p.setDefaultTimeout(20000)
    const deQuem = (q) => Buffer.from((q.headers().authorization ?? '').split('.')[1] ?? '', 'base64url').toString()
    /** As leituras inteiras que chegaram, na ordem: o que está na tela é da última. */
    const fotos = []
    p.on('response', (r) => /\/v1\/sincronizar/.test(r.url()) && !/desde=/.test(r.url()) && r.ok() && fotos.push(deQuem(r.request())))
    const entrar = async (nome, id) => {
      await p.getByRole('button', { name: nome }).first().click()
      await p.getByRole('button', { name: 'Entrar', exact: true }).click()
      await p.waitForTimeout(400)
      if (await p.getByLabel('Código').count()) {
        await p.getByLabel('Código').fill('123456')
        await p.keyboard.press('Enter')
      }
      await p.waitForFunction((x) => sessionStorage.getItem('heild:sessao') === x, id)
    }
    const sair = async () => {
      await p.getByRole('button', { name: 'Conta', exact: true }).click()
      await p.getByRole('button', { name: 'Sair', exact: true }).click()
      await p.waitForFunction(() => sessionStorage.getItem('heild:sessao') === null)
    }
    const ate = async (serve, ms = 15000) => {
      const fim = Date.now() + ms
      while (!serve() && Date.now() < fim) await p.waitForTimeout(150)
      return serve()
    }
    await p.goto(process.env.URL_APP)
    await p.waitForFunction(() => document.body && !document.body.innerText.includes('Abrindo o escritório'), null, { timeout: 45000 })
    await entrar(/Ana Souza/, 'u3')
    ok(await ate(() => fotos.at(-1)?.includes('"u3"')), 'a Ana entrou, e a tela leu como ela')

    // A leitura da pessoa nova cai na rede: a tela não pode ficar com o que era da anterior.
    let caidas = 0
    await sair()
    await p.getByRole('button', { name: /Rafael/ }).first().waitFor({ state: 'visible' })
    await p.route(/\/v1\/sincronizar\?classes=1,2$/, (rota) => (deQuem(rota.request()).includes('"u7"') && caidas++, rota.abort()))
    await entrar(/Rafael/, 'u7')
    await ate(() => caidas > 0)
    ok(await p.getByText('O servidor não respondeu. Tentando de novo').waitFor({ state: 'visible' }).then(() => true, () => false), 'sem rede, a tela espera e diz o motivo, sem nada de quem saiu')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    ok((await ate(() => fotos.at(-1)?.includes('"u7"'))) && caidas > 0, `trocou de pessoa sem rede: quando ela volta, a tela relê como o Rafael (${caidas} quedas)`)

    // A leitura da anterior chega depois da troca: não vale para a nova.
    let segurou = 0
    await p.route(/\/v1\/sincronizar\?classes=1,2$/, async (rota) => {
      if (deQuem(rota.request()).includes('"u3"')) {
        segurou++
        await new Promise((r) => setTimeout(r, 4000))
      }
      await rota.fallback()
    })
    await sair()
    await entrar(/Ana Souza/, 'u3')
    await ate(() => segurou > 0)
    await sair()
    await entrar(/Rafael/, 'u7')
    await p.waitForTimeout(5000)
    ok((await ate(() => fotos.at(-1)?.includes('"u7"'))) && segurou > 0, 'a leitura que ainda era da Ana chega tarde e não fica: a última é a do Rafael')
    await p.unrouteAll({ behavior: 'ignoreErrors' })

    // Uma leitura completa a caminho não tira da tela o que a pessoa acabou de criar: nem o que já foi confirmado
    // depois dela, nem o que ainda está na fila.
    await p.goto(process.env.URL_APP + '#/interna/conversas?conversaInterna=ci-geral')
    await p.getByRole('button', { name: 'Entendi' }).click()
    let ultimaLeitura = 0
    p.on('request', (q) => /\/v1\/sincronizar/.test(q.url()) && (ultimaLeitura = Date.now()))
    for (const [caso, seguraEscrita] of [['já confirmado', false], ['ainda na fila', true]]) {
      // O caso começa com a tela em dia: a leitura do anterior já traria a mudança deste.
      for (let desde = Date.now(); Date.now() - Math.max(desde, ultimaLeitura) < 1500; ) await p.waitForTimeout(100)
      let fotosSeguradas = 0
      let liberada = false
      await p.route(/\/v1\/sincronizar\?classes=1,2$/, async (rota) => {
        const resposta = await rota.fetch()
        fotosSeguradas++
        await new Promise((r) => setTimeout(r, 4000))
        await rota.fulfill({ response: resposta })
        liberada = true
      })
      if (seguraEscrita)
        await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
          if (rota.request().headers()['idempotency-key']) while (!liberada) await new Promise((r) => setTimeout(r, 100))
          await new Promise((r) => setTimeout(r, liberada && seguraEscrita ? 300 : 0))
          await rota.fallback()
        })
      // O acesso dele muda: o servidor manda reler tudo.
      await sql`update vinculo_setor set atualizado_em = now() where escritorio_id = 'esc-andrade' and usuario_id = 'u7'`
      await ate(() => fotosSeguradas > 0)
      const grupo = `Grupo ${caso}`
      await p.getByRole('button', { name: 'Nova conversa' }).filter({ visible: true }).first().click()
      await p.getByRole('menuitem', { name: 'Novo grupo' }).click()
      await p.getByLabel('Nome do grupo').fill(grupo)
      await p.getByRole('dialog').getByRole('button', { name: /Ana Souza/ }).click()
      await p.getByRole('dialog').getByRole('button', { name: /Criar grupo/ }).click()
      const titulo = p.getByRole('heading', { name: new RegExp(grupo) })
      await titulo.waitFor({ state: 'visible' })
      const antesDaFoto = !liberada
      let sumiu = 0
      for (const fim = Date.now() + 15000; Date.now() < fim && !liberada; ) await p.waitForTimeout(50)
      for (const fim = Date.now() + 3000; Date.now() < fim; ) {
        if (!(await titulo.isVisible())) sumiu++
        await p.waitForTimeout(50)
      }
      ok(antesDaFoto && liberada && sumiu === 0, `a leitura completa chega com um grupo novo ${caso}: ele continua aberto na tela (sumiu ${sumiu} vezes; criado antes da foto: ${antesDaFoto}; fotos: ${fotosSeguradas}; chegou: ${liberada})`)
      await p.unrouteAll({ behavior: 'ignoreErrors' })
      ok((await sql`select 1 from conversa_interna where escritorio_id = 'esc-andrade' and nome = ${grupo}`.then((l) => l.length === 1)), `e o grupo ${caso} está no banco`)
    }

    // O Administrador desativa a conta com a tela dela aberta.
    try {
      await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u7'`
      const aviso = await p.getByText(/Sua conta não está mais ativa/).first().waitFor({ state: 'visible', timeout: 20000 }).then(() => true, () => false)
      const fora = await p.getByRole('button', { name: 'Entrar', exact: true }).waitFor({ state: 'visible' }).then(() => true, () => false)
      ok(aviso && fora && (await p.evaluate(() => sessionStorage.getItem('heild:sessao'))) === null, 'conta desativada com a tela aberta: ela sai, e a pessoa lê o motivo')
      await p.screenshot({ path: `${out}/conta-desativada.png` })
      ok(await ate(() => !fotos.at(-1)?.includes('"u7"')), 'e o que estava na tela dela foi trocado pela leitura da entrada')
    } finally {
      await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u7'`
    }

    // O mesmo, com a leitura cruzando a desativação: o servidor ainda responde com o que era dele. Ou a leitura já diz
    // que a conta caiu, ou a recusa chega no meio dela. O que ela trouxe não pode ficar na entrada.
    for (const [caso, completa] of [['numa mudança', false], ['no meio de uma leitura inteira', true]]) {
      await p.reload()
      await p.getByRole('button', { name: /Rafael/ }).first().waitFor({ state: 'visible', timeout: 45000 })
      let dele = null
      await p.route(/\/v1\/sincronizar\?classes=1,2$/, async (rota) => {
        const resposta = await rota.fetch()
        if (deQuem(rota.request()).includes('"u7"') && resposta.ok()) dele = await resposta.json()
        await rota.fulfill({ response: resposta })
      })
      await entrar(/Rafael/, 'u7')
      await ate(() => dele)
      for (let quieta = Date.now(), n = fotos.length; Date.now() - quieta < 2500; await p.waitForTimeout(100)) if (fotos.length !== n) [quieta, n] = [Date.now(), fotos.length]
      await p.unrouteAll({ behavior: 'wait' })
      let cruzou = 0
      try {
        const [conta] = await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u7' returning versao_linha`
        const desativada = { ...dele.tabelas.usuario.find((u) => u.id === 'u7'), situacao: 'desativado', versao_linha: Number(conta.versao_linha) }
        await p.route(/\/v1\/sincronizar/, async (rota) => {
          if (!deQuem(rota.request()).includes('"u7"') || cruzou) return rota.fallback()
          if (/desde=/.test(rota.request().url())) {
            if (!completa) cruzou++
            return rota.fulfill({ json: completa ? { ...dele, completa } : { ...dele, tabelas: { usuario: [desativada] }, removidas: [], completa } })
          }
          cruzou++
          return rota.fulfill({ json: { ...dele, tabelas: { ...dele.tabelas, usuario: dele.tabelas.usuario.map((u) => (u.id === 'u7' ? desativada : u)) } } })
        })
        const aviso = await p.getByText(/Sua conta não está mais ativa/).first().waitFor({ state: 'visible' }).then(() => true, () => false)
        const saiu = await p.getByRole('button', { name: 'Entrar', exact: true }).waitFor({ state: 'visible' }).then(() => true, () => false)
        ok(aviso && saiu && cruzou > 0, `a conta cai ${caso}: ele sai e lê o motivo`)
        ok(await ate(() => fotos.length && !fotos.at(-1).includes('"u7"')), `a conta cai ${caso}: o que veio foi trocado pela leitura da entrada`)
      } finally {
        await p.unrouteAll({ behavior: 'ignoreErrors' })
        await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u7'`
      }
    }
    await p.context().close()
  }
  await b.close()
  await sql.end()
  process.exit(falhas ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})

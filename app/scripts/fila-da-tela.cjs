// A fila de escritas da tela no modo `api` (BE-SYNC): o que acontece quando o servidor não consegue gravar, quando
// o navegador está cheio, quando a aba fechou com escrita pendente, quando a pessoa perde o acesso ou a conta no meio,
// e quando uma mudança é confirmada fora de ordem. Em todos, a pessoa fica sabendo e o que é dela não some calado.
// Uso: node scripts/suite-tela.cjs --modo=api --so=fila-da-tela   (sobe banco, worker, API e app)
const { chromium } = require('playwright')
const postgres = require('postgres')
const { randomUUID } = require('crypto')

;(async () => {
  const out = process.argv[2] || '.'
  const base = process.env.URL_APP
  const api = process.env.URL_API
  if (!base || !api || !process.env.URL_BANCO) throw new Error('Rode pela suite-tela.cjs --modo=api: ela sobe o banco, o worker e a API deste teste.')
  const sql = postgres(process.env.URL_BANCO, { max: 3, onnotice: () => {} })
  const b = await chromium.launch()
  let falhas = 0
  const ok = (certo, m) => {
    if (!certo) falhas++
    console.log((certo ? 'ok   ' : 'FALHA') + ' ' + m)
  }
  const marca = () => randomUUID().slice(0, 6)
  const GERAL = `${base}#/interna/conversas?conversaInterna=ci-geral`
  const deQuem = (q) => Buffer.from((q.headers().authorization ?? '').split('.')[1] ?? '', 'base64url').toString()

  /** Abre o app como a pessoa, já no canal Geral. */
  const abrir = async (nome, destino = GERAL) => {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } })
    const p = await ctx.newPage()
    p.setDefaultTimeout(15000)
    await p.goto(base)
    await pronto(p)
    await entrar(p, nome, destino)
    return p
  }
  const entrar = async (p, nome, destino = GERAL) => {
    await p.getByRole('button', { name: nome }).first().click()
    await p.getByRole('button', { name: 'Entrar', exact: true }).click()
    const codigo = p.getByLabel('Código')
    if (await codigo.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
      await codigo.fill('123456')
      await p.keyboard.press('Enter')
    }
    await p.waitForFunction(() => sessionStorage.getItem('heild:sessao') !== null)
    await p.goto(destino)
    await p.waitForTimeout(1500)
    const entendi = p.getByRole('button', { name: 'Entendi' })
    if (await entendi.count()) await entendi.first().click()
  }
  const sair = async (p) => {
    await p.getByRole('button', { name: 'Conta', exact: true }).click()
    await p.getByRole('button', { name: 'Sair', exact: true }).click()
    await p.waitForFunction(() => sessionStorage.getItem('heild:sessao') === null)
  }
  const pronto = (p) => p.waitForFunction(() => document.body && !document.body.innerText.includes('Abrindo o escritório'), null, { timeout: 45000 })
  const dizer = async (p, texto) => {
    await p.getByLabel('Mensagem para a equipe').filter({ visible: true }).first().fill(texto)
    await p.keyboard.press('Enter')
  }
  const ate = async (serve, ms = 15000) => {
    for (const fim = Date.now() + ms; Date.now() < fim; await new Promise((r) => setTimeout(r, 150))) if (await serve()) return true
    return !!(await serve())
  }
  const gravou = async (texto) => (await sql`select 1 from mensagem_interna where corpo = ${texto}`).length === 1
  /** Está na tela para ler. Num aviso, inteiro: cortado, o texto continua na página e a pessoa não lê o fim. */
  const mostra = async (p, texto, ms = 15000) => {
    const alvo = p.getByText(texto).filter({ visible: true }).first()
    if (!(await alvo.waitFor({ timeout: ms }).then(() => true, () => false))) return false
    // Se a medição falha (o aviso saiu no meio), ninguém provou que dava para ler.
    return alvo.evaluate((e) => !e.closest('[aria-label="Notificações"][aria-live]') || (e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1), null, { timeout: 2000 }).catch(() => false)
  }
  const naTela = (p, texto) => p.locator('[aria-label="Notificações"][aria-live]').getByText(texto).filter({ visible: true }).count()
  /** A mensagem na conversa (o aviso também cita o texto dela). */
  const naConversa = (p, texto) => p.getByRole('list', { name: 'Mensagens' }).getByText(texto).filter({ visible: true }).count()
  const guardadas = (p) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('heild:fila-api:')).flatMap((k) => JSON.parse(localStorage[k])).map((x) => JSON.stringify(x.comando)))
  /** Os avisos guardados que a pessoa ainda não leu. */
  const recusas = (p) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('heild:fila-api:')).flatMap((k) => JSON.parse(localStorage[k])).flatMap((x) => (x.recusa ? [x.recusa.pessoa] : [])))
  const casos = process.env.CASOS?.split(',')
  const caso = (n) => !casos || casos.includes(String(n))

  /* ---------- 1. Uma escrita que nunca cabe no prazo não segura as outras ---------- */
  if (caso(1)) {
    const p = await abrir(/Ana Souza/)
    const [presa, atras] = [`Nunca cabe ${marca()}`, `Vem atrás ${marca()}`]
    let tentativas = 0
    await p.route(/\/v1\/ferramentas\//, async (rota) => {
      if (!(rota.request().postData() ?? '').includes(presa)) return rota.fallback()
      tentativas++
      await rota.fulfill({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'SERVICO_INDISPONIVEL', mensagem: 'O servidor demorou demais e nada foi gravado. Tente de novo.' }) })
    })
    await dizer(p, presa)
    await ate(() => tentativas === 1)
    await dizer(p, atras)
    await p.waitForTimeout(1000)
    ok(!(await gravou(atras)), 'a de trás espera a vez enquanto a da frente ainda pode entrar')
    // Daqui em diante ninguém toca na tela.
    ok(await ate(() => gravou(atras), 110000), `sem ninguém mexer, a fila tentou de novo e a de trás foi gravada (${tentativas} tentativas da primeira)`)
    ok(tentativas >= 5, `a primeira só saiu depois de tentar bastante (${tentativas})`)
    ok(await mostra(p, /Não foi gravado: o servidor tentou várias vezes e não conseguiu gravar .*Confira e faça de novo/), 'e a pessoa lê o que não foi gravado')
    await p.screenshot({ path: `${out}/fila-desistiu.png` })
    ok(await ate(async () => (await naConversa(p, presa)) === 0), 'o que não entrou saiu da tela')
    ok(await ate(async () => (await guardadas(p)).length === 0), 'a fila ficou vazia')
    await p.context().close()
  }

  /* ---------- 2. Servidor fora do ar: nada é descartado ---------- */
  if (caso(2)) {
    const p = await abrir(/Ana Souza/)
    const texto = `Espera o servidor voltar ${marca()}`
    let fora = true
    let pedidos = 0
    await p.route(`${api}/**`, async (rota) => {
      if (!fora) return rota.fallback()
      pedidos++
      await rota.fulfill({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'SERVICO_INDISPONIVEL', mensagem: 'fora' }) })
    })
    await dizer(p, texto)
    await p.waitForTimeout(65000)
    ok((await guardadas(p)).some((x) => x.includes(texto)) && pedidos > 5, `com o servidor inteiro fora, a escrita continua guardada (${pedidos} pedidos recusados)`)
    fora = false
    ok(await ate(() => gravou(texto), 70000), 'e entra sozinha quando ele volta')
    await p.context().close()
  }

  /* ---------- 3. Armazenamento cheio com escrita pendente ---------- */
  if (caso(3)) {
    const p = await abrir(/Ana Souza/)
    const [guardada, semLugar] = [`Coube ${marca()}`, `Não coube ${marca()}`]
    let presa = true
    await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => (presa && rota.request().headers()['idempotency-key'] ? rota.abort() : rota.fallback()))
    await dizer(p, guardada)
    await p.waitForTimeout(800)
    await p.evaluate(() => {
      const normal = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) {
        if (k.startsWith('heild:fila-api:')) throw new DOMException('cheio', 'QuotaExceededError')
        return normal.call(this, k, v)
      }
    })
    await dizer(p, semLugar)
    ok(await mostra(p, /armazenamento deste navegador está cheio/), 'a pessoa é avisada de que o navegador está cheio')
    await p.screenshot({ path: `${out}/fila-cheia.png` })
    presa = false
    ok(await ate(async () => (await gravou(guardada)) && (await gravou(semLugar)), 40000), 'a guardada e a que não coube foram gravadas')
    await p.context().close()
  }

  /* ---------- 4. A aba fechou com escrita pendente, e o servidor recusa quando outra a manda ---------- */
  if (caso(4)) {
    const p = await abrir(/Ana Souza/)
    const texto = `Deixada para trás ${marca()}`
    await p.waitForTimeout(1500)
    await ate(async () => (await guardadas(p)).length === 0)
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (rota.request().headers()['idempotency-key'] ? rota.abort() : rota.fallback()))
    await dizer(p, texto)
    await p.waitForTimeout(800)
    const deixada = await p.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('heild:fila-api:')))
    ok(!!deixada?.[1].includes(texto), 'a escrita ficou guardada no navegador')
    // A aba fecha, e outra abre com a mesma conta. Nenhuma outra escrita sai dela: quem avisa é a própria abertura.
    const sessao = await p.evaluate(() => ({ ...sessionStorage }))
    const q = await p.context().newPage()
    await p.close()
    await q.addInitScript((x) => Object.entries(x).forEach(([k, v]) => sessionStorage.setItem(k, v)), sessao)
    let outras = 0
    let abriu = false
    q.on('request', (r) => /\/v1\/sincronizar/.test(r.url()) && (abriu = true))
    await q.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
      if (!rota.request().headers()['idempotency-key']) return rota.fallback()
      if ((rota.request().postData() ?? '').includes(texto)) return rota.fulfill({ status: 403, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'SEM_PERMISSAO', mensagem: 'Este canal não aceita mais mensagens suas.' }) })
      // O resto do que a outra aba deixou sai antes da leitura; o que esta tela grava depois, espera.
      if (!abriu) return rota.fallback()
      outras++
      await new Promise((r) => setTimeout(r, 40000))
      await rota.abort().catch(() => undefined)
    })
    await q.goto(GERAL)
    ok(await mostra(q, /Não foi gravado: Este canal não aceita mais mensagens suas/, 25000), `quem abre depois lê que ela foi recusada, e por quê, sem precisar gravar outra coisa (${outras} esperando)`)
    await q.screenshot({ path: `${out}/fila-adotada.png` })
    await q.context().close()
  }

  /* ---------- 5. Perdeu o acesso, e a recusa chega antes do aviso ---------- */
  if (caso(5)) {
    const p = await abrir(/Ana Souza/)
    const segredo = `Só quem está no canal lê ${marca()}`
    await dizer(p, segredo)
    await ate(() => gravou(segredo))
    ok((await naConversa(p, segredo)) === 1, 'a mensagem do canal está na tela')
    await p.waitForTimeout(1500)
    // Sem o delta: quem relê é a escrita recusada.
    await p.route(/\/v1\/sincronizar\?.*desde=/, (rota) => rota.abort())
    // O histórico que ela não lê mais: a mensagem some do servidor para ela e o acesso dela muda.
    const [m] = await sql`select id from mensagem_interna where corpo = ${segredo}`
    let relidas = 0
    await p.route(/\/v1\/ferramentas\/mensagem_interna\.listar/, async (rota) => {
      const r = await rota.fetch()
      const j = await r.json()
      j.dados.linhas = j.dados.linhas.filter((l) => l.id !== m.id)
      relidas++
      await rota.fulfill({ response: r, json: j })
    })
    await sql`update vinculo_setor set modo = case modo when 'gestao' then 'execucao' else 'gestao' end where escritorio_id = 'esc-andrade' and usuario_id = 'u3'`
    await p.waitForTimeout(1500)
    const recusada = `Recusada ${marca()}`
    await p.route(/\/v1\/ferramentas\//, async (rota) => {
      if (!(rota.request().postData() ?? '').includes(recusada)) return rota.fallback()
      await rota.fulfill({ status: 403, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'SEM_PERMISSAO', mensagem: 'Você não escreve mais aqui.' }) })
    })
    await dizer(p, recusada)
    ok(await mostra(p, /Você não escreve mais aqui/), 'a recusa aparece')
    ok((await ate(async () => (await naConversa(p, segredo)) === 0)) && relidas > 0, 'e o histórico que ela não alcança mais saiu da tela')
    ok((await naConversa(p, recusada)) === 0, 'a mensagem recusada também saiu')
    await sql`update vinculo_setor set modo = case modo when 'gestao' then 'execucao' else 'gestao' end where escritorio_id = 'esc-andrade' and usuario_id = 'u3'`
    await p.context().close()
  }

  /* ---------- 6. Mudança confirmada fora de ordem ---------- */
  if (caso(6)) {
    const p = await abrir(/Fernanda/, `${base}#/bpo/carteira?cliente=todos`)
    const nomes = [`Demorou ${marca()}`, `Passou na frente ${marca()}`]
    const [um, outro, terceiro] = await sql`select id, nome from cliente where escritorio_id = 'esc-andrade' and id in ('c2', 'c3', 'c4') order by id`
    const renomear = (tx, c, nome) => tx`update cliente set nome = ${nome} where escritorio_id = 'esc-andrade' and id = ${c.id}`
    const deltas = []
    let inteiras = 0
    p.on('request', (q) => /\/v1\/sincronizar/.test(q.url()) && (/desde=/.test(q.url()) ? deltas.push(q.url()) : inteiras++))
    ok(await mostra(p, um.nome), 'os clientes estão na tela')
    let soltar
    const solta = new Promise((r) => (soltar = r))
    let abriu
    const aberta = new Promise((r) => (abriu = r))
    const lenta = sql.begin(async (tx) => {
      await renomear(tx, um, nomes[0])
      abriu()
      await solta
    })
    await aberta
    await renomear(sql, outro, nomes[1])
    ok(await mostra(p, nomes[1]), 'a que confirmou primeiro chega pelo aviso')
    // Passa da folga que o aviso dá para quem confirma atrasado: é a leitura seguinte que tem de trazê-la.
    await p.waitForTimeout(22000)
    soltar()
    await lenta
    await renomear(sql, terceiro, `Chama a leitura ${marca()}`)
    ok((await mostra(p, nomes[0])) && inteiras === 0, `e a que começou antes e confirmou depois também chega, sem reler tudo (${inteiras} leituras inteiras)`)
    ok(deltas.length > 0 && deltas.every((u) => /&foto=\d+:\d+:/.test(u)), `todo delta diz o que a última leitura enxergava (${deltas.length})`)
    await p.context().close()
  }

  /* ---------- 7. Token vencido e conta desativada ---------- */
  if (caso(7)) {
    const p = await abrir(/Rafael/)
    try {
      await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u7'`
      // O token venceu: o servidor recusa antes de olhar a conta, e quem diz que ela acabou é o login.
      await p.route(new RegExp(`${api}/v1/(?!auth)`), async (rota) => {
        if (!deQuem(rota.request()).includes('"u7"')) return rota.fallback()
        await rota.fulfill({ status: 401, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'SESSAO_INVALIDA', mensagem: 'Sessão inválida.' }) })
      })
      await dizer(p, `Depois de sair ${marca()}`)
      const aviso = await mostra(p, /Sua conta não está mais ativa/, 20000)
      const fora = await p.getByRole('button', { name: 'Entrar', exact: true }).waitFor().then(() => true, () => false)
      ok(aviso && fora && (await p.evaluate(() => sessionStorage.getItem('heild:sessao'))) === null, `token vencido de conta desativada: a pessoa sai e lê o motivo (aviso ${aviso}, entrada ${fora})`)
    } finally {
      await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u7'`
    }
    await p.context().close()
  }

  /* ---------- 8. O efeito do trabalho simulado do BPO é de quem pediu ---------- */
  if (caso(8)) {
    const dono = await abrir(/Fernanda/, `${base}#/bpo/carteira`)
    const colega = await abrir(/Fernanda/, `${base}#/bpo/carteira`)
    const escritas = { dono: [], colega: [] }
    for (const [quem, p] of [['dono', dono], ['colega', colega]]) p.on('request', (q) => q.headers()['idempotency-key'] && escritas[quem].push(`${new URL(q.url()).pathname} ${(q.postData() ?? '').slice(0, 160)}`))
    await dono.getByRole('button', { name: 'Sincronizar a carteira' }).click()
    ok(await mostra(colega, 'Carteira', 5000), 'a outra tela está com a carteira aberta')
    const conta = async () => (await sql`select valor from registro_tela where escritorio_id = 'esc-andrade' and id like 's08%'`).flatMap((l) => Object.keys(l.valor ?? {})).filter((k) => k.startsWith('s08a-')).length
    ok(await ate(async () => (await conta()) > 0), 'o pedido foi gravado')
    // A tela de quem pediu perde a rede no meio, e a outra relê a fila depois da hora em que o trabalho acabaria.
    await dono.context().setOffline(true)
    await colega.waitForTimeout(15000)
    await sql`update item_fila set atualizado_em = now() where escritorio_id = 'esc-andrade'`
    await colega.waitForTimeout(4000)
    ok((await conta()) > 0 && escritas.colega.length === 0, `a outra tela vê o trabalho terminado e não aplica o efeito no lugar dela (${escritas.colega.length} escritas)`)
    await dono.context().setOffline(false)
    ok(await ate(async () => (await conta()) === 0, 90000), 'o efeito entra quando a tela de quem pediu volta')
    await colega.waitForTimeout(3000)
    ok(escritas.dono.length > 0 && escritas.colega.length === 0, `só a tela de quem pediu gravou (quem pediu ${escritas.dono.length}, colega ${escritas.colega.length})${escritas.colega.length ? `: ${escritas.colega.slice(0, 3).join(' | ')}` : ''}`)
    await dono.context().close()
    await colega.context().close()
  }

  /** A primeira gravação desta mensagem leva 8 s no servidor: mais do que a repetição espera pela chave. */
  const demorando = async (texto, fazer) => {
    await sql.unsafe(`create or replace function teste_demora() returns trigger language plpgsql as $$ begin
        if tg_table_name = 'mensagem_interna' and to_jsonb(new) ->> 'corpo' = '${texto}' then perform set_config('teste.demora', 'sim', true); perform pg_sleep(4);
        elsif tg_table_name = 'evento' and current_setting('teste.demora', true) = 'sim' then perform set_config('teste.demora', '', true); perform pg_sleep(4); end if;
        return new; end $$;
      create or replace trigger teste_demora before insert on mensagem_interna for each row execute function teste_demora();
      create or replace trigger teste_demora before insert on evento for each row execute function teste_demora()`)
    try {
      await fazer()
    } finally {
      await sql.unsafe('drop function teste_demora() cascade')
    }
  }
  const quantas = async (texto) => (await sql`select 1 from mensagem_interna where corpo = ${texto}`).length
  /** Tudo o que a tela avisou desde que abriu, mesmo o que já sumiu: vale desta página em diante, a recarregada desde o começo dela. */
  const anotarAvisos = async (p) => {
    const anotar = () => {
      window.avisos = []
      new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => /Não foi gravado|Pode ter sido gravado/.test(n.textContent ?? '') && window.avisos.push(n.textContent.slice(0, 200))))).observe(document, { childList: true, subtree: true })
    }
    await p.addInitScript(anotar)
    await p.evaluate(anotar)
  }
  const recusado = (motivo) => ({ status: 403, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'SEM_PERMISSAO', mensagem: motivo }) })
  const comChave = (rota, texto) => !!rota.request().headers()['idempotency-key'] && (rota.request().postData() ?? '').includes(texto)

  /* ---------- 9. Recarregou com a primeira ainda gravando ---------- */
  // `presa`: por quanto tempo a trava da página anterior ainda aparece depois de recarregar.
  for (const [n, como, presa] of [[9, 'recarregar', 0], [9, 'recarregar com a trava presa 100 ms', 100], [9, 'recarregar com a trava presa 500 ms', 500], [9, 'recarregar com a trava presa 1,8 s', 1800], [10, 'a rede cair', 0]])
    if (caso(n)) {
      const p = await abrir(/Ana Souza/)
      const texto = `Demora a gravar ${marca()}`
      const respostas = []
      p.on('response', async (r) => {
        if (r.request().headers()['idempotency-key'] && (r.request().postData() ?? '').includes(texto)) respostas.push(`${r.status()} ${(await r.json().catch(() => ({}))).codigo ?? ''}`.trim())
      })
      await demorando(texto, async () => {
        if (n === 10) {
          let caiu = false
          await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
            if (caiu || !comChave(rota, texto)) return rota.fallback()
            caiu = true
            // O pedido chegou ao servidor, e a resposta não volta.
            const q = rota.request()
            void fetch(q.url(), { method: 'POST', headers: q.headers(), body: q.postData() }).catch(() => undefined)
            await new Promise((r) => setTimeout(r, 300))
            await rota.abort()
          })
          await anotarAvisos(p)
          await dizer(p, texto)
        } else {
          await anotarAvisos(p)
          await dizer(p, texto)
          await p.waitForTimeout(700)
          if (presa) {
            // Outra página pede a trava da aba, e a recebe assim que ela recarrega.
            const segura = await p.context().newPage()
            await segura.goto(`${base}favicon.svg`)
            const aba = await p.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('heild:fila-api:')).split(':').at(-1))
            await segura.evaluate(([nome, ms]) => void navigator.locks.request(nome, () => new Promise((r) => setTimeout(r, ms))), [`heild:aba:${aba}`, presa])
            await p.bringToFront()
          }
          await p.reload()
          await pronto(p)
          const desde = Date.now()
          const voltou = await ate(async () => (await naConversa(p, texto)) === 1, 5000)
          const em = Date.now() - desde
          const cedo = !(await gravou(texto))
          ok(voltou && cedo, `${como}: a mensagem que ainda está sendo gravada volta para a tela antes de o servidor terminar (${voltou ? `voltou em ${em} ms` : `não voltou, ${await naConversa(p, texto)} na conversa`}${cedo ? '' : ', já gravada'})`)
          ok((await mostra(p, /ainda está terminando uma gravação anterior/, 8000)) && !(await gravou(texto)), `${como}: e a pessoa lê que ela ainda está indo`)
          await p.screenshot({ path: `${out}/fila-recarregou-pendente.png` })
        }
        ok(await ate(() => gravou(texto), 20000), `${como}: a mensagem foi gravada`)
        ok(await ate(async () => (await guardadas(p)).length === 0, 40000), `${como}: e a fila esvaziou`)
      })
      ok(respostas.some((x) => x === '409 PEDIDO_EM_ANDAMENTO'), `${como}: a repetição chegou com a primeira ainda em andamento (${respostas.join(', ')})`)
      const avisos = await p.evaluate(() => window.avisos)
      ok(avisos.length === 0, `${como}: ninguém leu "não foi gravado" do que foi (${avisos.join(' | ') || 'nenhum aviso'})`)
      ok((await quantas(texto)) === 1 && (await naConversa(p, texto)) === 1, `${como}: uma vez só, no banco e na conversa`)
      await p.screenshot({ path: `${out}/fila-em-andamento-${n}-${presa}.png` })
      await p.context().close()
    }

  /* ---------- 24. O que veio de outra página aparece, mesmo recolhido por um envio comum ---------- */
  if (caso(24)) {
    const p = await abrir(/Ana Souza/)
    const texto = `Recolhida no meio ${marca()}`
    await demorando(texto, async () => {
      await dizer(p, texto)
      await p.waitForTimeout(700)
      // A nova tentativa por relógio também recolheria a fila da página anterior. Ela só começa se achar essa fila ao
      // abrir: a fila sai do navegador antes de o app abrir e volta quando não há mais relógio, com a trava dela já
      // solta. Daí em diante, só um envio comum (da pessoa, ou o do
      // estado da tela) pode achá-la.
      await p.addInitScript(() => {
        window.deixada = Object.entries(localStorage).filter(([k]) => k.startsWith('heild:fila-api:'))
        for (const [k] of window.deixada) localStorage.removeItem(k)
      })
      await p.reload()
      await pronto(p)
      const [chave] = await p.evaluate(() => window.deixada.map(([k]) => k))
      await ate(() => p.evaluate(async (aba) => !(await navigator.locks.query()).held.some((t) => t.name === aba), `heild:aba:${chave.split(':').at(-1)}`))
      await p.evaluate(() => window.deixada.forEach(([k, v]) => localStorage.setItem(k, v)))
      await dizer(p, `Outra coisa ${marca()}`)
      const voltou = await ate(async () => (await naConversa(p, texto)) === 1, 3000)
      ok(voltou && !(await gravou(texto)), `a escrita da página anterior, recolhida por um envio comum, aparece antes de o servidor terminar (${voltou ? 'apareceu' : 'não apareceu'})`)
      ok(await ate(() => gravou(texto), 20000), 'e é gravada')
    })
    await p.context().close()
  }

  /* ---------- 11. A primeira é recusada, a segunda fica presa, e a pessoa recarrega ---------- */
  if (caso(11)) {
    const motivo = 'Este canal foi fechado para você'
    for (const leu of [true, false]) {
      const p = await abrir(/Ana Souza/)
      const [recusada, presa] = [`Recusada ${marca()}`, `Presa ${marca()}`]
      let solta = false
      let idas = 0
      await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
        if (comChave(rota, recusada)) {
          idas++
          await new Promise((r) => setTimeout(r, 1500))
          return rota.fulfill(recusado(motivo))
        }
        return !solta && comChave(rota, presa) ? rota.abort() : rota.fallback()
      })
      // Sem a releitura, o aviso ainda não apareceu quando a pessoa recarrega.
      if (!leu) await p.route(/\/v1\/sincronizar/, (rota) => (solta ? rota.fallback() : undefined))
      await dizer(p, recusada)
      await dizer(p, presa)
      if (leu) {
        ok(await mostra(p, new RegExp(`Não foi gravado: ${motivo}.*O resto está guardado neste navegador`)), 'a pessoa lê a recusa da primeira mesmo com a segunda presa')
        ok((await ate(async () => (await naConversa(p, recusada)) === 0)) && (await naConversa(p, presa)) === 1, 'a recusada sai da conversa, e a presa fica')
        await p.screenshot({ path: `${out}/fila-recusa-e-presa.png` })
        solta = true
      } else {
        ok((await ate(async () => (await recusas(p)).length === 1)) && !(await mostra(p, /Não foi gravado/, 1000)), 'a recusa chegou e está guardada, e a pessoa ainda não leu')
        solta = true
        await p.reload()
        ok(await mostra(p, new RegExp(`Não foi gravado: ${motivo}\\. Era a mensagem ${recusada}`), 30000), 'recarregou antes de ler: o aviso da primeira aparece depois, e diz qual era')
        ok(idas === 1, `o aviso é o que estava guardado: a recusada não foi mandada de novo (${idas})`)
        ok((await naConversa(p, recusada)) === 0, 'e ela não está na conversa')
      }
      ok(await ate(() => gravou(presa), 40000), 'a segunda é gravada')
      ok(await ate(async () => (await guardadas(p)).length === 0), 'e nada sobra guardado')
      await p.context().close()
    }
  }

  /* ---------- 12. A recusa chega ao abrir, e o escritório não abre ---------- */
  if (caso(12)) {
    const motivo = 'Você saiu deste canal'
    const p = await abrir(/Ana Souza/)
    const texto = `Recusada ao abrir ${marca()}`
    let etapa = 'presa'
    let recusadas = 0
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (!comChave(rota, texto) ? rota.fallback() : etapa === 'presa' ? rota.abort() : (recusadas++, rota.fulfill(recusado(motivo)))))
    await p.route(/\/v1\/sincronizar/, (rota) => (etapa === 'recusa' ? rota.abort() : rota.fallback()))
    await dizer(p, texto)
    await p.waitForTimeout(800)
    // Espera a trava da página anterior soltar, para a fila ser desta já na abertura.
    await p.goto('about:blank')
    await p.waitForTimeout(1500)
    etapa = 'recusa'
    await p.goto(GERAL)
    ok(await mostra(p, 'Não foi possível abrir os dados do escritório', 60000), 'o escritório não abriu')
    ok((await recusas(p)).length === 1 && recusadas === 1, `e a recusa continua guardada (${recusadas} ida)`)
    etapa = 'abre'
    await p.reload()
    ok(await mostra(p, new RegExp(`Não foi gravado: ${motivo}`), 30000), 'recarregou: a pessoa lê o que foi recusado')
    ok(recusadas === 1, `sem mandar de novo (${recusadas})`)
    await p.screenshot({ path: `${out}/fila-recusa-ao-abrir.png` })
    ok(await ate(async () => (await guardadas(p)).length === 0), 'e, lida, ela sai do navegador')
    await p.context().close()
  }

  /* ---------- 13. O caminho até o servidor responde no lugar dele ---------- */
  if (caso(13)) {
    const p = await abrir(/Ana Souza/)
    const texto = `Endereço fora do ar ${marca()}`
    let fora = 3
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (comChave(rota, texto) && fora-- > 0 ? rota.fulfill({ status: 404, contentType: 'text/html', headers: { 'access-control-allow-origin': '*' }, body: '<html><body>Application not found</body></html>' }) : rota.fallback()))
    await anotarAvisos(p)
    await dizer(p, texto)
    ok(await mostra(p, /O servidor não respondeu\. O que você fez está guardado/), 'um 404 que não é da Heild não é recusa: a escrita espera')
    ok(await ate(() => gravou(texto), 60000), 'e entra quando o servidor volta')
    const avisos = await p.evaluate(() => window.avisos)
    ok(avisos.length === 0 && !(await p.getByText(/Application not found/).count()), `sem "não foi gravado" e sem HTML na tela (${avisos.join(' | ') || 'nenhum aviso'})`)
    await p.context().close()
  }

  /* ---------- 14. A recusada estava presa, e a pessoa já fez outra, que gravou ---------- */
  if (caso(14)) {
    const p = await abrir(/Ana Souza/)
    const [primeira, segunda] = [`Ficou presa ${marca()}`, `Feita depois ${marca()}`]
    // A rede só volta com a segunda já na fila: a nova tentativa da primeira não resolve antes.
    await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => (!comChave(rota, primeira) ? rota.fallback() : (await guardadas(p)).some((x) => x.includes(segunda)) ? rota.fulfill(recusado('Sua conta não tem esse setor.')) : rota.abort()))
    await dizer(p, primeira)
    await mostra(p, /O servidor não respondeu/)
    await dizer(p, segunda)
    ok(await mostra(p, new RegExp(`Não foi gravado: Sua conta não tem esse setor\\. Era a mensagem ${primeira}`)), 'o aviso diz qual não entrou, e não é a última que ela fez')
    ok((await gravou(segunda)) && (await ate(async () => (await naConversa(p, primeira)) === 0)) && (await naConversa(p, segunda)) === 1, 'a última gravou e continua na conversa')
    await p.screenshot({ path: `${out}/fila-qual-era.png` })
    await p.waitForTimeout(9000)
    ok(await naTela(p, /Não foi gravado/), 'nove segundos depois, o aviso continua lá')
    await p.getByRole('button', { name: 'Fechar notificação' }).first().click()
    ok(await ate(async () => !(await naTela(p, /Não foi gravado/)), 3000), 'e sai quando a pessoa fecha')
    await p.context().close()
  }

  /* ---------- 15. Outra pessoa entrou no mesmo navegador com o aviso a caminho ---------- */
  if (caso(15)) {
    const p = await abrir(/Ana Souza/)
    const texto = `Da Ana ${marca()}`
    let relendo = 0
    let devagar = true
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (comChave(rota, texto) ? rota.fulfill(recusado('Este canal é só de leitura')) : rota.fallback()))
    await p.route(/\/v1\/sincronizar\?classes=1,2$/, async (rota) => {
      if (devagar && deQuem(rota.request()).includes('"u3"')) {
        relendo++
        await new Promise((r) => setTimeout(r, 6000))
      }
      await rota.fallback().catch(() => undefined)
    })
    await anotarAvisos(p)
    await dizer(p, texto)
    ok(await ate(() => relendo > 0), 'a recusa chegou, e a releitura está a caminho')
    await sair(p)
    // Sem recarregar: a página é a mesma, com o aviso já colhido.
    await p.evaluate(() => (window.mesma = true))
    await entrar(p, /Rafael/)
    await p.waitForTimeout(9000)
    const lidos = await p.evaluate(() => (window.mesma ? window.avisos : ['a página recarregou']))
    ok(lidos.length === 0, `quem entrou não lê a recusa da outra (${lidos.join(' | ') || 'nenhum aviso'})`)
    ok((await recusas(p)).length === 1, 'e ela continua guardada')
    devagar = false
    await sair(p)
    await entrar(p, /Ana Souza/)
    ok(await mostra(p, /Não foi gravado: Este canal é só de leitura/, 20000), 'a Ana volta e lê')
    ok(await ate(async () => (await recusas(p)).length === 0), 'e, lida, ela sai do navegador')
    await sair(p)
    await entrar(p, /Rafael/)
    ok(!(await naTela(p, /Não foi gravado/)), 'o aviso que ela não fechou não fica para quem entra depois')
    await p.context().close()
  }

  /* ---------- 16. Duas abas da mesma pessoa, cada uma com a sua recusa ---------- */
  if (caso(16)) {
    const p = await abrir(/Ana Souza/)
    const sessao = await p.evaluate(() => ({ ...sessionStorage }))
    const q = await p.context().newPage()
    q.setDefaultTimeout(15000)
    await q.addInitScript((x) => Object.entries(x).forEach(([k, v]) => k.startsWith('heild:sessao') && sessionStorage.setItem(k, v)), sessao)
    await q.goto(GERAL)
    await pronto(q)
    await q.waitForTimeout(1500)
    const textos = [`Na primeira aba ${marca()}`, `Na segunda aba ${marca()}`]
    for (const [i, aba] of [p, q].entries()) {
      await aba.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (comChave(rota, textos[i]) ? rota.fulfill(recusado('Este canal é só de leitura')) : rota.fallback()))
      await anotarAvisos(aba)
    }
    await Promise.all([dizer(p, textos[0]), dizer(q, textos[1])])
    ok(await ate(async () => (await p.evaluate(() => window.avisos.length)) > 0 && (await q.evaluate(() => window.avisos.length)) > 0), 'as duas abas avisam')
    await p.waitForTimeout(4000)
    const lidos = [await p.evaluate(() => window.avisos), await q.evaluate(() => window.avisos)]
    ok(lidos.every((x, i) => x.length > 0 && x.every((a) => a.includes(textos[i]))), `cada uma só o que foi feito nela (${lidos.map((x) => x.join(' | ')).join(' // ')})`)
    ok(await ate(async () => (await guardadas(p)).length === 0), 'e nada sobra guardado')
    await p.context().close()
  }

  /* ---------- 17. Gravou, a resposta se perdeu, e a conta foi desativada ---------- */
  if (caso(17)) {
    const p = await abrir(/Rafael/)
    const texto = `Gravou sem resposta ${marca()}`
    let caiu = false
    let segunda = false
    let soltar
    // O servidor guarda o perfil por um instante: a repetição só vale depois que ele já sabe da desativação.
    let sabe = false
    p.on('response', (r) => r.status() === 403 && (sabe = true))
    const solta = new Promise((r) => (soltar = r))
    await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
      if (!comChave(rota, texto)) return rota.fallback()
      if (caiu) {
        segunda = true
        await solta
        return rota.fallback()
      }
      caiu = true
      const q = rota.request()
      await fetch(q.url(), { method: 'POST', headers: q.headers(), body: q.postData() })
      await rota.abort()
    })
    try {
      await dizer(p, texto)
      ok(await ate(() => gravou(texto)), 'a mensagem foi gravada, e a resposta não voltou')
      await ate(() => segunda, 30000)
      await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u7'`
      await ate(() => sabe)
      soltar()
      ok(await ate(async () => (await p.evaluate(() => sessionStorage.getItem('heild:sessao'))) === null && (await guardadas(p)).some((x) => x.includes(texto)), 30000), 'a conta foi desativada: ele sai, e a escrita sem resposta fica guardada')
      // Recarrega com a conta ainda desativada: na tela de entrada não há de quem seja, e a próxima pessoa não é ele.
      await p.reload()
      await pronto(p)
      await p.waitForTimeout(6000)
      ok((await guardadas(p)).some((x) => x.includes(texto)), 'recarregou com a conta desativada: continua guardada')
      await entrar(p, /Ana Souza/)
      await p.waitForTimeout(4000)
      ok(!(await naTela(p, /ter sido gravado|Não foi gravado|está guardado/)) && (await guardadas(p)).some((x) => x.includes(texto)), 'outra conta entra, não lê, e ela continua guardada')
      await sair(p)
    } finally {
      soltar()
      await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u7'`
    }
    await p.reload()
    await pronto(p)
    await entrar(p, /Rafael/)
    ok(await ate(async () => (await guardadas(p)).length === 0, 20000), 'a pessoa volta, a mesma escrita vai de novo, com a mesma chave, e a fila esvazia')
    ok((await quantas(texto)) === 1 && (await ate(async () => (await naConversa(p, texto)) === 1)), 'e a mensagem está na conversa, uma vez')
    ok(!(await naTela(p, /ter sido gravado|Não foi gravado/)), 'sem aviso: o servidor confirmou que tinha gravado')
    await p.context().close()
  }

  /* ---------- 18. Restaurar a demonstração não deu certo ---------- */
  if (caso(18))
    for (const [como, responder, mensagem] of [
      ['o servidor recusou', (rota) => rota.fulfill({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'SERVICO_INDISPONIVEL', mensagem: 'O escritório está em uso. Tente de novo.' }) }), /Não restaurou o escritório .*\(503\)/],
      ['a rede caiu', (rota) => rota.abort(), /Failed to fetch/],
    ]) {
      const p = await abrir(/Fernanda/)
      const texto = `Antes de restaurar ${marca()}`
      let presa = true
      let pedidos = 0
      await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (presa && comChave(rota, texto) ? rota.abort() : rota.fallback()))
      await p.route(/\/v1\/demonstracao\/restaurar/, (rota) => (pedidos++, responder(rota)))
      await dizer(p, texto)
      await mostra(p, /O servidor não respondeu/)
      await p.getByRole('button', { name: /Demonstração/ }).first().click()
      await p.getByRole('button', { name: /Resetar o ambiente/ }).click()
      await p.getByRole('button', { name: 'Resetar agora' }).click()
      ok((await mostra(p, mensagem, 30000)) && pedidos === 1, `${como}: a restauração não aconteceu (${pedidos} pedido)`)
      ok((await guardadas(p)).some((x) => x.includes(texto)), `${como}: o que estava por mandar continua guardado`)
      presa = false
      // Resetar tira a pessoa da tela: o que é dela espera por ela.
      await p.reload()
      await pronto(p)
      await entrar(p, /Fernanda/)
      ok(await ate(() => gravou(texto), 60000), `${como}: e vai quando ela entra de novo`)
      await p.context().close()
    }

  /* ---------- 19. Fechou a aba com a escrita presa, abriu outra e entrou de novo ---------- */
  if (caso(19)) {
    const p = await abrir(/Ana Souza/)
    const texto = `Antes de fechar ${marca()}`
    let presa = true
    await p.context().route(/\/v1\/(ferramentas|operacoes)/, (rota) => (presa && comChave(rota, texto) ? rota.abort() : rota.fallback()))
    await dizer(p, texto)
    await mostra(p, /O servidor não respondeu/)
    const q = await p.context().newPage()
    q.setDefaultTimeout(15000)
    await p.close()
    await q.goto(base)
    await pronto(q)
    // Fica na tela de entrada, onde não há quem leia.
    await q.waitForTimeout(3000)
    await entrar(q, /Ana Souza/)
    ok(await ate(async () => (await naConversa(q, texto)) === 1, 4000), 'entrou pela tela de entrada: a mensagem que ainda não foi está na conversa')
    ok(await mostra(q, /O servidor não respondeu\. O que você fez está guardado/, 5000), 'e a pessoa lê que ela está guardada')
    presa = false
    ok(await ate(() => gravou(texto), 70000), 'e entra quando a rede volta')
    await q.context().close()
  }

  /* ---------- 20. A trava da página anterior demora a soltar, e a pessoa não mexe em nada ---------- */
  if (caso(20))
    for (const [quanto, ms] of [['5 s', 5000], ['9 s', 9000]]) {
      const p = await abrir(/Ana Souza/)
      const [presa, recusada] = [`Trava longa ${marca()}`, `Recusada na trava ${marca()}`]
      let solta = false
      await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (comChave(rota, recusada) ? rota.fulfill(recusado('Este canal é só de leitura')) : !solta && comChave(rota, presa) ? rota.abort() : rota.fallback()))
      // Sem a releitura, a recusa fica guardada sem ter sido lida.
      await p.route(/\/v1\/sincronizar/, (rota) => (solta || !lendo ? rota.fallback() : undefined))
      let lendo = true
      await dizer(p, recusada)
      await dizer(p, presa)
      ok((await ate(async () => (await recusas(p)).length === 1)) && (await guardadas(p)).some((x) => x.includes(presa)), `${quanto}: uma recusa sem ler e uma escrita por mandar, guardadas`)
      const segura = await p.context().newPage()
      await segura.goto(`${base}favicon.svg`)
      const aba = await p.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('heild:fila-api:')).split(':').at(-1))
      await segura.evaluate(([nome, ms]) => void navigator.locks.request(nome, () => new Promise((r) => setTimeout(r, ms))), [`heild:aba:${aba}`, ms])
      await p.bringToFront()
      lendo = false
      await p.reload()
      await pronto(p)
      ok(await ate(async () => (await naConversa(p, presa)) === 1, ms + 8000), `trava presa ${quanto}: a mensagem que não foi volta para a tela`)
      ok(await mostra(p, new RegExp(`Não foi gravado: Este canal é só de leitura\\. Era a mensagem ${recusada}`), 8000), `trava presa ${quanto}: e a pessoa lê o que foi recusado`)
      solta = true
      ok(await ate(() => gravou(presa), 40000), `trava presa ${quanto}: e a que faltava é gravada`)
      await p.context().close()
    }

  /* ---------- 21. No celular aparece um aviso por vez: o que esperava atrás não se perde ---------- */
  const avisosNaTela = (p) => p.locator('[aria-label="Notificações"][aria-live]')
  /** Dentro da janela, inteiro: é o que a pessoa consegue tocar. */
  const aVista = async (p, alvo) => {
    const [c, v] = [await alvo.boundingBox({ timeout: 3000 }).catch(() => null), p.viewportSize()]
    return !!c && c.x >= 0 && c.y >= 0 && c.x + c.width <= v.width && c.y + c.height <= v.height
  }
  if (caso(21)) {
    const p = await abrir(/Ana Souza/)
    await p.setViewportSize({ width: 390, height: 844 })
    const textos = [`Primeira recusada ${marca()}`, `Segunda recusada ${marca()}`]
    const motivos = ['Este canal é só de leitura', 'Você saiu deste canal']
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => {
      const i = textos.findIndex((t) => comChave(rota, t))
      return i < 0 ? rota.fallback() : rota.fulfill(recusado(motivos[i]))
    })
    // Dois avisos, a segunda enquanto a primeira ainda não teve os 2 s na tela.
    await dizer(p, textos[0])
    ok(await mostra(p, new RegExp(motivos[0])), 'no celular, a primeira recusa aparece')
    await dizer(p, textos[1])
    ok(await mostra(p, new RegExp(motivos[1])), 'a segunda aparece por cima')
    ok((await ate(async () => (await naTela(p, new RegExp(motivos[0]))) === 0, 3000)) && (await mostra(p, /^Mais 1 aviso$/, 3000)), 'e a conta diz que há mais 1')
    await p.waitForTimeout(3000)
    const sobrou = await recusas(p)
    ok(sobrou.length <= 1 && !sobrou.some((x) => x.includes(motivos[1])), `a que foi lida saiu do navegador (${sobrou.length})`)
    await p.screenshot({ path: `${out}/avisos-celular.png` })
    if (sobrou.length) {
      await p.reload()
      ok(await mostra(p, new RegExp(motivos[0]), 30000), 'recarregou sem fechar: a que esperava atrás aparece')
      ok(await ate(async () => (await recusas(p)).length === 0, 6000), 'e só então sai do navegador')
    } else ok(false, 'a que esperava atrás continua guardada: ninguém a leu')
    await p.context().close()
  }

  /* ---------- 22. Aviso comprido e muitos avisos: o botão de fechar fica sempre ao alcance ---------- */
  if (caso(22))
    for (const [onde, largura, altura, cabem] of [['computador', 1440, 900, 3], ['celular', 390, 844, 1], ['celular deitado', 844, 390, 1]]) {
      const p = await abrir(/Ana Souza/)
      const motivo = 'Este motivo é comprido de propósito, para passar da altura da tela. '.repeat(40)
      const quantos = 5
      const textos = Array.from({ length: quantos }, (_, i) => `Comprida ${i} ${marca()}`)
      await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (textos.some((t) => comChave(rota, t)) ? rota.fulfill(recusado(motivo)) : rota.fallback()))
      for (const [i, t] of textos.entries()) {
        await dizer(p, t)
        ok(await ate(async () => (await avisosNaTela(p).getByRole('button', { name: 'Fechar notificação' }).count()) >= Math.min(i + 1, cabem) && (await naConversa(p, t)) === 0), `${onde}: o aviso ${i + 1} chegou`)
        await p.waitForTimeout(600)
      }
      await p.setViewportSize({ width: largura, height: altura })
      await p.waitForTimeout(800)
      const fechar = avisosNaTela(p).getByRole('button', { name: 'Fechar notificação' })
      const todosAVista = async () => (await Promise.all((await fechar.all()).map((b) => aVista(p, b)))).every(Boolean)
      ok((await fechar.count()) === cabem && (await todosAVista()), `${onde}: ${cabem} à vista, e dá para fechar cada um (${await fechar.count()})`)
      const mais = avisosNaTela(p).getByRole('button', { name: new RegExp(`^Mais ${quantos - cabem} avisos$`) })
      ok((await mais.count()) === 1 && (await aVista(p, mais)), `${onde}: e a conta do resto está à vista`)
      const texto = avisosNaTela(p).locator('[data-area-rolagem]').last()
      ok(await texto.evaluate((e) => e.scrollHeight > e.clientHeight + 1 && (e.scrollTo(0, e.scrollHeight), e.scrollTop > 0)), `${onde}: o texto comprido rola até o fim`)
      await p.screenshot({ path: `${out}/avisos-compridos-${largura}.png` })
      await mais.click()
      await p.waitForTimeout(600)
      ok((await fechar.count()) === quantos, `${onde}: a conta abre a lista com todos (${await fechar.count()})`)
      await fechar.first().scrollIntoViewIfNeeded()
      ok((await aVista(p, fechar.first())) && (await aVista(p, avisosNaTela(p).getByRole('button', { name: 'Mostrar menos' }))), `${onde}: na lista, o primeiro se fecha e a lista se recolhe`)
      await p.screenshot({ path: `${out}/avisos-lista-${largura}.png` })
      for (let i = quantos; i > 0; i--) {
        await fechar.last().click()
        await ate(async () => (await fechar.count()) <= Math.max(i - 1, 0), 3000)
      }
      ok((await fechar.count()) === 0 && (await recusas(p)).length === 0, `${onde}: fechados todos, nada fica guardado`)
      await p.context().close()
    }

  /* ---------- 23. O lote do tempo, com o servidor de verdade pulando a maior parte ---------- */
  if (caso(23)) {
    // Doze itens por cima de uma hora já confirmada, que a tela ainda não sabe que está lá.
    const m = marca()
    const [{ escritorio_id: esc }] = await sql`select escritorio_id from usuario where id = 'u3'`
    const as = (h) => `2026-11-17T${h}:00-03:00`
    for (let i = 0; i < 12; i++)
      await sql`insert into item_confirmacao ${sql({ escritorio_id: esc, id: `ic-lote-${m}-${randomUUID()}`, usuario_id: 'u3', setor_id: 'fiscal', dia: '2026-11-17', inicio: as('04:00'), fim: as('05:00'), tipo: 'sessao_longa', texto: `Item do lote ${i}`, pista: 'x', sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010', minutos: 60 }, situacao: 'marcado', expira_em: new Date(Date.now() + 7 * 86400000).toISOString() })}`
    const p = await abrir(/Ana Souza/, `${base}#/timesheet/confirmacoes`)
    const confirmar = p.getByRole('button', { name: 'Confirmar tudo marcado' })
    await confirmar.waitFor({ timeout: 20000 })
    const marcados = Number((await p.getByText(/^\d+ marcados com a sugestão$/).innerText()).split(' ')[0])
    ok(marcados >= 12, `há um lote para confirmar (${marcados})`)
    await sql`insert into sessao_trabalho ${sql({ escritorio_id: esc, id: `ss-lote-${m}`, ator_tipo: 'pessoa', ator_id: 'u3', usuario_dono_id: 'u3', cliente_id: 'c3', setor_id: 'fiscal', atividade_id: 'FIS-010', rotulo: 'DCTFWeb', inicio: as('04:00'), fim: as('05:00'), origem: 'confirmacao', confianca: 'confirmada', pacote: 'contabil' })}`
    await anotarAvisos(p)
    await confirmar.click()
    ok(await mostra(p, new RegExp(`^Enviando ${marcados} itens para confirmar$`), 3000), 'antes da resposta, a tela diz que está enviando, e não que confirmou')
    ok((await avisosNaTela(p).getByText(/confirmados?$/).count()) === 0, 'e ninguém lê "N confirmados"')
    ok(await mostra(p, /Não foi gravado: .*hora confirmada.* e mais 9\./), 'a pessoa lê que os doze não entraram, e por quê')
    await p.screenshot({ path: `${out}/lote-pulado.png` })
    ok(await ate(async () => (await sql`select 1 from item_confirmacao where id like ${`ic-lote-${m}-%`} and situacao = 'marcado'`).length === 12), 'e eles continuam à espera')
    await p.context().close()
  }

  await b.close()
  await sql.end()
  process.exit(falhas ? 1 : 0)
})().catch((e) => {
  console.log('FALHA ' + (e.stack ?? e))
  process.exit(1)
})

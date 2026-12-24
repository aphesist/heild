// O que era de uma pessoa não fica no navegador para a próxima (BE-SYNC). Sai, troca de conta, perde a conta e troca de
// escritório, sempre com leituras e escritas a caminho, e olha a memória da página a cada mudança (pelo depurador do
// Chromium, sem porta nova no app), o armazenamento e o texto da tela.
// Uso: node scripts/suite-tela.cjs --modo=api --so=troca-de-sessao
const { chromium } = require('playwright')
const postgres = require('postgres')
const { randomUUID } = require('crypto')
const path = require('path')

const PRIVADA = 'ci-s05-pessoal-u1-u2'
/** O que a tela de entrada mostra; `registro_tela` só com os nomes das unidades. */
const DA_ENTRADA = ['escritorio', 'assinatura', 'usuario', 'vinculo_setor', 'excecao_tela', 'carteira_cliente', 'convite', 'registro_tela']

;(async () => {
  const out = path.resolve(process.argv[2] || '.')
  const { URL_APP: base, URL_API: api, URL_BANCO } = process.env
  if (!base || !api || !URL_BANCO) throw new Error('Rode pela suite-tela.cjs --modo=api: ela sobe o banco, o worker e a API deste teste.')
  const sql = postgres(URL_BANCO, { max: 2, onnotice: () => {} })
  const b = await chromium.launch()
  let falhas = 0
  const ok = (certo, m) => {
    if (!certo) falhas++
    console.log((certo ? 'ok   ' : 'FALHA') + ' ' + m)
  }
  const deQuem = (q) => Buffer.from((q.headers().authorization ?? '').split('.')[1] ?? '', 'base64url').toString()

  /** Tudo que a conta lê no servidor, por ela mesma: o que passar disso na memória dela é de outra pessoa. */
  const oQueLe = async (usuario_id, escritorio_id = 'esc-andrade') => {
    const pedir = async (metodo, caminho, corpo, token) => {
      const r = await fetch(api + caminho, { method: metodo, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: corpo && JSON.stringify(corpo) })
      if (!r.ok) throw new Error(`${caminho}: ${r.status} ${await r.text()}`)
      return r.json()
    }
    const { token } = await pedir('POST', '/v1/auth/demonstracao', { escritorio_id, usuario_id })
    const tabelas = (await pedir('GET', '/v1/sincronizar?classes=1,2', undefined, token)).tabelas
    const chaves = Object.entries(tabelas).flatMap(([t, ls]) => ls.map((l) => `${t} ${l.id}`))
    for (const [t, ferramenta] of [['evento', 'evento.listar'], ['mensagem_interna', 'mensagem_interna.listar']]) {
      let cursor
      do {
        const r = await pedir('POST', `/v1/ferramentas/${ferramenta}`, { visao: 'tela', limite: 100, ...(t === 'evento' ? { so_linha_do_tempo: false } : {}), ...(cursor ? { cursor } : {}) }, token)
        chaves.push(...r.dados.linhas.map((l) => `${t} ${l.id}`))
        cursor = r.pagina.ha_mais ? r.pagina.cursor : null
      } while (cursor)
    }
    return chaves
  }

  const abrir = async () => {
    const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
    p.setDefaultTimeout(25000)
    p.on('pageerror', (e) => ok(false, `erro na página: ${e.message}`))
    await p.goto(base)
    await p.getByRole('button', { name: /Fernanda/ }).first().waitFor({ state: 'visible', timeout: 45000 })
    await vigiar(p)
    return p
  }
  /** Acha o banco do app na memória da página e passa a olhar cada mudança dele. */
  const vigiar = async (p) => {
    const cdp = await p.context().newCDPSession(p)
    const { result: proto } = await cdp.send('Runtime.evaluate', { expression: 'Object.prototype' })
    const { objects } = await cdp.send('Runtime.queryObjects', { prototypeObjectId: proto.objectId })
    // Olha a memória a cada mudança dela. `anotado`: o que apareceu e não podia, por quem estava na tela.
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: objects.objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        const banco = this.find((o) => { try { return Object.hasOwn(o, 'escritorioId') && Object.hasOwn(o, 'adaptador') && Object.hasOwn(o, 'estado') } catch { return false } })
        if (!banco) return false
        window.__banco = banco
        window.__vigia = { anteriores: new Set(), entrada: [], podem: {}, vazou: {}, texto: {}, marcas: [] }
        const olhar = () => {
          const v = window.__vigia
          const quem = sessionStorage.getItem('heild:sessao') ?? 'entrada'
          const podem = v.podem[banco.escritorioId + ' ' + quem]
          const anotar = (onde, x) => ((v[onde][quem] ??= {})[x] = ((v[onde][quem] ??= {})[x] ?? 0) + 1)
          for (const [t, ls] of Object.entries(banco.foto)) for (const l of ls) {
            if (l.escritorio_id !== banco.escritorioId && t !== 'escritorio') anotar('vazou', 'de outro escritório: ' + t)
            else if (quem === 'entrada' ? !v.entrada.includes(t) : podem && v.anteriores.has(t + ' ' + l.id) && !podem.has(t + ' ' + l.id)) anotar('vazou', t + ' ' + l.id)
          }
        }
        banco.assinar(olhar)
        // Pedido com a credencial de quem não está mais na tela. (Na demonstração, a tela de entrada lê com a conta de
        // administrador do escritório, que é a u1: dela, só conta o que sai com outra pessoa na tela.)
        window.__comOutra = []
        const buscar = window.fetch
        window.fetch = (url, o) => {
          const token = (o?.headers?.authorization ?? '').split('.')[1]
          const de = token && /"(u\\d+)"/.exec(atob(token.replace(/-/g, '+').replace(/_/g, '/')))?.[1]
          const agora = sessionStorage.getItem('heild:sessao')
          if (de && de !== agora && (agora || de !== 'u1')) window.__comOutra.push(de + ' com ' + agora + ' na tela: ' + new URL(url).pathname)
          return buscar(url, o)
        }
        setInterval(olhar, 5)
        const ver = () => {
          const v = window.__vigia
          const quem = sessionStorage.getItem('heild:sessao') ?? 'entrada'
          const tela = document.body.innerText
          for (const m of v.marcas) if (tela.includes(m.texto) && !m.de.includes(quem)) (v.texto[quem] ??= {})[m.texto] = true
          requestAnimationFrame(ver)
        }
        requestAnimationFrame(ver)
        return true
      }`,
    })
    if (!result.value) throw new Error('não achei o banco na memória da página')
    await p.evaluate((e) => (window.__vigia.entrada = e), DA_ENTRADA)
  }
  const pronta = (p, id) => p.waitForFunction((x) => sessionStorage.getItem('heild:sessao') === x && window.__banco.estado === 'pronto' && !window.__banco.trocando && window.__banco.foto.usuario.length > 1, id)
  const entrar = async (p, nome, id) => {
    await p.getByRole('button', { name: nome }).first().click()
    await p.getByRole('button', { name: 'Entrar', exact: true }).click()
    await p.waitForTimeout(400)
    if (await p.getByLabel('Código').count()) {
      await p.getByLabel('Código').fill('123456')
      await p.keyboard.press('Enter')
    }
    await p.waitForFunction((x) => sessionStorage.getItem('heild:sessao') === x, id)
  }
  const painel = async (p, fazer) => {
    await p.getByRole('button', { name: /^Demonstração/ }).click()
    await fazer()
  }
  /** Lembra o que a memória tem agora (é da pessoa que vai sair) e o que cada uma das próximas pode ler. */
  const marcar = (p, podem) =>
    p.evaluate((podem) => {
      const v = window.__vigia
      for (const [t, ls] of Object.entries(window.__banco.foto)) for (const l of ls) v.anteriores.add(`${t} ${l.id}`)
      v.podem = Object.fromEntries(Object.entries(podem).map(([k, l]) => [k, new Set(l)]))
      Object.assign(v, { vazou: {}, texto: {} })
      return v.anteriores.size
    }, podem)
  const vigia = (p) => p.evaluate(() => ({ vazou: window.__vigia.vazou, texto: window.__vigia.texto }))
  /** Segura as respostas (o servidor já fez): tudo volta quando quem pediu não está mais na tela. */
  const atrasar = async (p, quem, escritaMs = 2500) => {
    const presas = { leituras: 0, escritas: 0 }
    await p.route(/\/v1\/(sincronizar|ferramentas|operacoes)/, async (rota) => {
      if (!deQuem(rota.request()).includes(`"${quem}"`)) return rota.fallback()
      const escrita = !!rota.request().headers()['idempotency-key']
      const resposta = await rota.fetch().catch(() => null)
      if (!resposta) return rota.abort().catch(() => {})
      presas[escrita ? 'escritas' : 'leituras']++
      await new Promise((r) => setTimeout(r, escrita ? escritaMs : 3500))
      await rota.fulfill({ response: resposta }).catch(() => {})
    })
    return presas
  }
  /** Põe leituras de todo tipo e uma escrita a caminho, em nome de quem está na tela. */
  const emVoo = async (p, texto) => {
    await sql`update cliente set atualizado_em = now() where escritorio_id = 'esc-andrade' and id = (select id from cliente where escritorio_id = 'esc-andrade' order by id limit 1)`
    await p.evaluate(({ PRIVADA }) => {
      const a = window.__banco.adaptador
      for (const f of ['mensagem_interna.listar', 'evento.listar']) a.consultar(f, { visao: 'tela', limite: 100, ...(f === 'evento.listar' ? { so_linha_do_tempo: false } : { conversa_interna_id: PRIVADA }) }).catch(() => {})
    }, { PRIVADA })
    const caixa = p.getByRole('textbox', { name: /^Mensagem para/ }).filter({ visible: true }).last()
    await caixa.fill(texto)
    await caixa.press('Enter')
    await p.waitForTimeout(400)
  }
  const guardado = (p, textos) => p.evaluate((textos) => [localStorage, sessionStorage].flatMap((s) => Object.keys(s).filter((k) => textos.some((t) => s.getItem(k).includes(t)))), textos)
  const resumo = (o) => (Object.keys(o).length ? JSON.stringify(o).slice(0, 400) : 'nada')

  const daAna = await oQueLe('u3')
  const [{ corpo: privado }] = await sql`select corpo from mensagem_interna where escritorio_id = 'esc-andrade' and id = 'mn-s05-p1'`
  const trecho = privado.slice(privado.indexOf('pediu'), privado.indexOf('pediu') + 30)

  for (const [caso, como] of [['sai e outra pessoa entra', 'sair'], ['troca de conta direto no painel', 'trocar'], ['perde a conta e outra pessoa entra', 'perder']]) {
    const [nome, id] = como === 'perder' ? [/João Pereira/, 'u2'] : [/Fernanda/, 'u1']
    const p = await abrir()
    await entrar(p, nome, id)
    await pronta(p, id)
    await p.goto(`${base}#/interna/conversas?conversaInterna=${PRIVADA}`)
    await p.getByRole('button', { name: 'Entendi' }).click({ timeout: 4000 }).catch(() => {}) // só na primeira visita
    await p.getByText(trecho).filter({ visible: true }).first().waitFor({ state: 'visible' })
    await p.waitForTimeout(1500)
    const texto = `Só entre nós ${randomUUID().slice(0, 8)}`
    await marcar(p, { 'esc-andrade u3': daAna })
    await p.evaluate((m) => (window.__vigia.marcas = m), [{ texto: trecho, de: [id] }, { texto, de: [id] }])
    const presas = await atrasar(p, id)
    await emVoo(p, texto)
    try {
      if (como === 'sair') {
        await p.getByRole('button', { name: 'Conta', exact: true }).click()
        await p.getByRole('button', { name: 'Sair', exact: true }).click()
        await entrar(p, /Ana Souza/, 'u3')
      } else if (como === 'trocar') await painel(p, () => p.getByRole('button', { name: /Ana Souza Membro/ }).click())
      else {
        await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u2'`
        await p.getByText(/Sua conta não está mais ativa/).first().waitFor({ state: 'visible' })
        await entrar(p, /Ana Souza/, 'u3')
      }
      await pronta(p, 'u3')
      // O que estava preso volta agora, com a Ana na tela.
      await p.waitForTimeout(4500)
      const v = await vigia(p)
      // O que nasceu durante o caso, e a Ana lê, não é vazamento: a lista dela é a de agora.
      const agora = new Set(await oQueLe('u3'))
      for (const [quem, achadas] of Object.entries(v.vazou)) {
        if (quem === 'u3') for (const k of Object.keys(achadas)) if (agora.has(k)) delete achadas[k]
        if (!Object.keys(achadas).length) delete v.vazou[quem]
      }
      ok(presas.leituras > 0 && presas.escritas > 0, `${caso}: havia leituras (${presas.leituras}) e escritas (${presas.escritas}) a caminho`)
      ok(!Object.keys(v.vazou).length, `${caso}: em nenhum momento a memória teve linha de quem saiu (${resumo(v.vazou)})`)
      ok(!Object.keys(v.texto).length, `${caso}: e a pessoa seguinte não viu nada dela (${resumo(v.texto)})`)
      ok((await p.evaluate(() => window.__banco.foto.tarefa.length)) > 0, `${caso}: a Ana está com o que é dela na tela`)
      const [linha] = await sql`select autor_id from mensagem_interna where corpo = ${texto}`
      ok(linha?.autor_id === id, `${caso}: o que estava sendo gravado ficou em nome de quem fez (${linha?.autor_id ?? 'não gravou'})`)
      const comOutra = await p.evaluate(() => window.__comOutra)
      ok(!comOutra.length, `${caso}: depois da troca, nenhum pedido saiu com a credencial dela (${comOutra.join(', ') || 'nenhum'})`)
      const sobrou = await guardado(p, [trecho, texto])
      ok(!sobrou.length, `${caso}: o armazenamento do navegador não guarda o que ela leu nem o que ela escreveu (${sobrou.join(', ') || 'nada'})`)
      await p.screenshot({ path: `${out}/troca-${como}.png` })
    } finally {
      await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u2'`
      await p.unrouteAll({ behavior: 'ignoreErrors' })
      await p.context().close()
    }
  }

  /* ---------- As telas principais, na troca direta: algum texto que só a anterior lê aparece para a seguinte? ---------- */
  for (const pagina of ['inicio', 'painel', 'clientes', 'crm', 'timesheet', 'financeiro', 'arquivos']) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    await p.goto(`${base}#/${pagina}`)
    await p.waitForTimeout(2000)
    await marcar(p, { 'esc-andrade u3': daAna })
    const marcas = await p.evaluate((podem) => {
      const ana = new Set(podem)
      const seus = []
      const dela = []
      for (const t of ['tarefa', 'documento', 'conversa', 'mensagem', 'evento', 'cartao_aprovacao', 'cobranca', 'contrato', 'notificacao', 'mensagem_interna'])
        for (const l of window.__banco.foto[t] ?? []) (ana.has(`${t} ${l.id}`) ? dela : seus).push(...['titulo', 'nome', 'texto', 'corpo', 'assunto', 'resumo_humano', 'descricao'].map((c) => l[c]).filter((x) => typeof x === 'string' && x.length > 14).map((x) => x.slice(0, 60)))
      const comum = dela.join('\n')
      return [...new Set(seus)].filter((x) => !comum.includes(x)).map((texto) => ({ texto, de: ['u1'] }))
    }, daAna)
    await p.evaluate((m) => (window.__vigia.marcas = m), marcas)
    const antes = await p.evaluate(() => window.__vigia.marcas.filter((m) => document.body.innerText.includes(m.texto)).length)
    await atrasar(p, 'u1')
    await painel(p, () => p.getByRole('button', { name: /Ana Souza Membro/ }).click())
    await pronta(p, 'u3')
    await p.waitForTimeout(1500)
    const { texto } = await vigia(p)
    ok(!Object.keys(texto).length, `#/${pagina}: de ${marcas.length} textos que só a Fernanda lê (${antes} na tela dela), a Ana não viu nenhum (${resumo(texto)})`)
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.context().close()
  }

  /* ---------- Toda escrita que espera sai com a credencial de quem fez, ou não sai ---------- */
  const sair = async (p) => {
    await p.getByRole('button', { name: 'Conta', exact: true }).click()
    await p.getByRole('button', { name: 'Sair', exact: true }).click()
    await p.getByRole('button', { name: /Rafael/ }).first().waitFor({ state: 'visible' })
  }
  const naFila = (p) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('heild:fila-api:')).flatMap((k) => JSON.parse(localStorage[k])).filter((x) => !x.silenciosa))
  const aviso = (p, texto, ms = 20000) => p.locator('[aria-label="Notificações"][aria-live]').getByText(texto).first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false)
  const gravada = async (texto, esc = 'esc-andrade') => (await sql`select autor_id from mensagem_interna where escritorio_id = ${esc} and corpo = ${texto}`).map((l) => l.autor_id)
  const ate = async (serve, ms = 20000) => {
    for (const fim = Date.now() + ms; Date.now() < fim; await new Promise((r) => setTimeout(r, 150))) if (await serve()) return true
    return !!(await serve())
  }
  /** Quem assinou cada pedido de escrita que levou a marca. */
  const assinaturas = (p, m) => {
    const vistas = []
    p.on('request', (q) => {
      if (q.headers()['idempotency-key'] && (q.postData() ?? '').includes(m)) vistas.push({ quem: /"(u\d+)"/.exec(deQuem(q))?.[1] ?? 'escritório', porta: (q.postData() ?? '').match(/porta-[a-z-]+/)?.[0] ?? q.url() })
    })
    return vistas
  }
  /** As portas por onde uma escrita espera. O app não manda arquivo à parte (vai no pedido e na linha) nem usa `validar_apenas`. */
  const portas = (p, m) =>
    p.evaluate((m) => {
      const a = window.__banco.adaptador
      const esc = window.__banco.escritorioId
      const enviar = (porta) => ({ tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { conversa_interna_id: 'ci-geral', corpo: `${m} porta-${porta}` }, ids: [] })
      window.__chamadas = {}
      const chamar = (porta, ferramenta, entrada) => void a.chamarFerramenta(ferramenta, entrada, { escreve: true, oque: { decisao: 'o cartão Teste', assistente: 'o pedido Teste', lacuna: 'a lacuna Teste' }[porta] }).then((r) => (window.__chamadas[porta] = `respondeu ${r.status}`), () => (window.__chamadas[porta] = 'não saiu'))
      a.enfileirar(esc, enviar('fila'), { tipo: 'pessoa', usuario_id: 'u1' })
      a.enfileirar(esc, enviar('sistema'), { tipo: 'sistema' })
      a.enfileirar(esc, enviar('integrante-sem-dono'), { tipo: 'integrante', integrante_id: window.__banco.foto.integrante[0].id, dono_usuario_id: null })
      a.enfileirar(esc, { tipo: 'operacao', operacao: 'inexistente.operacao', argumentos: [`${m} porta-operacao`], ids: [] }, { tipo: 'pessoa', usuario_id: 'u1' })
      chamar('decisao', 'aprovacao.decidir', { cartao_id: 'nao-existe', decisao: 'aprovar', observacao: `${m} porta-decisao` })
      chamar('assistente', 'assistente.pedir', { texto: `${m} porta-assistente`, anexos: [] })
      chamar('lacuna', 'assistente.preencher_lacuna', { pedido_id: 'nao-existe', valores: { x: `${m} porta-lacuna` } })
    }, m)
  const PORTAS = 7

  {
    const p = await abrir()
    const m = `Da Fernanda ${randomUUID().slice(0, 8)}`
    const vistas = assinaturas(p, m)
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    await p.waitForTimeout(1500)
    const presas = await atrasar(p, 'u1', 12000)
    // Segura a fila: esta já foi, e a resposta passa do prazo da troca. O resto espera atrás dela.
    await p.evaluate((m) => void window.__banco.adaptador.chamarFerramenta('mensagem_interna.enviar', { conversa_interna_id: 'ci-geral', corpo: `${m} porta-primeira` }, { escreve: true, oque: 'a primeira' }).catch(() => {}), m)
    await ate(() => vistas.length === 1 && presas.escritas > 0)
    await portas(p, m)
    await p.evaluate((m) => (window.__vigia.marcas = [{ texto: m, de: ['u1'] }]), m)
    await painel(p, () => p.getByRole('button', { name: /Ana Souza Membro/ }).click())
    ok(await p.getByText(`Enviando o que falta (${PORTAS + 1})`).waitFor({ state: 'visible' }).then(() => true, () => false), 'antes de trocar, a tela diz quanto falta enviar')
    await p.screenshot({ path: `${out}/enviando.png` })
    await pronta(p, 'u3')
    await ate(() => p.evaluate(() => Object.keys(window.__chamadas).length === 3))
    await p.waitForTimeout(4000)
    ok(vistas.length === 1 && vistas[0].quem === 'u1', `outra conta entrou com ${PORTAS} escritas de portas diferentes esperando: nenhuma saiu, nem com a credencial dela nem com outra (${JSON.stringify(vistas)})`)
    ok((await gravada(`${m} porta-primeira`)).join() === 'u1', 'a que já tinha saído ficou em nome de quem fez')
    ok(Object.values(await p.evaluate(() => window.__chamadas)).every((x) => x === 'não saiu'), 'decisão, pedido e resposta ao Assistente: quem chamou soube que não saiu')
    ok(!Object.keys((await vigia(p)).texto).length && !(await aviso(p, /Não foi gravado/, 1000)), 'a Ana não lê o conteúdo nem o aviso')
    ok((await naFila(p)).length === PORTAS + 1, `e tudo continua guardado (${(await naFila(p)).length})`)
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    // A Ana escreve, e o que é dela sai mesmo com o da outra guardado.
    const daAna = `Da Ana ${randomUUID().slice(0, 8)}`
    await p.evaluate((corpo) => void window.__banco.adaptador.chamarFerramenta('mensagem_interna.enviar', { conversa_interna_id: 'ci-geral', corpo }, { escreve: true }), daAna)
    ok(await ate(async () => (await gravada(daAna)).join() === 'u3'), 'o que a Ana faz não fica preso atrás do que é da outra')
    // A dona volta em outra aba, com a da Ana ainda aberta.
    const q = await p.context().newPage()
    q.setDefaultTimeout(25000)
    const naOutra = assinaturas(q, m)
    await q.goto(base)
    await q.getByRole('button', { name: /Fernanda/ }).first().waitFor({ state: 'visible', timeout: 45000 })
    ok(await q.getByText(/Ficaram 4 coisas por enviar neste navegador.*/).waitFor({ state: 'visible' }).then(() => true, () => false), 'a tela de entrada diz que há algo por enviar')
    await q.screenshot({ path: `${out}/entrada-guardado.png` })
    ok(!naOutra.length, 'e dali, sem ninguém, nada do que ficou sai')
    await entrar(q, /Fernanda/, 'u1')
    ok(await ate(async () => (await gravada(`${m} porta-fila`)).length && (await gravada(`${m} porta-sistema`)).length), 'ela volta, em outra aba, e o que ficou é gravado')
    ok((await aviso(q, /sua sessão terminou neste navegador antes de isto ser enviado.*Eram.*o cartão Teste/)) && (await aviso(q, /Pode ter sido gravado ou não: a sua sessão caiu antes da resposta sobre a primeira/)), 'e lê quais não foram, e qual pode ter ido')
    await q.screenshot({ path: `${out}/volta-da-dona.png` })
    ok(await ate(() => naOutra.length === 4) && naOutra.every((v) => v.quem === 'u1'), `tudo com a credencial dela (${naOutra.map((v) => `${v.porta} ${v.quem}`).join(', ')})`)
    ok(await ate(async () => (await naFila(q)).length === 0), 'e nada sobra guardado')
    await p.context().close()
  }

  /* ---------- Sair com a escrita esperando, e o que sobra no navegador ---------- */
  {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    const texto = `Escreveu e saiu ${randomUUID().slice(0, 8)}`
    const mandar = (p, texto) =>
      p.evaluate((corpo) => window.__banco.adaptador.enfileirar(window.__banco.escritorioId, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { conversa_interna_id: 'ci-geral', corpo }, ids: [] }, { tipo: 'pessoa', usuario_id: sessionStorage.getItem('heild:sessao') }), texto)
    const tokensDela = new Set()
    p.on('request', (q) => deQuem(q).includes('"u2"') && tokensDela.add(q.headers().authorization.split('.')[2]))
    await p.waitForTimeout(1000)
    await atrasar(p, 'u2', 1000)
    await mandar(p, texto)
    await sair(p)
    ok((await gravada(texto)).join() === 'u2', 'escreveu e saiu em seguida: o que faltava foi antes de a sessão acabar')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.waitForTimeout(3000)
    ok(!(await p.evaluate(() => window.__comOutra)).length, 'depois do "Sair", nenhum pedido com a credencial dele')
    // A memória inteira da página, depois da coleta de lixo.
    const cdp = await p.context().newCDPSession(p)
    let memoria = ''
    cdp.on('HeapProfiler.addHeapSnapshotChunk', (x) => (memoria += x.chunk))
    await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('HeapProfiler.takeHeapSnapshot', { captureNumericValue: false })
    const restos = [...tokensDela].filter((t) => memoria.includes(t))
    ok(tokensDela.size > 0 && memoria.length > 1e6 && !restos.length, `e a credencial dele não está mais na memória da página (${restos.length} de ${tokensDela.size}, ${Math.round(memoria.length / 1e6)} MB olhados)`)
    const chaves = await p.evaluate(async () => ({ local: Object.keys(localStorage), sessao: Object.keys(sessionStorage), indexedDB: (await indexedDB.databases()).map((d) => d.name), caches: await caches.keys().catch(() => []), workers: (await navigator.serviceWorker?.getRegistrations().catch(() => []))?.length ?? 0 }))
    ok(!chaves.local.some((k) => k.startsWith('heild:fila-api:')) && !chaves.indexedDB.length && !chaves.caches.length && !chaves.workers && !chaves.sessao.includes('heild:sessao'), `depois de sair, o navegador guarda só ${JSON.stringify(chaves)}`)

    // Conta desativada com a rede fora, e outra pessoa entra: o conteúdo tem prazo.
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    const preso = `Nunca mais sai ${randomUUID().slice(0, 8)}`
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => ((rota.request().postData() ?? '').includes(preso) ? rota.abort() : rota.fallback()))
    await mandar(p, preso)
    try {
      await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u2'`
      await p.getByText(/Sua conta não está mais ativa/).first().waitFor({ state: 'visible' })
      await entrar(p, /Ana Souza/, 'u3')
      await pronta(p, 'u3')
      await p.waitForTimeout(2500)
      ok((await naFila(p)).length === 1 && !(await gravada(preso)).length, 'conta desativada: a escrita não sai pela Ana, e fica guardada')
      await p.evaluate(() => {
        for (const k of Object.keys(localStorage).filter((k) => k.startsWith('heild:fila-api:'))) localStorage[k] = JSON.stringify(JSON.parse(localStorage[k]).map((x) => ({ ...x, feita_em: Date.now() - 8 * 86400000 })))
      })
      await p.reload()
      await ate(async () => !(await p.evaluate((t) => JSON.stringify(localStorage).includes(t), preso)))
      ok(!(await p.evaluate((t) => JSON.stringify(localStorage).includes(t), preso)), 'passados 7 dias, o conteúdo é apagado do navegador')
      const leu = await aviso(p, /ficou neste navegador/, 2000)
      const restam = (await naFila(p)).map((x) => `${x.ator.usuario_id}: ${x.recusa?.pessoa ?? x.comando.ferramenta ?? x.comando.operacao}`)
      ok(restam.length === 1 && /^u2: o que você fez em/.test(restam[0]) && !leu, `fica só o aviso, sem o conteúdo, e a Ana não o lê (${restam.join(' | ')}${leu ? ', e ela leu' : ''})`)
    } finally {
      await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u2'`
    }
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await sair(p)
    await p.waitForTimeout(500)
    await p.reload()
    await entrar(p, /João Pereira/, 'u2')
    ok(await aviso(p, /ficou neste navegador por mais de 7 dias, foi apagado e não vai mais/), 'reativado, ele volta e lê que ficou algo por enviar')
    await vigiar(p)

    // Quem está na entrada pode apagar.
    const apagada = `Apagada na entrada ${randomUUID().slice(0, 8)}`
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => ((rota.request().postData() ?? '').includes(apagada) ? rota.abort() : rota.fallback()))
    await mandar(p, apagada)
    await sair(p)
    await p.getByRole('button', { name: 'Apagar agora' }).click()
    await p.getByRole('dialog').getByRole('button', { name: 'Apagar', exact: true }).click()
    ok(await ate(async () => (await naFila(p)).length === 0), 'na tela de entrada dá para apagar o que ficou por enviar')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.waitForTimeout(4000)
    ok(!(await gravada(apagada)).length, 'e o que foi apagado não vai mais')
    await p.context().close()
  }

  /* ---------- Troca de escritório ---------- */
  {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    await p.waitForTimeout(1000)
    const doAndrade = `Do Andrade ${randomUUID().slice(0, 8)}`
    const paraOnde = assinaturas(p, doAndrade)
    const eram = await marcar(p, {})
    const presas = await atrasar(p, 'u1')
    let cortada = true
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (cortada && (rota.request().postData() ?? '').includes(doAndrade) ? rota.abort() : rota.fallback()))
    await p.evaluate((corpo) => window.__banco.adaptador.enfileirar('esc-andrade', { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { conversa_interna_id: 'ci-geral', corpo }, ids: [] }, { tipo: 'pessoa', usuario_id: 'u1' }), doAndrade)
    await sql`update cliente set atualizado_em = now() where escritorio_id = 'esc-andrade' and id = (select id from cliente where escritorio_id = 'esc-andrade' order by id limit 1)`
    await p.evaluate(() => void window.__banco.adaptador.consultar('evento.listar', { visao: 'tela', limite: 100, so_linha_do_tempo: false }).catch(() => {}))
    await p.waitForTimeout(400)
    await painel(p, async () => {
      await p.getByLabel('Escritório de exemplo').selectOption('esc-horizonte')
    })
    await p.waitForFunction(() => window.__banco.escritorioId !== 'esc-andrade' && window.__banco.estado === 'pronto' && !window.__banco.trocando)
    await p.waitForTimeout(4500)
    const v = await vigia(p)
    ok(presas.leituras > 0 && !Object.keys(v.vazou).length, `trocou de escritório com ${presas.leituras} leitura(s) a caminho: nenhuma das ${eram} linhas do anterior ficou na memória (${resumo(v.vazou)})`)
    await p.screenshot({ path: `${out}/troca-escritorio.png` })
    cortada = false
    const tentadas = paraOnde.length
    await p.waitForTimeout(6000)
    const esperam = (await naFila(p)).map((x) => `${x.escritorio}: ${x.recusa?.pessoa ?? x.comando.ferramenta ?? x.comando.operacao ?? 'linhas'}`)
    ok(paraOnde.length === tentadas && !(await gravada(doAndrade, 'esc-horizonte')).length && esperam.includes('esc-andrade: mensagem_interna.enviar'), `o que foi feito no escritório anterior não sai enquanto o outro está aberto, e continua guardado (${tentadas} e ${paraOnde.length} tentativas; ${esperam.join(' | ')})`)
    await painel(p, async () => {
      await p.getByLabel('Escritório de exemplo').selectOption('esc-andrade')
    })
    ok(await ate(async () => (await gravada(doAndrade)).join() === 'u1'), 'e vai para o escritório em que foi feito, quando ela volta a ele')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.context().close()
  }

  await b.close()
  await sql.end()
  process.exit(falhas ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})

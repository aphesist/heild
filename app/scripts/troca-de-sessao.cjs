// O que era de uma pessoa não fica no navegador para a próxima (BE-SYNC). Sai, troca de conta, perde a conta e troca de
// escritório, sempre com leituras e escritas a caminho, e olha a memória da página a cada mudança (pelo depurador do
// Chromium, sem porta nova no app), o armazenamento e o texto da tela.
// Uso: node scripts/suite-tela.cjs --modo=api --so=troca-de-sessao
// PARTES=caminhos,acesso roda só estas (cartoes, resposta, caminhos, telas, portas, sair, rede, app, acesso, convite,
// confirmacao, escritorio, temporizador, assistente, recarregar, agora, abas, semrede, presa,
// vinculo, decisao, guardado, chat, trabalho).
// Nenhuma resposta volta por relógio: o roteiro solta as que segurou quando quem pediu não está mais na tela. Que o app
// larga a resposta que chega apesar do cancelamento, quem prova é `servidor/test/sessao-tela.test.ts`.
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
  const partes = process.env.PARTES?.split(',')
  const parte = (n) => !partes || partes.includes(n)
  let falhas = 0
  const ok = (certo, m) => {
    if (!certo) falhas++
    console.log((certo ? 'ok   ' : 'FALHA') + ' ' + m)
  }
  const ate = async (serve, ms = 20000) => {
    for (const fim = Date.now() + ms; Date.now() < fim; await new Promise((r) => setTimeout(r, 150))) if (await serve()) return true
    return !!(await serve())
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
            else if (quem === 'entrada' ? !v.entrada.includes(t) : podem && !podem.has(t + ' ' + l.id)) anotar('vazou', t + ' ' + l.id)
          }
        }
        banco.assinar(olhar)
        // Pedido com a credencial de quem não está mais na tela. (Na demonstração, a tela de entrada lê com a conta de
        // administrador do escritório, que é a u1: dela, só conta o que sai com outra pessoa na tela.)
        window.__comOutra = []
        window.__fluxos = []
        const buscar = window.fetch
        window.fetch = (url, o) => {
          const token = (o?.headers?.authorization ?? '').split('.')[1]
          const de = token && /"(u\\d+)"/.exec(atob(token.replace(/-/g, '+').replace(/_/g, '/')))?.[1]
          const agora = sessionStorage.getItem('heild:sessao')
          if (de && de !== agora && (agora || de !== 'u1')) window.__comOutra.push(de + ' com ' + agora + ' na tela: ' + new URL(url).pathname)
          if (String(url).includes('/v1/eventos/fluxo')) window.__fluxos.push({ de, sinal: o.signal })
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
  const entrar = async (p, nome, id, aceita = true) => {
    await p.getByRole('button', { name: nome }).first().click()
    await p.getByRole('button', { name: 'Entrar', exact: true }).click()
    await p.waitForTimeout(400)
    if (await p.getByLabel('Código').count()) {
      await p.getByLabel('Código').fill('123456')
      await p.keyboard.press('Enter')
    }
    if (aceita) await p.waitForFunction((x) => sessionStorage.getItem('heild:sessao') === x, id)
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
  /**
   * Segura as respostas (o servidor já fez) até `soltar`, que o roteiro chama quando quem pediu não está mais na tela;
   * `prender: false` deixa passar os pedidos seguintes.
   */
  const atrasar = async (p, quem) => {
    let soltar
    const solta = new Promise((r) => (soltar = r))
    const presas = { leituras: 0, escritas: 0, prender: true, soltar }
    await p.route(/\/v1\/(sincronizar|ferramentas|operacoes)/, async (rota) => {
      if (!presas.prender || !deQuem(rota.request()).includes(`"${quem}"`)) return rota.fallback()
      const escrita = !!rota.request().headers()['idempotency-key']
      const resposta = await rota.fetch().catch(() => null)
      if (!resposta) return rota.abort().catch(() => {})
      presas[escrita ? 'escritas' : 'leituras']++
      await solta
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
  /** A memória inteira da página depois da coleta de lixo: variáveis de módulo, lojas, o que sobrou da tela. */
  const memoriaDe = async (p) => {
    await p.evaluate(() => (window.__vigia.marcas = []))
    const cdp = await p.context().newCDPSession(p)
    let memoria = ''
    cdp.on('HeapProfiler.addHeapSnapshotChunk', (x) => (memoria += x.chunk))
    for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('HeapProfiler.takeHeapSnapshot', { captureNumericValue: false })
    await cdp.detach()
    return memoria
  }
  /** Do que apareceu na memória com alguém na tela, o que essa pessoa não lê nem agora (o que nasceu durante o caso, e ela lê, não conta). */
  /** As credenciais que a página mandou em nome de `quem`, para procurar o resto delas na memória depois. */
  const credenciais = (p, quem) => {
    const vistas = new Set()
    p.on('request', (q) => deQuem(q).includes(`"${quem}"`) && vistas.add(q.headers().authorization.split('.')[2]))
    return vistas
  }
  const semCredencial = (caso, vistas, memoria) => {
    const restos = [...vistas].filter((t) => memoria.includes(t))
    ok(vistas.size > 0 && memoria.length > 1e6 && !restos.length, `${caso}: a credencial de quem saiu não está mais na memória da página (${restos.length} de ${vistas.size}, ${Math.round(memoria.length / 1e6)} MB olhados)`)
  }
  const vazouDe = async (p, id) => {
    const { vazou } = await vigia(p)
    const agora = new Set(await oQueLe(id))
    for (const [quem, achadas] of Object.entries(vazou)) {
      if (quem === id) for (const k of Object.keys(achadas)) if (agora.has(k)) delete achadas[k]
      if (!Object.keys(achadas).length) delete vazou[quem]
    }
    return vazou
  }
  const guardado = (p, textos) => p.evaluate((textos) => [localStorage, sessionStorage].flatMap((s) => Object.keys(s).filter((k) => textos.some((t) => s.getItem(k).includes(t)))), textos)
  const resumo = (o) => (Object.keys(o).length ? JSON.stringify(o).slice(0, 400) : 'nada')

  const daAna = await oQueLe('u3')
  const [{ corpo: privado }] = await sql`select corpo from mensagem_interna where escritorio_id = 'esc-andrade' and id = 'mn-s05-p1'`
  const trecho = privado.slice(privado.indexOf('pediu'), privado.indexOf('pediu') + 30)
  // O texto da demonstração também está no código do app: esta marca só existe no banco.
  const cru = `sigilo-${randomUUID().slice(0, 12)}`
  await sql`update mensagem_interna set corpo = corpo || ${` ${cru}`} where escritorio_id = 'esc-andrade' and id = 'mn-s05-p1'`

  for (const [caso, como] of !parte('caminhos') ? [] : [['sai e outra pessoa entra', 'sair'], ['troca de conta direto no painel', 'trocar'], ['perde a conta e outra pessoa entra', 'perder']]) {
    const [nome, id] = como === 'perder' ? [/João Pereira/, 'u2'] : [/Fernanda/, 'u1']
    const p = await abrir()
    const dela = credenciais(p, id)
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
    await ate(() => presas.leituras > 0 && presas.escritas > 0)
    // O que veio até aqui fica preso; o que a pessoa pedir depois passa (é assim que ela sabe que a conta caiu).
    presas.prender = false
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
      presas.soltar()
      await p.waitForTimeout(4500)
      const v = { vazou: await vazouDe(p, 'u3'), texto: (await vigia(p)).texto }
      ok(presas.leituras > 0 && presas.escritas > 0, `${caso}: havia leituras (${presas.leituras}) e escritas (${presas.escritas}) a caminho`)
      ok(!Object.keys(v.vazou).length, `${caso}: em nenhum momento a memória teve linha de quem saiu (${resumo(v.vazou)})`)
      ok(!Object.keys(v.texto).length, `${caso}: e a pessoa seguinte não viu nada dela (${resumo(v.texto)})`)
      ok((await p.evaluate(() => window.__banco.foto.tarefa.length)) > 0, `${caso}: a Ana está com o que é dela na tela`)
      ok(!(await p.evaluate((id) => window.__fluxos.filter((x) => x.de === id && !x.sinal.aborted).length, id)), `${caso}: o fluxo de eventos dela está fechado`)
      ok(!(await p.evaluate(() => location.hash)).includes(PRIVADA), `${caso}: o endereço não diz o que ela tinha aberto (${await p.evaluate(() => location.hash)})`)
      const memoria = await memoriaDe(p)
      ok(memoria.length > 1e6 && !memoria.includes(cru) && !memoria.includes(texto.slice(-8)), `${caso}: nem o que ela leu nem o que ela escreveu está em lugar nenhum da memória da página (${[cru, texto.slice(-8)].filter((t) => memoria.includes(t)).join(', ') || 'nada'} em ${Math.round(memoria.length / 1e6)} MB)`)
      semCredencial(caso, dela, memoria)
      const [linha] = await sql`select autor_id from mensagem_interna where corpo = ${texto}`
      ok(linha?.autor_id === id, `${caso}: o que estava sendo gravado ficou em nome de quem fez (${linha?.autor_id ?? 'não gravou'})`)
      const comOutra = await p.evaluate(() => window.__comOutra)
      ok(!comOutra.length, `${caso}: depois da troca, nenhum pedido saiu com a credencial dela (${comOutra.join(', ') || 'nenhum'})`)
      // O que ela escreveu e ficou sem resposta espera por ela, na fila. O que ela leu não fica em lugar nenhum.
      const sobrou = [...(await guardado(p, [trecho, cru])), ...(await guardado(p, [texto])).filter((k) => !k.startsWith('heild:fila-api:'))]
      ok(!sobrou.length, `${caso}: o armazenamento do navegador não guarda o que ela leu; do que ela escreveu, só a fila que espera por ela (${sobrou.join(', ') || 'nada mais'})`)
      await p.screenshot({ path: `${out}/troca-${como}.png` })
    } finally {
      await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u2'`
      await p.unrouteAll({ behavior: 'ignoreErrors' })
      await p.context().close()
    }
  }

  /* ---------- As telas principais, na troca direta: algum texto que só a anterior lê aparece para a seguinte? ---------- */
  for (const pagina of !parte('telas') ? [] : ['inicio', 'painel', 'clientes', 'crm', 'timesheet', 'financeiro', 'arquivos']) {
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
    const presas = await atrasar(p, 'u1')
    await painel(p, () => p.getByRole('button', { name: /Ana Souza Membro/ }).click())
    await pronta(p, 'u3')
    presas.soltar()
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

  if (parte('portas')) {
    const p = await abrir()
    const m = `Da Fernanda ${randomUUID().slice(0, 8)}`
    const vistas = assinaturas(p, m)
    const dela = credenciais(p, 'u1')
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    await p.waitForTimeout(1500)
    const presas = await atrasar(p, 'u1')
    // Segura a fila: esta já foi, e a resposta passa do prazo da troca. O resto espera atrás dela.
    await p.evaluate((m) => void window.__banco.adaptador.chamarFerramenta('mensagem_interna.enviar', { conversa_interna_id: 'ci-geral', corpo: `${m} porta-primeira` }, { escreve: true, oque: 'a primeira' }).catch(() => {}), m)
    await ate(() => vistas.length === 1 && presas.escritas > 0)
    await portas(p, m)
    await p.evaluate((m) => (window.__vigia.marcas = [{ texto: m, de: ['u1'] }]), m)
    await painel(p, () => p.getByRole('button', { name: /Ana Souza Membro/ }).click())
    ok(await p.getByText(`Enviando o que falta (${PORTAS + 1})`).waitFor({ state: 'visible' }).then(() => true, () => false), 'antes de trocar, a tela diz quanto falta enviar')
    await p.screenshot({ path: `${out}/enviando.png` })
    await pronta(p, 'u3')
    presas.soltar()
    await p.waitForTimeout(6000)
    ok(vistas.length === 1 && vistas[0].quem === 'u1', `outra conta entrou com ${PORTAS} escritas de portas diferentes esperando: nenhuma saiu, nem com a credencial dela nem com outra (${JSON.stringify(vistas)})`)
    ok((await gravada(`${m} porta-primeira`)).join() === 'u1', 'a que já tinha saído ficou em nome de quem fez')
    ok(!(await p.evaluate(() => Object.keys(window.__chamadas))).length, `decisão, pedido e resposta ao Assistente: nada volta para a tela da Ana (${JSON.stringify(await p.evaluate(() => window.__chamadas))})`)
    ok(!Object.keys((await vigia(p)).texto).length && !(await aviso(p, /Não foi gravado/, 1000)), 'a Ana não lê o conteúdo nem o aviso')
    ok((await naFila(p)).length === PORTAS + 1, `e tudo continua guardado (${(await naFila(p)).length})`)
    semCredencial('sete portas', dela, await memoriaDe(p))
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
  if (parte('sair')) {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    const texto = `Escreveu e saiu ${randomUUID().slice(0, 8)}`
    const mandar = (p, texto) =>
      p.evaluate((corpo) => window.__banco.adaptador.enfileirar(window.__banco.escritorioId, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { conversa_interna_id: 'ci-geral', corpo }, ids: [] }, { tipo: 'pessoa', usuario_id: sessionStorage.getItem('heild:sessao') }), texto)
    const doJoao = credenciais(p, 'u2')
    await p.waitForTimeout(1000)
    const presas = await atrasar(p, 'u2')
    await mandar(p, texto)
    await ate(() => presas.escritas > 0)
    await p.getByRole('button', { name: 'Conta', exact: true }).click()
    await p.getByRole('button', { name: 'Sair', exact: true }).click()
    await p.getByText(/Enviando o que falta/).waitFor({ state: 'visible' })
    presas.soltar()
    await p.getByRole('button', { name: /Rafael/ }).first().waitFor({ state: 'visible' })
    ok((await gravada(texto)).join() === 'u2', 'escreveu e saiu em seguida: o que faltava foi antes de a sessão acabar')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.waitForTimeout(3000)
    ok(!(await p.evaluate(() => window.__comOutra)).length, 'depois do "Sair", nenhum pedido com a credencial dele')
    semCredencial('depois do "Sair"', doJoao, await memoriaDe(p))
    const chaves = await p.evaluate(async () => ({ local: Object.keys(localStorage), sessao: Object.keys(sessionStorage), indexedDB: (await indexedDB.databases()).map((d) => d.name), caches: await caches.keys().catch(() => []), workers: (await navigator.serviceWorker?.getRegistrations().catch(() => []))?.length ?? 0 }))
    ok(!chaves.local.some((k) => k.startsWith('heild:fila-api:')) && !chaves.indexedDB.length && !chaves.caches.length && !chaves.workers && !chaves.sessao.includes('heild:sessao'), `depois de sair, o navegador guarda só ${JSON.stringify(chaves)}`)

    // A mesma desativação chega ao app por duas respostas, a da leitura e a da escrita que já ia, e a ordem muda o que
    // fica. Aqui a leitura é a primeira: a escrita não teve resposta, então fica inteira, e vai quando ele volta.
    {
      await entrar(p, /João Pereira/, 'u2')
      await pronta(p, 'u2')
      const duas = ['primeira', 'segunda'].map((n) => `Guardada ${n} ${randomUUID().slice(0, 8)}`)
      const tentadas = []
      let soltar
      const acabou = new Promise((r) => (soltar = r))
      await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
        if (!duas.some((t) => (rota.request().postData() ?? '').includes(t))) return rota.fallback()
        tentadas.push(rota.request())
        await acabou
        await rota.fallback().catch(() => {})
      })
      for (const t of duas) await mandar(p, t)
      await ate(() => tentadas.length > 0)
      const leitura = { url: new URL('/v1/sincronizar?classes=1&desde=0', tentadas[0].url()).href, headers: { authorization: tentadas[0].headers().authorization } }
      try {
        await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u2'`
        await p.getByText(/Sua conta não está mais ativa/).first().waitFor({ state: 'visible' })
        soltar()
        await entrar(p, /Ana Souza/, 'u3')
        await pronta(p, 'u3')
        await p.waitForTimeout(2500)
        const espera = (await naFila(p)).filter((x) => duas.includes(x.comando.entrada?.corpo)).map((x) => `${x.ator.usuario_id}: ${x.recusa?.pessoa ?? 'por enviar'}`)
        const foram = (await Promise.all(duas.map((t) => gravada(t)))).flat()
        ok(espera.join() === 'u2: por enviar,u2: por enviar' && !foram.length && !(await aviso(p, /não está ativa/, 1000)), `conta desativada, e o app soube pela leitura: as duas escritas ficam guardadas para ele, e a Ana não manda nem lê nada (${espera.join(' | ') || 'nada'}; no banco: ${foram.length})`)
      } finally {
        await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u2'`
      }
      await p.unrouteAll({ behavior: 'ignoreErrors' })
      await sair(p)
      await ate(async () => (await fetch(leitura.url, { headers: leitura.headers })).status === 200)
      await entrar(p, /João Pereira/, 'u2')
      await pronta(p, 'u2')
      const chegaram = await ate(async () => (await Promise.all(duas.map((t) => gravada(t)))).every((quem) => quem.join() === 'u2'))
      ok(chegaram, 'reativado, ele volta e as duas vão, por ele e uma vez cada')
      await sair(p)
    }

    // Conta desativada com a rede fora, e outra pessoa entra: o servidor recusa a escrita que já ia, e o conteúdo da outra tem prazo.
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    const preso = `Nunca mais sai ${randomUUID().slice(0, 8)}`
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => ((rota.request().postData() ?? '').includes(preso) ? rota.abort() : rota.fallback()))
    // Esta vai na frente e o servidor só a responde depois da desativação: a recusa é do João, e fica para ele.
    const recusada = `Recusada no meio ${randomUUID().slice(0, 8)}`
    let soltar
    const desativado = new Promise((r) => (soltar = r))
    let saiu = null
    await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
      if (!(rota.request().postData() ?? '').includes(recusada)) return rota.fallback()
      saiu = { url: new URL('/v1/sincronizar?classes=1&desde=0', rota.request().url()).href, authorization: rota.request().headers().authorization }
      await desativado
      await rota.fallback()
    })
    // A ordem deste caso: a escrita é respondida primeiro, e a leitura que contaria a desativação espera por ela.
    const respondida = p.waitForResponse((r) => (r.request().postData() ?? '').includes(recusada)).then((r) => r.finished()).catch(() => {})
    await p.route(/\/v1\/(sincronizar|ferramentas)/, async (rota) => {
      if (deQuem(rota.request()).includes('"u2"') && !rota.request().headers()['idempotency-key'] && saiu) await respondida
      await rota.fallback().catch(() => {})
    })
    await mandar(p, recusada)
    await mandar(p, preso)
    await ate(() => saiu)
    try {
      await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u2'`
      // O servidor leva um instante para saber da desativação: só depois de ele recusar a conta é que a escrita chega.
      const recusa = await ate(async () => (await fetch(saiu.url, { headers: { authorization: saiu.authorization } })).status === 403)
      soltar()
      await p.getByText(/Sua conta não está mais ativa/).first().waitFor({ state: 'visible' })
      await entrar(p, /Ana Souza/, 'u3')
      await pronta(p, 'u3')
      await p.waitForTimeout(2500)
      const espera = (await naFila(p)).map((x) => `${x.ator.usuario_id}: ${x.recusa?.pessoa ?? x.comando.ferramenta ?? x.comando.operacao ?? 'linhas'}`)
      // O app também grava sozinho o estado da tela: a recusa dessa, se ela estava a caminho, é mais um aviso do João.
      const avisosDele = espera.filter((x) => x === 'u2: A conta não está ativa neste escritório.')
      ok(espera.filter((x) => x === 'u2: mensagem_interna.enviar').length === 1 && !(await gravada(preso)).length, `conta desativada: a escrita não sai pela Ana, e fica guardada (${espera.join(' | ') || 'nada'})`)
      ok(recusa && avisosDele.length >= 1 && avisosDele.length + 1 === espera.length && !(await gravada(recusada)).length && !(await aviso(p, /não está ativa/, 1000)), `a que o servidor recusou por isso vira aviso guardado para ele, e a Ana não o lê (${avisosDele.length})`)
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
    ok(await p.getByRole('dialog').getByText(/É de 1 pessoa\. .*não tem volta/).count(), 'a confirmação diz de quantas pessoas é, e que não tem volta')
    await p.getByRole('dialog').getByRole('button', { name: 'Apagar', exact: true }).click()
    ok(await ate(async () => (await p.evaluate((t) => !JSON.stringify(localStorage).includes(t), apagada))), 'na tela de entrada dá para apagar o que ficou por enviar')
    ok(!(await p.getByRole('button', { name: 'Apagar agora' }).count()), 'e a entrada não oferece apagar de novo')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.waitForTimeout(4000)
    ok(!(await gravada(apagada)).length, 'e o que foi apagado não vai mais')
    await entrar(p, /João Pereira/, 'u2')
    ok(await aviso(p, /foi apagado nesta máquina em \d\d\/\d\d às \d\d:\d\d/), 'quem fez volta e lê que algo foi apagado, e quando')
    ok(await ate(async () => (await naFila(p)).length === 0), 'e, lido, nem o aviso fica guardado')
    await p.context().close()
  }

  /* ---------- A rede volta depois da troca: o que a anterior fez não sai, e nada dela chega à memória da outra ---------- */
  if (parte('rede')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    await p.waitForTimeout(1500)
    const segredo = `Sem rede ${randomUUID().slice(0, 8)}`
    const vistas = assinaturas(p, segredo)
    await marcar(p, { 'esc-andrade u3': daAna })
    let semRede = true
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (semRede && deQuem(rota.request()).includes('"u1"') && rota.request().headers()['idempotency-key'] ? rota.abort() : rota.fallback()))
    await p.evaluate(({ segredo, PRIVADA }) => {
      const mandar = (conversa, corpo) => window.__banco.adaptador.enfileirar('esc-andrade', { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { conversa_interna_id: conversa, corpo }, ids: [] }, { tipo: 'pessoa', usuario_id: 'u1' })
      mandar(PRIVADA, segredo)
      mandar('ci-geral', `${segredo} no geral`)
    }, { segredo, PRIVADA })
    await sair(p)
    await entrar(p, /Ana Souza/, 'u3')
    await pronta(p, 'u3')
    semRede = false
    const tentadas = vistas.length
    // A fila repete em 2, 5, 15 e 30 s: espera passar da que viria com a rede de volta.
    await p.waitForTimeout(24000)
    ok(vistas.length === tentadas && !(await gravada(segredo)).length, `a rede volta com a Ana na tela: o que a Fernanda fez não sai (${vistas.length - tentadas} pedidos)`)
    const vazou = await vazouDe(p, 'u3')
    ok(!Object.keys(vazou).length && !(await p.evaluate((t) => JSON.stringify(window.__banco.foto).includes(t), segredo)), `e nada dela entra na memória da Ana (${resumo(vazou)})`)
    await p.context().close()
  }

  /* ---------- App do cliente: a escrita vai com a conta que o abriu, ou não vai ---------- */
  if (parte('app')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    await p.goto(`${base}#/app`)
    await p.waitForTimeout(1500)
    const m = `Pelo app ${randomUUID().slice(0, 8)}`
    const vistas = assinaturas(p, m)
    let semRede = true
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (semRede && (rota.request().postData() ?? '').includes(m) ? rota.abort() : rota.fallback()))
    await p.evaluate((corpo) => window.__banco.adaptador.enfileirar('esc-andrade', { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { conversa_interna_id: 'ci-geral', corpo }, ids: [] }, { tipo: 'pessoa_cliente', cliente_id: null, nome: 'Cliente' }), m)
    await p.evaluate(() => (location.hash = '#/inicio'))
    await painel(p, () => p.getByRole('button', { name: /Ana Souza Membro/ }).click())
    await pronta(p, 'u3')
    await p.evaluate(() => (location.hash = '#/app'))
    semRede = false
    await p.waitForTimeout(9000)
    await p.evaluate(() => (location.hash = '#/inicio'))
    ok(vistas.length > 0 && vistas.every((v) => v.quem === 'u1'), `a Ana também abre o app do cliente: o que foi feito nele com a conta da Fernanda não sai com a da Ana (${[...new Set(vistas.map((v) => v.quem))].join(', ')})`)
    await painel(p, () => p.getByRole('button', { name: /Fernanda Lima Administrador/ }).click())
    ok(await ate(async () => (await gravada(m)).length === 1) && (await gravada(m)).join() === 'u1' && vistas.every((v) => v.quem === 'u1'), `e vai com a dela, quando ela volta (${(await gravada(m)).join() || 'não gravou'})`)
    // O que foi feito no app e o servidor recusou: quem o tinha aberto lê no sistema.
    let responder
    for (const cliente_id of [null, 'c2']) {
      const solta = new Promise((r) => (responder = r))
      const recusada = `Recusada no app ${randomUUID().slice(0, 8)}`
      await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => ((rota.request().postData() ?? '').includes(recusada) ? (await solta, rota.fulfill({ status: 403, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'SEM_PERMISSAO', mensagem: `Não pode isto, ${recusada}` }) })) : rota.fallback()))
      await p.evaluate(() => (location.hash = '#/app'))
      await p.waitForTimeout(1500)
      // Escreve com o nome da ficha (como o BPO faz) e volta ao sistema antes da recusa: no app, ninguém a leu.
      const pediu = p.waitForRequest((q) => (q.postData() ?? '').includes(recusada), { timeout: 10000 }).then(() => true, () => false)
      await p.evaluate(({ recusada, cliente_id }) => {
        window.__banco.adaptador.enfileirar('esc-andrade', { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { conversa_interna_id: 'ci-geral', corpo: recusada }, ids: [] }, { tipo: 'pessoa_cliente', cliente_id, nome: cliente_id ? 'Pessoa da ficha' : 'Cliente' })
        void window.__banco.adaptador.persistir('esc-andrade', [], {}).catch((e) => window.__banco.avisarErro(e.paraPessoa, e.fica, e.mostrado))
      }, { recusada, cliente_id })
      const foi = await pediu
      await p.evaluate(() => (location.hash = '#/inicio'))
      await p.getByRole('button', { name: 'Conta', exact: true }).waitFor({ state: 'visible' })
      responder()
      ok(foi && (await aviso(p, new RegExp(recusada))), `recusada no app do cliente (${cliente_id ? 'com a empresa dita' : 'sem empresa'}): quem o tinha aberto lê no sistema${foi ? '' : ' (o pedido nem saiu)'}`)
      await p.unrouteAll({ behavior: 'ignoreErrors' })
    }
    await p.context().close()
  }

  /* ---------- Quem entra e o servidor não aceita, ou não responde, não fica preso ---------- */
  for (const [codigo, status, texto] of !parte('acesso') ? [] : [['SESSAO_INVALIDA', 401, /não reconheceu a sua sessão/], ['EXIGE_MFA', 403, /verificação em duas etapas/], ['CONTA_SEM_VINCULO', 403, /não está ligada a um escritório/], ['sem escritório', 200, /O servidor respondeu, mas não abriu o escritório/], ['sem resposta', 0, /Abrindo o escritório/]]) {
    const p = await abrir()
    await p.route(/\/v1\/sincronizar/, (rota) => {
      if (!deQuem(rota.request()).includes('"u3"')) return rota.fallback()
      if (!status) return undefined
      return rota.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(status === 200 ? { tabelas: {}, versao: 1 } : { codigo, mensagem: 'x' }) })
    })
    await entrar(p, /Ana Souza/, 'u3', false)
    const leu = await p.getByText(texto).first().waitFor({ state: 'visible' }).then(() => true, () => false)
    if (status === 200 || !status) await p.getByRole('button', { name: 'Sair', exact: true }).click().catch(() => {})
    const voltou = await p.getByRole('button', { name: /Rafael/ }).first().waitFor({ state: 'visible' }).then(() => true, () => false)
    if (codigo === 'EXIGE_MFA') await p.screenshot({ path: `${out}/sem-acesso.png` })
    ok(leu && voltou && (await p.evaluate(() => sessionStorage.getItem('heild:sessao'))) === null, `entrou e o servidor responde ${codigo}: a pessoa lê por quê e volta à entrada (${leu ? 'leu' : 'não leu'}, ${voltou ? 'voltou' : 'ficou presa'})`)
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    // E recarregar com a conta que não entra mais também não prende.
    if (status >= 400) {
      await p.route(/\/v1\/sincronizar/, (rota) => (deQuem(rota.request()).includes('"u3"') ? rota.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo, mensagem: 'x' }) }) : rota.fallback()))
      await p.evaluate(() => (sessionStorage.setItem('heild:sessao', 'u3'), sessionStorage.setItem('heild:sessao-escritorio', 'esc-andrade')))
      await p.reload()
      const deNovo = await p.getByText(texto).first().waitFor({ state: 'visible' }).then(() => true, () => false)
      const naEntrada = await p.getByRole('button', { name: /Rafael/ }).first().waitFor({ state: 'visible' }).then(() => true, () => false)
      ok(deNovo && naEntrada, `recarregou com ${codigo}: o mesmo${deNovo && naEntrada ? '' : ` (${deNovo ? 'leu' : 'não leu'}; na tela: ${(await p.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 200)})`}`)
      await p.unrouteAll({ behavior: 'ignoreErrors' })
    }
    await p.context().close()
  }

  /* ---------- Quem aceita o convite entra, mesmo com a entrada ainda mostrando a conta como convidada ---------- */
  if (parte('convite')) {
    const p = await abrir()
    // Sem o fluxo de eventos, a memória da entrada não fica sabendo do aceite.
    await p.route(/\/v1\/eventos\/fluxo/, (rota) => rota.abort())
    await p.reload()
    await p.getByRole('button', { name: /Carla Mendes/ }).click()
    await p.getByRole('button', { name: 'Continuar' }).click()
    await p.getByLabel('Senha', { exact: true }).fill('carla2026x')
    await p.getByLabel('Repita a senha').fill('carla2026x')
    await p.getByRole('button', { name: 'Continuar' }).click()
    await p.getByRole('button', { name: 'Continuar' }).click()
    await p.getByRole('switch', { name: /Li e aceito/ }).click()
    await p.getByRole('button', { name: 'Aceitar e entrar' }).click()
    const entrou = await p.getByRole('button', { name: 'Conta', exact: true }).waitFor({ state: 'visible' }).then(() => true, () => false)
    await p.waitForTimeout(3000)
    ok(entrou && (await p.getByRole('button', { name: 'Conta', exact: true }).count()) === 1 && !(await p.getByText(/não está mais ativa/).count()), `aceitou o convite: entra e continua dentro (${entrou ? 'entrou' : 'não entrou'})`)
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.context().close()
  }

  /* ---------- Uma confirmação aberta não passa para quem entra ---------- */
  if (parte('confirmacao')) {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    const grupo = await p.evaluate(() => {
      const f = window.__banco.foto
      return f.conversa_interna.find((c) => c.tipo === 'grupo' && f.participacao.some((x) => x.conversa_interna_id === c.id && x.usuario_id === 'u2' && !x.saiu_em))?.id
    })
    await p.goto(`${base}#/interna/conversas?conversaInterna=${grupo}`)
    await p.getByRole('button', { name: 'Entendi' }).click({ timeout: 4000 }).catch(() => {})
    try {
      await p.getByRole('button', { name: 'Detalhes da conversa' }).filter({ visible: true }).last().click()
      await p.getByRole('button', { name: 'Sair do grupo' }).last().click()
      await p.getByText('Sair do grupo?').waitFor({ state: 'visible' })
      await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u2'`
      await p.getByText(/Sua conta não está mais ativa/).first().waitFor({ state: 'visible' })
      ok(!(await p.getByText('Sair do grupo?').count()), 'a conta caiu com uma confirmação aberta: ela fecha')
    } finally {
      await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u2'`
    }
    await p.context().close()
  }

  /* ---------- Troca de escritório ---------- */
  if (parte('escritorio')) {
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
    presas.soltar()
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

  /* ---------- O que a tela deixou para depois morre com a sessão ---------- */
  if (parte('temporizador')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    const canal = async () => {
      await p.goto(`${base}#/interna/conversas?conversaInterna=ci-geral`)
      await p.getByRole('button', { name: 'Entendi' }).click({ timeout: 4000 }).catch(() => {})
      await p.getByRole('textbox', { name: /^Mensagem para/ }).filter({ visible: true }).last().waitFor({ state: 'visible' })
      await p.waitForTimeout(1000)
    }
    const propostas = async () => (await sql`select count(*)::int as n from mensagem_interna where escritorio_id = 'esc-andrade' and corpo like 'Parece um pedido.%'`)[0].n
    const pedir = async (texto) => {
      const caixa = p.getByRole('textbox', { name: /^Mensagem para/ }).filter({ visible: true }).last()
      await caixa.fill(texto)
      await caixa.press('Enter')
    }
    await canal()
    // Primeiro a prova de que o integrante responde sozinho: sem isso, o caso passaria sem exercitar nada.
    let antes = await propostas()
    await pedir(`Preciso do balancete da Padaria até sexta ${randomUUID().slice(0, 6)}`)
    ok(await ate(async () => (await propostas()) === antes + 1, 10000), 'com a Fernanda na tela, o integrante responde sozinho ao pedido dela')
    for (const [como, trocar] of [
      ['outra pessoa entra', () => painel(p, () => p.getByRole('button', { name: /Ana Souza Membro/ }).click())],
      ['ela sai', async () => (await p.getByRole('button', { name: 'Conta', exact: true }).click(), await p.getByRole('button', { name: 'Sair', exact: true }).click())],
    ]) {
      await p.waitForTimeout(1500)
      antes = await propostas()
      await p.evaluate(() => (window.__comOutra = []))
      const texto = `Preciso do balancete da Oficina até sexta ${randomUUID().slice(0, 6)}`
      const de = Date.now()
      await pedir(texto)
      await trocar()
      await p.waitForFunction(() => sessionStorage.getItem('heild:sessao') !== 'u1')
      const em = Date.now() - de
      await p.waitForTimeout(3500)
      const comOutra = await p.evaluate(() => window.__comOutra)
      const presas = (await naFila(p)).filter((x) => JSON.stringify(x).includes('Parece um pedido'))
      ok(em < 1600 && (await gravada(texto)).join() === 'u1', `${como} ${em} ms depois de ela escrever, antes de o integrante responder`)
      ok(!comOutra.length && (await propostas()) === antes && !presas.length, `${como}: a resposta que ele daria não acontece, nem em nome dela nem de quem está na tela (${comOutra.join(', ') || 'nenhum pedido'}; ${(await propostas()) - antes} gravada(s), ${presas.length} na fila)`)
      if (como === 'outra pessoa entra') {
        await painel(p, () => p.getByRole('button', { name: /Fernanda Lima Administrador/ }).click())
        await pronta(p, 'u1')
        await canal()
      }
    }
    await p.context().close()
  }

  /* ---------- Pediu ao Assistente, trocou antes da resposta e voltou ---------- */
  if (parte('assistente')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    for (const chegou of [true, false]) {
      await p.goto(`${base}#/inicio/assistente`)
      const campo = p.locator('textarea').first()
      await campo.waitFor()
      await p.waitForTimeout(1000)
      const pedido = `Lance a hora extra do Jorge na folha ${randomUUID().slice(0, 6)}`
      const antes = await p.locator('[data-pedido]').count()
      let presa = null
      await p.route(/\/v1\/ferramentas\/assistente\.pedir/, async (rota) => {
        if (chegou) await rota.fetch().catch(() => null)
        // A resposta nunca volta. No segundo caso o pedido nem chega: ele cai depois da troca.
        presa = rota
      })
      await campo.fill(pedido)
      await p.getByRole('button', { name: 'Enviar', exact: true }).first().click()
      await ate(() => presa)
      await painel(p, () => p.getByRole('button', { name: /Ana Souza Membro/ }).click())
      await pronta(p, 'u3')
      if (!chegou) await presa.abort().catch(() => {})
      await p.unrouteAll({ behavior: 'ignoreErrors' })
      const pedidos = []
      p.on('request', (q) => q.url().includes('/assistente.pedir') && pedidos.push(q.url()))
      await painel(p, () => p.getByRole('button', { name: /Fernanda Lima Administrador/ }).click())
      await pronta(p, 'u1')
      await p.goto(`${base}#/inicio/assistente`)
      const feitos = await sql`select id from pedido_assistente where escritorio_id = 'esc-andrade' and texto = ${pedido}`
      const linha = feitos[0]
      // O navegador de teste solta de novo o pedido que segurou: com a mesma chave, o servidor guarda um só.
      if (chegou) ok(feitos.length === 1, `o pedido repetido pela rede é um só no servidor (${feitos.length})`)
      if (chegou) {
        ok(!!linha && (await p.locator(`[data-pedido="${linha.id}"]`).waitFor({ state: 'visible' }).then(() => true, () => false)) && (await p.locator('[data-pedido]').count()) === antes + 1, 'ela volta e a conversa mostra o pedido que o servidor recebeu')
      } else {
        const incerto = await p.getByText('Este pedido pode ter sido feito. Veja a resposta antes de pedir de novo.').filter({ visible: true }).first().waitFor({ state: 'visible' }).then(() => true, () => false)
        ok(!linha && incerto, 'o que não chegou: enquanto não sabe, a conversa diz que pode ter sido feito')
        ok(await p.getByText('Este pedido não chegou ao servidor. Pode pedir de novo.').filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 45000 }).then(() => true, () => false), 'e, conferido, diz que não chegou')
      }
      ok(!pedidos.length && !(await p.getByText(/a página foi recarregada/).filter({ visible: true }).count()), 'sem pedir de novo por ela, nem dizer que a página recarregou')
      // O aviso é o mesmo que a conversa diz, e fica até a pessoa fechar.
      ok(await aviso(p, /antes da resposta sobre o pedido “Lance a hora extra.*Veja a resposta na conversa antes de pedir de novo/), 'e o aviso manda ver a conversa, e não sair e entrar de novo')
      await p.screenshot({ path: `${out}/volta-ao-assistente-${chegou ? 'chegou' : 'nao-chegou'}.png` })
      for (const f of await p.locator('[aria-label="Notificações"][aria-live] button[aria-label="Fechar notificação"]').all()) await f.click().catch(() => {})
    }
    await p.context().close()
  }

  /* ---------- "Sair" vale na hora: recarregar no meio, sair já, em todas as abas, sem rede ---------- */
  const clicarEmSair = async (p) => {
    await p.getByRole('button', { name: 'Conta', exact: true }).click()
    await p.getByRole('button', { name: 'Sair', exact: true }).click()
  }
  const naEntrada = (p, ms = 20000) => p.getByLabel('E-mail').waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false)
  const escrever = (p, texto) => p.evaluate((corpo) => window.__banco.adaptador.enfileirar('esc-andrade', { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { conversa_interna_id: 'ci-geral', corpo }, ids: [] }, { tipo: 'pessoa', usuario_id: sessionStorage.getItem('heild:sessao') }), texto)
  const dentro = async (p) => p.evaluate(() => sessionStorage.getItem('heild:sessao'))

  if (parte('recarregar')) {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    const presas = await atrasar(p, 'u2')
    const texto = `Recarregou saindo ${randomUUID().slice(0, 8)}`
    await escrever(p, texto)
    await ate(() => presas.escritas > 0)
    await clicarEmSair(p)
    await p.getByText(/Enviando o que falta/).waitFor({ state: 'visible' })
    const comEle = []
    p.on('request', (q) => deQuem(q).includes('"u2"') && comEle.push(new URL(q.url()).pathname))
    await p.reload()
    ok((await naEntrada(p)) && (await dentro(p)) === null, 'recarregou durante "Enviando o que falta": abre na entrada, e não logado')
    presas.soltar()
    await p.waitForTimeout(3000)
    ok(!comEle.length && !(await p.evaluate(() => sessionStorage.getItem('heild:saindo'))), `e nada vai com a credencial dele (${comEle.join(', ') || 'nenhum pedido'})`)
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    ok(await p.getByText(/1 coisa foi enviada e a resposta não chegou: pode já ter sido gravada/).waitFor({ state: 'visible' }).then(() => true, () => false), 'a entrada diz que pode já ter sido gravada')
    await entrar(p, /João Pereira/, 'u2')
    ok((await ate(async () => (await naFila(p)).length === 0)) && (await gravada(texto)).join() === 'u2', 'ele volta, a Heild confere, e está gravada uma vez')
    await p.context().close()
  }

  if (parte('agora')) {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    let cortada = true
    const texto = `Saiu sem esperar ${randomUUID().slice(0, 8)}`
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (cortada && (rota.request().postData() ?? '').includes(texto) ? undefined : rota.fallback()))
    await escrever(p, texto)
    await clicarEmSair(p)
    await p.getByRole('button', { name: 'Sair agora' }).waitFor({ state: 'visible' })
    await p.screenshot({ path: `${out}/sair-agora.png` })
    const de = Date.now()
    await p.getByRole('button', { name: 'Sair agora' }).click()
    ok((await naEntrada(p, 3000)) && (await dentro(p)) === null, `"Sair agora" não espera o prazo (${Date.now() - de} ms)`)
    ok((await naFila(p)).some((x) => JSON.stringify(x).includes(texto)), 'e o que não saiu fica guardado')
    cortada = false
    await p.waitForTimeout(3000)
    ok(!(await gravada(texto)).length, 'sem ir com ninguém')
    await entrar(p, /João Pereira/, 'u2')
    ok(await ate(async () => (await gravada(texto)).join() === 'u2'), 'até ele voltar')
    await p.context().close()
  }

  if (parte('abas')) {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    /** Outra aba do mesmo navegador, com a mesma conta (como quem duplica a aba). */
    const outra = async () => {
      const sessao = await p.evaluate(() => ({ ...sessionStorage }))
      const q = await p.context().newPage()
      q.setDefaultTimeout(25000)
      await q.goto(`${base}favicon.svg`)
      await q.evaluate((x) => Object.entries(x).forEach(([k, v]) => sessionStorage.setItem(k, v)), sessao)
      return q
    }
    const q = await outra()
    await q.goto(base)
    await q.getByRole('button', { name: 'Conta', exact: true }).waitFor({ state: 'visible', timeout: 45000 })
    await vigiar(q)
    // Uma terceira, guardada pelo navegador e ainda fechada quando ele sai.
    const fechada = await outra()
    // E a Ana, em outra aba do mesmo navegador.
    const daAna = await p.context().newPage()
    daAna.setDefaultTimeout(25000)
    await daAna.goto(base)
    await entrar(daAna, /Ana Souza/, 'u3')
    const texto = `Na outra aba ${randomUUID().slice(0, 8)}`
    const presas = await atrasar(q, 'u2')
    await escrever(q, texto)
    await ate(() => presas.escritas > 0)
    await clicarEmSair(p)
    ok(await naEntrada(p), 'saiu numa aba')
    ok(await q.getByText(/Enviando o que falta/).waitFor({ state: 'visible' }).then(() => true, () => false), 'a outra aba dele sai junto, e antes manda o que falta dela')
    presas.soltar()
    ok((await naEntrada(q)) && (await dentro(q)) === null && (await gravada(texto)).join() === 'u2', 'e encerra')
    await fechada.goto(base)
    ok((await naEntrada(fechada, 45000)) && (await dentro(fechada)) === null, 'a que estava fechada abre na entrada')
    ok((await dentro(daAna)) === 'u3' && (await daAna.getByRole('button', { name: 'Conta', exact: true }).count()) > 0, 'a da Ana continua como estava')
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    await p.reload()
    ok(await p.getByRole('button', { name: 'Conta', exact: true }).waitFor({ state: 'visible', timeout: 45000 }).then(() => true, () => false), 'ele entra de novo e recarrega: continua dentro')
    ok((await dentro(q)) === null, 'só na aba em que entrou')
    // Trocar de conta e perder a conta valem do mesmo jeito.
    await entrar(q, /João Pereira/, 'u2')
    await pronta(q, 'u2')
    await vigiar(p)
    await painel(p, () => p.getByRole('button', { name: /Rafael \S+ Membro/ }).click())
    ok((await naEntrada(q)) && (await dentro(p)) === 'u7', 'trocou de conta numa: a outra aba dele encerra')
    await entrar(q, /Rafael/, 'u7')
    await pronta(q, 'u7')
    try {
      await sql`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u7'`
      const [a, c] = await Promise.all([p, q].map((x) => x.getByText(/Sua conta não está mais ativa/).first().waitFor({ state: 'visible' }).then(() => true, () => false)))
      ok(a && c && (await naEntrada(p)) && (await naEntrada(q)), 'perdeu a conta: as duas abas encerram e dizem por quê')
    } finally {
      await sql`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u7'`
    }
    // A aba que ainda não tem tela não ouve o aviso: a que está em erro e a que está abrindo conferem antes de ler.
    for (const caso of ['em erro', 'abrindo']) {
      await entrar(p, /João Pereira/, 'u2')
      await pronta(p, 'u2')
      const x = await outra()
      const pedidos = []
      x.on('request', (r) => deQuem(r).includes('"u2"') && pedidos.push(new URL(r.url()).pathname))
      let soltar
      const solta = new Promise((r) => (soltar = r))
      if (caso === 'em erro') await x.route(/\/v1\//, (rota) => rota.abort())
      else await x.route(/\/v1\/sincronizar/, async (rota) => {
        const resposta = await rota.fetch().catch(() => null)
        await solta
        await (resposta ? rota.fulfill({ response: resposta }) : rota.abort()).catch(() => {})
      })
      await x.goto(base)
      if (caso === 'em erro') await x.getByText('Não foi possível abrir os dados do escritório').waitFor({ state: 'visible', timeout: 45000 })
      else ok(await ate(() => pedidos.some((c) => c.endsWith('/sincronizar'))), 'uma aba dele está abrindo o escritório')
      await clicarEmSair(p)
      ok(await naEntrada(p), `saiu, com outra aba ${caso}`)
      pedidos.length = 0
      // Se o escritório abrir como ele, nem que seja por um instante, fica marcado.
      await x.evaluate(() => {
        window.__abriu = false
        new MutationObserver(() => (window.__abriu ||= !!document.querySelector('button[aria-label="Conta"]') || document.body.innerText.includes('Carteira'))).observe(document.body, { childList: true, subtree: true })
      })
      if (caso === 'em erro') {
        await x.unrouteAll({ behavior: 'ignoreErrors' })
        await x.getByRole('button', { name: 'Tentar de novo', exact: true }).click()
      } else soltar()
      ok((await naEntrada(x, 45000)) && (await dentro(x)) === null, `${caso}: a aba chega à entrada, e não ao escritório`)
      await x.waitForTimeout(1500)
      ok(!pedidos.length && !(await x.evaluate(() => window.__abriu)), `${caso}: nada é lido com a credencial de quem saiu, nem aparece (${pedidos.join(', ') || 'nenhum pedido'})`)
      await x.screenshot({ path: `${out}/aba-${caso.replace(' ', '-')}.png` })
      await entrar(x, /Ana Souza/, 'u3')
      ok(await x.getByRole('button', { name: 'Conta', exact: true }).waitFor({ state: 'visible' }).then(() => true, () => false), `${caso}: e outra pessoa entra por ela`)
      await x.close()
    }
    await p.context().close()
  }

  if (parte('semrede')) {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    const cortar = () => p.route(/\/v1\//, (rota) => rota.abort())
    await cortar()
    await clicarEmSair(p)
    ok((await naEntrada(p, 9000)) && (await dentro(p)) === null, 'sem rede, "Sair" chega à entrada')
    ok(await p.getByText(/As contas aparecem quando ele voltar/).waitFor({ state: 'visible' }).then(() => true, () => false), 'e ela diz que as contas esperam o servidor')
    await p.screenshot({ path: `${out}/entrada-sem-rede.png` })
    await p.getByLabel('E-mail').fill('joao@exemplo.com.br')
    await p.getByLabel('Senha', { exact: true }).fill('demonstracao')
    await p.getByRole('button', { name: 'Entrar', exact: true }).click()
    ok(await p.getByText(/O servidor ainda não respondeu/).waitFor({ state: 'visible' }).then(() => true, () => false), 'tentar entrar diz que o servidor não respondeu, e não que a senha está errada')
    await p.reload()
    ok(await naEntrada(p, 15000), 'recarregar sem rede continua na entrada')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    ok(await p.getByRole('button', { name: /Rafael/ }).first().waitFor({ state: 'visible' }).then(() => true, () => false), 'a rede volta, e as contas aparecem sem recarregar')
    await entrar(p, /João Pereira/, 'u2')
    await p.getByRole('button', { name: 'Conta', exact: true }).waitFor({ state: 'visible' })
    await cortar()
    await p.reload()
    await p.getByText('Não foi possível abrir os dados do escritório').waitFor({ state: 'visible', timeout: 45000 })
    await p.getByRole('button', { name: 'Sair', exact: true }).click()
    ok((await naEntrada(p, 15000)) && (await dentro(p)) === null, 'recarregou dentro, sem rede: a tela de erro tem "Sair", e ele leva à entrada')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.context().close()
  }

  if (parte('presa')) {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    const texto = `Presa na volta ${randomUUID().slice(0, 8)}`
    let presa = true
    const solta = []
    await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
      if (presa && (rota.request().postData() ?? '').includes(texto)) await new Promise((r) => solta.push(r))
      await rota.fallback().catch(() => {})
    })
    await escrever(p, texto)
    await sair(p)
    await entrar(p, /João Pereira/, 'u2')
    const de = Date.now()
    await pronta(p, 'u2')
    ok(Date.now() - de < 12000, `volta com uma escrita que não responde: o escritório abre sem esperar por ela (${Date.now() - de} ms)`)
    presa = false
    solta.forEach((f) => f())
    ok(await ate(async () => (await gravada(texto)).join() === 'u2', 90000), 'e ela é gravada quando o servidor responde')
    await p.context().close()
  }

  if (parte('vinculo')) {
    const p = await abrir()
    await entrar(p, /João Pereira/, 'u2')
    await pronta(p, 'u2')
    await p.evaluate(() => {
      window.__entregues = []
      window.chrome = { ...window.chrome, runtime: { sendMessage: (_id, m, resposta) => (window.__entregues.push(m), resposta({ ok: true })) } }
    })
    const vinculos = []
    p.on('request', (q) => /extensao\.vincular/.test(q.url()) && vinculos.push(deQuem(q)))
    let cortada = true
    const texto = `Antes do vínculo ${randomUUID().slice(0, 8)}`
    let presa = false
    await p.route(/\/v1\/(ferramentas|operacoes)/, (rota) => (cortada && (rota.request().postData() ?? '').includes(texto) ? void (presa = true) : rota.fallback()))
    await p.goto(`${base}#/extensao/vincular?extensao=${'a'.repeat(32)}`)
    const vincular = p.getByRole('button', { name: /Li e estou ciente/ })
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /Li e estou ciente/.test(x.textContent) && !x.disabled))
    await escrever(p, texto)
    await ate(() => presa)
    await vincular.click()
    await p.waitForTimeout(800)
    ok(!vinculos.length, 'o vínculo espera a escrita que está na frente')
    await p.getByRole('button', { name: /Trocar de conta/ }).click()
    await p.getByRole('button', { name: 'Sair agora' }).click()
    ok(await naEntrada(p), 'ele não espera, e sai')
    await p.waitForTimeout(3000)
    ok(!vinculos.length && !(await p.evaluate(() => window.__entregues.length)), 'o vínculo não sai depois de ele ter saído, nem a extensão recebe código')
    await entrar(p, /Ana Souza/, 'u3')
    await vincular.waitFor({ state: 'visible' })
    await p.waitForTimeout(1500)
    ok(!vinculos.length && !(await p.evaluate(() => window.__entregues.length)), 'nem quando outra pessoa entra')
    cortada = false
    await vincular.click()
    ok((await p.locator('[data-vinculada]').waitFor({ state: 'visible' }).then(() => true, () => false)) && vinculos.length === 1 && vinculos[0].includes('"u3"') && (await p.evaluate(() => window.__entregues.length)) === 1, 'e a que clica vincula a conta dela')
    await p.context().close()
  }

  if (parte('decisao')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    const decisoes = []
    p.on('request', (q) => (/aprovacao\.decidir/.test(q.url()) || /cartoes\.decidir/.test(q.postData() ?? '')) && decisoes.push(q.url()))
    await p.goto(`${base}#/painel/dp?tarefa=t10`)
    const aprovar = p.getByRole('button', { name: 'Aprovar', exact: true }).filter({ visible: true }).first()
    await aprovar.waitFor()
    const doCartao = () => sql`select id, status from cartao_aprovacao where escritorio_id = 'esc-andrade' order by id`.then((l) => JSON.stringify(l))
    const antes = await doCartao()
    await p.context().setOffline(true)
    await aprovar.click()
    ok(await p.getByText(/sua decisão sobre .* não foi enviada\. Veja o cartão e decida de novo/).first().waitFor({ state: 'visible' }).then(() => true, () => false), 'decidiu sem rede: a Heild diz que não foi enviada')
    await p.screenshot({ path: `${out}/decisao-sem-rede.png` })
    const restou = (await naFila(p)).filter((x) => !x.recusa && /decidir/.test(JSON.stringify(x)))
    ok(!restou.length, `e não a guarda para depois (${JSON.stringify(restou).slice(0, 1500)})`)
    await p.keyboard.press('Escape')
    await clicarEmSair(p)
    const agora = p.getByRole('button', { name: 'Sair agora' })
    await agora.click({ timeout: 4000 }).catch(() => {})
    ok(await naEntrada(p), 'ela sai')
    await p.context().setOffline(false)
    await p.getByRole('button', { name: /Fernanda/ }).first().waitFor({ state: 'visible', timeout: 45000 })
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    await p.waitForTimeout(4000)
    ok(!decisoes.length && (await doCartao()) === antes, `volta com rede: a decisão não vai, e o cartão segue como estava (${decisoes.length} pedidos)`)
    // E sem sair: a rede volta, e o cartão que a tela mostrava como decidido pede a decisão de novo.
    await p.goto(`${base}#/painel/dp?tarefa=t10`)
    await aprovar.waitFor()
    // O aviso da primeira decisão aparece de novo quando ela volta: sai antes, para não valer pelo da segunda.
    const doAviso = p.getByText(/sua decisão sobre .* não foi enviada/)
    await ate(async () => {
      for (const f of await p.locator('[aria-label="Notificações"][aria-live] button[aria-label="Fechar notificação"]').all()) await f.click({ timeout: 1000 }).catch(() => {})
      return !(await doAviso.count())
    })
    await p.context().setOffline(true)
    await aprovar.click()
    await doAviso.first().waitFor({ state: 'visible' })
    await p.context().setOffline(false)
    ok(await aprovar.waitFor({ state: 'visible', timeout: 70000 }).then(() => true, () => false), 'a rede volta com ela na tela: o cartão pede a decisão de novo')
    ok(!decisoes.length, `e nada foi por ela (${decisoes.length} pedidos)`)
    await p.screenshot({ path: `${out}/decisao-de-novo.png` })
    await aprovar.click()
    ok(await ate(async () => (await sql`select status from cartao_aprovacao where escritorio_id = 'esc-andrade' and id = 's04-legado-t10'`)[0]?.status === 'aprovado'), 'decide de novo, e fica gravado')
    await p.context().close()
  }

  // Na central: o lote com um recusado no meio, e a correção que não chegou ao servidor.
  if (parte('cartoes')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    const canais = [['app', 'App do cliente'], ['whatsapp', 'WhatsApp'], ['email', 'E-mail']].map(([valor, rotulo]) => ({ valor, rotulo }))
    const criar = async (n, m) => {
      const id = `s02-${m}-${n}`
      const nome = `Arquivo ${m}-${n}`
      await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras)
        values ('esc-andrade', ${id}, 'documento.enviar_cliente', ${sql.json({ tipo: 'documento.enviar_cliente', docId: 'nenhum', nome, cliente: 'Padaria', setor: 'fiscal', canal: 'app' })}, ${`Enviar ${nome} ao cliente`}, 'integrante', 'i-fiscal', ${['u1']}, 'pendente', ${sql.json({ setor: 'fiscal', argumentos_exibidos: [{ rotulo: 'Arquivo', valor: nome }, { rotulo: 'Canal', valor: 'App do cliente', campo: 'canal', bruto: 'app', editavel: { tipo: 'escolha', opcoes: canais, outra: false } }] })})`
      return id
    }
    const status = async (id) => (await sql`select status, argumentos->>'canal' as canal from cartao_aprovacao where escritorio_id = 'esc-andrade' and id = ${id}`)[0]
    const efeitos = async (m) => (await sql`select e::text as texto from evento e where escritorio_id = 'esc-andrade'`).map((l) => /Aprovou o envio de Arquivo (\S+-\d)/.exec(l.texto)?.[1]).filter((x) => x?.startsWith(m)).sort()
    const central = p.getByRole('dialog', { name: 'Aprovações' })
    const doCartao = (id) => central.locator(`[id="aprovacao-${id}"]`)
    const abrirCentral = async () => {
      if (!(await central.count())) await p.getByRole('button', { name: /^Aprovações \(/ }).click()
      await central.waitFor()
    }
    const fecharAvisos = () =>
      ate(async () => {
        for (const f of await p.locator('[aria-label="Notificações"][aria-live] button[aria-label="Fechar notificação"]').all()) await f.click({ timeout: 1000 }).catch(() => {})
        return !(await p.locator('[aria-label="Notificações"][aria-live] button[aria-label="Fechar notificação"]').count())
      })

    for (const recusado of [1, 2, 3]) {
      const m = randomUUID().slice(0, 6)
      const lote = [await criar(1, m), await criar(2, m), await criar(3, m)]
      await abrirCentral()
      for (const id of lote) await doCartao(id).waitFor()
      const recusar = (r) => ((r.request().postData() ?? '').includes(lote[recusado - 1]) && (r.request().postData() ?? '').includes('cartoes.decidir') || (/aprovacao\.decidir/.test(r.request().url()) && (r.request().postData() ?? '').includes(lote[recusado - 1])) ? r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ codigo: 'JA_DECIDIDO', mensagem: 'Outra pessoa já decidiu este cartão.' }) }) : r.continue())
      await p.route('**/v1/**', recusar)
      await central.locator('section', { has: p.locator(`[id="aprovacao-${lote[0]}"]`) }).locator('header').getByRole('button', { name: /^Aprovar os \d+/ }).click()
      await p.getByRole('dialog', { name: /^Aprovar os \d+ cartões/ }).getByRole('button', { name: /^Aprovar os \d+/ }).click()
      const valem = [1, 2, 3].filter((n) => n !== recusado).map((n) => `${m}-${n}`)
      ok(await aviso(p, /Outra pessoa já decidiu/), `lote de três com o ${recusado}º recusado: a Heild diz qual não valeu`)
      await ate(async () => (await efeitos(m)).length >= valem.length)
      await p.waitForTimeout(1500)
      const feitos = await efeitos(m)
      const st = await Promise.all(lote.map(status))
      ok(JSON.stringify(feitos) === JSON.stringify(valem) && st.every((x, i) => (x.status === 'pendente') === (i + 1 === recusado)), `e cada efeito segue a sua decisão (${feitos.join(', ')}; ${st.map((x) => x.status).join(', ')})`)
      ok(await doCartao(lote[recusado - 1]).getByRole('button', { name: 'Aprovar', exact: true }).waitFor({ state: 'visible' }).then(() => true, () => false), 'o recusado volta a esperar a pessoa')
      await p.unroute('**/v1/**', recusar)
      if (recusado === 2) await p.screenshot({ path: `${out}/lote-com-recusado.png` })
      await fecharAvisos()
    }

    const m = randomUUID().slice(0, 6)
    const corrigido = await criar(1, m)
    await abrirCentral()
    const c = doCartao(corrigido)
    await c.waitFor()
    const trocarCanal = async (para) => {
      await c.getByRole('button', { name: /Canal/ }).first().click()
      await p.getByRole('option', { name: para }).or(p.getByRole('menuitemradio', { name: para })).or(p.getByRole('radio', { name: para })).first().click()
    }
    const correcoes = []
    p.on('request', (q) => /cartao\.atualizar/.test(q.url()) && (q.postData() ?? '').includes(corrigido) && correcoes.push(q.url()))
    await p.context().setOffline(true)
    await trocarCanal('WhatsApp')
    ok(await aviso(p, /sua correção não foi enviada .*Veja o cartão, que voltou ao que era/), 'corrigiu sem rede: a Heild diz que não foi enviada')
    ok(await ate(async () => /App do cliente/.test(await c.innerText()) && !/WhatsApp|Você corrigiu/.test(await c.innerText())), 'e o cartão volta na hora ao que seria aprovado')
    await p.screenshot({ path: `${out}/correcao-sem-rede.png` })
    // Decidir ali, ainda sem rede: o cartão também não fica dizendo que foi aprovado.
    await fecharAvisos()
    await c.getByRole('button', { name: 'Aprovar', exact: true }).click()
    ok(await aviso(p, /sua decisão sobre .* não foi enviada/), 'aprova sem rede: a decisão também não foi')
    await p.context().setOffline(false)
    ok(await c.getByRole('button', { name: 'Aprovar', exact: true }).waitFor({ state: 'visible', timeout: 70000 }).then(() => true, () => false), 'a rede volta: o cartão pede a decisão de novo')
    await p.waitForTimeout(2000)
    ok(!correcoes.length && (await status(corrigido)).canal === 'app' && (await status(corrigido)).status === 'pendente', `e nada foi por ela (${correcoes.length} pedidos)`)
    await fecharAvisos()
    await trocarCanal('E-mail')
    await c.getByRole('button', { name: 'Aprovar com a correção' }).click()
    ok(await ate(async () => (await status(corrigido)).status === 'editado_e_aprovado' && (await status(corrigido)).canal === 'email'), 'corrige de novo com rede e aprova: vale o que ela escreveu')
    await p.context().close()
  }

  /* ---------- O efeito guardado, o cartão que fica aberto no chat e o trabalho simulado ---------- */
  const fecharTodos = (p) =>
    ate(async () => {
      for (const f of await p.locator('[aria-label="Notificações"][aria-live] button[aria-label="Fechar notificação"]').all()) await f.click({ timeout: 1000 }).catch(() => {})
      return !(await p.locator('[aria-label="Notificações"][aria-live] button[aria-label="Fechar notificação"]').count())
    })
  /** Segura os pedidos que casam até `soltar`. */
  const segurarEm = async (p, serve) => {
    let soltar
    const solto = new Promise((r) => (soltar = r))
    const presos = []
    await p.route('**/v1/**', async (r) => {
      if (serve(r.request())) {
        presos.push(r.request().url())
        await solto
      }
      await r.fallback().catch(() => {})
    })
    return { presos, soltar: () => soltar() }
  }
  // A decisão de agendar duas contas valeu, e os efeitos demoram. Nesse meio-tempo, João paga uma delas.
  if (parte('guardado')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    const m = randomUUID().slice(0, 6)
    const contas = [`Energia ${m}`, `Aluguel ${m}`].map((fornecedor, i) => ({ id: `cp-${m}-${i}`, fornecedor }))
    for (const c of contas) await sql`insert into conta_pagar (escritorio_id, id, titular_tipo, fornecedor, vencimento, competencia, origem, categoria, valor, situacao) values ('esc-andrade', ${c.id}, 'escritorio', ${c.fornecedor}, '2026-12-20', '2026-12', 'manual', 'Aluguel e condomínio', 100, 'aguardando_aprovacao')`
    await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras)
      values ('esc-andrade', ${`s07-${m}`}, 'conta_pagar.aprovar', ${sql.json({ tipo: 'aprovar_contas', ids: contas.map((c) => c.id) })}, ${`Agendar as contas ${m}`}, 'integrante', 'i-financeiro_escritorio', ${['u1']}, 'pendente', ${sql.json({ s07: true, aba: 'pagar', alcada: 'gestor', setor: 'financeiro_escritorio' })})`
    const naTela = () => p.evaluate((ids) => window.__banco.foto.conta_pagar.filter((c) => ids.includes(c.id)).length === 2, contas.map((c) => c.id))
    await ate(naTela)
    const presa = await segurarEm(p, (q) => q.method() === 'POST' && (q.postData() ?? '').includes(`cp-${m}-`) && !/cartoes\.decidir/.test(q.postData() ?? ''))
    await p.getByRole('button', { name: /^Aprovações \(/ }).click()
    await p.getByRole('dialog', { name: 'Aprovações' }).locator(`[id="aprovacao-s07-${m}"]`).getByRole('button', { name: 'Aprovar', exact: true }).click()
    ok(await ate(() => presa.presos.length > 0), 'a decisão foi, e o primeiro efeito está a caminho')
    const doJoao = async (caminho, corpo, token) => (await fetch(api + caminho, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() } : {}) }, body: JSON.stringify(corpo) })).json()
    // Só a administradora vê o Financeiro nos dados de exemplo: aqui, João também cuida dele.
    await sql`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values ('esc-andrade', ${`vs-${m}`}, 'u2', 'financeiro_escritorio', 'gestao', '2026-11-01')`
    const { token } = await doJoao('/v1/auth/demonstracao', { escritorio_id: 'esc-andrade', usuario_id: 'u2' })
    const pagar = () => doJoao('/v1/operacoes', { comando: { tipo: 'operacao', operacao: 'contasPagar.atualizar', argumentos: [contas[0].id, { situacao: 'paga' }, { texto: `João Pereira pagou ${contas[0].fornecedor}` }], ids: [] } }, token)
    // O servidor guarda o perfil dele por um tempo, e o vínculo novo entrou direto no banco: espera ele ser relido.
    let pagou
    await ate(async () => (pagou = await pagar()).resultado !== 'negado', 60000)
    ok(pagou.resultado === 'ok', `João paga uma delas no servidor (${pagou.resultado} ${pagou.mensagem ?? ''})`)
    presa.soltar()
    const situacoes = async () => (await sql`select situacao from conta_pagar where escritorio_id = 'esc-andrade' and id in ${sql(contas.map((c) => c.id))} order by id`).map((l) => l.situacao).join(', ')
    ok(await aviso(p, new RegExp(`João Pereira já tinha mudado .*Energia ${m}.*João Pereira pagou Energia ${m}.*A decisão valeu`), 60000), 'quem decidiu lê quem mudou a conta, o que fez, e que o efeito não foi')
    ok(await ate(async () => (await situacoes()) === 'paga, agendada'), `a conta paga continua paga, e a outra foi agendada (${await situacoes()})`)
    await p.screenshot({ path: `${out}/efeito-por-cima.png` })
    await sql`delete from vinculo_setor where escritorio_id = 'esc-andrade' and id = ${`vs-${m}`}`
    await p.context().close()
  }

  // No chat o cartão não sai da tela quando é decidido: o que ele lembra tem de voltar quando nada valeu.
  if (parte('chat')) {
    const p = await abrir()
    const m = randomUUID().slice(0, 6)
    const id = `s02-chat-${m}`
    const canais = [['app', 'App do cliente'], ['whatsapp', 'WhatsApp'], ['email', 'E-mail']].map(([valor, rotulo]) => ({ valor, rotulo }))
    const argumentos = [{ rotulo: 'Arquivo', valor: `Guia ${m}` }, { rotulo: 'Canal', valor: 'App do cliente', campo: 'canal', bruto: 'app', editavel: { tipo: 'escolha', opcoes: canais, outra: false } }]
    const resumo = `Enviar Guia ${m} ao cliente`
    await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras)
      values ('esc-andrade', ${id}, 'documento.enviar_cliente', ${sql.json({ tipo: 'documento.enviar_cliente', docId: 'nenhum', nome: `Guia ${m}`, cliente: 'Padaria', setor: 'fiscal', canal: 'app' })}, ${resumo}, 'integrante', 'i-fiscal', ${['u1']}, 'pendente', ${sql.json({ setor: 'fiscal', argumentos_exibidos: argumentos })})`
    await sql`insert into mensagem_integrante (escritorio_id, id, ordem, sessao_chave, autor_tipo, autor_id, corpo, extras)
      values ('esc-andrade', ${`mt-${m}`}, ${Date.now()}, 'time:i-fiscal', 'integrante', 'fiscal', 'Posso mandar?', ${sql.json({ mensagem: { id: `mt-${m}`, autor: { tipo: 'integrante', setor: 'fiscal' }, hora: '10:00', texto: 'Posso mandar?', cartoes: [{ tipo: 'aprovacao', id, resumo, argumentos }] } })})`
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    await p.goto(`${base}#/inicio/time?integrante=i-fiscal`)
    // O cartão inteiro, decidido ou não: três níveis acima do resumo dele.
    const cartao = p.getByText(resumo, { exact: true }).filter({ visible: true }).last().locator('xpath=../../..')
    await cartao.waitFor()
    const texto = async () => (await cartao.innerText()).replace(/\s+/g, ' ')
    const aprovar = cartao.getByRole('button', { name: /^Aprovar/ })
    const trocarCanal = async (para) => {
      await cartao.getByRole('button', { name: /Canal/ }).first().click()
      await p.getByRole('option', { name: para }).or(p.getByRole('menuitemradio', { name: para })).or(p.getByRole('radio', { name: para })).first().click()
    }
    await p.context().setOffline(true)
    await trocarCanal('WhatsApp')
    ok(await aviso(p, /sua correção não foi enviada/), 'no chat, corrige sem rede: a Heild diz que não foi')
    ok(await ate(async () => /Canal App do cliente/.test(await texto()) && !/Você corrigiu/.test(await texto())), `e o cartão, que continua na tela, volta ao valor que seria aprovado (${await texto()})`)
    await fecharTodos(p)
    await aprovar.click()
    ok(await aviso(p, /sua decisão sobre .* não foi enviada/), 'aprova sem rede: a decisão também não foi')
    await p.context().setOffline(false)
    ok(await aprovar.waitFor({ state: 'visible', timeout: 70000 }).then(() => true, () => false) && !/Aprovado/.test(await texto()), `e o cartão não fica dizendo que foi aprovado: pede a decisão de novo (${await texto()})`)
    await fecharTodos(p)

    // Agora a correção chega ao servidor, e a resposta se perde.
    const decisoes = []
    p.on('request', (q) => /aprovacao\.decidir|cartoes\.decidir/.test(q.url() + (q.postData() ?? '')) && (q.postData() ?? '').includes(id) && decisoes.push(q.url()))
    const perguntar = await segurarEm(p, (q) => q.url().endsWith('/v1/pedidos/encerrar'))
    await p.route('**/v1/ferramentas/cartao.atualizar', async (r) => {
      await r.fetch().catch(() => {})
      await r.abort()
    })
    await trocarCanal('WhatsApp')
    const esperando = cartao.locator('[data-estado-decisao="corrigindo"]')
    ok(await esperando.getByText(/ainda não respondeu à sua correção/).waitFor({ state: 'visible' }).then(() => true, () => false), 'a resposta da correção se perdeu: o cartão diz que espera o servidor')
    ok(!(await cartao.getByRole('button', { name: /Aprovar|Recusar|Canal/ }).count()), 'e enquanto isso não se decide nem se corrige')
    await p.screenshot({ path: `${out}/correcao-em-duvida.png` })
    await p.unroute('**/v1/ferramentas/cartao.atualizar')
    perguntar.soltar()
    ok(await aprovar.waitFor({ state: 'visible', timeout: 60000 }).then(() => true, () => false) && /Canal WhatsApp/.test(await texto()), `o servidor responde: os botões voltam com o valor que ele tem (${await texto()})`)
    ok(!decisoes.length, 'nenhuma decisão foi nesse intervalo')
    await aprovar.click()
    ok(await ate(async () => { const [l] = await sql`select status, argumentos->>'canal' as canal from cartao_aprovacao where escritorio_id = 'esc-andrade' and id = ${id}`; return /aprovado/.test(l.status) && l.canal === 'whatsapp' }), 'e a aprovação é do valor que ela viu')
    await p.context().close()
  }

  // O trabalho simulado é de quem o pôs para andar: outra conta na mesma aba não o termina nem grava nada dele.
  if (parte('trabalho')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    const pedir = async () => {
      await p.goto(`${base}#/inicio/time?integrante=i-fiscal`)
      const caixa = p.locator('textarea').filter({ visible: true }).last()
      await caixa.fill('Leia a caixa postal do e-CAC')
      await caixa.press('Enter')
      let uid
      await ate(async () => (uid = (await sql`select id from item_fila where escritorio_id = 'esc-andrade' and status = 'em_execucao' and extras->'trabalho'->>'id' = 'fis-ecac' order by criado_em desc limit 1`)[0]?.id))
      return uid
    }
    const trabalho = async (uid) => (await sql`select status, coalesce(extras->>'interrompido', '') as parou from item_fila where escritorio_id = 'esc-andrade' and id = ${uid}`)[0]
    const tarefas = async () => Number((await sql`select count(*)::int as n from tarefa where escritorio_id = 'esc-andrade' and titulo = 'Responder divergência da DCTFWeb 09/2026'`)[0].n)
    const deFernandaParaJoao = async () => {
      await clicarEmSair(p)
      await naEntrada(p)
      await entrar(p, /João Pereira/, 'u2')
      await pronta(p, 'u2')
      await p.goto(`${base}#/inicio/time?integrante=i-fiscal`)
    }
    const deJoaoParaFernanda = async () => {
      await clicarEmSair(p)
      await naEntrada(p)
      await entrar(p, /Fernanda/, 'u1')
      await pronta(p, 'u1')
      await p.goto(`${base}#/inicio/time?integrante=i-fiscal`)
    }
    const eram = await tarefas()
    {
      const uid = await pedir()
      ok(!!uid, 'Fernanda pede, e o integrante começa')
      await deFernandaParaJoao()
      await p.waitForTimeout(14000)
      ok((await trabalho(uid)).status === 'em_execucao' && (await tarefas()) === eram, `João fica na mesma aba até passar da hora: o trabalho dela não termina por ele, e a tarefa não nasce (${JSON.stringify(await trabalho(uid))}, ${(await tarefas()) - eram} tarefas)`)
      await deJoaoParaFernanda()
      ok(await ate(async () => (await trabalho(uid)).status === 'concluido' && (await tarefas()) === eram + 1, 60000), 'ela volta: o trabalho segue, e a tarefa nasce uma vez')
      ok((await trabalho(uid)).parou === '', 'e não aparece como interrompido')
    }
    {
      const uid = await pedir()
      // Já escrevendo o resultado: o que ele faria no fim se perde com a sessão.
      await ate(async () => (await trabalho(uid)).status === 'concluido', 40000)
      const antes = await tarefas()
      await clicarEmSair(p)
      await naEntrada(p)
      await entrar(p, /João Pereira/, 'u2')
      await pronta(p, 'u2')
      await p.waitForTimeout(3000)
      ok(!(await p.getByText(/Parou no meio: Ler a caixa postal/).filter({ visible: true }).count()), 'a sessão acaba com ele escrevendo o resultado: João não lê nada sobre isso')
      await deJoaoParaFernanda()
      if ((await tarefas()) === antes) {
        ok(await aviso(p, /Parou no meio: Ler a caixa postal do e-CAC da Metalúrgica.*Confira o que falta e peça de novo/), 'ela volta, e lê que ele parou no meio')
        ok(await ate(async () => (await trabalho(uid)).parou === 'true'), 'e o trabalho fica como interrompido')
        await p.screenshot({ path: `${out}/trabalho-interrompido.png` })
        ok(await ate(async () => !(await p.getByText('pensando', { exact: false }).filter({ visible: true }).count()), 90000), 'e o "pensando" que ele deixou sai da conversa sozinho')
      } else ok(false, 'a sessão tinha de acabar antes de o trabalho entregar o resultado')
    }
    await p.context().close()
  }

  // A decisão de um cartão cuja resposta se perde, o efeito que demora, e o que ainda espera um serviço na hora de sair.
  if (parte('resposta')) {
    const p = await abrir()
    await entrar(p, /Fernanda/, 'u1')
    await pronta(p, 'u1')
    const ehDecisaoDe = (id) => (q) => q.method() === 'POST' && (/aprovacao\.decidir/.test(q.url()) || (q.postData() ?? '').includes('cartoes.decidir')) && (q.postData() ?? '').includes(id)
    /** O servidor recebe a decisão e responde, e a resposta não chega à página. `antes`: o que acontece lá antes de ela chegar. */
    const perderResposta = async (id, antes) => {
      const eDela = ehDecisaoDe(id)
      const foram = []
      p.on('request', (q) => eDela(q) && foram.push(q.url()))
      await p.route('**/v1/**', async (r) => {
        if (!eDela(r.request())) return r.fallback()
        await antes?.()
        await r.fetch().catch(() => {})
        await r.abort()
      })
      return foram
    }
    /** Segura os pedidos que casam, e devolve quem os solta. */
    const segurar = async (serve) => {
      let soltar
      const solto = new Promise((r) => (soltar = r))
      await p.route('**/v1/**', async (r) => {
        if (serve(r.request())) await solto
        await r.fallback().catch(() => {})
      })
      return () => soltar()
    }
    const fecharAvisos = () =>
      ate(async () => {
        for (const f of await p.locator('[aria-label="Notificações"][aria-live] button[aria-label="Fechar notificação"]').all()) await f.click({ timeout: 1000 }).catch(() => {})
        return !(await p.locator('[aria-label="Notificações"][aria-live] button[aria-label="Fechar notificação"]').count())
      })

    // O lote de faturamento, no chat do Financeiro: uma decisão, uma cobrança por cliente e uma parcela por cobrança.
    {
      const foram = await perderResposta('fik1')
      const perguntar = await segurar((q) => q.url().endsWith('/v1/pedidos/encerrar'))
      const parcelar = await segurar((q) => (q.postData() ?? '').includes('parcelas.criar') || /parcela\.criar/.test(q.url()))
      await p.goto(`${base}#/inicio/time?integrante=i-financeiro`)
      const cartao = p.locator('div', { hasText: /Pede sua aprovação/ }).filter({ has: p.getByRole('button', { name: 'Aprovar', exact: true }) }).last()
      await cartao.getByRole('button', { name: 'Aprovar', exact: true }).click()
      const conferindo = p.locator('[data-estado-decisao="conferindo"]').filter({ visible: true }).first()
      ok(await conferindo.waitFor({ state: 'visible' }).then(() => true, () => false), 'a resposta da decisão se perdeu: o cartão diz que o servidor ainda não respondeu, e não que está aprovado')
      ok(!(await p.getByText('Aprovado por você agora').filter({ visible: true }).count()), 'e em nenhum lugar da tela ele se diz aprovado')
      await p.screenshot({ path: `${out}/decisao-em-duvida.png` })
      perguntar()
      const falta = p.locator('[data-estado-decisao="falta"]').filter({ visible: true }).first()
      ok(await falta.getByText(/A sua decisão está confirmada\. Falta enviar o resto/).waitFor({ state: 'visible', timeout: 60000 }).then(() => true, () => false), 'o servidor diz que ela valeu: o cartão diz que está confirmada e que falta o resto')
      await p.screenshot({ path: `${out}/decisao-falta-o-resto.png` })
      parcelar()
      ok(await p.getByText('Aprovado por você agora').filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 60000 }).then(() => true, () => false) && !(await falta.count()), 'e a frase some sozinha quando o resto chega')
      const [n] = await sql`select count(distinct c.id)::int as cobrancas, count(p.id)::int as parcelas from cobranca c left join parcela p on p.escritorio_id = c.escritorio_id and p.cobranca_id = c.id where c.escritorio_id = 'esc-andrade' and c.lote_id = (select id from lote_faturamento where escritorio_id = 'esc-andrade' and cartao_id = 'fik1')`
      ok(foram.length === 1 && n.cobrancas > 0 && n.parcelas === n.cobrancas, `uma decisão no servidor (${foram.length}), e cada efeito uma vez (${n.cobrancas} cobranças, ${n.parcelas} parcelas)`)
      await p.unrouteAll({ behavior: 'ignoreErrors' })
      await fecharAvisos()
    }

    // Outra pessoa decide o mesmo cartão no instante anterior, e a recusa também se perde.
    {
      const id = `s02-resposta-${randomUUID().slice(0, 6)}`
      const guia = `Guia ${randomUUID().slice(0, 6)}`
      await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras)
        values ('esc-andrade', ${id}, 'documento.enviar_cliente', ${sql.json({ tipo: 'documento.enviar_cliente', docId: 'nenhum', nome: guia, cliente: 'Padaria', setor: 'fiscal', canal: 'app' })}, ${`Enviar ${guia} ao cliente`}, 'integrante', 'i-fiscal', ${['u1', 'u2']}, 'pendente', ${sql.json({ setor: 'fiscal' })})`
      // Só o servidor decide um cartão: aqui, no lugar dele, sem os gatilhos.
      const comoServidor = (f) => sql.begin(async (tx) => (await tx`set local session_replication_role = replica`, f(tx)))
      const foram = await perderResposta(id, () => comoServidor((tx) => tx`update cartao_aprovacao set status = 'aprovado', decidido_por = 'u2', decidido_em = now(), extras = extras || ${sql.json({ decidido_por_nome: 'João Pereira' })} where escritorio_id = 'esc-andrade' and id = ${id}`))
      const central = p.getByRole('dialog', { name: 'Aprovações' })
      await p.getByRole('button', { name: /^Aprovações \(/ }).click()
      await central.locator(`[id="aprovacao-${id}"]`).getByRole('button', { name: 'Aprovar', exact: true }).click()
      ok(await aviso(p, new RegExp(`João Pereira já tinha aprovado .*${guia}.*A sua decisão não valeu, e nada do que ela faria foi feito`), 60000), 'outra pessoa decidiu antes, e a resposta se perdeu: ela lê o nome de quem decidiu')
      ok(await ate(async () => !(await p.getByText(/Pode ter sido gravado ou não/).count())), 'e o "pode ter sido gravado ou não" saiu da tela')
      await p.screenshot({ path: `${out}/decidido-por-outra.png` })
      await p.waitForTimeout(1500)
      const efeitos = (await sql`select e::text as texto from evento e where escritorio_id = 'esc-andrade'`).filter((l) => l.texto.includes(`Aprovou o envio de ${guia}`))
      ok(foram.length === 1 && !efeitos.length, `e o efeito da decisão dela não foi (${foram.length} decisão, ${efeitos.length} efeitos)`)
      await p.unrouteAll({ behavior: 'ignoreErrors' })
      await p.keyboard.press('Escape')
      await fecharAvisos()
    }

    // "Sair" com um efeito que ainda espera: a proposta aprovada, e o aceite do cliente (simulado) que leva 5 s.
    const [{ cliente_id: cliente }] = await sql`select cliente_id from contrato_honorarios where escritorio_id = 'esc-andrade' and situacao = 'ativo' order by id limit 1`
    const propor = async (nome) => {
      const id = randomUUID().slice(0, 6)
      await sql`insert into servico_avulso (escritorio_id, id, cliente_id, descricao, valor, origem, situacao) values ('esc-andrade', ${`sa-${id}`}, ${cliente}, ${nome}, 150, 'pedido', 'proposto')`
      await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras)
        values ('esc-andrade', ${`s07-${id}`}, 'servico_avulso.propor', ${sql.json({ tipo: 'propor_avulso', avulso_id: `sa-${id}` })}, ${`Enviar a proposta de ${nome}`}, 'integrante', 'i-financeiro_escritorio', ${['u1']}, 'pendente', ${sql.json({ s07: true, aba: 'contratos', alcada: 'gestor', setor: 'financeiro_escritorio' })})`
      await p.goto(`${base}#/financeiro/contratos`)
      const cartoes = p.getByRole('region', { name: 'Cartões do integrante Financeiro' })
      await cartoes.locator('> div', { hasText: nome }).getByRole('button', { name: 'Aprovar', exact: true }).click()
      return { situacao: async () => (await sql`select situacao from servico_avulso where escritorio_id = 'esc-andrade' and id = ${`sa-${id}`}`)[0].situacao }
    }
    const alerta = (nome) => p.getByRole('alert').getByText(new RegExp(`Falta concluir o aceite do cliente em “${nome}”\\. Se sair agora, isso não será feito`))
    {
      const av = await propor('Certidão esperada')
      await clicarEmSair(p)
      ok(await alerta('Certidão esperada').waitFor({ state: 'visible' }).then(() => true, () => false), '"Sair" com um efeito por concluir: a tela diz qual é antes de sair')
      await p.screenshot({ path: `${out}/sair-com-efeito-pendente.png` })
      ok((await naEntrada(p)) && (await ate(async () => (await av.situacao()) === 'a_faturar')), 'ela espera: o efeito vai, e a saída termina sozinha')
    }
    {
      await entrar(p, /Fernanda/, 'u1')
      await pronta(p, 'u1')
      const av = await propor('Certidão largada')
      await clicarEmSair(p)
      await alerta('Certidão largada').waitFor({ state: 'visible' })
      await p.getByRole('button', { name: 'Sair agora' }).click()
      ok(await naEntrada(p, 3000), '"Sair agora": sai na hora')
      await p.waitForTimeout(6000)
      await entrar(p, /Fernanda/, 'u1')
      await pronta(p, 'u1')
      const doQueFaltou = p.locator('[aria-label="Notificações"][aria-live]').getByText(/O aceite do cliente em “Certidão largada” não foi registrado\. A sua decisão valeu/).first()
      ok(await doQueFaltou.waitFor({ state: 'visible' }).then(() => true, () => false), 'na volta, ela lê o que não foi feito, com nome')
      await p.screenshot({ path: `${out}/faltou-da-decisao.png` })
      await doQueFaltou.click()
      ok(await ate(async () => (await p.evaluate(() => location.hash)).startsWith('#/financeiro/contratos')), 'e o aviso abre o lugar de refazer')
      ok((await av.situacao()) === 'proposto' && (await p.getByText('Certidão largada').filter({ visible: true }).first().waitFor({ state: 'visible' }).then(() => true, () => false)), 'o serviço está lá, ainda sem aceite')
      ok(await ate(async () => !(await naFila(p)).length), 'e nada sobra guardado')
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

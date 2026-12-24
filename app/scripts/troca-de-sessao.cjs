// O que era de uma pessoa não fica no navegador para a próxima (BE-SYNC). Sai, troca de conta, perde a conta e troca de
// escritório, sempre com leituras e escritas a caminho, e olha a memória da página a cada mudança (pelo depurador do
// Chromium, sem porta nova no app), o armazenamento e o texto da tela.
// Uso: node scripts/suite-tela.cjs --modo=api --so=troca-de-sessao
// PARTES=caminhos,acesso roda só estas (caminhos, telas, portas, sair, rede, app, acesso, convite, confirmacao, escritorio).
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
   * Segura as respostas (o servidor já fez). Sem tempo dito, ficam presas até `soltar`, que o roteiro chama quando quem
   * pediu não está mais na tela; `prender: false` deixa passar os pedidos seguintes.
   */
  const atrasar = async (p, quem, escritaMs = null) => {
    let soltar
    const solta = new Promise((r) => (soltar = r))
    const presas = { leituras: 0, escritas: 0, prender: true, soltar }
    await p.route(/\/v1\/(sincronizar|ferramentas|operacoes)/, async (rota) => {
      if (!presas.prender || !deQuem(rota.request()).includes(`"${quem}"`)) return rota.fallback()
      const escrita = !!rota.request().headers()['idempotency-key']
      const resposta = await rota.fetch().catch(() => null)
      if (!resposta) return rota.abort().catch(() => {})
      presas[escrita ? 'escritas' : 'leituras']++
      await (escritaMs === null ? solta : new Promise((r) => setTimeout(r, escrita ? escritaMs : 3500)))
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
    await atrasar(p, 'u1', 2500)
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
    await p.waitForTimeout(6000)
    ok(vistas.length === 1 && vistas[0].quem === 'u1', `outra conta entrou com ${PORTAS} escritas de portas diferentes esperando: nenhuma saiu, nem com a credencial dela nem com outra (${JSON.stringify(vistas)})`)
    ok((await gravada(`${m} porta-primeira`)).join() === 'u1', 'a que já tinha saído ficou em nome de quem fez')
    ok(!(await p.evaluate(() => Object.keys(window.__chamadas))).length, `decisão, pedido e resposta ao Assistente: nada volta para a tela da Ana (${JSON.stringify(await p.evaluate(() => window.__chamadas))})`)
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
  if (parte('sair')) {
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
    const memoria = await memoriaDe(p)
    const restos = [...tokensDela].filter((t) => memoria.includes(t))
    ok(tokensDela.size > 0 && memoria.length > 1e6 && !restos.length, `e a credencial dele não está mais na memória da página (${restos.length} de ${tokensDela.size}, ${Math.round(memoria.length / 1e6)} MB olhados)`)
    const chaves = await p.evaluate(async () => ({ local: Object.keys(localStorage), sessao: Object.keys(sessionStorage), indexedDB: (await indexedDB.databases()).map((d) => d.name), caches: await caches.keys().catch(() => []), workers: (await navigator.serviceWorker?.getRegistrations().catch(() => []))?.length ?? 0 }))
    ok(!chaves.local.some((k) => k.startsWith('heild:fila-api:')) && !chaves.indexedDB.length && !chaves.caches.length && !chaves.workers && !chaves.sessao.includes('heild:sessao'), `depois de sair, o navegador guarda só ${JSON.stringify(chaves)}`)

    // Conta desativada com a rede fora, e outra pessoa entra: o conteúdo tem prazo.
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
    await p.getByRole('dialog').getByRole('button', { name: 'Apagar', exact: true }).click()
    ok(await ate(async () => (await naFila(p)).length === 0), 'na tela de entrada dá para apagar o que ficou por enviar')
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.waitForTimeout(4000)
    ok(!(await gravada(apagada)).length, 'e o que foi apagado não vai mais')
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
    await p.context().close()
  }

  /* ---------- Quem entra e o servidor não aceita, ou não responde, não fica preso ---------- */
  for (const [codigo, status, texto] of !parte('acesso') ? [] : [['SESSAO_INVALIDA', 401, /não reconheceu a sua sessão/], ['EXIGE_MFA', 403, /verificação em duas etapas/], ['CONTA_SEM_VINCULO', 403, /não está ligada a um escritório/], ['sem escritório', 200, /O servidor não respondeu/], ['sem resposta', 0, /Abrindo o escritório/]]) {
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
    const presas = await atrasar(p, 'u1', 2500)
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

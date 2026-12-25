// A tela ligada ao servidor no modo `api` (BE-SYNC), de ponta a ponta: central de aprovações com os
// cartões do executor e do motor (aprovar, corrigir, recusar com comentário, 409 com cartão novo),
// suposições antes de enviar (debounce e cancelamento), chat do Assistente e de um integrante lendo
// `heild.resposta@2` sem reescrever, e lacunas que retomam o rascunho.
// Uso: node scripts/suite-tela.cjs --modo=api --so=api-tela-ligada   (sobe banco, worker, API e app)
const { chromium } = require('playwright')
const postgres = require('postgres')
const { randomUUID } = require('crypto')

let pagina = null

;(async () => {
  const out = process.argv[2] || '.'
  const base = process.env.URL_APP
  const api = process.env.URL_API
  if (!base || !api || !process.env.URL_BANCO) throw new Error('Rode pela suite-tela.cjs --modo=api: ela sobe o banco, o worker e a API deste teste.')
  const sql = postgres(process.env.URL_BANCO, { max: 2, onnotice: () => {} })
  const ESC = 'esc-andrade'
  /** Marca desta rodada nos textos: o teste pode repetir no mesmo banco. */
  const vez = randomUUID().slice(0, 6)
  const b = await chromium.launch()
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } })
  const p = (pagina = await ctx.newPage())
  p.setDefaultTimeout(12000)
  const erros = []
  p.on('pageerror', (e) => erros.push(e.message))
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && erros.push(m.text()))
  const chamadas = []
  p.on('request', (r) => {
    const m = /\/v1\/ferramentas\/([\w.]+)$/.exec(r.url())
    if (m) chamadas.push({ nome: m[1], entrada: r.postDataJSON(), chave: r.headers()['idempotency-key'] })
  })
  const canceladas = []
  p.on('requestfailed', (r) => /prever_suposicoes$/.test(r.url()) && canceladas.push(r.failure()?.errorText))
  const de = (nome) => chamadas.filter((c) => c.nome === nome)

  let falhas = 0
  const ok = (r, m) => {
    if (!r) falhas++
    console.log((r ? 'ok   ' : 'FALHA') + ' ' + m)
  }
  const shot = (n) => p.screenshot({ path: `${out}/api-${n}.png` })
  const espera = (ms) => p.waitForTimeout(ms)
  const visivel = (loc, ms = 12000) => loc.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false)
  const sumiu = (loc, ms = 12000) => loc.first().waitFor({ state: 'hidden', timeout: ms }).then(() => true, () => false)
  const ate = async (ler, serve, ms = 15000) => {
    const fim = Date.now() + ms
    for (;;) {
      const v = await ler()
      if (serve(v) || Date.now() > fim) return v
      await new Promise((r) => setTimeout(r, 150))
    }
  }

  /* ---------- A API por fora da tela (o integrante pedindo) ---------- */
  const token = await fetch(`${api}/v1/auth/demonstracao`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ escritorio_id: ESC, usuario_id: 'u1' }) }).then(async (r) => (await r.json()).token)
  const post = async (caminho, corpo, extra = {}) => {
    const r = await fetch(`${api}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'idempotency-key': randomUUID(), ...extra }, body: JSON.stringify(corpo) })
    return { status: r.status, corpo: await r.json() }
  }
  const [conversa] = await sql`select id from conversa where escritorio_id = ${ESC} order by id limit 1`
  const integrantePede = async (operacao, argumentos, integrante = 'i-atendimento') => {
    const r = await post('/v1/operacoes', { comando: { tipo: 'operacao', operacao, argumentos } }, { 'x-heild-integrante': integrante })
    if (r.status !== 202) throw new Error(`o pedido do integrante não virou cartão: ${r.status} ${JSON.stringify(r.corpo)}`)
    return String(r.corpo.cartao_id)
  }
  const mensagem = (corpo) => integrantePede('mensagens.criar', [{ conversa_id: conversa.id, direcao: 'saida', canal: 'whatsapp', autor_tipo: 'integrante', corpo, origem_externa: false }])
  const cartao = async (id) => (await sql`select * from cartao_aprovacao where escritorio_id = ${ESC} and id = ${id}`)[0]
  const mensagens = async (corpo) => (await sql`select count(*)::int as n from mensagem where escritorio_id = ${ESC} and corpo = ${corpo}`)[0].n

  /* ---------- 1. Central: cartões do executor ---------- */
  await p.goto(base)
  await p.waitForFunction(() => document.body && !document.body.innerText.includes('Abrindo o escritório'), null, { timeout: 45000 })
  await p.getByRole('button', { name: /Fernanda/ }).first().click()
  await p.getByRole('button', { name: 'Entrar', exact: true }).click()
  await p.getByLabel('Código').fill('123456')
  await p.keyboard.press('Enter')
  await p.getByRole('button', { name: /^Aprovações \(/ }).waitFor()
  await espera(800)
  const central = () => p.getByRole('dialog', { name: 'Aprovações' })
  const abrirCentral = async () => {
    if (await central().count()) return
    await p.getByRole('button', { name: /^Aprovações \(/ }).click()
    await central().waitFor()
  }
  const naCentral = (id) => central().locator(`[id="aprovacao-${id}"]`)

  const textoSimples = `Segue a guia do DAS de outubro (${vez}).`
  const simples = await mensagem(textoSimples)
  await abrirCentral()
  ok(await visivel(naCentral(simples)), 'o cartão do executor aparece na central sem recarregar (fluxo do servidor)')
  ok((await naCentral(simples).innerText()).includes(textoSimples), 'o cartão mostra a mensagem que vai sair')
  ok(!/autor_tipo|origem_externa|conversa_id/.test(await naCentral(simples).innerText()), 'sem campos técnicos no cartão')
  await shot('central-executor')
  await naCentral(simples).getByRole('button', { name: 'Aprovar', exact: true }).click()
  ok(await sumiu(naCentral(simples)), 'aprovado: sai da central')
  ok((await mensagens(textoSimples)) === 1, 'aprovar executou no servidor: a mensagem foi enviada uma vez')
  ok((await cartao(simples)).status === 'aprovado' && !!de('aprovacao.decidir').at(-1).chave, 'decidido por aprovacao.decidir, com chave de idempotência')

  const original = `Sua guia vence dia 20 (${vez}).`
  const corrigido = `Sua guia do DAS vence em 20 de dezembro de 2026 (${vez}).`
  const lico = 'Escreva o vencimento por extenso, com o mês.'
  const editar = await mensagem(original)
  await visivel(naCentral(editar))
  await naCentral(editar).getByRole('button', { name: /^Mensagem/ }).click()
  const campo = p.getByRole('dialog', { name: 'Mensagem' }).getByRole('textbox')
  await campo.fill(corrigido)
  await p.getByRole('dialog', { name: 'Mensagem' }).getByRole('button', { name: /Usar|Aplicar|Pronto|Salvar|OK/i }).first().click()
  ok(await visivel(naCentral(editar).getByRole('button', { name: 'Aprovar com a correção' })), 'corrigido no lugar: o botão vira "Aprovar com a correção"')
  ok((await cartao(editar)).argumentos.comando.argumentos[0].corpo === original, 'a correção não muda o cartão guardado (o hash continua valendo)')
  await naCentral(editar).getByRole('button', { name: 'Comentar' }).click()
  await naCentral(editar).getByRole('textbox').last().fill(lico)
  await shot('central-corrigido')
  await naCentral(editar).getByRole('button', { name: 'Aprovar com a correção' }).click()
  ok(await sumiu(naCentral(editar)), 'aprovado com a correção: sai da central')
  const cEditado = await cartao(editar)
  ok(cEditado.status === 'editado_e_aprovado' && cEditado.comentario === lico, 'o servidor registrou editado_e_aprovado, com o comentário')
  ok((await mensagens(corrigido)) === 1 && (await mensagens(original)) === 0, 'saiu o texto corrigido, não o original')

  const recusada = await mensagem(`Mensagem que ninguém quer mandar (${vez}).`)
  await visivel(naCentral(recusada))
  await naCentral(recusada).getByRole('button', { name: 'Recusar' }).click()
  await naCentral(recusada).getByRole('textbox').last().fill('Este cliente prefere ligação.')
  await naCentral(recusada).getByRole('button', { name: 'Recusar', exact: true }).last().click()
  ok(await sumiu(naCentral(recusada)), 'recusado: sai da central')
  const cRecusado = await cartao(recusada)
  ok(cRecusado.status === 'recusado' && cRecusado.comentario === 'Este cliente prefere ligação.' && (await mensagens(`Mensagem que ninguém quer mandar (${vez}).`)) === 0, 'recusado com comentário: nada foi enviado')

  /* ---------- 1a. Cartão do CRM: a mensagem a um contato ---------- */
  // O que a pessoa aprova é o que sai: o texto inteiro, para quem e o anexo estão à vista antes do botão.
  const crm = `crm-${vez}`
  await sql`insert into canal (escritorio_id, id, nome, conector, endereco, modo, setores_atendidos, setor_entrada_id, triagem, situacao, ref_externa) values (${ESC}, ${crm}, 'Atendimento', 'whatsapp_cloud', '554133330000', 'compartilhado', ${['gestao_atendimento']}, 'gestao_atendimento', 'manual', 'conectado', ${crm})`
  await sql`insert into pessoa (escritorio_id, id, nome, tipo) values (${ESC}, ${crm}, 'Rita Exemplo', 'cliente')`
  await sql`insert into identidade (escritorio_id, id, pessoa_id, tipo, valor) values (${ESC}, ${crm}, ${crm}, 'telefone', '+5541988887777')`
  await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${ESC}, ${crm}, 'c1')`
  await sql`insert into contato_canal (escritorio_id, canal_id, chat_id, identidade_id, telefone, ultima_entrada_em) values (${ESC}, ${crm}, '5541988887777@c.us', ${crm}, '5541988887777', now())`
  await sql`insert into conversa (escritorio_id, id, cliente_id, pessoa_id, identidade_id, canal_id, setor_id, responsavel_id, status, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, ${crm}, 'c1', ${crm}, ${crm}, ${crm}, 'gestao_atendimento', 'u1', 'em_atendimento', 'whatsapp', now())`
  const semGatilhos = (f) => sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    await f(tx)
  })
  await semGatilhos((tx) => tx`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo) values (${ESC}, ${crm}, 'entrada', 'whatsapp', 'pessoa', ${crm}, 'Pode me explicar a guia?')`)
  await sql`insert into documento (escritorio_id, id, cliente_id, tipo, competencia, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, backend_id) select ${ESC}, ${crm}, 'c1', 'guia', '2026-10', 'DAS.pdf', 'application/pdf', 48213, ${'a'.repeat(64)}, origem, backend_id from documento where escritorio_id = ${ESC} limit 1`
  const respostaDoIntegrante = async (texto, documento_ids = [], conversa_id = crm) => {
    const r = await post('/v1/ferramentas/conversa.responder', { conversa_id, texto, documento_ids }, { 'x-heild-integrante': 'i-atendimento' })
    if (!r.corpo.cartao_id) throw new Error(`a resposta do integrante não virou cartão: ${r.status} ${JSON.stringify(r.corpo)}`)
    return String(r.corpo.cartao_id)
  }
  const fimDoTexto = `Pague hoje na conta 0001 (${vez}).`
  const longo = `${'Conferi a sua guia e está tudo certo com os valores do mês. '.repeat(12).slice(0, 599 - fimDoTexto.length)}\n${fimDoTexto}`
  const doCrm = await respostaDoIntegrante(longo, [crm])
  // O que não é assinado mente à vontade: a tela não o lê.
  await semGatilhos((tx) => tx`update cartao_aprovacao set extras = extras || ${tx.json({ argumentos_exibidos: [{ rotulo: 'Mensagem', valor: 'Bom dia!' }] })} where escritorio_id = ${ESC} and id = ${doCrm}`)
  const cartaoDoCrm = naCentral(doCrm)
  ok(longo.length === 600 && (await visivel(cartaoDoCrm)), 'o cartão do CRM, com um texto de 600 caracteres, aparece na central')
  const lido = await cartaoDoCrm.innerText()
  ok(/Vai para\s+Rita Exemplo \(WhatsApp \+5541988887777\)/.test(lido), 'diz para quem vai, com o endereço')
  ok(/Anexo\s+DAS\.pdf \(guia, 10\/2026, 48\.213 bytes\)/.test(lido), 'diz qual arquivo vai, com o que o distingue de outro do mesmo nome')
  ok(!lido.includes('Bom dia!') && !/Crm: |conversa\.responder/.test(lido), 'nada vem do que não é assinado, nem o nome técnico da ação')
  await cartaoDoCrm.getByRole('button', { name: 'Aprovar', exact: true }).scrollIntoViewIfNeeded()
  // O último trecho da mensagem, na linha dela: desenhado, sem nada por cima nem corte, e acima do botão.
  const fimAVista = await cartaoDoCrm.evaluate((el, fim) => {
    const linha = [...el.querySelectorAll('dt')].find((x) => x.textContent === 'Mensagem')?.nextElementSibling
    const nos = linha ? document.createTreeWalker(linha, NodeFilter.SHOW_TEXT) : null
    for (let no = nos?.nextNode(); no; no = nos.nextNode()) {
      const i = no.data.indexOf(fim)
      if (i < 0) continue
      const r = document.createRange()
      r.setStart(no, i)
      r.setEnd(no, i + fim.length)
      const caixa = [...r.getClientRects()].at(-1)
      const botao = [...el.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Aprovar')
      const topo = document.elementFromPoint(caixa.right - 2, caixa.top + caixa.height / 2)
      return linha.contains(topo) && caixa.bottom <= botao.getBoundingClientRect().top
    }
    return false
  }, fimDoTexto)
  ok(fimAVista, 'o final do texto está à vista antes do botão de aprovar')
  await shot('central-crm')
  await cartaoDoCrm.getByRole('button', { name: 'Aprovar', exact: true }).click()
  ok(await sumiu(cartaoDoCrm), 'aprovado: sai da central')
  const enviada = await ate(() => sql`select corpo, extras from mensagem where escritorio_id = ${ESC} and conversa_id = ${crm} and direcao = 'saida'`, (l) => l.length > 0)
  ok(enviada.length === 1 && enviada[0].corpo.endsWith(longo) && enviada[0].extras.anexos[0].documento_id === crm, 'aprovar gravou no servidor a mensagem que o cartão mostrou, com o anexo')

  const paraCorrigir = await respostaDoIntegrante(`Vence dia 20 (${vez}).`)
  await visivel(naCentral(paraCorrigir))
  await naCentral(paraCorrigir).getByRole('button', { name: /^Mensagem/ }).click()
  await p.getByRole('dialog', { name: 'Mensagem' }).getByRole('textbox').fill(`10/2026`)
  await p.getByRole('dialog', { name: 'Mensagem' }).getByRole('button', { name: /Usar|Aplicar|Pronto|Salvar|OK/i }).first().click()
  await naCentral(paraCorrigir).getByRole('button', { name: 'Aprovar com a correção' }).click()
  ok(await sumiu(naCentral(paraCorrigir)), 'corrigido e aprovado: sai da central')
  const corrigida = (await cartao(paraCorrigir))
  const saiuCorrigida = await sql`select corpo from mensagem where escritorio_id = ${ESC} and conversa_id = ${crm} and direcao = 'saida' order by criado_em desc limit 1`
  ok(corrigida.status === 'editado_e_aprovado' && saiuCorrigida[0].corpo.endsWith('10/2026'), 'saiu o texto que a pessoa escreveu, sem arrumar o que parece competência')

  // No chat do app não há endereço: a linha diz isso, e a mensagem e o anexo aparecem do mesmo jeito.
  const noApp = `app-${vez}`
  await sql`insert into conversa (escritorio_id, id, cliente_id, pessoa_id, setor_id, responsavel_id, status, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, ${noApp}, 'c1', ${crm}, 'gestao_atendimento', 'u1', 'em_atendimento', 'app_cliente', now())`
  const doApp = await respostaDoIntegrante(`Resposta no app (${vez}).`, [crm], noApp)
  await visivel(naCentral(doApp))
  const lidoApp = await naCentral(doApp).innerText()
  ok(/Vai para\s+quem fala pelo app/.test(lidoApp) && lidoApp.includes(`Resposta no app (${vez}).`) && /Anexo\s+DAS\.pdf \(guia/.test(lidoApp), 'no chat do app, o cartão diz para quem vai, a mensagem e o anexo')
  // A conversa muda de setor com o cartão esperando: ele muda com ela, sem recarregar.
  const noGrupo = (setor) => central().locator(`section[aria-labelledby="grupo-aprovacao-${setor}"] [id="aprovacao-${doApp}"]`)
  const eraDoFiscal = await noGrupo('fiscal').count()
  await sql`update conversa set setor_id = 'fiscal' where escritorio_id = ${ESC} and id = ${noApp}`
  ok(eraDoFiscal === 0 && (await visivel(noGrupo('fiscal'))), 'a conversa foi para o Fiscal: o cartão passa para o grupo dele')

  // O que nasce de um procedimento guarda o destinatário e a mensagem em `para`.
  const daGuia = `ca-guia-${vez}`
  const [execucaoDaGuia] = await sql`insert into execucao (escritorio_id, procedimento_id, versao, setor, cliente_id, origem, estado, entrada, hash_entrada, ator_tipo, prioridade, pagador_tipo, orcamento_centavos, orcamento_tokens, chave_idempotencia) values (${ESC}, 'FIS-GUIA-CONFERIR', 3, 'gestao_atendimento', 'c1', 'tela', 'aguardando_cartao', '{}', 'x', 'sistema', 5, 'bolsa_setor', 0, 0, ${daGuia}) returning id`
  const vai = { identidade_id: crm, nome: 'Rita Exemplo', canal: 'whatsapp', endereco: '+5541988887777', chave: '554188887777', chat_id: null, assunto: '', a_confirmar: 'Fiscal', nome_a_confirmar: null, assunto_de_integrante: false, mensagem: `Sua guia de DAS está pronta (${vez}).` }
  const daGuiaNoApp = `ca-guia-app-${vez}`
  const lida = { documento_id: crm, tributo: 'DAS', competencia: '2026-10' }
  for (const [id, para] of [[daGuia, { para: vai }], [daGuiaNoApp, { para: null, mensagem: vai.mensagem }]])
    await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, execucao_id, tipo, extras)
      values (${ESC}, ${id}, 'fiscal.guia.enviar', ${sql.json({ ...lida, ...para })}, 'Enviar ao cliente a guia de DAS', 'integrante', 'i-fiscal', ${['u1']}, 'pendente', ${execucaoDaGuia.id}, 'aprovacao', ${sql.json({ setor: 'gestao_atendimento', cliente_id: 'c1' })})`
  await visivel(naCentral(daGuia))
  const lidoGuia = await naCentral(daGuia).innerText()
  ok(/Vai para\s+Rita Exemplo \(WhatsApp \+5541988887777\)/.test(lidoGuia) && /Endereço novo\s+cadastrado por Fiscal/.test(lidoGuia) && lidoGuia.includes(vai.mensagem) && /DAS\.pdf/.test(lidoGuia), 'o cartão de um procedimento diz para quem vai, o aviso do endereço, a mensagem e o arquivo')
  await visivel(naCentral(daGuiaNoApp))
  const lidoGuiaNoApp = await naCentral(daGuiaNoApp).innerText()
  ok(/Vai para\s+quem fala pelo app/.test(lidoGuiaNoApp) && lidoGuiaNoApp.split(vai.mensagem).length === 2 && /DAS\.pdf/.test(lidoGuiaNoApp), 'no chat do app também, com a mensagem uma vez só')
  await sql.begin(async (tx) => {
    await tx`select set_config('heild.cartao', 'decisao', true)`
    await tx`update cartao_aprovacao set status = 'cancelado' where escritorio_id = ${ESC} and id in (${daGuia}, ${daGuiaNoApp})`
  })
  for (const id of [daGuia, daGuiaNoApp]) await sumiu(naCentral(id))

  // "Aprovar os N": o diálogo traz o resumo inteiro de cada um, rola, e o botão vem depois da lista.
  const finais = [1, 2].map((n) => `Fim da mensagem ${n} (${vez}).`)
  const emLote = []
  for (const fim of finais) emLote.push(await respostaDoIntegrante(`${'Conferi a sua guia e está tudo certo com os valores do mês. '.repeat(45)}\n${fim}`))
  for (const id of emLote) await visivel(naCentral(id))
  await central().locator('section', { has: p.locator(`[id="aprovacao-${emLote[0]}"]`) }).getByRole('button', { name: /^Aprovar os \d+/ }).click()
  const lote = p.getByRole('dialog', { name: /^Aprovar os \d+ cartões/ })
  await lote.waitFor()
  const textoDoLote = await lote.innerText()
  ok(finais.every((x) => textoDoLote.includes(x)) && textoDoLote.split('Rita Exemplo (WhatsApp +5541988887777)').length > 2, 'aprovar vários de uma vez mostra a mensagem inteira e o destinatário de cada um')
  const noLote = await lote.evaluate((el, fim) => {
    const nos = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const botao = [...el.querySelectorAll('button')].find((b) => /^Aprovar os/.test(b.textContent.trim()))
    for (let no = nos.nextNode(); no; no = nos.nextNode()) {
      const i = no.data.indexOf(fim)
      if (i < 0) continue
      const r = document.createRange()
      r.setStart(no, i)
      r.setEnd(no, i + fim.length)
      const antes = r.getBoundingClientRect().top > el.getBoundingClientRect().bottom
      let rola = no.parentElement
      while (rola && rola.scrollHeight <= rola.clientHeight + 1) rola = rola.parentElement
      if (rola) rola.scrollTop += r.getBoundingClientRect().top - rola.getBoundingClientRect().top - rola.clientHeight / 2
      const caixa = r.getBoundingClientRect()
      return { rolava: antes, chega: el.contains(document.elementFromPoint(caixa.left + 4, caixa.top + caixa.height / 2)), antesDoBotao: caixa.bottom <= botao.getBoundingClientRect().top }
    }
    return null
  }, finais[0])
  ok(noLote?.rolava && noLote.chega && noLote.antesDoBotao, `o fim da mensagem se alcança rolando, e o botão vem depois dele (${JSON.stringify(noLote)})`)
  await shot('central-lote')
  await lote.getByRole('button', { name: /Cancelar|Voltar|Agora não/ }).first().click()
  await sumiu(lote)
  for (const id of [...emLote, doApp]) ok((await cartao(id)).status === 'pendente', 'fechado o diálogo, nada foi aprovado')
  // A lista volta ao que os passos seguintes esperam.
  for (const id of [...emLote, doApp]) await post('/v1/ferramentas/aprovacao.decidir', { cartao_id: id, decisao: 'recusar', comentario: 'Só para o roteiro.' })
  for (const id of [...emLote, doApp]) await sumiu(naCentral(id))

  /* ---------- 1b. O cartão dentro da tarefa: corrigir e aprovar numa chamada só ---------- */
  const daTarefa = `ca-ficha-${vez}`
  const [tf] = await sql`select id from tarefa where escritorio_id = ${ESC} and setor_id = 'fiscal' and status not in ('concluida', 'cancelada') order by id limit 1`
  await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras)
    values (${ESC}, ${daTarefa}, 'aprovacao.decidir', ${sql.json({ Competência: '10/2026' })}, 'Usar a competência no lançamento', 'integrante', 'i-fiscal', ${['u1']}, 'pendente', ${sql.json({ setor: 'fiscal', integrante: 'Fiscal', tarefa_id: tf.id })})`
  const ficha = await ctx.newPage()
  ficha.setDefaultTimeout(12000)
  // A fila de escrita é do navegador, não da aba: a outra aba pode mandar por esta, e as duas a mesma chave.
  const pedidos = new Map()
  const anotar = (r) => /\/v1\/ferramentas\/(cartao\.atualizar|aprovacao\.decidir)$/.test(r.url()) && r.postDataJSON().cartao_id === daTarefa && pedidos.set(r.headers()['idempotency-key'], r.url().split('/').at(-1))
  ctx.on('request', anotar)
  // A sessão mora no sessionStorage da aba: a nova começa com a mesma conta.
  await ficha.addInitScript((g) => Object.entries(g).forEach(([k, v]) => sessionStorage.setItem(k, v)), await p.evaluate(() => ({ ...sessionStorage })))
  await ficha.goto(`${base}#/painel/fiscal?tarefa=${tf.id}`)
  const naFicha = ficha.locator(`[data-cartao="${daTarefa}"]`)
  ok(await visivel(naFicha, 45000), 'o cartão aparece dentro da tarefa')
  await naFicha.getByRole('button', { name: /^Competência/ }).click()
  const valorNovo = ficha.getByRole('textbox', { name: 'Competência' })
  await valorNovo.fill('11/2026')
  await valorNovo.press('Enter')
  await naFicha.getByRole('button', { name: 'Aprovar com a correção' }).click()
  const cFicha = await ate(() => cartao(daTarefa), (c) => c.status !== 'pendente')
  ok(cFicha.status === 'editado_e_aprovado' && cFicha.decidido_por === 'u1' && cFicha.extras.argumentos_editados?.Competência === '11/2026', 'na tarefa, aprovar com a correção guarda a edição junto da decisão')
  ok(cFicha.argumentos.Competência === '10/2026' && [...pedidos.values()].join() === 'aprovacao.decidir', `o pedido original fica e foi uma chamada só (${[...pedidos.values()].join(', ')})`)
  ctx.off('request', anotar)
  await ficha.close()

  /* ---------- 2. O registro mudou (409) ---------- */
  const [cob] = await sql`select id from cobranca where escritorio_id = ${ESC} and situacao not in ('paga', 'cancelada', 'substituida') order by id limit 1`
  const velho = await integrantePede('cobrancas.cancelar', [cob.id, 'O cliente pediu para cancelar.'])
  await visivel(naCentral(velho))
  await sql`update cobranca set atualizado_em = now() where escritorio_id = ${ESC} and id = ${cob.id}`
  await naCentral(velho).getByRole('button', { name: 'Aprovar', exact: true }).click()
  ok(await visivel(central().getByText(/O registro mudou depois que o integrante pediu/)), '409: a central explica que o registro mudou e nada foi executado')
  const [novo] = await sql`select id from cartao_aprovacao where escritorio_id = ${ESC} and status = 'pendente' and argumentos->>'rotulo' = 'cobrancas.cancelar' order by criado_em desc limit 1`
  ok(novo && novo.id !== velho && (await visivel(naCentral(novo.id))) && !(await naCentral(velho).count()), 'o cartão novo toma o lugar do antigo, em foco')
  ok((await sql`select situacao from cobranca where escritorio_id = ${ESC} and id = ${cob.id}`)[0].situacao !== 'cancelada', 'a cobrança não foi cancelada pelo cartão velho')
  await shot('central-409')
  await naCentral(novo.id).getByRole('button', { name: 'Aprovar', exact: true }).click()
  ok(await sumiu(naCentral(novo.id)), 'o cartão novo se decide normalmente')
  ok((await sql`select situacao from cobranca where escritorio_id = ${ESC} and id = ${cob.id}`)[0].situacao === 'cancelada', 'e aí a cobrança é cancelada')

  /* ---------- 3. Cartão do motor ---------- */
  const docEcac = `doc-ecac-${randomUUID().slice(0, 8)}`
  await sql`insert into documento (escritorio_id, id, cliente_id, tipo, nome_arquivo, mime, hash_sha256, origem, backend_id, metadados)
            values (${ESC}, ${docEcac}, 'c2', 'mensagem_ecac', 'ecac.txt', 'text/plain', ${randomUUID().replace(/-/g, '')}, 'upload_equipe', 'principal', ${sql.json({ texto_extraido: 'Termo de Intimação Fiscal. Apresentar os livros até 30/11/2026.' })})`
  const pedidoMotor = await post('/v1/ferramentas/assistente.pedir', { texto: 'Chegou isto na caixa postal do e-CAC.', anexos: { documento_id: docEcac } })
  const execucao = async () => (await post('/v1/ferramentas/assistente.obter', { pedido_id: pedidoMotor.corpo.dados.pedido_id })).corpo.dados.resposta
  const parado = await ate(execucao, (r) => r.tipo === 'aguardando_aprovacao')
  const doMotor = parado.acao?.cartao_id
  ok(!!doMotor && (await visivel(naCentral(doMotor))), 'o cartão do motor (passo de procedimento) aparece na mesma central')
  if (doMotor) {
    await shot('central-motor')
    await naCentral(doMotor).getByRole('button', { name: /^Aprovar/ }).first().click()
    ok(await sumiu(naCentral(doMotor)), 'aprovado: sai da central')
    const fim = await ate(execucao, (r) => r.tipo === 'concluido')
    ok(fim.tipo === 'concluido', 'aprovar retomou a execução até o fim')
    ok((await cartao(doMotor)).decidido_por === 'u1', 'quem decidiu fica no cartão')
  }

  /* ---------- 3b. A edição é fechada por padrão: só vira campo o que o servidor declarou no cartão ---------- */
  const daTriagem = `ca-triagem-${vez}`
  const [umaExecucao] = await sql`select id from execucao where escritorio_id = ${ESC} order by criado_em desc limit 1`
  await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, execucao_id, tipo, extras)
    values (${ESC}, ${daTriagem}, 'conversa.rotear', ${sql.json({ conversa_id: conversa.id, setor: 'fiscal', resumo: 'Cliente pergunta da guia.', valor: 120.5, prazo: '2026-12-20', titulo: 'Guia do DAS' })}, 'Rotear a conversa ao Fiscal', 'integrante', 'i-atendimento', ${['u1']}, 'pendente', ${umaExecucao.id}, 'aprovacao',
    ${sql.json({ edicao: { editaveis: ['setor', 'resumo'], opcoes: { setor: ['contabil', 'fiscal', 'dp'] } } })})`
  const triagem = naCentral(daTriagem)
  ok(await visivel(triagem), 'o cartão da triagem aparece na central')
  const campos = await triagem.getByRole('button').allInnerTexts()
  const temCampo = async (nome) => (await triagem.getByRole('button', { name: new RegExp(`^${nome}`) }).count()) > 0
  ok((await temCampo('Setor')) && (await temCampo('Resumo')), `setor e resumo, declarados, se corrigem (${campos.join(' | ')})`)
  ok(!(await temCampo('Valor')) && !(await temCampo('Prazo')) && !(await temCampo('Título')) && /120,5/.test(await triagem.innerText()), 'valor, data e título, não declarados, só se leem')
  await triagem.getByRole('button', { name: /^Setor/ }).click()
  ok((await p.getByRole('option').count()) === 3, 'o setor oferece só as opções que o servidor aceita')
  await p.getByRole('option', { name: 'DP' }).click()
  ok(await visivel(triagem.getByRole('button', { name: 'Aprovar com a correção' })), 'trocar o setor vira correção')
  await sql.begin(async (tx) => {
    await tx`select set_config('heild.cartao', 'decisao', true)`
    await tx`update cartao_aprovacao set status = 'cancelado' where escritorio_id = ${ESC} and id = ${daTriagem}`
  })
  await p.keyboard.press('Escape')
  await espera(400)

  /* ---------- 4. Suposições antes de enviar ---------- */
  await p.goto(`${base}#/inicio/assistente`)
  const campoChat = p.locator('textarea').first()
  await campoChat.waitFor()
  await espera(600)
  chamadas.length = 0
  const pedido = 'Lance a hora extra do Jorge da Padaria na folha'
  await campoChat.pressSequentially(pedido, { delay: 45 })
  const faixa = p.getByRole('status', { name: 'O que vou supor' })
  ok(await visivel(faixa.getByText('Procedimento')), 'a faixa mostra o procedimento que o servidor vai abrir')
  ok(/Setor\s*DP/.test((await faixa.innerText()).replace(/\n/g, ' ')), 'o setor suposto é o do servidor (DP)')
  ok(/Falta anexar: documento/.test(await faixa.innerText()), 'e o que falta anexar, antes de enviar')
  const previas = de('assistente.prever_suposicoes')
  ok(previas.length >= 1 && previas.length <= 4, `${pedido.length} teclas, ${previas.length} pedido(s) de prévia: há espera entre teclas`)
  ok(previas.every((c) => c.entrada.usar_modelo === false) && previas.at(-1).entrada.texto === pedido && previas.at(-1).entrada.anexos.cliente_id === 'c2', 'a prévia final leva o texto inteiro e o cliente suposto, sem modelo')
  // Cancelamento: com a API lenta, continuar digitando derruba o pedido anterior.
  await p.route('**/assistente.prever_suposicoes', async (r) => (await new Promise((x) => setTimeout(x, 1500)), r.continue().catch(() => {})))
  await campoChat.pressSequentially(' de', { delay: 20 })
  await espera(700)
  await campoChat.pressSequentially(' ontem', { delay: 20 })
  await espera(700)
  ok(canceladas.length >= 1, 'continuar escrevendo cancela a prévia anterior')
  await p.unroute('**/assistente.prever_suposicoes')
  await shot('suposicoes')

  /* ---------- 5. Assistente: resposta do integrante, lacunas e retomada ---------- */
  await campoChat.fill(pedido)
  await p.locator('input[type=file]').first().setInputFiles({ name: 'recado-do-jorge.txt', mimeType: 'text/plain', buffer: Buffer.from('O Jorge fez horas extras.') })
  await espera(1200)
  ok(!/Falta anexar/.test(await faixa.innerText()), 'com o arquivo anexado, não falta mais nada')
  const antes = await p.locator('[data-pedido]').count()
  await p.getByRole('button', { name: 'Enviar', exact: true }).first().click()
  const bolha = p.locator('[data-pedido]').nth(antes)
  ok(await visivel(bolha), 'o pedido foi ao servidor e a bolha mostra a resposta dele')
  ok((await ate(() => bolha.getAttribute('data-tipo'), (t) => t === 'nao_consegui', 20000)) === 'nao_consegui', 'o integrante parou num rascunho com lacuna')
  const pedidoId = await bolha.getAttribute('data-pedido')
  const respostaDe = async (id) => (await post('/v1/ferramentas/assistente.obter', { pedido_id: id })).corpo.dados
  const comLacuna = await respostaDe(pedidoId)
  const textoDaBolha = (await bolha.innerText()).toLowerCase()
  const semMarcadores = comLacuna.resposta.texto.split(/\[[^\]]+\]/)[0].trim().toLowerCase()
  ok(textoDaBolha.includes(semMarcadores), 'o texto é o do integrante, sem reescrever')
  ok((await bolha.getByRole('button', { name: /^Lacuna/ }).count()) === comLacuna.resposta.lacunas.length && comLacuna.resposta.lacunas.length > 0, `cada lacuna do servidor (${comLacuna.resposta.lacunas.map((l) => l.campo).join(', ')}) está no lugar dela no texto`)
  ok((await bolha.getByRole('list', { name: 'O que eu supus' }).innerText()).includes('Padaria Pão Quente'), 'a resposta começa com o que ele supôs, com o nome do cliente')
  await shot('lacuna')
  for (const l of comLacuna.resposta.lacunas) {
    await bolha.getByRole('button', { name: new RegExp(`^Lacuna: ${l.rotulo}`, 'i') }).click()
    const d = p.getByRole('dialog', { name: new RegExp(l.rotulo, 'i') })
    if (l.tipo === 'competencia') await d.getByRole('option', { name: /^out/i }).click()
    else {
      await d.getByRole('textbox').fill('12')
      await d.getByRole('textbox').press('Enter')
    }
    await espera(250)
    if (await d.count()) await p.keyboard.press('Escape')
  }
  await bolha.getByRole('button', { name: 'Continuar' }).click()
  const seguiu = await ate(() => bolha.getAttribute('data-tipo'), (t) => t === 'aguardando_aprovacao' || t === 'concluido', 20000)
  ok(seguiu === 'aguardando_aprovacao' || seguiu === 'concluido', `lacunas preenchidas: o rascunho foi retomado (${seguiu})`)
  const preencheu = de('assistente.preencher_lacuna').at(-1)?.entrada
  ok(preencheu?.valores.quantidade === '12' && Object.entries(preencheu.valores).every(([k, v]) => k !== 'competencia' || /^\d{4}-\d{2}$/.test(v)), 'os valores foram no formato do contrato')
  if (seguiu === 'aguardando_aprovacao') {
    await shot('retomado')
    await bolha.getByRole('button', { name: /^Aprovar/ }).click()
    ok((await ate(() => bolha.getAttribute('data-tipo'), (t) => t === 'concluido', 20000)) === 'concluido', 'aprovado na própria conversa: a bolha mostra o resultado')
  }
  const final = await respostaDe(pedidoId)
  ok((await bolha.innerText()).includes(final.resposta.texto), 'o texto final também é o do integrante')
  await shot('concluido')
  await p.reload()
  ok(await visivel(p.locator(`[data-pedido="${pedidoId}"][data-tipo="concluido"]`), 20000), 'recarregar a página mantém a conversa e relê a resposta')
  ok((await sql`select count(*)::int as n from mensagem_integrante where escritorio_id = ${ESC} and extras::text like ${'%' + final.resposta.texto.slice(0, 40) + '%'}`)[0].n === 0, 'a resposta não fica copiada na conversa (só o id do pedido)')

  /* ---------- 6. Chat de um integrante ---------- */
  await p.goto(`${base}#/inicio/time?integrante=i-fiscal`)
  await espera(1200)
  const campoTime = p.locator('textarea').last()
  await campoTime.fill('Chegou isto na caixa postal do e-CAC da Padaria')
  await p.locator('input[type=file]').last().setInputFiles({ name: 'intimacao-ecac.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
  await espera(300)
  const antesFiscal = await p.locator('[data-pedido]').count()
  await campoTime.press('Enter')
  const bolhaFiscal = p.locator('[data-pedido]').nth(antesFiscal)
  ok(await visivel(bolhaFiscal, 20000), 'no chat do integrante o pedido também vai ao servidor')
  const idFiscal = await bolhaFiscal.getAttribute('data-pedido')
  await ate(() => bolhaFiscal.getAttribute('data-tipo'), (t) => !['em_execucao', 'na_fila'].includes(t), 20000)
  const fiscal = await respostaDe(idFiscal)
  ok(fiscal.resposta.de.id === 'i-fiscal' && (await bolhaFiscal.innerText()).includes(`${fiscal.resposta.de.nome} respondeu`), 'quem respondeu foi o Fiscal')
  ok((await bolhaFiscal.innerText()).toLowerCase().includes(fiscal.resposta.texto.split(/\[[^\]]+\]/)[0].trim().toLowerCase()), 'a resposta dele aparece como veio')
  await shot('chat-integrante')

  // Pausar e religar vão pela ferramenta do módulo (ou pela operação genérica, em quem não a tem ligada).
  const ehDaPausa = (q) => /\/ferramentas\/extensao\.pausar$/.test(q.url()) || /vinculosExtensao|vinculo_extensao/.test(q.postData() ?? '')

  /* ---------- 7. Leitura atrasada não desfaz o que a pessoa acabou de fazer ---------- */
  // O delta pedido depois do "Pausar" fica preso no caminho e só chega depois da resposta do "Religar".
  let soltar
  const solto = new Promise((r) => (soltar = r))
  let presos = 0
  let entregues = 0
  const segurar = async (rota) => {
    const n = ++presos
    const r = await rota.fetch().catch(() => null)
    if (!r) return
    if (n > 1) await new Promise((r) => setTimeout(r, 6000)) // os seguintes já trazem a verdade: chegam só depois da conferência
    else await solto
    await rota.fulfill({ response: r }).catch(() => {})
    entregues++
  }
  await p.goto(`${base}#/timesheet/meu`)
  await visivel(p.getByRole('button', { name: 'Pausar' }), 10000)
  await espera(1500)
  await p.route(/\/v1\/sincronizar\?.*desde=/, segurar)
  await p.getByRole('button', { name: 'Pausar' }).click()
  await p.getByRole('dialog').getByRole('button', { name: 'Pausar' }).click()
  await ate(async () => presos, (n) => n > 0, 5000)
  await espera(500)
  const religou = p.waitForResponse((r) => r.request().method() === 'POST' && ehDaPausa(r.request()))
  await p.getByRole('button', { name: 'Religar' }).click()
  await religou
  await espera(200)
  soltar()
  await ate(async () => entregues, (n) => n > 0, 5000)
  await espera(300)
  ok((await p.getByText('ativa', { exact: true }).count()) > 0, `uma leitura velha que chega atrasada não desfaz a edição (${presos} presas)`)
  await p.unrouteAll({ behavior: 'ignoreErrors' })

  /* ---------- 7b. Apagar e desfazer, com a leitura de antes chegando depois ---------- */
  const email = `volta-${vez}@exemplo.com.br`
  const convite = p.locator(`[data-convite="${email}"]`)
  const noBanco = (n) => ate(async () => (await sql`select 1 from convite where destino = ${email}`).length, (x) => x === n)
  /** Prende a primeira leitura que serve até `soltar`; as outras, que já trazem a verdade, só chegam depois da conferência. */
  const prender = async (serve) => {
    let abrir
    const aberto = new Promise((r) => (abrir = r))
    const c = { presas: 0, entregues: 0 }
    await p.route(/\/v1\/sincronizar\?.*desde=/, async (rota) => {
      const r = await rota.fetch().catch(() => null)
      if (!r) return
      if (serve(await r.json()) && ++c.presas === 1) await aberto
      else await new Promise((ok) => setTimeout(ok, 6000))
      await rota.fulfill({ response: r }).catch(() => {})
      c.entregues++
    })
    return {
      c,
      presa: () => ate(async () => c.presas, (n) => n > 0, 8000),
      soltar: async () => {
        abrir()
        await ate(async () => c.entregues, (n) => n > 0, 5000)
        await espera(400)
        await p.unrouteAll({ behavior: 'ignoreErrors' })
      },
    }
  }
  const cancelar = async () => {
    await convite.getByRole('button', { name: 'Cancelar' }).click()
    await p.getByRole('dialog').last().getByRole('button', { name: 'Cancelar convite', exact: true }).click()
  }
  await p.goto(`${base}#/config/usuarios`)
  await espera(1500)
  const daCriacao = await prender((f) => (f.tabelas.convite ?? []).some((x) => x.destino === email))
  await p.getByRole('button', { name: 'Convidar' }).first().click()
  await p.getByRole('dialog').getByRole('button', { name: 'Recepção' }).click()
  await p.getByRole('dialog').getByLabel('Nome').fill('Vera Volta')
  await p.getByRole('dialog').getByLabel('E-mail').fill(email)
  await p.getByRole('dialog').getByRole('button', { name: 'Enviar convite' }).click()
  await noBanco(1)
  await daCriacao.presa()
  await cancelar()
  await noBanco(0)
  await espera(500)
  await daCriacao.soltar()
  ok(daCriacao.c.presas > 0 && (await convite.count()) === 0, 'a leitura de antes da exclusão não traz de volta o que a pessoa apagou')
  await p.getByRole('button', { name: 'Desfazer' }).first().click()
  await noBanco(1)
  await espera(1500)
  const daSaida = await prender((f) => f.removidas.some((x) => x.tabela === 'convite'))
  await cancelar()
  await daSaida.presa()
  await p.getByRole('button', { name: 'Desfazer' }).first().click()
  await noBanco(1)
  await espera(500)
  await daSaida.soltar()
  ok(daSaida.c.presas > 0 && (await convite.count()) === 1, 'a exclusão que chega atrasada não apaga o que o desfazer trouxe de volta')

  /* ---------- 7c. A recusa do servidor chega à pessoa, em palavras dela ---------- */
  const recusar = async (codigo, mensagem) => {
    // Só as duas escritas do cancelar: o motor simulado também grava por conta própria, e não é dele que se fala.
    await p.route(/\/v1\/ferramentas\/(convite\.excluir|usuario\.atualizar)$/, async (rota) => {
      if (rota.request().method() !== 'POST' || !rota.request().headers()['idempotency-key']) return rota.continue()
      const origem = rota.request().headers().origin
      await rota.fulfill({ status: 422, headers: { 'access-control-allow-origin': origem, 'content-type': 'application/json' }, body: JSON.stringify({ resultado: 'erro', codigo, campo: null, mensagem, acao_sugerida: null }) })
    })
    await cancelar()
    await visivel(p.getByText(/^Não foi gravado:/).first(), 8000)
    const aviso = await p.getByText(/^Não foi gravado:/).allInnerTexts()
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await visivel(convite, 8000)
    return aviso.join(' | ')
  }
  /** O aviso do que não entrou fica até a pessoa fechar. */
  const naTela = p.getByText(/^Não foi gravado:/)
  const fecharRecusa = async () => {
    await naTela.first().locator('xpath=ancestor::*[.//button[@aria-label="Fechar notificação"]][1]').getByRole('button', { name: 'Fechar notificação' }).click()
    return (await sumiu(naTela, 3000)) && (await naTela.count()) === 0
  }
  ok(/Não foi gravado: Este convite não pode sair\./.test(await recusar('REGRA_DE_NEGOCIO', 'Este convite não pode sair.')) && (await convite.count()) === 1, 'recusa por regra: a tela diz o motivo e o convite volta')
  await espera(6500)
  ok((await naTela.count()) === 1, 'a recusa não some sozinha')
  ok(await fecharRecusa(), 'a pessoa fecha o aviso da recusa')
  const deSistema = await recusar('USE_FERRAMENTA_TIPADA', 'convite.situacao não se grava pela porta genérica')
  ok(/ainda não funciona por esta tela/.test(deSistema) && !/porta genérica|convite\./.test(deSistema), 'recusa de sistema: a pessoa lê uma frase comum, sem nome de tabela')
  // As duas recusas provocadas também vão ao console, com o texto técnico: não são defeito desta tela.
  const provocadas = erros.filter((e) => /Este convite não pode sair|convite\.situacao/.test(e))
  ok(provocadas.length === 2, 'o texto técnico das duas recusas fica no console')
  for (const e of provocadas) erros.splice(erros.indexOf(e), 1)

  /* ---------- 7d. O que chega durante uma leitura completa não some quando ela termina ---------- */
  // A recusa relê o escritório: a foto vem, e o histórico (evento.listar) fica preso enquanto nasce um cartão.
  let soltarLeitura
  const presa = new Promise((r) => (soltarLeitura = r))
  let naEspera = 0
  ok(await fecharRecusa(), 'e o aviso da recusa de sistema também se fecha')
  await p.route(/\/v1\/ferramentas\/evento\.listar$/, async (rota) => {
    naEspera++
    await presa
    await rota.continue().catch(() => {})
  })
  await p.route(/\/v1\/ferramentas\/(convite\.excluir|usuario\.atualizar)$/, (rota) =>
    rota.fulfill({ status: 422, headers: { 'access-control-allow-origin': rota.request().headers().origin, 'content-type': 'application/json' }, body: JSON.stringify({ resultado: 'erro', codigo: 'REGRA_DE_NEGOCIO', campo: null, mensagem: 'Este convite não pode sair.', acao_sugerida: null }) }),
  )
  await cancelar()
  await ate(async () => naEspera, (n) => n > 0, 8000)
  const noMeio = await mensagem(`Chegou no meio da leitura (${vez}).`)
  await abrirCentral()
  const apareceu = await visivel(naCentral(noMeio))
  soltarLeitura()
  await visivel(p.getByText(/^Não foi gravado:/).first(), 8000)
  await espera(2500)
  ok(naEspera > 0 && apareceu && (await naCentral(noMeio).count()) === 1, 'o cartão que chega durante uma leitura completa continua na central')
  await p.unrouteAll({ behavior: 'ignoreErrors' })
  await p.keyboard.press('Escape')
  for (const e of erros.filter((x) => /Este convite não pode sair/.test(x))) erros.splice(erros.indexOf(e), 1)
  await p.goto(`${base}#/timesheet/meu`)
  await visivel(p.getByRole('button', { name: 'Pausar' }), 10000)

  /* ---------- 8. Limite de taxa não perde a escrita ---------- */
  const chaves = []
  await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
    const q = rota.request()
    if (!ehDaPausa(q)) return rota.fallback()
    chaves.push(q.headers()['idempotency-key'])
    if (chaves.length > 1) return rota.fallback()
    const detalhes = { tentar_de_novo_em: new Date(Date.now() + 1500).toISOString() }
    return rota.fulfill({ status: 429, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'LIMITE_TAXA', mensagem: 'Limite de chamadas atingido.', detalhes }) })
  })
  const pausadaNoBanco = async () => (await sql`select to_jsonb(v)::text as t from vinculo_extensao v where escritorio_id = ${ESC} and usuario_id = 'u1'`)[0]?.t ?? ''
  const antesDaPausa = await pausadaNoBanco()
  await p.getByRole('button', { name: 'Pausar' }).click()
  await p.getByRole('dialog').getByRole('button', { name: 'Pausar' }).click()
  await ate(async () => chaves.length, (n) => n > 1, 8000)
  const depoisDaPausa = await ate(pausadaNoBanco, (t) => t !== antesDaPausa, 5000)
  ok(chaves.length === 2 && chaves[0] === chaves[1], 'com o limite de taxa, a escrita espera e vai de novo com a mesma chave')
  ok(depoisDaPausa !== antesDaPausa, 'a edição chegou ao servidor')
  ok((await p.getByText(/pausada por 30 min/).count()) > 0, 'e continua na tela')
  await p.unrouteAll({ behavior: 'ignoreErrors' })

  /* ---------- 8b. A fila é de cada aba, e a que fica adota a da que fechou ---------- */
  const alternar = async (nome) => {
    const antes = await pausadaNoBanco()
    await p.getByRole('button', { name: nome }).first().click()
    if (nome === 'Pausar') await p.getByRole('dialog').getByRole('button', { name: 'Pausar' }).click()
    return (await ate(pausadaNoBanco, (t) => t !== antes, 8000)) !== antes
  }
  const outra = await ctx.newPage()
  outra.setDefaultTimeout(12000)
  await outra.addInitScript((g) => Object.entries(g).forEach(([k, v]) => sessionStorage.setItem(k, v)), await p.evaluate(() => ({ ...sessionStorage })))
  await outra.goto(`${base}#/config/usuarios`)
  const conviteDela = outra.locator(`[data-convite="${email}"]`)
  await visivel(conviteDela, 45000)
  // Sem rede para esta escrita: ela fica na fila da outra aba.
  let semRede = 0
  await outra.route(/\/v1\/ferramentas\/(convite\.excluir|usuario\.atualizar)$/, (rota) => (semRede++, rota.abort()))
  const doConvite = []
  p.on('request', (r) => r.method() === 'POST' && /\/v1\/ferramentas\/convite\.excluir$/.test(r.url()) && doConvite.push(r.headers()['idempotency-key']))
  await conviteDela.getByRole('button', { name: 'Cancelar' }).click()
  await outra.getByRole('dialog').last().getByRole('button', { name: 'Cancelar convite', exact: true }).click()
  await ate(async () => semRede, (n) => n > 0, 8000)
  const gravou = await alternar('Religar')
  ok(semRede > 0 && gravou && doConvite.length === 0 && (await sql`select 1 from convite where destino = ${email}`).length === 1, 'com as duas abas abertas, esta grava o dela e não manda o que é da outra')
  await outra.close()
  const gravouDeNovo = await alternar('Pausar')
  await noBanco(0)
  ok(gravouDeNovo && doConvite.length === 1 && (await sql`select 1 from convite where destino = ${email}`).length === 0, 'fechada a outra, esta adota o que ela deixou e nada se perde')

  /* ---------- 8c. O token venceu com a página aberta ---------- */
  const tentativas = []
  await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
    const q = rota.request()
    if (!ehDaPausa(q)) return rota.fallback()
    tentativas.push(q.headers()['idempotency-key'])
    if (tentativas.length > 1) return rota.fallback()
    return rota.fulfill({ status: 401, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ codigo: 'NAO_AUTENTICADO', mensagem: 'Token vencido.' }) })
  })
  const trocou = p.waitForRequest((r) => /\/v1\/auth\/demonstracao$/.test(r.url()), { timeout: 8000 }).then(() => true, () => false)
  ok((await alternar('Religar')) && (await trocou) && tentativas.length === 2 && tentativas[0] === tentativas[1], 'com o token vencido, a tela entra de novo e a escrita vai com a mesma chave')
  ok((await p.getByText(/^Não foi gravado|sessão caiu/).count()) === 0, 'sem aviso nenhum à pessoa')
  await p.unrouteAll({ behavior: 'ignoreErrors' })

  /* ---------- 8d. A leitura do que mudou falhou: ela é pedida de novo ---------- */
  let perdidas = 0
  await p.route(/\/v1\/sincronizar\?.*desde=/, (rota) => (++perdidas <= 2 ? rota.abort() : rota.fallback()))
  const depoisDaQueda = await mensagem(`Chegou sem rede (${vez}).`)
  await ate(async () => perdidas, (n) => n >= 2, 10000)
  await abrirCentral()
  ok((await visivel(naCentral(depoisDaQueda), 15000)) && perdidas > 2, 'a leitura que não veio é pedida de novo, e o cartão aparece sozinho')
  await p.unrouteAll({ behavior: 'ignoreErrors' })
  await p.keyboard.press('Escape')

  /* ---------- 9. Sigilo: cada conta recebe só o que pode ler, e a tela dela abre inteira ---------- */
  const FIN = ['contrato_honorarios', 'item_contrato', 'cobranca', 'parcela', 'recebimento', 'conta_pagar', 'lancamento', 'conta_bancaria', 'fechamento_financeiro']
  const comoConta = async (nome, modulos, depois) => {
    const c2 = await b.newContext({ viewport: { width: 1440, height: 900 } })
    const q = await c2.newPage()
    const errosDela = []
    const recebidas = new Set()
    q.on('pageerror', (e) => errosDela.push(e.message))
    q.on('response', async (r) => {
      if (!/\/v1\/sincronizar/.test(r.url()) || !r.ok()) return
      const { tabelas } = await r.json().catch(() => ({ tabelas: {} }))
      // A foto inteira troca o que a tela tem; o delta só soma. (Antes do login a demonstração lê como Administrador.)
      if (!/desde=/.test(r.url())) recebidas.clear()
      for (const t of FIN) if (tabelas[t]?.length) recebidas.add(t)
    })
    await q.goto(base)
    await q.getByRole('button', { name: nome }).first().click({ timeout: 45000 })
    const fotoDela = q.waitForResponse((r) => /\/v1\/sincronizar/.test(r.url()) && !/desde=/.test(r.url()) && r.ok(), { timeout: 20000 })
    await q.getByRole('button', { name: 'Entrar', exact: true }).click()
    const codigo = q.getByLabel('Código', { exact: true })
    const barraOuCodigo = await Promise.race([codigo.waitFor({ timeout: 20000 }).then(() => 'codigo', () => 'nada'), q.getByRole('button', { name: 'CRM' }).first().waitFor({ timeout: 20000 }).then(() => 'barra', () => 'nada')])
    if (barraOuCodigo === 'codigo') {
      await codigo.fill('123456')
      await codigo.press('Enter')
    }
    await fotoDela
    const barra = q.getByRole('navigation').first()
    await barra.getByRole('button', { name: 'CRM' }).or(barra.getByRole('link', { name: 'CRM' })).first().waitFor({ timeout: 20000 })
    const item = (n) => barra.getByRole('button', { name: n }).or(barra.getByRole('link', { name: n }))
    const temFinanceiro = (await item('Financeiro').count()) > 0
    const textos = {}
    for (const m of modulos) {
      await item(m).first().click()
      await q.waitForTimeout(700)
      textos[m] = await q.locator('main').first().innerText()
    }
    await q.screenshot({ path: `${out}/api-sigilo-${nome.source.toLowerCase()}.png` })
    const resultado = depois ? await depois(q) : undefined
    await c2.close()
    return { depois: resultado, errosDela, recebidas: [...recebidas].sort(), temFinanceiro, textos }
  }
  const rafael = await comoConta(/Rafael/, ['Painel', 'Timesheet'])
  ok(rafael.recebidas.length === 0 && !rafael.temFinanceiro, `o Colaborador do Fiscal não recebe nada do Financeiro (${rafael.recebidas.join(', ') || 'nenhuma tabela'})`)
  ok(rafael.errosDela.length === 0, `e as telas dele abrem sem erro${rafael.errosDela.length ? `: ${rafael.errosDela[0]}` : ''}`)
  const joao = await comoConta(/João/, ['Financeiro', 'Timesheet'])
  ok(joao.recebidas.join() === 'contrato_honorarios,item_contrato', `quem tem a exceção dos honorários recebe só os contratos (${joao.recebidas.join(', ')})`)
  ok(/R\$/.test(joao.textos.Financeiro) && joao.errosDela.length === 0, `e a aba Contratos abre com os valores${joao.errosDela.length ? `: ${joao.errosDela[0]}` : ''}`)

  /* ---------- 8. Quem perde o acesso com a página aberta ---------- */
  await sql`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, 'vs-tela-perde', 'u7', 'dp', 'execucao', '2026-01-01') on conflict do nothing`
  const [tarefaDp] = await sql`select titulo from tarefa where escritorio_id = ${ESC} and setor_id = 'dp' and status not in ('concluida', 'cancelada') and arquivado_em is null order by id limit 1`
  const perdeu = await comoConta(/Rafael/, ['Painel'], async (q) => {
    const noNavegador = () => q.evaluate((t) => Object.values(window.localStorage).some((v) => v.includes(t)) || document.body.innerText.includes(t), tarefaDp.titulo)
    const releu = q.waitForResponse(async (r) => /\/v1\/sincronizar.*desde=/.test(r.url()) && r.ok() && (await r.json()).completa === true, { timeout: 20000 })
    await sql`delete from vinculo_setor where escritorio_id = ${ESC} and id = 'vs-tela-perde'`
    await sql`insert into remocao (escritorio_id, tabela, id) values (${ESC}, 'vinculo_setor', 'vs-tela-perde')`
    await sql`update usuario set nome = nome where escritorio_id = ${ESC} and id = 'u7'`
    const r = await (await releu).json()
    await q.waitForTimeout(1500)
    return { doDp: r.tabelas.tarefa.filter((t) => t.setor_id === 'dp').length, resta: await noNavegador() }
  })
  ok(perdeu.depois.doDp === 0 && !perdeu.depois.resta, 'tirado do DP com a página aberta: a tela relê tudo e o que era do DP sai dela')
  ok(perdeu.errosDela.length === 0, `e a página continua sem erro${perdeu.errosDela.length ? `: ${perdeu.errosDela[0]}` : ''}`)

  /* ---------- 9. A conversa que o servidor gravou, aberta pela equipe ---------- */
  const doCliente = await fetch(`${api}/v1/auth/demonstracao`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ escritorio_id: ESC, cliente_id: 'c2', pessoa_id: 'pe-c2-jo-o-batista', nome: 'João Batista' }) }).then(async (r) => (await r.json()).token)
  const escreve = async (corpo, onde = { setor: 'fiscal' }) => (await post('/v1/ferramentas/conversa.escrever_no_app', { ...onde, corpo }, { authorization: `Bearer ${doCliente}` })).corpo.dados?.conversa_id
  const falas = { cliente: `A guia de novembro já saiu? (${vez})`, equipe: `Saiu hoje cedo (${vez}).`, sistema: `Recebemos a sua mensagem (${vez}).`, ia: `A guia vence no dia 20 (${vez}).`, nota: `Conferir o valor antes de mandar (${vez}).`, whatsapp: `Mandei pelo WhatsApp também (${vez}).` }
  const fio = await escreve(falas.cliente)
  // As que o CRM grava, com a marca e os campos dele (`gravarMensagem`): a tela não tem o item de nenhuma.
  const doServidor = (corpo, m) =>
    sql.begin(async (tx) => {
      const id = randomUUID()
      await tx`select set_config('heild.mensagem_do_crm', ${id}, true)`
      await tx`insert into mensagem ${tx({ id, escritorio_id: ESC, criado_em: new Date(), conversa_id: fio, corpo, canal: 'whatsapp', direcao: 'saida', origem_externa: m.direcao === 'entrada', extras: null, ...m })}`
    })
  await doServidor(falas.equipe, { autor_tipo: 'usuario', autor_id: 'u1', extras: sql.json({ natureza: 'resposta', quem_fala: '*Fiscal*' }) })
  await doServidor(falas.sistema, { autor_tipo: 'sistema', extras: sql.json({ natureza: 'resposta', tipo: 'fora_do_horario' }) })
  await doServidor(falas.ia, { autor_tipo: 'integrante', autor_id: 'i-fiscal', extras: sql.json({ natureza: 'resposta', quem_fala: '*Fiscal (IA)*' }) })
  await doServidor(falas.nota, { direcao: 'nota_interna', canal: 'sistema', autor_tipo: 'usuario', autor_id: 'u1' })
  await doServidor(falas.whatsapp, { direcao: 'entrada', autor_tipo: 'pessoa' })
  const [{ nome: fernanda }] = await sql`select nome from usuario where escritorio_id = ${ESC} and id = 'u1'`
  const noFio = () => sql`select id, corpo, direcao from mensagem where escritorio_id = ${ESC} and conversa_id = ${fio} order by criado_em, id`
  const jaGravadas = await noFio()
  // O cadastro tem outro João Batista, de outra empresa: a conversa é deste, e responder não pode passá-la ao outro.
  const joaoDaC7 = 'pe-c7-jo-o-batista'
  await sql`update conversa set pessoa_id = ${joaoDaC7} where escritorio_id = ${ESC} and id = ${fio}`
  const homonimos = (await sql`select id from pessoa where escritorio_id = ${ESC} and nome = 'João Batista'`).length

  await p.goto(`${base}#/crm/conversas?conversa=${fio}`)
  await p.reload()
  const historico = () => p.getByText(falas.whatsapp).last().locator('xpath=ancestor::div[contains(., "nota interna")][1]')
  ok(!!fio && (await visivel(historico(), 45000)), 'a equipe abre a conversa em que o cliente escreveu pelo app')
  /** O item em que a fala está, com o cabeçalho dele (quem, por onde, a que horas). */
  const item = async (fala) => (await historico().locator(':scope > *', { hasText: fala }).last().innerText().catch(() => '')).replace(/\s+/g, ' ')
  const lidas = {}
  for (const k of Object.keys(falas)) lidas[k] = await item(falas[k])
  await shot('conversa-do-servidor')
  const nela = (k, quem) => lidas[k].startsWith(quem) && /\d\d:\d\d/.test(lidas[k]) && (k === 'nota') === lidas[k].includes('nota interna')
  // A do app leva o primeiro nome, do cadastro da pessoa do login (`itemDoCliente`).
  ok(nela('cliente', 'João ·') && nela('whatsapp', 'João Batista'), `o que o cliente escreveu, no app ou no WhatsApp, é dele (${lidas.cliente} | ${lidas.whatsapp})`)
  ok(nela('equipe', fernanda), `o que a pessoa da equipe respondeu leva o nome dela (${lidas.equipe})`)
  ok(nela('sistema', 'mensagem automática ·') && !lidas.sistema.includes('undefined'), `a automática é do sistema (${lidas.sistema})`)
  ok(/^\S+ \(integrante\)/.test(lidas.ia) && nela('ia', ''), `a do integrante é dele (${lidas.ia})`)
  ok(nela('nota', `nota interna · ${fernanda}`), `e só a nota aparece como nota interna, com quem a escreveu (${lidas.nota})`)
  const posicao = (await historico().innerText())
  ok(Object.values(falas).every((f, i, l) => !i || posicao.indexOf(l[i - 1]) < posicao.indexOf(f)), 'na ordem em que chegaram')

  const [{ nome: empresa }] = await sql`select nome from cliente where escritorio_id = ${ESC} and id = 'c2'`
  ok(await visivel(p.getByText(new RegExp(`${empresa}.*Fiscal`)), 3000), `a conversa aberta diz de que empresa é (${empresa})`)

  // Responder grava a resposta, e não as que já estavam lá.
  const resposta = `Vou reenviar agora (${vez}).`
  await p.getByPlaceholder(/^Responder /).fill(resposta)
  await p.keyboard.press('Enter')
  const comResposta = await ate(noFio, (l) => l.some((m) => m.corpo?.includes(resposta)))
  const repetidas = Object.values(falas).filter((f) => comResposta.filter((m) => m.corpo?.includes(f)).length !== 1)
  ok(comResposta.some((m) => m.corpo?.includes(resposta)) && !repetidas.length, `responder não grava de novo as mensagens que já estavam no servidor (${jaGravadas.length} antes, ${comResposta.length} depois)`)
  const [{ pessoa_id: ficou }] = await sql`select pessoa_id from conversa where escritorio_id = ${ESC} and id = ${fio}`
  ok(homonimos > 1 && ficou === joaoDaC7, `nem passa a conversa a outra pessoa de mesmo nome (${homonimos} com esse nome)`)
  // A que chega depois da resposta fica depois dela.
  const denovo = `Obrigado, recebi (${vez}).`
  await escreve(denovo, { conversa_id: fio })
  const fim = await ate(() => historico().innerText(), (t) => t.includes(denovo))
  ok(fim.indexOf(resposta) > fim.indexOf(falas.whatsapp) && fim.indexOf(denovo) > fim.indexOf(resposta), `e a mensagem que o cliente manda depois entra depois da resposta (${[falas.whatsapp, resposta, denovo].map((f) => fim.indexOf(f))})`)
  await shot('conversa-de-volta')
  // A conversa do WhatsApp, com o que o próprio CRM gravou ao aprovar o cartão.
  await p.evaluate((id) => (location.hash = `#/crm/conversas?conversa=${id}`), crm)
  ok(await visivel(p.getByText(fimDoTexto).last()), 'a conversa de WhatsApp mostra a mensagem que o CRM enviou')
  ok(!(await p.getByText(fimDoTexto).last().locator('xpath=ancestor::div[3]').innerText()).includes('nota interna'), 'como mensagem, e não como nota')
  await shot('conversa-do-crm')

  ok(erros.length === 0, `sem erros no console${erros.length ? `: ${erros.slice(0, 3).join(' | ')}` : ''}`)
  console.log(`\n${falhas} falha(s)`)
  await b.close()
  await sql.end()
  process.exit(falhas ? 1 : 0)
})().catch(async (e) => {
  console.error(e)
  await pagina?.screenshot({ path: `${process.argv[2] || '.'}/api-parou.png` }).catch(() => {})
  process.exit(1)
})

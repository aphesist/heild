// Prova dos lotes e das ações em massa: quem não está pronto fica de fora. Cada caso tira do banco, por uma conta
// própria, quem devia entrar; faz a ação pela tela e confere que mudou exatamente isso, nem um a mais.
//
// Uso: URL_APP=http://localhost:6100/ node scripts/prova-lotes.cjs [caso…]
const { chromium } = require('playwright')
const { entrar } = require('./lib/entrar.cjs')

const base = process.env.URL_APP || 'http://localhost:6100/'
const so = process.argv.slice(2)
let falhas = 0
const ok = (r, m) => {
  if (!r) falhas++
  console.log(`${r ? 'ok   ' : 'FALHA'} ${m}`)
}
const iguais = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

/** O que cada caso usa: ler uma tabela, ir a uma rota e aprovar o cartão que a ação criou. */
const pecas = (p) => {
  const espera = (ms = 500) => p.waitForTimeout(ms)
  const tabela = (nome) => p.evaluate((n) => JSON.parse(localStorage.getItem(`heild:banco:esc-andrade:${n}`) || '[]'), nome)
  const ir = async (rota) => {
    await p.goto(base + rota)
    await espera(1500)
  }
  const ate = async (f, ms = 12000) => {
    for (const fim = Date.now() + ms; Date.now() < fim; await espera(200)) if (await f().catch(() => false)) return true
    return false
  }
  const widget = (t) => p.locator(`article[aria-label^="${t}"]`).first()
  const abrirCentral = async () => {
    await p.evaluate(() => {
      const [rota, busca] = location.hash.split('?')
      const q = new URLSearchParams(busca)
      q.set('aprovacoes', 'todas')
      location.hash = `${rota}?${q}`
    })
    await espera(1000)
  }
  /** Espera o integrante terminar, abre a central de aprovações e aprova o cartão com este resumo. */
  const aprovar = async (resumo) => {
    await ate(async () => (await tabela('cartao_aprovacao')).some((c) => c.status === 'pendente' && resumo.test(c.resumo_humano ?? '')), 25000)
    await abrirCentral()
    const cartao = p.locator('[id^="aprovacao-"]').filter({ hasText: new RegExp(resumo.source.replace('^', '')) }).first()
    await cartao.getByRole('button', { name: /^Aprovar/ }).first().click({ timeout: 8000 })
    await espera(900)
    await p.keyboard.press('Escape')
    await espera(300)
  }
  return { p, espera, tabela, ir, ate, widget, abrirCentral, aprovar }
}

const casos = {
  async fiscal({ p, espera, ir, widget, ate }) {
    const cart = widget('Visão do integrante')
    const linha = (nome) => cart.locator('tr', { hasText: nome }).first()
    const doLote = () => cart.getByRole('button', { name: /Transmitir em lote/ })
    const conferir = async (cliente) => {
      await ir(`#/painel/fiscal?cliente=${cliente}`)
      await widget('Conferência e reforma').getByRole('button', { name: /Aprovar conferência/ }).click()
      await espera()
      const d = p.getByRole('dialog')
      if (await d.count()) {
        await d.getByRole('textbox').fill('Conferido na prova')
        await d.getByRole('button', { name: 'Aprovar conferência' }).click()
        await espera()
      }
    }
    await ir('#/painel/fiscal?cliente=todos')
    ok(!(await doLote().count()) && /falta conferência FIS-004/.test(await linha('Café Central').innerText()), 'Fiscal: sem conferência ninguém entra no lote, e a linha diz o que falta (o mesmo do botão do cliente)')
    for (const c of ['c7', 'c3']) await conferir(c)
    await ir('#/painel/fiscal?cliente=todos')
    ok(/\(1\)/.test(await doLote().innerText()) && /aguardando 3 notas sem XML/.test(await linha('Loja Bela Vista').innerText()), 'Fiscal: conferido entra; conferido e parado continua fora')
    await doLote().click()
    await espera(900)
    // A conferência reaberta entre o pedido e a aprovação tira o cliente do lote.
    await ir('#/painel/fiscal?cliente=c7')
    await p.locator('[data-desfazer="botao/fiscal/conferencia"]').first().click()
    await espera()
    const aprovarLote = async () => {
      await p.evaluate(() => (location.hash = '#/painel/fiscal?cliente=todos&aprovacoes=todas'))
      await espera(1200)
      await p.locator('[id^="aprovacao-"]').filter({ hasText: /Transmitir PGDAS-D 10\/2026 de 1 cliente/ }).first().getByRole('button', { name: /^Aprovar/ }).first().click({ timeout: 8000 })
      await espera(900)
    }
    await aprovarLote()
    ok(await ate(async () => /Nada foi transmitido/.test(await p.evaluate(() => document.body.innerText)), 4000), 'Fiscal: conferência reaberta depois do pedido, o cartão aprovado não transmite')
    await p.keyboard.press('Escape')
    await conferir('c7')
    await ir('#/painel/fiscal?cliente=todos')
    await doLote().click()
    await espera(900)
    await aprovarLote()
    await p.keyboard.press('Escape')
    await espera()
    ok(/transmitida/.test(await linha('Café Central').innerText()) && !/transmitida/.test(await linha('Loja Bela Vista').innerText()) && !/transmitida/.test(await linha('Padaria').innerText()), 'Fiscal: aprovar transmite só quem estava pronto')
  },

  async aprovacoes({ p, espera, tabela, abrirCentral }) {
    const demo = async (nome) => {
      if (!(await p.getByRole('button', { name: /Demonstração/ }).count())) await p.keyboard.press('Control+Shift+D')
      await p.getByRole('button', { name: /Demonstração/ }).first().evaluate((x) => x.click())
      await espera(400)
      await p.getByRole('button', { name: nome, exact: true }).evaluate((x) => x.click())
      await espera(1200)
    }
    await p.goto(base + '#/crm/conversas')
    await espera(1200)
    await demo('Guia emitida: avisar o cliente')
    await demo('Guia emitida: avisar o cliente')
    await demo('E-mail chega sem o endereço confirmado')
    const doEnvio = (await tabela('cartao_aprovacao')).filter((c) => c.status === 'pendente' && c.ferramenta === 'mensagem.enviar_modelo')
    await abrirCentral()
    const central = p.getByRole('dialog').last()
    const travados = await central.locator('[id^="aprovacao-"]').filter({ hasText: 'Espera confirmar o remetente' }).evaluateAll((xs) => xs.map((x) => x.id.replace('aprovacao-', '')))
    ok(doEnvio.length >= 3 && travados.length === 1, `Aprovações: ${doEnvio.length} envios, 1 espera confirmar o remetente`)
    const secao = central.locator('section').filter({ has: p.locator(`[id="aprovacao-${travados[0]}"]`) }).last()
    const total = await secao.locator('[id^="aprovacao-"]').count()
    const botao = secao.getByRole('button', { name: /^Aprovar os \d/ }).first()
    ok(Number((await botao.innerText()).match(/\d+/)[0]) === total - 1, `Aprovações: “${await botao.innerText()}” num grupo de ${total}`)
    await botao.click()
    await espera(600)
    await p.getByRole('alertdialog').or(p.getByRole('dialog')).last().getByRole('button', { name: /^Aprovar os/ }).click()
    await espera(1500)
    const depois = await tabela('cartao_aprovacao')
    ok(depois.find((c) => c.id === travados[0])?.status === 'pendente' && doEnvio.filter((c) => c.id !== travados[0]).every((c) => depois.find((x) => x.id === c.id).status !== 'pendente'), 'Aprovações: o lote decide os outros e deixa pendente o que espera o remetente')
  },

  async obrigacoes({ ir, tabela, widget, aprovar }) {
    const abertas = (t) => t.origem === 'obrigacao' && !t.arquivado_em && !['concluida', 'cancelada'].includes(t.status)
    const antes = await tabela('tarefa')
    await ir('#/painel/obrigacoes?cliente=todos')
    const competencia = '10/2026'
    const com = antes.filter((t) => abertas(t) && t.extras?.falta && (t.competencia === competencia || !t.competencia)).map((t) => t.id)
    await widget('Semana da carteira').getByRole('button', { name: 'Cobrar em lote' }).click()
    await aprovar(/^Cobrar \d+ pré-requisito/)
    const depois = await tabela('tarefa')
    const cartao = (await tabela('cartao_aprovacao')).find((c) => /^Cobrar \d+ pré-requisito/.test(c.resumo_humano ?? ''))
    ok(com.length > 0 && Number(cartao.resumo_humano.match(/\d+/)[0]) === com.length, `Obrigações: cobra ${com.length}, só o que está aberto e com pré-requisito faltando`)
    const mudou = depois.filter((t) => t.status !== antes.find((a) => a.id === t.id)?.status).map((t) => t.id)
    ok(mudou.every((id) => com.includes(id)) && com.every((id) => depois.find((t) => t.id === id).status === 'aguardando_cliente'), 'Obrigações: só as cobradas passam a esperar o cliente')
  },

  async dp({ p, espera, ir, tabela, ate }) {
    const estados = async () => Object.fromEntries((await tabela('registro_tela')).filter((r) => /dp/.test(r.chave ?? r.id)).map((r) => [r.id, r]))
    await ir('#/painel/dp?cliente=todos')
    const linhas = await p.locator('article tr').filter({ hasText: /\d\/\d/ }).evaluateAll((xs) => xs.map((x) => ({ nome: x.cells[0]?.innerText, v: x.cells[2]?.innerText.trim() })))
    const faltando = linhas.filter((l) => /^(\d+)\/(\d+)$/.test(l.v) && l.v.split('/')[0] !== l.v.split('/')[1])
    const botao = p.getByRole('button', { name: /Pedir variáveis em lote/ })
    ok(faltando.length > 0 && faltando.length < linhas.length && Number((await botao.innerText()).match(/\d+/)[0]) === faltando.length, `DP: pede a ${faltando.length} de ${linhas.length}, só a quem falta variável`)
    await botao.click()
    const texto = async () => JSON.stringify(await estados())
    ok(await ate(async () => /pedido em lote/.test(await texto()), 40000), 'DP: o pedido em lote sai')
    await espera()
    const variaveis = Object.values(await estados()).flatMap((r) => (r.valor ?? r.dados)?.variaveis ?? [])
    ok(variaveis.some((v) => /pedido em lote/.test(v.esperado)) && variaveis.every((v) => !(v.recebido && /pedido em lote/.test(v.esperado))), 'DP: o que já chegou não vira “pedido em lote”')
  },

  async societario({ ir, p, tabela, aprovar }) {
    const n = (nome) => p.getByRole('button', { name: nome }).first().click()
    await ir('#/painel/societario?cliente=todos')
    await n('Régua em lote')
    await aprovar(/^Régua de renovação/)
    const regua = (await tabela('cartao_aprovacao')).find((c) => /^Régua de renovação/.test(c.resumo_humano ?? ''))
    await ir('#/painel/societario?cliente=todos')
    const texto = await p.evaluate(() => document.body.innerText)
    ok(regua && (texto.match(/régua em andamento/g) ?? []).length === Number(regua.resumo_humano.match(/\d+/)[0]) && !(await p.getByRole('button', { name: 'Régua em lote' }).count()), `Societário: ${regua?.resumo_humano}; quem já está na régua não entra de novo`)
    await n('Pedir a todos')
    await aprovar(/^Pedir \d+ autoriza/)
    // O que já está confirmado não é pedido de novo: nenhuma linha confirmada ganhou cobrança.
    const acessos = (await tabela('registro_tela')).flatMap((r) => (/acessos/.test(r.chave ?? r.id) ? [r.valor ?? r.dados].flat() : []))
    ok(acessos.some((a) => a?.situacao === 'pedida') && acessos.every((a) => a?.situacao !== 'confirmada' || !a.cobrancas), 'Societário: pede só as autorizações paradas')
  },

  async pagar({ p, espera, ir, tabela }) {
    const antes = await tabela('conta_pagar')
    const politica = (await tabela('politica_financeira'))[0]
    const prontas = antes.filter((c) => c.situacao === 'aguardando_aprovacao' && !c.alerta && c.valor <= politica.limite_dois_aprovadores).map((c) => c.id)
    const fora = antes.filter((c) => ['aguardando_aprovacao', 'capturada', 'classificada', 'aprovada'].includes(c.situacao) && !prontas.includes(c.id))
    await ir('#/financeiro/pagar')
    await p.getByRole('button', { name: /Marcar as \d+ dentro da sua alçada/ }).click()
    await p.getByRole('button', { name: /Aprovar e agendar \d+/ }).click()
    await espera(900)
    const mudou = (await tabela('conta_pagar')).filter((c) => c.situacao !== antes.find((a) => a.id === c.id).situacao)
    ok(fora.length > 0 && iguais(mudou.map((c) => c.id), prontas) && mudou.every((c) => c.situacao === 'agendada'), `Contas a pagar: agenda ${prontas.length}; ${fora.length} com alerta, acima da alçada ou em outra etapa ficam`)
  },

  async conciliacao({ p, espera, ir, tabela }) {
    const antes = await tabela('lancamento')
    const ativas = (await tabela('regra_categorizacao')).filter((r) => r.situacao === 'ativa')
    const comRegra = (l) => ativas.some((r) => r.id === l.regra_id || l.descricao_extrato.toUpperCase().includes(r.padrao.toUpperCase()))
    const sugeridos = antes.filter((l) => l.situacao === 'sugerido' && l.titular_tipo !== 'cliente')
    await ir('#/financeiro/conciliacao')
    await p.getByRole('button', { name: /Aceitar as seguras/ }).click()
    await espera(900)
    const mudou = (await tabela('lancamento')).filter((l) => l.situacao !== antes.find((a) => a.id === l.id).situacao).map((l) => l.id)
    ok(mudou.length > 0 && mudou.length < sugeridos.length && iguais(mudou, sugeridos.filter(comRegra).map((l) => l.id)), `Conciliação: aceita ${mudou.length} de ${sugeridos.length}, só com regra aprovada`)
  },

  async faturamento({ p, espera, ir, tabela }) {
    const excecoes = (await tabela('lote_faturamento')).find((l) => l.competencia === '2026-12').excecoes.map((e) => e.cliente_id)
    const contratos = (await tabela('contrato_honorarios')).filter((c) => c.situacao === 'ativo').map((c) => c.cliente_id)
    const prontos = contratos.filter((c) => !excecoes.includes(c))
    const antes = new Set((await tabela('cobranca')).map((c) => c.id))
    await ir('#/financeiro/cobranca')
    await p.locator('section').filter({ hasText: 'Lote de dez/26' }).getByRole('button', { name: 'Aprovar', exact: true }).click()
    await espera(1800)
    const novas = (await tabela('cobranca')).filter((c) => !antes.has(c.id))
    ok(prontos.length < contratos.length && iguais(novas.map((c) => c.cliente_id), prontos), `Faturamento: ${novas.length} cobranças; os ${excecoes.length} das exceções do lote (sem contrato, só avulso, nota rejeitada) ficam de fora`)
  },

  async tarefas({ p, espera, ir, tabela }) {
    // Duas em revisão, pela tabela: a demonstração começa sem nenhuma.
    const ids = await p.evaluate(() => {
      const k = 'heild:banco:esc-andrade:tarefa'
      const xs = JSON.parse(localStorage.getItem(k))
      const alvo = xs.filter((t) => t.setor_id === 'fiscal' && !t.arquivado_em && (t.status === 'em_andamento' || t.status === 'a_fazer')).slice(0, 2).map((t) => t.id)
      localStorage.setItem(k, JSON.stringify(xs.map((t) => (alvo.includes(t.id) ? { ...t, status: 'em_revisao' } : t))))
      return alvo
    })
    await p.reload()
    await espera(1500)
    const antes = await tabela('tarefa')
    await ir('#/painel/fiscal?cliente=todos')
    await p.getByRole('tab', { name: /^Revisão/ }).first().click()
    await espera()
    for (const c of await p.getByRole('checkbox', { name: /^Selecionar [A-Z0-9]+-\d+$/ }).all()) await c.click()
    await p.getByRole('button', { name: 'Aprovar selecionadas' }).click()
    await espera(900)
    const mudou = (await tabela('tarefa')).filter((t) => t.status !== antes.find((a) => a.id === t.id)?.status).map((t) => t.id)
    ok(ids.length === 2 && iguais(mudou, ids), 'Tarefas: aprovar em lote conclui só o que está em revisão')
  },

  async timesheet({ p, espera, ir, tabela }) {
    const antes = await tabela('item_confirmacao')
    const u = 'u1'
    const marcados = antes.filter((i) => i.usuario_id === u && i.situacao === 'marcado' && (i.sugestao?.cliente_id || i.sugestao?.atividade_id)).map((i) => i.id)
    const semSugestao = antes.filter((i) => ['marcado', 'pendente'].includes(i.situacao) && !marcados.includes(i.id))
    await ir('#/timesheet/confirmacoes')
    await p.getByRole('button', { name: 'Confirmar tudo marcado' }).click()
    await espera(900)
    const mudou = (await tabela('item_confirmacao')).filter((i) => i.situacao !== antes.find((a) => a.id === i.id)?.situacao).map((i) => i.id)
    ok(semSugestao.length > 0 && iguais(mudou, marcados), `Timesheet: confirma ${mudou.length} marcados; ${semSugestao.length} sem sugestão ou de outra pessoa ficam`)
  },

  async bpo({ p, espera, ir, tabela }) {
    // Uma conta lançada pela própria pessoa: quem digita não confere, nem no lote.
    await ir('#/bpo/aprovacoes?cliente=c2')
    await p.getByRole('button', { name: 'Lançar conta' }).first().click()
    await espera()
    const d = p.getByRole('dialog').last()
    await d.getByLabel('Fornecedor').fill('Prova do lote')
    await d.getByLabel('Valor (R$)').fill('77.77')
    await d.getByLabel('Vencimento').fill('2026-11-26')
    await d.getByRole('button', { name: 'Lançar', exact: true }).click()
    await espera(900)
    const antes = await tabela('bpo_conta')
    const minha = antes.find((c) => c.contraparte === 'Prova do lote')
    const doCliente = antes.filter((c) => c.cliente_id === 'c2' && c.etapa === 'capturada').map((c) => c.id)
    const caixas = p.getByRole('checkbox', { name: /^Selecionar/ })
    for (const c of await caixas.all()) if ((await c.getAttribute('aria-checked')) !== 'true' && (await c.isEnabled())) await c.click()
    await p.getByRole('toolbar', { name: 'Ações em lote' }).getByRole('button', { name: 'Conferir selecionadas' }).click()
    await espera(900)
    const depois = await tabela('bpo_conta')
    const com = (id) => depois.find((c) => c.id === id).conferencias.length > antes.find((c) => c.id === id).conferencias.length
    ok(minha?.valor === 77.77 && !com(minha.id) && doCliente.filter((id) => id !== minha.id).some(com), 'BPO: conferir em lote não confere a conta que a própria pessoa digitou')
    ok(depois.filter((c) => com(c.id)).every((c) => doCliente.includes(c.id)), 'BPO: só o que estava capturado é conferido')
  },

  async contabil({ ir, widget }) {
    await ir('#/painel/contabil?cliente=c1')
    const w = widget('Fechamento e lote ao core')
    const alvo = (await w.count()) ? w : widget('Lote ao core')
    const t = await alvo.innerText()
    ok(/aguardando \(/.test(t) && (await alvo.getByRole('button', { name: 'Enviar ao core' }).count()) === 0 && /falta/.test(t), 'Contábil: lote ao core com pendência diz o que falta e não envia')
  },
}

;(async () => {
  const b = await chromium.launch()
  for (const [nome, caso] of Object.entries(casos)) {
    if (so.length && !so.includes(nome)) continue
    const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } })
    const p = await ctx.newPage()
    p.on('pageerror', (e) => ok(false, `${nome}: erro de página ${e.message}`))
    try {
      await entrar(p, base, { demonstracao: nome === 'aprovacoes' })
      await caso(pecas(p))
    } catch (e) {
      ok(false, `${nome}: ${e.message.split('\n')[0]}`)
      if (process.env.CAPTURAS) await p.screenshot({ path: `${process.env.CAPTURAS}/lotes-${nome}.png` })
    }
    await ctx.close()
  }
  await b.close()
  console.log(falhas ? `${falhas} ${falhas === 1 ? 'falha' : 'falhas'}` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})()

// Prova dos lotes e das ações em massa: quem não está pronto fica de fora. Cada caso tira do banco, por uma conta
// própria, quem devia entrar; faz a ação pela tela e confere que mudou exatamente isso, nem um a mais.
//
// Uso: URL_APP=http://localhost:6100/ node scripts/prova-lotes.cjs [caso…]
const { chromium } = require('./lib/navegador.cjs')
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
  /** Prepara o banco para o caso (o que a tela sozinha não teria) e recarrega. */
  const preparar = async (nome, f, ...args) => {
    await p.evaluate(([n, corpo, a]) => {
      const k = `heild:banco:esc-andrade:${n}`
      const linhas = JSON.parse(localStorage.getItem(k) || '[]')
      localStorage.setItem(k, JSON.stringify(new Function(`return (${corpo})`)()(linhas, ...a) ?? linhas))
    }, [nome, f.toString(), args])
    await p.reload()
    await espera(1500)
  }
  return { p, espera, tabela, ir, ate, widget, abrirCentral, aprovar, preparar }
}

/**
 * Cliente da semente que encerra: para cada lote, quem está nele hoje. Encerrado antes do pedido, não entra; encerrado entre o
 * pedido e a aprovação, o cartão aprovado não o leva (`cartao`). `fim` é o que a tela diz ao terminar um lote que vai um a um. `tocados` diz, pelo banco, quem o lote alcançou.
 */
const doEvento = (re) => ({ le: (t) => t('evento'), tocados: (a, d) => d.filter((e) => re.test(e.texto) && !a.some((y) => y.id === e.id)).map((e) => e.cliente_id) })
const mudou = (antes, depois, campo) => depois.filter((d) => campo(d) !== campo(antes.find((a) => a.id === d.id) ?? {}))
const LOTES = {
  'DP, pedir variáveis': { sai: 'c2', rota: '#/painel/dp?cliente=todos', botao: /^Pedir variáveis em lote/, le: (t) => t('registro_tela'), tocados: (a, d) => d.filter((r) => /^s04:dp:/.test(r.id) && /pedido em lote/.test(JSON.stringify(r.valor))).map((r) => r.id.split(':')[2]) },
  'Societário, régua de certificados': { sai: null, rota: '#/painel/societario?cliente=todos', botao: 'Régua em lote', cartao: /^Régua de renovação/, ...doEvento(/aprovou a régua de renovação/) },
  'Societário, autorizações paradas': { sai: null, rota: '#/painel/societario?cliente=todos', botao: 'Pedir a todos', cartao: /^Pedir \d+ autoriza/, ...doEvento(/aprovou o pedido de .*\(lote\)/) },
  'Obrigações, cobrar pré-requisitos': { sai: null, rota: '#/painel/obrigacoes?cliente=todos', botao: 'Cobrar em lote', cartao: /^Cobrar \d+ pré-requisito/, le: (t) => t('tarefa'), tocados: (a, d) => mudou(a, d, (x) => x.status).filter((x) => x.status === 'aguardando_cliente').map((x) => x.cliente_id) },
  'Financeiro, lote de cobranças': { sai: null, rota: '#/financeiro/cobranca', acao: ({ p }) => p.locator('section').filter({ hasText: 'Lote de dez/26' }).getByRole('button', { name: 'Aprovar', exact: true }).click(), le: (t) => t('cobranca'), tocados: (a, d) => d.filter((x) => !a.some((y) => y.id === x.id)).map((x) => x.cliente_id) },
  'Financeiro, convites do Pix Automático': { sai: null, rota: '#/financeiro/cobranca', botao: /^Convidar \d+ clientes? de boleto/, fim: /\d+ convites? enviados? pelo app/, le: (t) => t('contrato_honorarios'), tocados: (a, d) => d.filter((x) => x.extras?.convite_pix_automatico).map((x) => x.cliente_id) },
  'Financeiro, cartas de reajuste': {
    sai: null, rota: '#/financeiro/contratos', cartao: /cartas de reajuste/, le: (t) => t('aditivo'),
    antes: (x) => x.preparar('contrato_honorarios', (l) => l.map((c) => ({ ...c, data_base: 1, faixa_estourada: null }))),
    acao: async ({ p, espera }) => {
      await p.getByRole('button', { name: 'Campanha' }).click()
      await espera(1600)
      for (let i = 0; i < 3; i++) await p.getByRole('button', { name: 'Continuar' }).click()
      await p.getByRole('button', { name: /Preparar o cartão/ }).click()
    },
    tocados: (a, d, contratos) => d.filter((x) => x.tipo === 'reajuste' && !a.some((y) => y.id === x.id)).map((x) => contratos.find((c) => c.id === x.contrato_id)?.cliente_id),
  },
  'BPO, sincronizar a carteira': { sai: null, rota: '#/bpo/carteira?cliente=todos', botao: /^Sincronizar a carteira/, le: (t) => t('bpo_conexao_erp'), tocados: (a, d) => mudou(a, d, (x) => x.ultima_sincronizacao).map((x) => x.cliente_id) },
  'Notas, captura': {
    sai: null, rota: '#/painel/notas?cliente=todos', le: async (t) => (await t('registro_tela')).flatMap((r) => [r.valor].flat()),
    acao: async ({ p }) => {
      const w = p.locator('article').filter({ has: p.getByRole('button', { name: /^Forçar captura em lote/ }) }).first()
      await w.getByRole('button', { name: 'Marcar todos' }).click()
      await w.getByRole('button', { name: /^Forçar captura em lote · / }).click()
    },
    tocados: (a, d) => d.filter((e) => e?.rodadas?.some?.((x) => x.origem === 'lote')).map((e) => e.id),
  },
  'Fiscal, PGDAS-D': {
    sai: 'c7', rota: '#/painel/fiscal?cliente=todos', botao: /^Transmitir em lote/, cartao: /^Transmitir PGDAS-D 10\/2026 de 1 cliente/, le: (t) => t('registro_tela'),
    tocados: (a, d) => d.filter((r) => /^s03:fiscal:c/.test(r.id) && Object.keys(r.valor?.transmitidas ?? {}).length > Object.keys(a.find((x) => x.id === r.id)?.valor?.transmitidas ?? {}).length).map((r) => r.id.split(':')[2]).filter((id) => id !== 'carteira'),
  },
  // Os três que se leem na tela: quem a lista oferece é quem o pedido leva.
  'Ações da aba, versionar perfil': { sai: 'c1', rota: '#/painel/societario?cliente=todos', naTela: async ({ p, nomes }) => {
    const n = Number((await p.locator('article[aria-label^="Ações"]').first().getByRole('button', { name: /Versionar perfil/ }).first().innerText()).match(/(\d+) clientes? da carteira/)[1])
    // A linha diz só quantos: são os do Contábil que o escritório atende.
    return Array.from({ length: n }, (_, i) => nomes.doContabil[i] ?? `sobra ${i}`)
  } },
  'Campanha de acessos': { sai: null, rota: '#/config/escritorio', naTela: async ({ p, espera, nomes }) => {
    await p.getByRole('button', { name: 'Rever os passos' }).click()
    await espera()
    await p.getByRole('button', { name: /8\. Campanha de acessos/ }).click()
    await espera(700)
    return (await p.getByText(/ainda sem procuração RFB/).locator('xpath=following-sibling::ul[1]').locator('li').allInnerTexts()).map((t) => nomes.id(t.trim()))
  } },
  'Comunicado, escolher clientes': { sai: 'c1', rota: '#/crm/comunicados', naTela: async ({ p, espera, nomes }) => {
    await p.getByRole('button', { name: 'Novo comunicado' }).click()
    await p.getByRole('button', { name: 'Escolher clientes' }).click()
    await espera()
    const linhas = p.locator('li').filter({ has: p.locator('input[type=checkbox]') })
    if (await linhas.locator('input:checked').count()) return ['já vem marcado']
    return (await linhas.locator('span.truncate').allInnerTexts()).map((t) => nomes.id(t.trim()))
  } },
  'Processos, gerar agora': { sai: 'c1', rota: '#/painel/gestao', acao: ({ p }) => p.locator('li').filter({ has: p.getByRole('button', { name: 'Gerar agora' }) }).filter({ hasText: 'Relatório gerencial do mês' }).first().getByRole('button', { name: 'Gerar agora' }).click(), le: (t) => t('tarefa'), tocados: (a, d) => d.filter((x) => x.extras?.processo_id === 'pr1' && !a.some((y) => y.id === x.id)).map((x) => x.cliente_id) },
}
// Os dois que levam vários itens de um cliente só: a tela dele sai com ele, e quem encerra depois do pedido não recebe nada.
const doRegistro = (setor, campo) => ({ le: (t) => t('registro_tela'), tocados: (a, d) => mudou(a.filter((r) => r.id.startsWith(`s03:${setor}:`)), d.filter((r) => r.id.startsWith(`s03:${setor}:`)), (r) => JSON.stringify(campo(r.valor ?? {}) ?? null)).filter((r) => campo(r.valor)).map((r) => r.id.split(':')[2]) })
Object.assign(LOTES, {
  'Fiscal, guias ao cliente': { sai: 'c1', rota: '#/painel/fiscal?cliente=c1', botao: /^Enviar \d+ guias? ao cliente/, cartao: /^Enviar \d+ guias? · /, ...doRegistro('fiscal', (v) => (Object.values(v.guias ?? {}).some((g) => g.enviada) ? v.guias : null)) },
  'Contábil, lote ao core': { sai: 'c5', rota: '#/painel/contabil?cliente=c5', botao: 'Enviar ao core', cartao: /^Enviar lote /, ...doRegistro('contabil', (v) => v.core) },
})
const encerrar = (x, id) => x.preparar('cliente', (ls, quem) => ls.map((c) => (c.id === quem ? { ...c, estado_ciclo: 'encerrado' } : c)), id)

const casos = {
  async fiscal({ p, espera, ir, widget, ate, tabela }) {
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
    const visao = await cart.innerText()
    ok(/1 cliente pronto/.test(visao) && /2 de fora/.test(visao) && /\(1\)/.test(await doLote().innerText()), 'Fiscal: a demonstração abre com 1 pronto e 2 de fora')
    ok((await tabela('evento')).some((e) => /Aprovou a conferência fiscal de 10\/2026 · Café Central/.test(e.texto) && e.ator_nome && e.criado_em), 'Fiscal: o histórico diz quem conferiu o Café Central, e quando')
    ok(/aguardando 3 notas sem XML/.test(await linha('Loja Bela Vista').innerText()) && /receita R\$ 3\.120,00 abaixo das notas/.test(await linha('Padaria').innerText()), 'Fiscal: cada um dos dois de fora diz o seu motivo')
    await ir('#/painel/fiscal?cliente=c7')
    await p.locator('[data-desfazer="botao/fiscal/conferencia"]').first().click()
    await espera()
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

  async pgdas({ p, espera, ir, widget, tabela, preparar, ate }) {
    // O cartão espera, e o mês anda: outro cartão transmite, o conector cai. Quem aprova confere de novo, pelos dois caminhos.
    const estado = async () => (await tabela('registro_tela')).find((r) => r.id === 's03:fiscal:c7')?.valor
    const recibos = async () => Object.values((await estado())?.transmitidas ?? {}).map((x) => x.recibo)
    const partida = await tabela('registro_tela')
    const aprovarO = async (resumo) => {
      await p.evaluate(() => (location.hash = '#/painel/fiscal?cliente=todos&aprovacoes=todas'))
      await espera(1200)
      await p.locator('[id^="aprovacao-"]').filter({ hasText: resumo }).first().getByRole('button', { name: /^Aprovar/ }).first().click({ timeout: 8000 })
    }
    const dizNaTela = (re) => ate(async () => re.test(await p.evaluate(() => document.body.innerText)), 5000)
    const pedirOsDois = async () => {
      // O que cada cartão carrega fica: sem isso o cartão velho, ainda na lista, não teria o que fazer.
      await preparar('registro_tela', (ls, antes) => [...antes, ...ls.filter((l) => l.id.startsWith('s03:cartao:') && !antes.some((a) => a.id === l.id))], partida)
      // O lote primeiro: com o cartão do cliente esperando, a carteira já não o oferece no lote.
      await ir('#/painel/fiscal?cliente=todos')
      await widget('Visão do integrante').getByRole('button', { name: /Transmitir em lote/ }).click()
      await espera(900)
      await ir('#/painel/fiscal?cliente=c7')
      await p.locator('li', { hasText: 'PGDAS-D' }).getByRole('button', { name: 'Transmitir', exact: true }).first().click()
      await espera(900)
    }
    const doLote = /Transmitir PGDAS-D 10\/2026 de 1 cliente/
    const doCliente = /Transmitir PGDAS-D 10\/2026 · Café/
    for (const [primeiro, segundo, nome] of [[doLote, doCliente, 'lote e depois o cartão do cliente'], [doCliente, doLote, 'cartão do cliente e depois o lote']]) {
      await pedirOsDois()
      await aprovarO(primeiro)
      await ate(async () => (await recibos()).length === 1)
      const um = await recibos()
      await p.keyboard.press('Escape')
      await espera(6500) // o aviso da primeira transmissão sai da tela
      await aprovarO(segundo)
      const disse = await dizNaTela(/já transmitida, recibo/)
      ok(um.length === 1 && disse && iguais(await recibos(), um), `PGDAS-D: ${nome}: o segundo não transmite de novo, diz o recibo e não troca (${um[0]})`)
      await p.keyboard.press('Escape')
    }
    for (const [resumo, nome] of [[doLote, 'o lote'], [doCliente, 'o cartão do cliente']]) {
      await pedirOsDois()
      await preparar('registro_tela', (ls) => [...ls.filter((l) => l.id !== 's09:conectores:estado'), { id: 's09:conectores:estado', escritorio_id: 'esc-andrade', criado_em: '2026-11-18T08:00:00.000Z', atualizado_em: '2026-11-18T08:00:00.000Z', valor: { integra_contador: { estado: 'desconectado' } } }])
      await aprovarO(resumo)
      const disse = await dizNaTela(/(?:Nada foi transmitido|não foi transmitido): [^\n]*Integra Contador/)
      ok(disse && !(await recibos()).length, `PGDAS-D: o conector caiu depois do pedido: ${nome} não transmite e diz por quê`)
      await p.keyboard.press('Escape')
    }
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

  async guias({ p, ir, espera, preparar, tabela }) {
    // Na Metalúrgica: o PIS/COFINS já foi pago, o ICMS de setembro venceu sem recálculo, e nenhum dos dois saiu ainda.
    await ir('#/painel/fiscal?cliente=c1')
    await preparar('registro_tela', (ls) => [...ls.filter((l) => l.id !== 's03:fiscal:c1'), { id: 's03:fiscal:c1', escritorio_id: 'esc-andrade', criado_em: '2026-11-18T08:00:00.000Z', atualizado_em: '2026-11-18T08:00:00.000Z', valor: { guias: { 'c1:g1': { enviada: false, paga: true }, 'c1:g5': { enviada: false } } } }])
    const guias = p.locator('article[aria-label^="Central de guias"]').first()
    const botao = guias.getByRole('button', { name: /^Enviar \d+ guias? ao cliente/ })
    ok(/Enviar 1 guia ao cliente/.test(await botao.innerText()), `Guias: “${(await botao.innerText()).trim()}”, sem a paga e sem a vencida por recalcular`)
    await botao.click()
    await espera(900)
    const cartao = (await tabela('registro_tela')).map((r) => JSON.stringify(r.valor)).find((v) => /fiscal\.guia\.enviar/.test(v)) ?? ''
    ok(/c1:g3/.test(cartao) && !/c1:g1|c1:g5/.test(cartao), 'Guias: o cartão leva só a que cabe mandar agora')
  },

  async captura({ p, ir, widget, ate, tabela, espera }) {
    await ir('#/painel/notas?cliente=todos')
    const w = p.locator('article').filter({ has: p.getByRole('button', { name: /^Forçar captura em lote/ }) }).first()
    const parados = await w.locator('tr', { hasText: /parada há|sem configuração/ }).evaluateAll((xs) => xs.map((x) => x.querySelector('input')?.getAttribute('aria-label')))
    // Marcado à mão, quem está parado não conta no botão.
    await w.getByRole('checkbox', { name: parados[0], exact: true }).check()
    const doBotao = w.getByRole('button', { name: /^Forçar captura em lote/ })
    ok(/em lote$/.test((await doBotao.innerText()).trim()) && (await doBotao.isDisabled()) && /1 marcado fica de fora/.test(await w.innerText()), 'Captura: marcar à mão quem está parado não entra no número do botão')
    await w.getByRole('checkbox', { name: parados[0], exact: true }).uncheck()
    const total = await w.locator('input[type=checkbox]').count()
    await w.getByRole('button', { name: 'Marcar todos' }).click()
    const marcados = await w.locator('input[type=checkbox]:checked').evaluateAll((xs) => xs.map((x) => x.getAttribute('aria-label')))
    ok(marcados.length > 0 && marcados.length < total && parados.length > 0 && parados.every((x) => !marcados.includes(x)), `Captura: “Marcar todos” leva ${marcados.length} de ${total}; quem a SEFAZ recusa ou não tem configuração fica de fora`)
    await w.getByRole('button', { name: /^Forçar captura em lote · / }).click()
    const estados = async () => (await tabela('registro_tela')).flatMap((r) => [r.valor].flat()).filter((e) => e?.rodadas?.some?.((x) => x.origem === 'lote')).map((e) => e.id)
    const ids = (await tabela('cliente')).filter((c) => marcados.some((m) => m === `Selecionar ${c.nome ?? c.razao_social}`)).map((c) => c.id)
    const certo = await ate(async () => iguais(await estados(), ids), 30000)
    ok(certo, `Captura: captura exatamente os marcados${certo ? '' : ` (${(await estados()).join(', ')} × ${ids.join(', ')})`}`)
  },

  async prorrogacao({ p, ir, preparar, tabela, espera }) {
    await ir('#/painel/obrigacoes?cliente=todos')
    // Uma DeSTDA de outubro aberta, uma entregue, uma cancelada e uma de novembro.
    await preparar('tarefa', (ls) => {
      const m = ls.find((t) => t.origem === 'obrigacao')
      const nova = (id, x) => ({ ...m, id, origem_ref: 'ob-destda', competencia: '10/2026', prazo_legal: '2026-11-28', status: 'a_fazer', arquivado_em: null, ...x })
      return [...ls.filter((t) => t.origem_ref !== 'ob-destda'), nova('pl-aberta', {}), nova('pl-entregue', { status: 'concluida' }), nova('pl-cancelada', { status: 'cancelada' }), nova('pl-outra', { competencia: '11/2026' })]
    })
    await p.locator('li', { hasText: 'DeSTDA' }).getByRole('button', { name: 'Confirmar' }).first().click()
    await espera(900)
    const mudou = (await tabela('tarefa')).filter((t) => t.extras?.prorrogada).map((t) => t.id)
    ok(iguais(mudou, ['pl-aberta']), `Prorrogação: muda o prazo só da obrigação aberta da competência (${mudou.join(', ')})`)
  },

  async gestao({ p, ir, tabela, espera, aprovar }) {
    await ir('#/painel/gestao')
    const fechada = (t) => ['concluida', 'cancelada'].includes(t.status)
    const antes = await tabela('tarefa')
    await p.getByRole('button', { name: 'Redistribuir em lote' }).first().click()
    await espera(400)
    const de = await p.getByLabel('De', { exact: true }).inputValue()
    const para = await p.getByLabel('Para', { exact: true }).inputValue()
    const devem = antes.filter((t) => t.responsavel_id === de && !fechada(t) && !t.arquivado_em).map((t) => t.id)
    await p.getByRole('button', { name: 'Criar cartão em lote' }).click()
    await aprovar(/^Redistribuir \d+ tarefa/)
    const mudou = (await tabela('tarefa')).filter((t) => t.responsavel_id !== antes.find((a) => a.id === t.id)?.responsavel_id)
    ok(devem.length > 0 && iguais(mudou.map((t) => t.id), devem) && mudou.every((t) => t.responsavel_id === para), `Gestão: redistribui as ${devem.length} abertas da pessoa e nenhuma concluída`)
    // Férias com substituto: a mesma regra, sem cartão.
    await ir('#/painel/gestao')
    const meio = await tabela('tarefa')
    await p.getByRole('button', { name: 'Férias com substituto' }).first().click()
    await espera(400)
    await p.getByLabel('De', { exact: true }).selectOption(para)
    await p.getByLabel('Para', { exact: true }).selectOption(de)
    const saem = meio.filter((t) => t.responsavel_id === para && !fechada(t) && !t.arquivado_em).map((t) => t.id)
    await p.getByRole('button', { name: 'Registrar e repassar' }).click()
    await espera(900)
    const foram = (await tabela('tarefa')).filter((t) => t.responsavel_id !== meio.find((a) => a.id === t.id)?.responsavel_id).map((t) => t.id)
    ok(saem.length > 0 && iguais(foram, saem), `Gestão: férias repassam as ${saem.length} abertas e nenhuma concluída`)
  },

  async processos({ p, ir, tabela, espera, preparar, ate }) {
    await ir('#/painel/gestao')
    // O relatório do mês é da Metalúrgica e da Rota Sul; a Rota Sul está de saída.
    await preparar('cliente', (ls) => ls.map((c) => (c.id === 'c5' ? { ...c, estado_ciclo: 'em_saida' } : c)))
    const linha = p.locator('li').filter({ has: p.getByRole('button', { name: 'Gerar agora' }) }).filter({ hasText: 'Relatório gerencial do mês' }).first()
    const doProcesso = async () => (await tabela('tarefa')).filter((t) => t.extras?.processo_id === 'pr1').map((t) => t.cliente_id)
    await linha.getByRole('button', { name: 'Gerar agora' }).click()
    await espera(700)
    ok(iguais(await doProcesso(), ['c1']), `Processos: gera só para o cliente ativo (${(await doProcesso()).join(', ')})`)
    await linha.getByRole('button', { name: 'Gerar agora' }).click()
    await espera(700)
    ok(iguais(await doProcesso(), ['c1']), 'Processos: gerar de novo não repete a tarefa de quem já tem')
    // Entregue no dia 5, "Gerar agora" no dia 6 não cria a segunda do mês. A cancelada, sim, pode voltar.
    await preparar('tarefa', (ls) => ls.map((x) => (x.extras?.processo_id === 'pr1' ? { ...x, status: 'concluida' } : x)))
    await linha.getByRole('button', { name: 'Gerar agora' }).click()
    ok(await ate(async () => /quem participa já tem a tarefa deste mês/.test(await p.evaluate(() => document.body.innerText)), 4000), 'Processos: a tela diz que a tarefa do mês já existe')
    ok(iguais(await doProcesso(), ['c1']), 'Processos: a tarefa concluída não é recriada')
    await preparar('tarefa', (ls) => ls.map((x) => (x.extras?.processo_id === 'pr1' ? { ...x, status: 'cancelada' } : x)))
    await linha.getByRole('button', { name: 'Gerar agora' }).click()
    await espera(700)
    ok(iguais(await doProcesso(), ['c1', 'c1']), 'Processos: a cancelada pode ser gerada de novo')
    await preparar('cliente', (ls) => ls.map((c) => (c.id === 'c1' ? { ...c, estado_ciclo: 'encerrado' } : c)))
    await linha.getByRole('button', { name: 'Gerar agora' }).click()
    ok(await ate(async () => /nenhum dos clientes que participam está ativo/.test(await p.evaluate(() => document.body.innerText)), 4000), 'Processos: sem ninguém ativo, a tela diz isso, e não que “já tem a tarefa”')
  },

  async avisos({ p, ir }) {
    await ir('#/inicio/visao')
    const w = p.locator('article[aria-label^="Avisos do time"]').first()
    ok((await w.getByText(/pede decisão/).count()) === 3 && (await w.getByText(/45\+45 ou 90 dias\?/).count()) > 0, 'Início: o time pede 3 decisões, uma delas com escolha (“45+45 ou 90 dias?”)')
    await w.getByRole('button', { name: 'Decidir em lote (2)' }).click()
    const d = p.getByRole('alertdialog').or(p.getByRole('dialog')).last()
    const texto = await d.innerText()
    ok(/Aprovar as 2 decisões\?/.test(texto) && /Transmitir os 14 em lote\?/.test(texto) && /Helena Andrade assinar\?/.test(texto) && !/45\+45/.test(texto), 'Início: o lote abre com as 2 de sim ou não e deixa a escolha de fora')
    await d.getByRole('button', { name: 'Aprovar todas' }).click()
    await p.waitForTimeout(900)
    ok((await w.getByText(/pede decisão/).count()) === 1 && (await w.getByText(/45\+45 ou 90 dias\?/).count()) > 0 && !(await w.getByRole('button', { name: /^Decidir em lote/ }).count()), 'Início: aprovadas as 2, sobra a escolha, que se decide sozinha')
  },

  async raiox({ p, ir, tabela, espera }) {
    await ir('#/config/armazenamento')
    await p.getByRole('button', { name: /Rodar o Raio-X/ }).first().click()
    await espera()
    await p.getByRole('button', { name: 'Rodar diagnóstico' }).click()
    await p.getByText('Achados para decidir').first().waitFor({ timeout: 20000 })
    const decisoes = async () => Object.assign({}, ...(await tabela('registro_tela')).map((r) => r.valor?.decisoes ?? {}))
    await p.locator('[data-achado="rx4"]').getByRole('button', { name: 'Ignorar' }).click()
    await espera(500)
    const antes = await decisoes()
    await p.getByRole('checkbox', { name: 'Marcar todos os pendentes' }).click()
    await p.getByRole('toolbar', { name: 'Ações em lote' }).getByRole('button', { name: 'Aceitar sugestões' }).click()
    await espera(700)
    const depois = await decisoes()
    ok(Object.keys(antes).length === 1 && Object.keys(depois).length > 1 && depois.rx4 === antes.rx4, `Raio-X: o lote decide ${Object.keys(depois).length - 1} pendentes e não troca o que já estava decidido`)
  },

  async acoes({ p, ir, tabela, espera, ate }) {
    // As ações da aba na carteira: a linha diz para quantos clientes é, e o cartão leva os mesmos.
    const doPainel = (await tabela('cliente')).filter((c) => c.servicos_contratados.includes('contabil') && !c.arquivado_em && c.estado_ciclo !== 'encerrado').length
    await ir('#/painel/societario?cliente=todos')
    const linha = p.locator('article[aria-label^="Ações"]').first().getByRole('button', { name: /Versionar perfil/ }).first()
    const diz = Number((await linha.innerText()).match(/(\d+) clientes? da carteira/)[1])
    await linha.click()
    await espera()
    const cartao = async () => (await tabela('cartao_aprovacao')).find((c) => /^Versionar perfil · lote de/.test(c.resumo_humano ?? ''))
    await ate(async () => !!(await cartao()), 25000)
    const no = Number(((await cartao())?.resumo_humano ?? '').match(/lote de (\d+)/)?.[1])
    ok(diz === doPainel && no === doPainel, `Ações da aba: a linha diz ${diz}, o cartão leva ${no}, e são os ${doPainel} do Contábil (cliente só de BPO fica fora)`)
  },

  async campanha({ p, ir, tabela, espera, widget }) {
    // Quem o Societário mostra com acesso parado é quem a campanha chama; e o MEI, que ainda não tem acesso nenhum cadastrado.
    await ir('#/painel/societario?cliente=todos')
    const parados = await widget('Acessos pendentes').locator('tbody tr').evaluateAll((xs) => [...new Set(xs.map((x) => x.cells[0].innerText.trim()))])
    await ir('#/config/escritorio')
    await p.getByRole('button', { name: 'Rever os passos' }).click()
    await espera()
    await p.getByRole('button', { name: /8\. Campanha de acessos/ }).click()
    await espera(700)
    const nomes = await p.getByText(/ainda sem procuração RFB/).locator('xpath=following-sibling::ul[1]').locator('li').allInnerTexts()
    ok(parados.length > 0 && iguais(nomes, [...parados, 'Ateliê Linha Fina MEI']), `Campanha de acessos: ${nomes.length} de ${(await tabela('cliente')).length}, só quem tem acesso por confirmar (${nomes.join(', ')})`)
  },

  async reajuste({ p, ir, tabela, espera, aprovar, ate, preparar }) {
    // A campanha é dos contratos ativos com data-base no próximo mês. Quem passou da faixa vai para conversa, e não recebe carta.
    await ir('#/financeiro/contratos')
    // Todos com a mesma data-base; um passou da faixa e outro está suspenso.
    await preparar('contrato_honorarios', (l) => l.map((c, i) => ({ ...c, data_base: 1, ...(i === 0 ? { faixa_estourada: '2 funcionários acima' } : i === 1 ? { situacao: 'suspenso' } : {}) })))
    const mesmo = (await tabela('contrato_honorarios')).filter((c) => c.data_base === 1 && c.situacao === 'ativo' && !c.arquivado_em)
    const devem = mesmo.filter((c) => !c.faixa_estourada).map((c) => c.id)
    await p.getByRole('button', { name: 'Campanha' }).click()
    await espera(1600)
    for (let i = 0; i < 3; i++) {
      await p.getByRole('button', { name: 'Continuar' }).click()
      await espera(300)
    }
    await p.getByRole('button', { name: /Preparar o cartão/ }).click()
    await aprovar(/cartas de reajuste/)
    const cartas = async () => (await tabela('aditivo')).filter((a) => a.tipo === 'reajuste' && a.situacao === 'comunicado')
    await ate(async () => (await cartas()).length > 0)
    const com = await cartas()
    ok(devem.length > 0 && iguais(com.map((a) => a.contrato_id), devem), `Reajuste: carta a ${devem.length} de ${mesmo.length} com data-base em janeiro; quem passou da faixa vai para conversa, e o suspenso não entra`)
    // O percentual da carta é o que se aplica, sem arredondar no caminho.
    const itens = async () => (await tabela('item_contrato')).filter((i) => !i.vigente_ate)
    const antes = await itens()
    await ir('#/financeiro/contratos')
    await p.getByRole('button', { name: 'Aplicar na data-base' }).click()
    await aprovar(/^Aplicar o reajuste/)
    await ate(async () => !(await cartas()).length)
    const depois = await itens()
    const soma = (l, id) => l.filter((i) => i.contrato_id === id).map((i) => Math.round(i.valor * 100)).sort((x, y) => x - y)
    const certo = com.every((a) => {
      const pct = Number(a.resumo.match(/\(([\d,]+)%\)/)[1].replace(',', '.'))
      return iguais(soma(depois, a.contrato_id), soma(antes, a.contrato_id).map((c) => Math.round((c * Math.round(10000 + pct * 100)) / 10000)))
    })
    const outros = [...new Set(antes.map((i) => i.contrato_id))].filter((id) => !devem.includes(id))
    ok(certo && outros.every((id) => iguais(soma(depois, id), soma(antes, id))), `Reajuste: aplica o percentual da carta (${com.map((a) => a.resumo.match(/\(([^)]*)\)/)[1]).join(', ')}) só em quem a recebeu`)
  },

  async redistribuirbpo({ p, ir, tabela, preparar, espera, ate }) {
    // Entre pedir e aplicar a fila anda: o que foi concluído ou mudou de mãos não é reatribuído.
    await ir('#/bpo/rentabilidade?cliente=todos')
    const naFila = (f) => f.situacao === 'aberto' && f.bola === 'bpo' && f.responsavel_nome
    await p.getByRole('button', { name: /Capacidade de Lucas Prado/ }).click()
    await p.keyboard.press('Control+A')
    await p.keyboard.type('12')
    await p.keyboard.press('Enter')
    await espera(400)
    await p.getByRole('button', { name: /Pedir sugestão ao Gerencial/ }).click()
    await p.getByRole('button', { name: 'Aplicar a sugestão' }).waitFor({ timeout: 30000 })
    const sugeridos = (await tabela('registro_tela')).map((r) => r.valor).find((v) => Array.isArray(v?.itens) && v.itens[0]?.para)?.itens
    const abertas = (await tabela('bpo_item_fila')).filter(naFila).map((f) => f.id)
    await preparar('bpo_item_fila', (l, id) => l.map((f) => (f.id === id ? { ...f, situacao: 'concluido' } : f)), sugeridos[0].id)
    const antes = await tabela('bpo_item_fila')
    await p.getByRole('button', { name: 'Aplicar a sugestão' }).click()
    const mudou = async () => (await tabela('bpo_item_fila')).filter((f) => f.responsavel_nome !== antes.find((a) => a.id === f.id)?.responsavel_nome)
    await ate(async () => (await mudou()).length > 0)
    const m = await mudou()
    const devem = sugeridos.slice(1)
    ok(devem.length > 0 && sugeridos.every((s) => abertas.includes(s.id)) && iguais(m.map((f) => `${f.id}>${f.responsavel_nome}`), devem.map((s) => `${s.id}>${s.para}`)), `BPO: redistribui ${devem.length} de ${sugeridos.length} sugeridos; o que foi concluído no meio fica como está`)
  },

  async cobrarbola({ p, ir, tabela, espera, ate }) {
    await ir('#/bpo/visao')
    await p.getByRole('radio', { name: 'Contratantes' }).or(p.getByRole('button', { name: 'Contratantes' })).first().click()
    await p.getByLabel('Contexto do BPO entre escritórios').selectOption('sb-alfa')
    await espera(800)
    const devem = (await tabela('bpo_item_fila')).filter((f) => f.subinquilino_id === 'sb-alfa' && f.situacao === 'aberto' && ['contratante', 'cliente_final'].includes(f.bola)).map((f) => f.id)
    const botao = p.getByRole('button', { name: /^Cobrar a bola parada/ })
    const diz = Number((await botao.innerText()).match(/\((\d+)\)/)[1])
    const cobrados = async () => (await tabela('bpo_item_fila')).filter((f) => f.extras?.cobrado_em && /Atendimento/.test(f.extras.cobrado_por ?? '')).map((f) => f.id)
    const ja = await cobrados()
    await botao.click()
    await ate(async () => (await cobrados()).length > ja.length, 30000)
    const foram = (await cobrados()).filter((id) => !ja.includes(id))
    ok(diz === devem.length && iguais(foram, devem), `BPO entre escritórios: cobra os ${devem.length} abertos com a bola do outro lado, e só deste contratante`)
  },

  async pixautomatico({ p, ir, tabela, espera, ate }) {
    const convites = async () => Object.fromEntries((await tabela('contrato_honorarios')).filter((c) => c.extras?.convite_pix_automatico).map((c) => [c.id, c.extras.convite_pix_automatico]))
    const devem = (await tabela('contrato_honorarios')).filter((c) => c.meio_pagamento === 'boleto' && c.situacao === 'ativo' && !c.arquivado_em).map((c) => c.id)
    await ir('#/financeiro/cobranca')
    const lote = p.getByRole('button', { name: /^Convidar \d+ clientes? de boleto/ })
    ok(Number((await lote.innerText()).match(/\d+/)[0]) === devem.length, `Pix Automático: convida os ${devem.length} de boleto`)
    await lote.click()
    ok(await ate(async () => iguais(Object.keys(await convites()), devem), 30000), 'Pix Automático: o convite feito fica gravado em cada contrato')
    await p.reload()
    await espera(1500)
    const lista = p.getByRole('list', { name: 'Convidados para o Pix Automático' })
    ok(!(await lote.count()) && (await lista.getByText(/^Convidado em \d\d\/\d\d$/).count()) === devem.length, 'Pix Automático: recarregada, a tela diz “Convidado em …” e não oferece convidar de novo')
    const enviados = async () => (await tabela('evento')).filter((e) => /Convite de Pix Automático/.test(e.texto)).map((e) => e.texto)
    const antes = (await enviados()).length
    await lista.getByRole('button', { name: /^Reenviar convite/ }).first().click()
    ok(await ate(async () => (await enviados()).length === antes + 1 && (await enviados()).some((t) => /reenviado/.test(t))), 'Pix Automático: reenviar é explícito e vai para um só')
  },

  async segurasbpo({ p, ir, tabela, espera }) {
    const antes = await tabela('bpo_transacao')
    const por = (id) => antes.filter((t) => t.cliente_id === id && t.situacao === 'pendente' && !t.arquivado_em)
    const alvo = [...new Set(antes.map((t) => t.cliente_id))].find((id) => por(id).some((t) => t.confianca === 'alta') && por(id).some((t) => t.confianca !== 'alta'))
    const devem = por(alvo).filter((t) => t.confianca === 'alta').map((t) => t.id)
    await ir(`#/bpo/rotinas?cliente=${alvo}`)
    await p.getByRole('radio', { name: /^Conciliação/ }).or(p.getByRole('button', { name: /^Conciliação/ })).or(p.getByRole('tab', { name: /^Conciliação/ })).first().click()
    await espera(500)
    const botao = p.getByRole('button', { name: /^Aceitar as sugestões seguras/ }).first()
    const diz = Number((await botao.innerText()).match(/\((\d+)\)/)[1])
    await botao.click()
    await espera(900)
    const mudou = (await tabela('bpo_transacao')).filter((t) => t.situacao !== antes.find((a) => a.id === t.id)?.situacao).map((t) => t.id)
    ok(devem.length > 0 && diz === devem.length && iguais(mudou, devem), `BPO: aceita as ${devem.length} seguras de ${por(alvo).length} pendentes, só deste cliente`)
  },

  async sincronizarbpo({ p, ir, tabela, ate }) {
    const antes = await tabela('bpo_conexao_erp')
    await ir('#/bpo/carteira?cliente=todos')
    const botao = p.getByRole('button', { name: /^Sincronizar a carteira/ })
    const diz = Number((await botao.innerText()).match(/\((\d+)\)/)[1])
    await botao.click()
    const mudou = async () => (await tabela('bpo_conexao_erp')).filter((c) => c.ultima_sincronizacao !== antes.find((a) => a.id === c.id)?.ultima_sincronizacao)
    await ate(async () => (await mudou()).length > 0, 40000)
    const m = await mudou()
    ok(diz > 0 && diz < antes.length && m.length === diz && m.every((c) => c.modo === 'E1' && c.situacao !== 'credencial_vencida' && c.situacao !== 'desconectada'), `BPO: sincroniza ${m.length} de ${antes.length} ERPs, só por API e com credencial valendo`)
  },

  async lotebpo({ p, ir, tabela, espera, ate, preparar }) {
    // Duas postas no lote desta empresa, uma só conferida e uma posta no lote de outra empresa.
    const alvo = 'c2'
    await preparar('bpo_conta', (ls) => {
      const m = ls.find((c) => c.cliente_id === 'c2' && c.tipo === 'pagar')
      const nova = (id, x) => ({ ...m, id, contraparte: `Prova ${id}`, conferido_por: 'u-lote', conferido_por_nome: 'Sandra Reis', etapa: 'em_lote', lote_id: null, ...x })
      return [...ls, nova('pl1', { valor: 101.6 }), nova('pl2', { valor: 132.08 }), nova('pl3', { valor: 50, etapa: 'conferida' }), nova('pl4', { valor: 70, cliente_id: 'c4' })]
    })
    const antes = await tabela('bpo_conta')
    const devem = antes.filter((c) => c.cliente_id === alvo && c.etapa === 'em_lote' && !c.lote_id && !c.arquivado_em).map((c) => c.id)
    const lotes = (await tabela('bpo_lote')).map((l) => l.id)
    await ir(`#/bpo/aprovacoes?cliente=${alvo}`)
    await p.getByRole('button', { name: 'Montar lote e enviar ao cliente' }).first().click()
    await espera(500)
    const d = p.getByRole('alertdialog').or(p.getByRole('dialog')).last()
    if (await d.count()) await d.getByRole('button', { name: /^(?:Mandar|Montar|Enviar|Confirmar)/ }).last().click()
    const novo = async () => (await tabela('bpo_lote')).find((l) => !lotes.includes(l.id))
    await ate(async () => !!(await novo()))
    const l = await novo()
    const soma = antes.filter((c) => devem.includes(c.id)).reduce((s, c) => s + Math.round(c.valor * 100), 0)
    ok(devem.length > 0 && iguais(l?.conta_ids ?? [], devem) && Math.round(l.total * 100) === soma, `BPO: o lote de pagamento leva as ${devem.length} postas nele, com o total ao centavo; conferida fora do lote e de outro cliente não vão`)
  },

  async importarempresas({ p, ir, tabela, espera }) {
    await ir('#/bpo/visao')
    await p.getByRole('radio', { name: 'Contratantes' }).or(p.getByRole('button', { name: 'Contratantes' })).first().click()
    await p.getByLabel('Contexto do BPO entre escritórios').selectOption('sb-alfa')
    await espera(800)
    await p.getByRole('button', { name: 'Carteira', exact: true }).or(p.getByRole('tab', { name: 'Carteira', exact: true })).or(p.getByRole('radio', { name: 'Carteira', exact: true })).first().click()
    await espera(500)
    const daAlfa = async () => (await tabela('subinquilino')).find((s) => s.id === 'sb-alfa').clientes_finais
    const antes = await daAlfa()
    await p.getByRole('button', { name: /Importar empresas/ }).first().click()
    await espera(300)
    const d = p.getByRole('dialog').last()
    await d.getByRole('textbox').first().fill(['Padaria Aurora; 12.345.678/0001-95; Simples Nacional', 'Padaria Aurora de novo; 12345678000195', `Já está; ${antes[0].cnpj}`, 'Sem CNPJ; 11.111.111/0001-11', 'Oficina Leste; 98.765.432/0001-98; Lucro Presumido'].join('\n'))
    const botao = d.getByRole('button', { name: /^Importar \d+ empresa/ })
    const diz = Number((await botao.innerText()).match(/\d+/)[0])
    await botao.click()
    await espera(700)
    const novas = (await daAlfa()).slice(antes.length).map((f) => f.nome)
    ok(diz === 2 && iguais(novas, ['Padaria Aurora', 'Oficina Leste']), `BPO entre escritórios: importa ${novas.length} de 5 linhas (a repetida, a que já está na carteira e a de CNPJ inválido ficam de fora)`)
  },

  async importarclientes({ p, ir, tabela, espera, aprovar, preparar, ate }) {
    await ir('#/config/escritorio')
    await p.getByRole('button', { name: 'Rever os passos' }).click()
    await espera(500)
    await p.getByRole('button', { name: /4\. Importar clientes/ }).click()
    await p.getByRole('button', { name: 'Ler e conferir' }).click()
    await p.getByText(/^Prévia de/).first().waitFor({ timeout: 8000 })
    const marcados = await p.getByRole('checkbox', { name: /^Incluir / }).evaluateAll((xs) => xs.filter((x) => x.checked).map((x) => x.getAttribute('aria-label').replace('Incluir ', '')))
    const total = await p.getByRole('checkbox', { name: /^Incluir / }).count()
    await p.getByRole('button', { name: 'Enviar para aprovação' }).click()
    await espera(500)
    // Enquanto o cartão espera, alguém cadastra a farmácia à mão.
    await preparar('cliente', (ls) => [...ls, { ...ls[0], id: 'c-farmacia', nome: 'Farmácia Vida Plena Ltda', documento: '82345678000121' }])
    const antes = (await tabela('cliente')).map((c) => c.id)
    await p.evaluate(() => (location.hash = '#/inicio/time?integrante=i-geral'))
    await espera(1200)
    await p.getByRole('button', { name: /^Aprovar os/ }).last().click({ timeout: 8000 })
    await ate(async () => (await tabela('cliente')).length > antes.length)
    const novos = (await tabela('cliente')).filter((c) => !antes.includes(c.id))
    ok(marcados.length > 0 && marcados.length < total && iguais(novos.map((c) => c.nome), marcados.filter((n) => !/Farmácia Vida Plena/.test(n))) && novos.every((c) => c.estado_ciclo === 'em_implantacao'), `Implantação: grava ${novos.length} dos ${marcados.length} marcados; o que foi cadastrado à mão no meio tempo não entra duas vezes`)
  },

  async folha({ p, ir, tabela, preparar, widget, aprovar, espera, ate }) {
    const dps = async () => Object.fromEntries((await tabela('registro_tela')).filter((r) => r.valor?.variaveis).map((r) => [r.id, r.valor]))
    await ir('#/painel/dp?cliente=c1')
    await p.getByRole('button', { name: 'Pedir variáveis' }).first().click()
    const w = widget('Fechamento da folha')
    for (const nome of ['Gerar prévia', 'Enviar prévia ao cliente', 'Registrar ciência do cliente']) {
      await w.getByRole('button', { name: nome }).click({ timeout: 40000 })
      // Enviar abre a conversa com o rascunho; a folha segue atrás dela.
      await espera()
      if (nome.startsWith('Enviar')) await p.keyboard.press('Escape')
    }
    await espera()
    for (let i = 1; i <= 2; i++) {
      await w.getByRole('button', { name: 'Importar no core' }).click()
      await ate(async () => (await tabela('cartao_aprovacao')).filter((c) => c.status === 'pendente' && /^Importar a folha/.test(c.resumo_humano ?? '')).length === i, 40000)
    }
    const importadas = async () => Object.entries(await dps()).filter(([, v]) => v.importada).map(([k]) => k)
    const antes = await importadas()
    await aprovar(/^Importar a folha/)
    ok(!antes.length && (await importadas()).length === 1, `DP: importa a folha só deste cliente (${(await importadas()).join(', ')})`)
    await ir('#/painel/dp?cliente=c1')
    await aprovar(/^Importar a folha/)
    ok(await ate(async () => /já foi importada no core/.test(await p.evaluate(() => document.body.innerText)), 5000), 'DP: o segundo cartão da mesma folha não importa de novo')
  },

  async encerrados({ p, novo }) {
    void p
    /** Uma passada do lote numa demonstração nova: encerra `sai` antes ou depois do pedido e diz quem o lote alcançou. */
    const passar = async (l, sai, quando) => {
      const [x, pronto] = await novo()
      try {
        await pronto
        await l.antes?.(x)
        if (quando === 'antes') await encerrar(x, sai)
        await x.ir(l.rota)
        if (l.naTela) {
          const clientes = await x.tabela('cliente')
          const nomes = { id: (n) => clientes.find((c) => c.nome === n || c.razao_social === n)?.id ?? n, doContabil: clientes.filter((c) => c.servicos_contratados.includes('contabil') && !c.arquivado_em && c.estado_ciclo !== 'encerrado').map((c) => c.id) }
          return [...new Set(await l.naTela({ ...x, nomes }))]
        }
        const era = await l.le(x.tabela)
        const botao = l.botao && x.p.getByRole('button', { name: l.botao }).first()
        // Sem ninguém no lote, o botão some ou fica desligado.
        if (botao && (!(await botao.isVisible().catch(() => false)) || (await botao.isDisabled()))) return []
        if (botao) await botao.click()
        else await l.acao(x)
        if (l.cartao) {
          await x.ate(async () => (await x.tabela('cartao_aprovacao')).some((c) => c.status === 'pendente' && l.cartao.test(c.resumo_humano ?? '')), 25000)
          if (quando === 'depois') await encerrar(x, sai)
          await x.aprovar(l.cartao)
        }
        const contratos = await x.tabela('contrato_honorarios')
        const tocados = async () => [...new Set(l.tocados(era, await l.le(x.tabela), contratos))]
        await x.ate(async () => (await tocados()).length > 0, sai ? 15000 : 40000)
        // O lote que vai um a um só acabou quando a tela diz; e, em todos, a leitura vale depois de parar de mudar.
        if (l.fim && !(await x.ate(async () => l.fim.test(await x.p.evaluate(() => document.body.innerText)), 60000))) throw new Error(`o lote não terminou: a tela não disse ${l.fim}`)
        for (let era = '', desde = Date.now(); Date.now() - desde < (sai ? 4000 : 6000); await x.espera(250)) {
          const agora = JSON.stringify(await tocados())
          if (agora !== era) [era, desde] = [agora, Date.now()]
        }
        return await tocados()
      } finally {
        await x.p.context().close()
      }
    }
    for (const [nome, l] of Object.entries(LOTES)) {
      if (process.env.LOTE && !nome.includes(process.env.LOTE)) continue
      const todos = await passar(l, null, null)
      const sai = l.sai ?? todos.find((id) => id !== 'c-encerrado')
      const resto = todos.filter((id) => id !== sai)
      const antes = await passar(l, sai, 'antes')
      ok(todos.includes(sai) && iguais(antes, resto), `${nome}: leva ${todos.join(', ')}; encerrado o ${sai}, leva ${antes.join(', ') || 'ninguém'}`)
      if (!l.cartao) continue
      const depois = await passar(l, sai, 'depois')
      ok(iguais(depois, resto), `${nome}: encerrado o ${sai} entre o pedido e a aprovação, o cartão leva ${depois.join(', ') || 'ninguém'}`)
    }
  },

  // Quem acabou de entrar não encerrou: aparece onde se cuida da entrada dele e é faturado assim que tem contrato ativo.
  async aceito({ p, ir, tabela, espera, ate, widget }) {
    const texto = () => p.evaluate(() => document.body.innerText)
    await ir('#/painel/societario?cliente=todos')
    await p.getByRole('button', { name: 'Cadastrar pelo CNPJ' }).first().click()
    const g = p.getByRole('dialog').last()
    await g.getByLabel('CNPJ').fill('11.222.333/0001-81')
    await g.getByRole('button', { name: 'Consultar' }).click()
    await g.getByRole('button', { name: 'Cadastrar', exact: true }).click({ timeout: 15000 })
    const novo = async () => (await tabela('cliente')).find((c) => c.documento.replace(/\D/g, '') === '11222333000181')
    ok(await ate(async () => !!(await novo()), 25000), 'Recém-cadastrado: o cadastro pelo CNPJ cria o cliente')
    const c = await novo()
    ok(c.estado_ciclo === 'aceito', `Recém-cadastrado: ${c.nome} nasce em “${c.estado_ciclo}”`)
    await espera(1500)
    // Acessos: o pedido dele fica à vista na carteira do Societário e na campanha da implantação.
    await ir(`#/painel/societario?cliente=${c.id}`)
    await widget('Acessos e procurações').getByRole('button', { name: 'Pedir ao cliente' }).click()
    await espera()
    await p.getByRole('dialog').last().getByRole('button', { name: 'Pedir ao cliente' }).click()
    ok(await ate(async () => (await tabela('registro_tela')).some((r) => JSON.stringify(r.valor).includes(c.id) && /pedida/.test(JSON.stringify(r.valor))) || (await tabela('evento')).some((e) => e.cliente_id === c.id && /Atendimento pediu/.test(e.texto)), 25000), 'Recém-cadastrado: o pedido de acesso é gravado')
    await ir('#/painel/societario?cliente=todos')
    ok((await widget('Acessos pendentes').innerText()).includes(c.nome), 'Recém-cadastrado: está em “Acessos pendentes”')
    // Sem contrato: não é cobrado; aparece para receber o contrato.
    const noLote = async () => {
      await ir('#/financeiro/cobranca')
      return Number((await p.locator('section').filter({ hasText: 'Lote de dez/26' }).locator('dd').first().innerText()).replace(/\D/g, ''))
    }
    const semContrato = await noLote()
    await ir('#/financeiro/contratos')
    await p.getByRole('radio', { name: /^Sem contrato/ }).or(p.getByRole('button', { name: /^Sem contrato/ })).first().click()
    await espera()
    ok(await p.locator('li').filter({ hasText: c.nome }).filter({ hasText: 'sem contrato' }).count() === 1, 'Recém-cadastrado: está em “Sem contrato”')
    await p.getByRole('button', { name: 'Novo contrato' }).first().click()
    const f = p.getByRole('dialog').last()
    const escolha = f.getByLabel('Cliente', { exact: true })
    const opcoes = await escolha.locator('option').allInnerTexts()
    ok(opcoes.includes(c.nome), 'Recém-cadastrado: “Novo contrato” oferece o cliente')
    await escolha.selectOption({ label: c.nome })
    await f.getByLabel('Descrição do item 1').fill('Contabilidade')
    await f.getByLabel('Valor do item 1').fill('1.234,56')
    await f.getByLabel('Valor do item 1').press('Tab')
    await f.getByRole('button', { name: 'Criar contrato' }).click()
    await espera(1000)
    const contrato = (await tabela('contrato_honorarios')).find((x) => x.cliente_id === c.id)
    ok(contrato?.situacao === 'ativo', `Recém-cadastrado: o contrato nasce ${contrato?.situacao}`)
    ok((await novo()).estado_ciclo === 'aceito', 'Recém-cadastrado: segue em “aceito” ao ser faturado')
    // Faturamento: o cartão conta com ele, e o número do cartão é o que a aprovação leva.
    const comContrato = await noLote()
    ok(comContrato === semContrato + 1, `Recém-cadastrado: o cartão do lote vai de ${semContrato} a ${comContrato} clientes`)
    const antes = new Set((await tabela('cobranca')).map((x) => x.id))
    await p.locator('section').filter({ hasText: 'Lote de dez/26' }).getByRole('button', { name: 'Aprovar', exact: true }).click()
    await espera(1800)
    const cobrancas = (await tabela('cobranca')).filter((x) => !antes.has(x.id))
    ok(cobrancas.some((x) => x.cliente_id === c.id && x.valor >= 1234.56), 'Recém-cadastrado: é faturado no lote')
    const lote = (await tabela('lote_faturamento')).find((l) => l.competencia === '2026-12')
    const aviso = (await texto()).match(/Lote de dez\/26 aprovado: (\d+) cobranças/)?.[1]
    const historico = (await tabela('evento')).map((e) => e.texto.match(/aprovou o lote de dez\/26: (\d+) cobranças/)?.[1]).find(Boolean)
    ok([lote.quantidade, cobrancas.length + (lote.agregado?.clientes ?? 0), Number(aviso), Number(historico)].every((n) => n === comContrato), `Faturamento: cartão ${comContrato}, lote ${lote.quantidade}, aviso ${aviso}, histórico ${historico}, cobranças ${cobrancas.length} + ${lote.agregado?.clientes ?? 0} da carteira`)
  },

  async revogar({ p, ir, tabela, espera }) {
    const contas = await tabela('bpo_conta_bancaria')
    const erps = await tabela('bpo_conexao_erp')
    const alvo = erps.find((x) => x.situacao !== 'desconectada' && contas.some((c) => c.cliente_id === x.cliente_id && !c.arquivado_em)).cliente_id
    const ficha = p.getByRole('dialog').filter({ hasText: 'Ficha BPO' }).last()
    await ir('#/bpo/carteira?cliente=todos')
    const nome = (await tabela('cliente')).find((c) => c.id === alvo).nome
    await p.getByRole('button', { name: `Ver a ficha BPO de ${nome}` }).first().click()
    await espera(800)
    await ficha.getByRole('button', { name: 'Encerrar o BPO desta empresa' }).click()
    await espera(300)
    await p.getByRole('dialog').last().getByRole('textbox').last().fill('Prova do lote')
    await p.getByRole('dialog').last().getByRole('button', { name: 'Abrir o encerramento' }).click()
    await espera(600)
    await ficha.getByRole('button', { name: 'Revogar em um passo' }).click()
    await espera(300)
    await p.getByRole('alertdialog').or(p.getByRole('dialog')).last().getByRole('button', { name: 'Revogar tudo' }).click()
    await espera(700)
    const foi = (await tabela('bpo_conta_bancaria')).filter((c) => c.arquivado_em && !contas.find((a) => a.id === c.id).arquivado_em).map((c) => c.id)
    const cortados = (await tabela('bpo_conexao_erp')).filter((x) => x.situacao === 'desconectada' && erps.find((a) => a.id === x.id).situacao !== 'desconectada').map((x) => x.cliente_id)
    ok(iguais(foi, contas.filter((c) => c.cliente_id === alvo && !c.arquivado_em).map((c) => c.id)) && iguais(cortados, [alvo]), `BPO: revoga ${foi.length} contas e o ERP de uma empresa só`)
  },

  async sessoes({ p, ir, espera }) {
    await ir('#/inicio/visao')
    await p.getByRole('button', { name: 'Conta', exact: true }).click()
    await p.getByRole('button', { name: /Minha conta/ }).click()
    await espera(500)
    const lista = p.getByRole('dialog').last().locator('section').filter({ hasText: 'Sessões abertas' }).locator('li')
    const antes = await lista.count()
    await p.getByRole('button', { name: 'Encerrar as outras sessões' }).click()
    await espera(400)
    ok(antes > 2 && (await lista.count()) === 1 && /\(esta\)/.test(await lista.first().innerText()) && (await p.getByRole('button', { name: 'Encerrar as outras sessões' }).isDisabled()), `Minha conta: encerra as ${antes - 1} outras e fica com esta`)
  },
}

;(async () => {
  const b = await chromium.launch()
  /** Uma demonstração nova. Toda carteira tem quem já saiu: em todos os casos há um cliente encerrado, com CNPJ e serviço contábil, e nenhum lote o leva. */
  const abrir = async (nome) => {
    const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage()
    p.on('pageerror', (e) => ok(false, `${nome}: erro de página ${e.message}`))
    const x = { ...pecas(p), novo: () => abrir(nome) }
    const pronto = entrar(p, base, { demonstracao: nome === 'aprovacoes' }).then(() => x.preparar('cliente', (ls) => (ls.some((c) => c.id === 'c-encerrado') ? ls : [...ls, { ...ls.find((c) => c.id === 'c3'), id: 'c-encerrado', codigo: '999', nome: 'Já Saiu Comércio Ltda', documento: '45.997.418/0001-53', estado_ciclo: 'encerrado' }])))
    return [x, pronto]
  }
  for (const [nome, caso] of Object.entries(casos)) {
    if (so.length && !so.includes(nome)) continue
    const [x, pronto] = await abrir(nome)
    try {
      await pronto
      await caso(x)
    } catch (e) {
      ok(false, `${nome}: ${e.message.split('\n')[0]}`)
      if (process.env.CAPTURAS) await x.p.screenshot({ path: `${process.env.CAPTURAS}/lotes-${nome}.png` })
    }
    await x.p.context().close()
  }
  await b.close()
  console.log(falhas ? `${falhas} ${falhas === 1 ? 'falha' : 'falhas'}` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})()

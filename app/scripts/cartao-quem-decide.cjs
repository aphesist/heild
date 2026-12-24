// Cartão de aprovação: quem decide, até quando, e sempre com linha no banco. Confere que
//  - todo cartão com decisão que está numa conversa tem a linha em `cartao_aprovacao` (também num banco guardado antes);
//  - quem não tem alçada lê "Só … pode decidir" na conversa, sem botão, e não o acha na central nem no sino;
//  - o clique que escapou é recusado com a mesma frase, sem mudar nada no banco (nem "Aprovado" na tela);
//  - a validade que passou tira os botões mesmo com o estado ainda pendente: conversa, central e Financeiro.
// Uso: app servido em URL_APP (padrão http://localhost:6100/) e node scripts/cartao-quem-decide.cjs <pasta-das-capturas>
const { chromium } = require('playwright')
const { entrar } = require('./lib/entrar.cjs')

const out = process.argv[2] || '.'
const base = process.env.URL_APP || 'http://localhost:6100/'
const T = 'heild:banco:esc-andrade:'
let falhas = 0
const ok = (certo, m) => {
  if (!certo) falhas++
  console.log(`${certo ? 'ok   ' : 'FALHA'} ${m}`)
}

/** Os cartões das conversas da demonstração: a conversa, o resumo e o que lê quem só executa no setor. */
const CARTOES = [
  { id: 'fk1', setor: 'fiscal', integrante: 'i-fiscal', resumo: 'Transmitir PGDAS-D 10/2026 de 14 clientes', frase: 'Só o Gestor do Fiscal ou o Administrador pode decidir.' },
  { id: 'dk1', setor: 'dp', integrante: 'i-dp', resumo: 'Contrato de experiência 45+45 dias para as 2 admissões', frase: 'Só o Gestor do DP ou o Administrador pode decidir.' },
  { id: 'sk2', setor: 'societario', integrante: 'i-societario', resumo: 'Mandar o instrumento para assinatura eletrônica', frase: 'Só o Gestor do Societário ou o Administrador pode decidir.' },
  { id: 'fik1', setor: 'financeiro_escritorio', integrante: 'i-financeiro', resumo: 'Gerar as cobranças de dezembro com NFS-e', frase: 'Só o Gestor do Financeiro ou o Administrador pode decidir.' },
]

;(async () => {
  const navegador = await chromium.launch()
  const p = await navegador.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 })
  p.setDefaultTimeout(15000)
  p.on('pageerror', (e) => ok(false, `erro de página: ${e.message}`))
  p.on('console', (m) => m.type() === 'error' && ok(false, `erro no console: ${m.text().slice(0, 200)}`))
  await entrar(p, base)

  const tabela = (t) => p.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]'), T + t)
  const mudar = (id, patch) => p.evaluate(([k, id, patch]) => localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k)).map((c) => (c.id === id ? { ...c, ...patch, extras: { ...c.extras, ...patch.extras } } : c)))), [`${T}cartao_aprovacao`, id, patch])
  const verComo = (v) => p.evaluate((v) => window.__demonstracao.verComo(v), v)
  const naCentral = async () => Number((await p.locator('[aria-label^="Aprovações ("]').first().getAttribute('aria-label')).match(/\d+/)[0])
  const noTime = async (c) => {
    await p.goto(`${base}#/inicio/time?integrante=${c.integrante}`)
    await p.locator('main').getByText(c.resumo).first().waitFor()
    await p.waitForTimeout(400)
    return p.locator('main div.rounded-xl.border').filter({ hasText: c.resumo }).last()
  }
  const botoes = (cartao) => cartao.getByRole('button', { name: /^(Aprovar|Recusar|Corrigir)/ }).count()

  // Toda decisão tem linha.
  const semLinha = async () => {
    const linhas = new Set((await tabela('cartao_aprovacao')).map((c) => c.id))
    return (await tabela('mensagem_integrante')).flatMap((m) => m.extras?.mensagem?.cartoes ?? []).filter((c) => (c.tipo === 'aprovacao' || c.aviso?.decisao) && !linhas.has(c.id)).map((c) => c.id)
  }
  const faltam = await semLinha()
  ok(!faltam.length, `todo cartão das conversas tem a linha no banco${faltam.length ? `: faltam ${faltam.join(', ')}` : ''}`)
  const total = await naCentral()

  // A Administradora decide todos; quem só executa no setor lê de quem é a decisão.
  for (const c of CARTOES) {
    await verComo(null)
    let cartao = await noTime(c)
    ok((await botoes(cartao)) === 2, `${c.id}: a Administradora vê os botões`)
    await verComo({ papel: 'colaborador', vinculos: [{ setor: c.setor, modo: 'execucao' }] })
    cartao = await noTime(c)
    ok((await cartao.getByText(c.frase, { exact: true }).count()) === 1 && !(await botoes(cartao)), `${c.id}: quem só executa lê “${c.frase}”, sem botão`)
    await cartao.scrollIntoViewIfNeeded()
    await p.screenshot({ path: `${out}/sem-alcada-${c.id}.png` })
    // Fica o do Assistente, que é de quem conversa com ele.
    ok((await naCentral()) === 1, `${c.id}: a central não o conta para quem não decide`)
    await p.goto(`${base}#/inicio/time?integrante=${c.integrante}&aprovacoes=${c.id}`)
    await p.getByText('Esse cartão já foi decidido ou não espera mais você.').waitFor()
    ok(true, `${c.id}: pelo link, a central diz que ele não espera a pessoa`)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(300)
  }

  // O gestor do setor decide.
  await verComo({ papel: 'gestor', vinculos: [{ setor: 'financeiro_escritorio', modo: 'gestao' }] })
  const lote = CARTOES[3]
  let cartao = await noTime(lote)
  ok((await botoes(cartao)) === 2, 'fik1: o Gestor do Financeiro vê os botões')

  // O clique que escapa (sem botão, a decisão é pedida direto à conversa): recusado com a mesma frase, e nada muda.
  await verComo({ papel: 'colaborador', vinculos: [{ setor: 'financeiro_escritorio', modo: 'execucao' }] })
  cartao = await noTime(lote)
  const antes = [JSON.stringify(await tabela('cartao_aprovacao')), JSON.stringify(await tabela('lote_faturamento')), JSON.stringify(await tabela('cobranca'))]
  const pediu = await cartao.evaluate((x) => {
    let f = x[Object.keys(x).find((k) => k.startsWith('__reactFiber'))]
    while (f && !f.memoizedProps?.onDecidir) f = f.return
    f?.memoizedProps.onDecidir('aprovar')
    return !!f
  })
  await p.waitForTimeout(700)
  const depois = [JSON.stringify(await tabela('cartao_aprovacao')), JSON.stringify(await tabela('lote_faturamento')), JSON.stringify(await tabela('cobranca'))]
  ok(pediu && (await p.getByText(lote.frase, { exact: true }).count()) === 2, 'fik1: o clique que escapa é recusado com a mesma frase do cartão')
  ok(antes.every((x, i) => x === depois[i]) && !(await cartao.getByText(/^Aprovado/).count()), 'fik1: nada muda no cartão, no lote nem nas cobranças, e a tela não diz “Aprovado”')

  // O sino: quem não decide vê o aviso, sem o caminho para aprovar.
  const noSino = async () => {
    await p.getByRole('button', { name: /[Nn]otificaç/ }).first().click()
    await p.waitForTimeout(500)
    const n = await p.getByRole('dialog').last().getByRole('button', { name: 'Ver e aprovar' }).count()
    await p.keyboard.press('Escape')
    await p.waitForTimeout(300)
    return n
  }
  const semBotao = await noSino()
  await verComo(null)
  await p.waitForTimeout(300)
  const comBotao = await noSino()
  ok(comBotao > 0 && semBotao === 0, `sino: “Ver e aprovar” em ${comBotao} para a Administradora e em ${semBotao} para quem não decide`)

  // A linha que some volta com a conversa: o cartão nunca fica sem ela.
  await p.evaluate((k) => localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k)).filter((c) => c.id !== 'fik1'))), `${T}cartao_aprovacao`)
  await p.reload()
  await p.waitForTimeout(1200)
  ok(!(await semLinha()).length && (await naCentral()) === total, 'banco guardado antes, sem a linha: ela nasce ao abrir, e a central continua com todos')

  // A validade passou: o estado ainda diz pendente, e ninguém mais decide.
  await mudar('fik1', { extras: { expira: null }, expira_em: '2026-11-17T12:00:00-03:00' })
  await mudar('fk1', { criado_em: '2026-11-10T12:00:00.000Z' }) // "expira em 2 dias", contado de 10/11
  await p.reload()
  await p.waitForTimeout(1200)
  ok((await naCentral()) === total - 2, `central: de ${total} para ${total - 2}, sem os dois que venceram`)
  for (const id of ['fik1', 'fk1']) {
    const c = CARTOES.find((x) => x.id === id)
    cartao = await noTime(c)
    ok((await cartao.getByText('Passou do prazo sem decisão: nada foi feito', { exact: true }).count()) === 1 && !(await botoes(cartao)), `${id} vencido: a frase no lugar dos botões, com o estado ainda “${(await tabela('cartao_aprovacao')).find((x) => x.id === id).status}”`)
    await cartao.scrollIntoViewIfNeeded()
    await p.screenshot({ path: `${out}/vencido-${id}.png` })
  }
  await p.goto(`${base}#/financeiro/cobranca`)
  await p.waitForTimeout(1200)
  ok(!(await p.locator('main').getByRole('button', { name: /^Aprovar/ }).count()), 'Financeiro › Cobrança: o lote vencido também não se aprova ali')
  await p.screenshot({ path: `${out}/vencido-lote-financeiro.png` })

  await navegador.close()
  console.log(falhas ? `\n${falhas} com falha` : '\nTudo certo')
  process.exit(falhas ? 1 : 0)
})().catch((e) => {
  console.log(`FALHA o roteiro quebrou: ${e.message.split('\n')[0]}`)
  process.exit(1)
})

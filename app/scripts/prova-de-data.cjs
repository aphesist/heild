// Prova de data: o "hoje" da demonstração é 18/11/2026. Com o relógio do navegador em junho de 2027, nada pode mudar
// na tela (nenhum atraso novo, "há 200 dias", lista vazia ou gráfico deslocado). Compara o texto, os campos e as barras.
//   URL_APP=http://localhost:6300/ node scripts/prova-de-data.cjs [filtro-de-rota]
//
// O que a pessoa faz agora leva a hora do relógio ("Fernanda Lima abriu FIS-009"): é registro, não data da semente, e não conta.
//
// Para acrescentar rotas: ponha uma linha em `grupos` com o nome da trilha e as rotas (o endereço, com cliente ou
// tarefa se precisar). Um grupo com arquivo próprio em lib/ exporta `rotasDeData` e entra com `require`.
const fs = require('fs')
const path = require('path')
const { chromium } = require('./lib/navegador.cjs')
const { entrar, espera } = require('./lib/entrar.cjs')
const { abas } = require('./lib/rotas-qa.cjs')
const base = process.env.URL_APP || 'http://localhost:6300/'
const filtro = process.argv[2] ? new RegExp(process.argv[2]) : null
const registroDeAgora = /^\d{2}\/\d{2}, \d{2}:\d{2} · .+ abriu /
const DIAS = ['2026-11-18T10:00:00-03:00', '2027-06-15T10:00:00-03:00']

const grupos = {
  'Início': ['#/inicio/time', '#/inicio/visao'],
  'Painel': abas.painel.flatMap((a) => [`#/painel/${a}?cliente=todos`, `#/painel/${a}?cliente=c1`]),
  'Tarefas e trilhas': ['#/painel/fiscal?cliente=todos&tarefa=t1', '#/painel/societario?cliente=todos&ficha=c2', '#/painel/societario?cliente=todos&trilha=c2'],
  'Timesheet': abas.timesheet.map((a) => `#/timesheet/${a}`),
  'Interna': abas.interna.map((a) => `#/interna/${a}`),
}
const doBpoFin = path.join(__dirname, 'lib/prova-de-data-bpo-fin.cjs')
if (fs.existsSync(doBpoFin)) grupos['Financeiro e BPO'] = require(doBpoFin).rotasDeData

const lerNoDia = async (b, dia) => {
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage()
  p.setDefaultTimeout(20000)
  const erros = []
  p.on('pageerror', (e) => erros.push(e.message))
  await p.clock.setFixedTime(new Date(dia))
  await entrar(p, base)
  const telas = new Map()
  for (const rota of Object.values(grupos).flat()) {
    if (filtro && !filtro.test(rota)) continue
    await p.goto(base + rota)
    await espera(p, 1200)
    const ler = () =>
      p.evaluate(() => {
        const raizes = [document.querySelector('main'), ...document.querySelectorAll('[role=dialog]')].filter(Boolean)
        return raizes.flatMap((m) => [
          ...m.innerText.split('\n').map((l) => l.trim()).filter(Boolean),
          ...[...m.querySelectorAll('input, select, textarea')].map((e) => `[campo ${e.value}]`),
          ...[...m.querySelectorAll('[style*="height"], [style*="width"]')].map((e) => `[barra ${e.getAttribute('style')}]`),
        ])
      })
    // Com a máquina ocupada, a lista ainda se acomoda depois do tempo fixo: vale a leitura que se repete três vezes seguidas.
    let linhas = await ler()
    for (let iguais = 1, i = 0; iguais < 3 && i < 30; i++) {
      await espera(p, 250)
      const nova = await ler()
      iguais = JSON.stringify(nova) === JSON.stringify(linhas) ? iguais + 1 : 1
      linhas = nova
    }
    telas.set(rota, linhas)
  }
  for (const [rota, linhas] of telas) telas.set(rota, linhas.filter((l) => !registroDeAgora.test(l)))
  // O seletor de data: os atalhos (Hoje, Amanhã, Fim do mês) e o mês que ele abre.
  if (!filtro) {
    await p.goto(base + '#/painel/fiscal?cliente=todos&tarefa=t1')
    await espera(p, 1200)
    const data = p.getByRole('dialog').first().locator('[data-valor-editavel=data], .valor-editavel').filter({ hasText: /\d{2}\/\d{2}/ }).first()
    await data.click()
    await espera(p, 500)
const seletor = p.locator('[data-radix-popper-content-wrapper]').last()
    const linhas = (await seletor.innerText()).split('\n').filter(Boolean)
    await seletor.getByRole('button', { name: 'Hoje', exact: true }).click()
    await espera(p, 600)
    telas.set('seletor de data: "Hoje" grava o dia da demonstração', [...linhas, await data.innerText(), 'esperado', '18/11', (await data.innerText()).includes('18/11') ? 'certo' : `veio ${dia}`])
  }
  return { telas, erros }
}

;(async () => {
  const b = await chromium.launch()
  const [hoje, depois] = await Promise.all(DIAS.map((d) => lerNoDia(b, d)))
  await b.close()
  let falhas = 0
  for (const [rota, antes] of hoje.telas) {
    const agora = depois.telas.get(rota)
    const sumiu = antes.filter((l) => !agora.includes(l))
    const surgiu = agora.filter((l) => !antes.includes(l))
    const igual = antes.length > 5 && antes.join('\n') === agora.join('\n')
    if (!igual) falhas++
    console.log(`${igual ? 'ok   ' : 'FALHA'} ${rota}${igual ? '' : `\n        18/11/2026: ${sumiu.slice(0, 6).join(' | ')}\n        15/06/2027: ${surgiu.slice(0, 6).join(' | ')}`}`)
  }
  for (const e of [...hoje.erros, ...depois.erros]) falhas++, console.log(`FALHA erro de JavaScript: ${e}`)
  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo')
  process.exit(falhas ? 1 : 0)
})()

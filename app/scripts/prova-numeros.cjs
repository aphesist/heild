// Prova da ida e volta dos números (src/lib/numeros.ts): o que o campo mostra tem de ser lido de volta igual, e a
// planilha recebe número que planilha lê. Primeiro a conta, carregada pelo Vite; com URL_APP, também na tela:
//   - contrato com centavos aberto em "Criar nova versão" (o campo já nasceu com "1234.56", lido como 123456);
//   - número com vírgula editado no lugar (juros de 1,5% já viraram 15%).
//
// Uso: node scripts/prova-numeros.cjs                                 (só a conta)
//      URL_APP=http://localhost:6100/ node scripts/prova-numeros.cjs  (a conta e a tela)
const path = require('path')

let falhas = 0
const ok = (r, m) => {
  if (!r) falhas++
  console.log(`${r ? 'ok   ' : 'FALHA'} ${m}`)
}

async function conta() {
  const { createServer } = await import('vite')
  const vite = await createServer({ root: path.join(__dirname, '..'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', cacheDir: path.join(require('os').tmpdir(), 'heild-prova-vite'), optimizeDeps: { noDiscovery: true } })
  const n = await vite.ssrLoadModule('/src/lib/numeros.ts')
  const valores = [0, 0.01, 0.1, 0.5, 1, 1.5, 9.99, 49.9, 100, 999.99, 1000, 1000.5, 1234, 1234.5, 1234.56, 12345.67, 123456.78, 1234567.89, 98765432.1, 0.1 + 0.2, 1234.1 + 0.46, -0.01, -1234.56, -5]
  const centavos = (v) => Math.round(v * 100) / 100
  const erra = (f) => valores.filter((v) => centavos(f(v)) !== centavos(v))
  const volta = { paraCampo: erra((v) => n.lerNumero(n.paraCampo(v))), decimal: erra((v) => n.lerNumero(n.decimal(v, 2))), dinheiro: erra((v) => n.lerNumero(n.dinheiro(v))), paraPlanilha: erra((v) => Number(n.paraPlanilha(v).replace(',', '.'))) }
  for (const [nome, ruins] of Object.entries(volta)) ok(!ruins.length, `ida e volta por ${nome} (${valores.length} valores)${ruins.length ? `: ${ruins.join(', ')}` : ''}`)
  ok(valores.every((v) => /^-?\d+(,\d{1,2})?$/.test(n.paraCampo(centavos(v))) && /^-?\d+,\d{2}$/.test(n.paraPlanilha(v))), 'o campo e a planilha não levam ponto de milhar nem resto de conta')
  const lidos = { '1.234,56': 1234.56, '1234,56': 1234.56, 'R$ 1.234,56': 1234.56, '1.234': 1234, '1.234.567': 1234567, '49.90': 49.9, '1234.56': 1234.56, '0,5': 0.5, '0.5': 0.5, ',5': 0.5, '12': 12, '-1.234,56': -1234.56, '−30': -30, '4,62%': 4.62, ' 80 ': 80 }
  const errados = Object.entries(lidos).filter(([t, v]) => n.lerNumero(t) !== v)
  ok(!errados.length, `lerNumero lê ${Object.keys(lidos).length} jeitos de escrever${errados.length ? `: ${errados.map(([t]) => `"${t}" deu ${n.lerNumero(t)}`).join(', ')}` : ''}`)
  ok(['', 'abc', '-', '1,2,3', '10-20', '1.2.3'].every((t) => Number.isNaN(n.lerNumero(t))), 'o que não se lê como número é NaN, e não um palpite')
  const extremos = [
    [n.porcento(999), '999%'], [n.porcento(999.01), 'acima de 999%'], [n.porcento(-1000), 'abaixo de −999%'], [n.porcento(0), '0%'], [n.porcento(-30), '−30%'],
    [n.variacao(4.5), '+4,5%'], [n.variacao(0), '0%'], [n.variacao(5000), 'acima de 999%'],
    [n.duracao(0), '0 min'], [n.duracao(59.6), '1h'], [n.duracao(440), '7h20'], [n.duracao(86400), '1.440h'],
    [n.horas(31.5), '31,5 h'], [n.horas(19997.4), '19.997 h'], [n.dinheiro(1234.5).replace(/\s/g, ' '), 'R$ 1.234,50'],
  ].filter(([a, b]) => a !== b)
  ok(!extremos.length, `extremos de cada conta${extremos.length ? `: ${JSON.stringify(extremos)}` : ''}`)
  await vite.close()
}

async function tela(base) {
  const { chromium } = require('playwright')
  const { entrar } = require('./lib/entrar.cjs')
  const b = await chromium.launch()
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage()
  const espera = (ms = 500) => p.waitForTimeout(ms)
  const tabela = (nome) => p.evaluate((n) => JSON.parse(localStorage.getItem(`heild:banco:esc-andrade:${n}`) || '[]'), nome)
  const vigentes = async () => (await tabela('item_contrato')).filter((i) => i.contrato_id === 'ch-c1' && !i.vigente_ate && !i.arquivado_em).map((i) => i.valor)
  await entrar(p, base)
  const versao = async (valor) => {
    await p.goto(base + '#/financeiro/contratos?contrato=ch-c1')
    await espera(1500)
    if (!(await p.getByRole('button', { name: 'Criar nova versão' }).count())) await p.getByRole('button', { name: /Metalúrgica Andrade Ltda/ }).first().click()
    await p.getByRole('button', { name: 'Criar nova versão' }).click()
    await espera()
    const campo = p.getByLabel('Valor do item 3')
    const veio = await campo.inputValue()
    if (valor) await campo.fill(valor)
    await p.getByRole('button', { name: 'Ver o que muda' }).click()
    await espera()
    const muda = await p.getByRole('dialog').last().innerText()
    if (valor) await p.getByRole('button', { name: /Gravar versão/ }).click()
    else await p.keyboard.press('Escape')
    await espera(900)
    return { veio, muda }
  }
  await versao('2.300,55')
  ok((await vigentes()).includes(2300.55), 'contrato: "2.300,55" grava 2300,55')
  const { veio, muda } = await versao()
  ok(veio === '2300,55' && !/230\.055/.test(muda), `contrato: a nova versão abre com ${veio} e não acusa mudança de valor`)
  await p.goto(base + '#/financeiro/visao')
  await p.reload()
  await espera(1500)
  const juros = async () => (await tabela('politica_financeira'))[0].juros_mes
  await p.goto(base + '#/financeiro/cobranca')
  await espera(1500)
  await p.getByRole('button', { name: 'Configurar' }).first().click()
  await p.getByRole('menuitem', { name: /Política de inadimplência/ }).click()
  await espera(700)
  const editar = async (acao) => {
    await p.getByRole('button', { name: /^Juros ao mês/ }).click()
    await espera(300)
    await acao(p.locator('[data-radix-popper-content-wrapper] input').first())
    await p.keyboard.press('Enter')
    await espera(600)
  }
  await editar((c) => c.fill('1,5'))
  ok((await juros()) === 1.5, 'editar no lugar: "1,5" grava 1,5')
  await editar((c) => c.press('End'))
  ok((await juros()) === 1.5, `editar no lugar: abrir e confirmar sem mexer não muda o número (${await juros()})`)
  await b.close()
}

;(async () => {
  await conta()
  if (process.env.URL_APP) await tela(process.env.URL_APP).catch((e) => ok(false, `parou: ${e.message.split('\n')[0]}`))
  console.log(falhas ? `${falhas} ${falhas === 1 ? 'falha' : 'falhas'}` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})()

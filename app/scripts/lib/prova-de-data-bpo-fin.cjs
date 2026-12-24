// Prova de data do Financeiro e do BPO: o "hoje" da demonstração é 18/11/2026. Com o relógio do navegador em
// junho de 2027 nada pode mudar na tela (nenhum vencido novo, prazo negativo, lista vazia ou gráfico deslocado).
// Exporta a lista de rotas (para o prova-de-data.cjs da onda) e roda sozinho:
//   URL_APP=http://localhost:6100/ node scripts/lib/prova-de-data-bpo-fin.cjs
const rotasDeData = [
  ...['visao', 'contratos', 'cobranca', 'pagar', 'conciliacao', 'caixa', 'resultado'].map((a) => `#/financeiro/${a}`),
  ...['visao', 'carteira', 'fila', 'rotinas', 'aprovacoes', 'entregas', 'volume', 'rentabilidade', 'configuracao'].flatMap((a) => [`#/bpo/${a}?cliente=todos`, `#/bpo/${a}?cliente=c2`]),
]
/** As mesmas abas na frente "entre escritórios", dentro do contratante de exemplo. */
const rotasDeDataContratantes = ['visao', 'carteira', 'fila', 'rotinas', 'aprovacoes', 'entregas', 'volume', 'configuracao'].map((a) => `#/bpo/${a}`)

module.exports = { rotasDeData, rotasDeDataContratantes }

if (require.main === module) {
  const { chromium } = require('./navegador.cjs')
  const { entrar, espera } = require('./entrar.cjs')
  const base = process.env.URL_APP || 'http://localhost:6100/'
  const DIAS = ['2026-11-18T10:00:00-03:00', '2027-06-15T10:00:00-03:00']

  /** O texto de cada rota (com os valores dos campos e a geometria dos gráficos) num dia do relógio. */
  const lerNoDia = async (b, dia) => {
    const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage()
    p.setDefaultTimeout(20000)
    const erros = []
    p.on('pageerror', (e) => erros.push(e.message))
    await p.clock.setFixedTime(new Date(dia))
    await entrar(p, base)
    const telas = new Map()
    const ler = async (chave, rota) => {
      await p.goto(base + rota)
      await espera(p, 1100)
      telas.set(
        chave,
        await p.evaluate(() => {
          const m = document.querySelector('main')
          const campos = [...m.querySelectorAll('input, select, textarea')].map((e) => `[campo ${e.value}]`)
          const barras = [...m.querySelectorAll('[style*="height"], [style*="width"]')].map((e) => `[barra ${e.getAttribute('style')}]`)
          return [...m.innerText.split('\n').map((l) => l.trim()).filter(Boolean), ...campos, ...barras]
        }),
      )
    }
    for (const r of rotasDeData) await ler(r, r)
    await p.goto(base + '#/bpo/visao')
    await p.getByRole('radio', { name: 'Contratantes' }).first().click()
    await p.getByLabel('Contexto do BPO entre escritórios').selectOption('sb-alfa')
    for (const r of rotasDeDataContratantes) await ler(`${r} (contratante)`, r)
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
      console.log(`${igual ? 'ok   ' : 'FALHA'} ${rota}${igual ? '' : `\n        18/11/2026: ${sumiu.slice(0, 4).join(' | ')}\n        15/06/2027: ${surgiu.slice(0, 4).join(' | ')}`}`)
    }
    for (const e of [...hoje.erros, ...depois.erros]) falhas++, console.log(`FALHA erro de JavaScript: ${e}`)
    console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo')
    process.exit(falhas ? 1 : 0)
  })()
}

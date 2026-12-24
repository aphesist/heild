// Prova da regra "plural" do detector (scripts/lib/detector.cjs), numa página em branco: o que ela tem de acusar e o
// que tem de deixar passar, no texto corrido e no número com a legenda em elementos vizinhos.
//
// Uso: node scripts/prova-plural.cjs
const { chromium } = require('playwright')
const { detectar } = require('./lib/detector.cjs')
const { singulares } = require('./lib/singulares.cjs')

const p = (t) => `<p>${t}</p>`
const vizinhos = (n, t) => `<div style="display:flex;flex-direction:column"><span><span>${n}</span></span><span>${t}</span></div>`
const ACUSA = [
  p('1 dias'), p('São 1 decisão'), p('Ver 1 já tratado (lançados, anexados, descartados)'), p('Último em 18/11: 1 de 5 pastas casaram; falta aplicar.'),
  p('41 aceitos, 2 rejeitado'), p('0 decisão na carteira'), p('Aprovar o 1 cartão do Fiscal?'), p('Aprovar a 1 decisão?'), p('Lembrete ao 1 atrasado de Padaria'), p('Aprovou em lote a 1 sugestão do Raio-X'),
  p('3 conta(s)'), p('1 esperam você'), p('<strong>1</strong> guias geradas'),
  vizinhos(1, 'divergências'), vizinhos(1, 'precisam de decisão'), vizinhos(1, 'atrasadas ou em risco'), vizinhos(1, 'eventos a tratar'), vizinhos(1, 'casaram com clientes'), vizinhos(1, 'XMLs capturados em 11/2026'),
  vizinhos(1, 'conferidas, esperando lote'), vizinhos(2, 'divergência'), vizinhos(0, 'lançamento'), vizinhos(1, 'passaram da faixa contratada'), '<div><b>1</b> <span>recibos guardados</span></div>',
]
const PASSA = [
  p('1 dia'), p('É 1 decisão'), p('Ver 1 já tratado (lançado, anexado ou descartado)'), p('1 de 5 pastas casou'), p('3 de 5 pastas casaram'), p('41 aceitos, 2 rejeitados'), p('Aprovar o cartão do Fiscal?'),
  p('Cartas enviadas a 1 cliente'), p('Convite enviado a 1 pessoa'), p('a 1 dia do prazo'), p('1 mês'), p('1 lápis'), p('1 status'), p('1 bônus'), p('1 país'), p('Lote 4 enviado'), p('competência 11 fechada'), p('R$ 1,00 pagos'),
  p('às 14:02, 2 pessoas'), p('dia 30 vence'), p('1 clique'), p('de 1 a 3 dias'), p('2 para hoje'), p('novembro de 2026 fechado'),
  vizinhos(1, 'divergência'), vizinhos(2, 'divergências'), vizinhos(1, 'sem cliente'), vizinhos(1, 'com o BPO ativo'), vizinhos(1, 'Dados da empresa'), vizinhos('12', 'em implantação'), vizinhos(1, 'para conferir'),
  '<table><tr><td>1</td><td>contratos ativos</td></tr></table>',
]
;(async () => {
  const navegador = await chromium.launch()
  const pagina = await navegador.newPage({ viewport: { width: 1000, height: 800 } })
  let falhas = 0
  for (const [lista, deve] of [[ACUSA, true], [PASSA, false]])
    for (const html of lista) {
      await pagina.setContent(`<body style="font:16px sans-serif">${html}</body>`)
      const achou = (await pagina.evaluate(detectar, { singulares: singulares() })).filter((a) => a.regra === 'plural')
      const certo = !!achou.length === deve
      if (!certo) falhas++
      console.log(`${certo ? 'ok   ' : 'FALHA'} ${deve ? 'acusa' : 'passa'}: ${html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}${certo ? '' : ` ${JSON.stringify(achou.map((a) => a.detalhe))}`}`)
    }
  await navegador.close()
  console.log(falhas ? `${falhas} falha(s)` : 'tudo certo') // plural: saída de script
  process.exit(falhas ? 1 : 0)
})()

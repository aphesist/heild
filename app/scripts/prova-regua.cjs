// A régua mede a tela parada: nada se acusa no meio de uma entrada, e o defeito que fica continua a ser acusado.
// Páginas mínimas, sem o app: item que chega à lista viva, widget que a grade acomoda um quadro depois, entrada por animação.
//
// Uso: node scripts/prova-regua.cjs
const { chromium } = require('./lib/navegador.cjs')
const { assentar, medirParado } = require('./lib/medir-parado.cjs')

const casca = (corpo, script = '') => `<!doctype html><style>body{margin:0;font:16px sans-serif;background:#fff;color:#111}.g{display:grid;grid-auto-rows:4px;width:400px}.w{align-self:start}li{padding:4px 0}</style><main><h1>Prova</h1>${corpo}</main><script>${script}</script>`
const linhas = (n, texto = (i) => `Evento ${i}`) => Array.from({ length: n }, (_, i) => `<li>${texto(i)}</li>`).join('')
// A grade de widgets do app: linhas de 4px, e cada widget ocupa quantas a sua altura pede, depois de medido.
const DOIS = (vao) => `<div class="g"><article class="w" id="a" aria-label="Linha do tempo" style="grid-row:span ${vao}"><ol id="l">${linhas(5)}</ol></article><article class="w" id="b" aria-label="Time agora" style="grid-row:span 30"><p>Fiscal trabalhando</p><p>Contábil parado</p></article></div>`
const VAO = 48

/** [nome, página, regra que se espera (ou null), marca o começo da entrada] */
const casos = [
  ['widgets lado a lado, parados', casca(DOIS(VAO)), null],
  ['um widget por cima do outro, parado', casca(DOIS(20)), 'sobreposicao'],
  // A lista cresce e a grade só empurra o de baixo depois: por um instante os dois se cobrem.
  ['item que chega à linha do tempo enquanto a régua mede', casca(DOIS(VAO), `
    let n = 0, vao = 48
    const chega = () => { l.insertAdjacentHTML('afterbegin', '<li>Chegou ' + n + '</li><li>e mais um</li>'); setTimeout(() => { a.style.gridRow = 'span ' + (vao += 14) }, 30); if (++n < 20) setTimeout(chega, 50) }
    chega()`), null],
  ['widget que entra por animação, vindo de cima do outro', casca(DOIS(VAO), `b.animate([{ transform: 'translateY(-200px)' }, { transform: 'none' }], { duration: 900 })`), null],
  ['widget que entra por mola, sem animação do navegador', casca(DOIS(VAO), `const t0 = performance.now(); const q = () => { const k = Math.min(1, (performance.now() - t0) / 900); b.style.transform = 'translateY(' + -200 * (1 - k) + 'px)'; if (k < 1) requestAnimationFrame(q) }; q()`), null],
  // Trabalhos de mesmo nome que terminam: a linha nova entra em cima, a mais antiga sai embaixo.
  ['linha do tempo viva, com linhas de mesmo texto', casca(`<ol id="l">${linhas(6, () => 'Terminou: Capturar as notas')}</ol>`, `let n = 0; const q = () => { l.insertAdjacentHTML('afterbegin', '<li>Terminou: Capturar as notas</li>'); l.lastElementChild.remove(); if (++n < 60) requestAnimationFrame(q) }; q()`), null],
  ['rodapé que entra e sai sem parar', casca(`<ol>${linhas(4)}</ol><div id="r"></div>`, `let n = 0; setInterval(() => { if (n++ % 2) r.replaceChildren(); else r.innerHTML = '<button style="min-height:44px">Ver tudo</button>' }, 16)`), 'pisca'],
  // O zero que sobra de uma condição do React vem sozinho no nó; a contagem escrita traz o espaço que a liga à palavra.
  ['zero solto entre dois elementos', casca('<p><b>Itaú</b>0<b>Bradesco</b></p>'), 'dado-cru'],
  ['zero solto antes de um elemento', casca('<p>0<b>NFS-e</b></p>'), 'dado-cru'],
  ['contagem zero antes de uma sigla que não quebra', casca('<p>1 serviço, <span>0 <span style="white-space:nowrap">NFS-e</span></span></p>'), null],
]

;(async () => {
  const b = await chromium.launch()
  let falhas = 0
  for (const [nome, pagina, espera] of casos) {
    // Cinco vezes cada: o que se prova é que o instante da medida não muda a resposta.
    const vistos = []
    for (let i = 0; i < 5; i++) {
      const p = await (await b.newContext({ viewport: { width: 1024, height: 768 } })).newPage()
      await p.setContent(pagina)
      if (!/enquanto a régua mede/.test(nome)) await assentar(p)
      const achados = (await medirParado(p, {})).filter((a) => ['sobreposicao', 'pisca', 'dado-cru'].includes(a.regra))
      vistos.push([...new Set(achados.map((a) => a.regra))].join('+') || 'nada')
      await p.context().close()
    }
    const certo = vistos.every((v) => v === (espera ?? 'nada'))
    if (!certo) falhas++
    console.log(`${certo ? 'ok   ' : 'FALHA'} ${nome}: ${espera ? `acusa ${espera}` : 'não acusa'}${certo ? '' : ` (deu ${vistos.join(', ')})`}`)
  }
  await b.close()
  console.log(falhas ? `${falhas} ${falhas === 1 ? 'falha' : 'falhas'}` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})()

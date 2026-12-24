// A medida com a tela parada, usada pela régua (ui-lab-qa.cjs) e provada em prova-regua.cjs.
const { detectar } = require('./detector.cjs')
const SINGULARES = require('./singulares.cjs').singulares()
const siglas = require('../../src/lib/siglas.json')

const espera = (p, ms) => p.waitForTimeout(ms)

/** Onde está cada peça que entra, sai ou se acomoda: widget, linha de lista e de tabela, gaveta e aviso. Roda na página. */
function lugares() {
  return [...document.querySelectorAll('article, li, tr, [role=dialog], [aria-live] > div')]
    .map((e) => {
      const r = e.getBoundingClientRect()
      return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)},${getComputedStyle(e).opacity}`
    })
    .join(';')
}

/**
 * Espera a tela parar: as transições e animações que têm fim (troca de tema, entrada de item), e as peças que entram por mola
 * ou são acomodadas pela grade depois de medir (nada disso é transição de CSS). Parada é a que não muda por 100 ms; espera até 3 s.
 */
async function assentar(p) {
  await p
    .evaluate(() =>
      Promise.race([
        Promise.all(
          document
            .getAnimations()
            // As animações de enfeite, sem fim ou longas (orbe), não seguram a régua.
            .filter((a) => (typeof CSSTransition !== 'undefined' && a instanceof CSSTransition) || a.effect?.getComputedTiming().endTime <= 1500)
            .map((a) => a.finished.catch(() => {})),
        ),
        new Promise((r) => setTimeout(r, 1600)),
      ]),
    )
    .catch(() => {})
  const fim = Date.now() + 3000
  for (let antes = await p.evaluate(lugares).catch(() => ''); Date.now() < fim; ) {
    await espera(p, 100)
    const agora = await p.evaluate(lugares).catch(() => '')
    if (agora === antes) return
    antes = agora
  }
}

/**
 * Com a tela parada, nada entra e sai do lugar sozinho. Conta, em doze quadros (um segundo inteiro, sessenta, em um
 * caso de cada widget e largura, para a alternância lenta), quantas vezes a MESMA peça (o mesmo elemento, ou outro
 * com o mesmo nome) entrou e saiu do mesmo lugar: duas idas e voltas são uma conta que se desfaz a si mesma ("Ver
 * tudo" que entra, encolhe o corpo, faz caber e sai). Uma foto só pega isso por sorte: cai na metade boa. Lista ao
 * vivo que ganha uma linha nova e perde a mais antiga não pisca: são peças diferentes.
 */
async function pisca(quadros) {
  const contas = new Map()
  const rotulo = (e) => (e ? `${e.tagName ?? ''} ${e.getAttribute?.('aria-label') ?? ''} ${(e.textContent ?? '').trim()}` : '')
  const mo = new MutationObserver((l) => {
    for (const { target, addedNodes, removedNodes, previousSibling } of l) {
      const pecas = contas.get(target) ?? new Map()
      contas.set(target, pecas)
      const contar = (nos, qual) => {
        for (const n of nos) {
          if (n.nodeType !== 1) continue
          // Uma conta para o elemento e outra para o nome dele no mesmo lugar (depois do mesmo vizinho): o React pode pôr de volta
          // outro elemento igual. Duas linhas de mesmo texto, a nova em cima e a antiga que sai embaixo, são peças diferentes.
          const assinatura = `${rotulo(n)} depois de ${rotulo(previousSibling)}`
          for (const qualPeca of [n, assinatura]) {
            const c = pecas.get(qualPeca) ?? { pos: 0, tirou: 0, peca: n }
            c[qual]++
            pecas.set(qualPeca, c)
          }
        }
      }
      contar(removedNodes, 'tirou')
      contar(addedNodes, 'pos')
    }
  })
  mo.observe(document.body, { childList: true, subtree: true })
  // A medida que depende do que ela mesma mostra também vai e volta: a altura da área que recua, da lista com
  // rodapé, do card, e a letra do número que encolhe. Guarda o tamanho de cada uma a cada quadro.
  const medidos = [...document.querySelectorAll('[data-area-rolagem], article, [data-conta-lista], [style*="font-size"], [style*="height"]')].slice(0, 1500)
  const tamanhos = medidos.map(() => [])
  for (let i = 0; i < quadros; i++) {
    await new Promise((r) => requestAnimationFrame(() => r()))
    medidos.forEach((el, k) => tamanhos[k].push(`${el.offsetWidth}x${el.offsetHeight}`))
  }
  mo.disconnect()
  /** Voltou a um tamanho que já tinha deixado, duas vezes ou mais: não é animação que chega ao fim. */
  const vaiEVolta = (xs) => xs.filter((x, i) => i > 1 && x !== xs[i - 1] && xs.slice(0, i - 1).includes(x)).length >= 2
  const nome = (e) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 50)}"`
  const caixaDe = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) }
  // Só o de dentro: quem está em volta muda junto.
  const tremendo = medidos.filter((_, k) => vaiEVolta(tamanhos[k]))
  const medidas = tremendo.filter((el) => !tremendo.some((o) => o !== el && el.contains(o))).map((el) => ({ regra: 'pisca', detalhe: `${nome(el)} muda de tamanho sem parar (${[...new Set(tamanhos[medidos.indexOf(el)])].join(' e ')} em 12 quadros)`, caixa: caixaDe(el) }))
  return medidas.concat([...contas].flatMap(([alvo, pecas]) => [...new Set(pecas.values())].filter((c) => c.pos >= 2 && c.tirou >= 2).slice(0, 1).map((c) => [alvo, c])).map(([alvo, c]) => {
    return { regra: 'pisca', detalhe: `${nome(c.peca)} entra e sai sem parar em ${nome(alvo)} (${c.pos} e ${c.tirou} vezes em ${quadros} quadros)`, caixa: caixaDe(alvo) }
  }))
}

/**
 * Mede com a tela parada. A tela é viva: um item pode chegar à linha do tempo, ou um aviso entrar, entre a espera e a medida. Se
 * alguma peça mudou de lugar enquanto se media, a medida não vale: espera a entrada acabar e mede de novo, até quatro vezes. Nada
 * é descartado por ter aparecido uma vez só: o que se devolve é sempre a medida inteira de uma tela que não se mexeu (ou a última).
 */
async function medirParado(p, extras) {
  const opcoes = { ...extras, singulares: SINGULARES, siglas }
  const piscando = await p.evaluate(pisca, extras.quadros ?? 12)
  let achados
  for (let i = 0; i < 4; i++) {
    const antes = await p.evaluate(lugares)
    achados = await p.evaluate(detectar, opcoes)
    // Dois quadros: a grade só acomoda o widget que cresceu depois de medi-lo.
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    if ((await p.evaluate(lugares)) === antes) break
    await assentar(p)
  }
  return [...achados, ...piscando]
}

module.exports = { assentar, pisca, medirParado }

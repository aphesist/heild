/**
 * Medida do esmaecido das áreas de rolagem (regra do design system: conteúdo
 * que rola nunca some atrás de uma borda sólida). O CSS (index.css) já esmaece
 * com animação guiada por rolagem onde o navegador tem; esta medida roda sempre
 * (há navegadores que dizem ter a animação e não aplicam, e o Safari de alguns
 * iPhones não tem) e passa ao CSS:
 *   --esmaecer-js-topo / --esmaecer-js-fim   quanto o topo e o fim esmaecem;
 *   --esmaecer-esquerda / --esmaecer-direita  o mesmo nas faixas que rolam de lado;
 *   --esmaecer-inicio  a altura do cabeçalho fixo ([data-cabecalho-fixo]) quando
 *                      ele está preso no topo da área: o esmaecido começa abaixo
 *                      dele, e a primeira linha não é cortada seca sob o cabeçalho.
 * A primitiva <AreaRolagem> também chama `medirAreaRolagem` quando muda de tamanho.
 */
const SELETOR_VERTICAL = '.area-rolagem, .area-rolagem-dupla, .area-rolagem-ambos'
const SELETOR_LADOS = '.esmaecer-lados, .area-rolagem-ambos'
const LADO = 24
const MAX = 44
const FAIXA = 60

function medirLados(el: HTMLElement) {
  const esquerda = el.scrollLeft
  const direita = el.scrollWidth - el.clientWidth - el.scrollLeft
  el.style.setProperty('--esmaecer-esquerda', `${Math.min(Math.max(esquerda, 0), LADO)}px`)
  el.style.setProperty('--esmaecer-direita', `${Math.min(Math.max(direita, 0), LADO)}px`)
}

/** Cabeçalho fixo desta área (não de uma área de dentro). */
function cabecalhoFixo(el: HTMLElement): HTMLElement | null {
  for (const c of el.querySelectorAll<HTMLElement>('[data-cabecalho-fixo]')) {
    const dono = c.parentElement?.closest(SELETOR_VERTICAL)
    if (dono === el) return c
  }
  return null
}

function medirVertical(el: HTMLElement) {
  const acima = el.scrollTop
  const abaixo = el.scrollHeight - el.clientHeight - el.scrollTop
  el.style.setProperty('--esmaecer-js-topo', `${(Math.min(Math.max(acima, 0), FAIXA) / FAIXA) * MAX}px`)
  el.style.setProperty('--esmaecer-js-fim', `${(Math.min(Math.max(abaixo, 0), FAIXA) / FAIXA) * MAX}px`)
  const cab = cabecalhoFixo(el)
  let inicio = 0
  if (cab) {
    const topoArea = el.getBoundingClientRect().top + el.clientTop
    const b = cab.getBoundingClientRect()
    // Preso no topo (sticky) ou já no topo: o esmaecido começa embaixo dele.
    if (Math.abs(b.top - topoArea) < 2) inicio = b.height
  }
  el.style.setProperty('--esmaecer-inicio', `${inicio}px`)
}

/** Mede uma área agora (a primitiva chama quando ela ou o conteúdo mudam de tamanho). */
export function medirAreaRolagem(el: HTMLElement) {
  if (el.matches(SELETOR_VERTICAL)) medirVertical(el)
  if (el.matches(SELETOR_LADOS)) medirLados(el)
}

/** O que conta como linha de uma lista que rola. */
const LINHA = 'li, tr, .linha-colunas, [data-linha-lista]'

/** As linhas de texto que se veem dentro de um item (o texto só para leitor de tela não conta). */
function textosDe(item: Element) {
  const caixas: DOMRect[] = []
  const nos = document.createTreeWalker(item, NodeFilter.SHOW_TEXT)
  const faixa = document.createRange()
  while (nos.nextNode()) {
    if (!nos.currentNode.textContent?.trim()) continue
    faixa.selectNodeContents(nos.currentNode)
    for (const r of faixa.getClientRects()) if (r.width > 2 && r.height > 6) caixas.push(r)
  }
  return caixas
}

/**
 * O corte de uma lista cai sempre sobre um texto, nunca no respiro entre duas
 * linhas: a área recua até o último texto que cabe, e ele some no esmaecido.
 * Sem isso, N linhas inteiras parecem a lista toda. Vale para lista dentro da
 * página (não para a página, a gaveta alta nem a conversa, que abre no fim).
 * `data-recuo` marca a área recuada, para quem mede se o conteúdo cabe.
 */
export function recuarCorte(el: HTMLElement) {
  if (!el.matches('.area-rolagem-dupla, .area-rolagem-ambos') || el.tagName === 'MAIN' || el.matches('[role=log], [data-conversa], [data-sem-recuo]')) return
  const rolado = el.scrollTop
  if (el.dataset.recuo) {
    el.style.maxHeight = ''
    el.style.marginBottom = ''
    delete el.dataset.recuo
  }
  const altura = el.offsetHeight
  if (!altura || el.scrollHeight <= el.clientHeight + 4 || altura >= window.innerHeight * 0.8 || !el.querySelector(LINHA)) return
  const topo = el.getBoundingClientRect().top - rolado
  // Com menos de 60px escondidos o esmaecido encolhe e cai no respiro: o corte fica antes disso.
  const limite = Math.min(altura, el.scrollHeight - FAIXA)
  let corte = 0
  let jaCorta = false
  const olhar = (caixas: DOMRect[]) => {
    for (const r of caixas) {
      const y = r.top + r.height * 0.9 - topo
      // Já há um texto na metade de baixo do esmaecido: ele some à vista, não precisa recuar.
      if (limite === altura && Math.min(r.bottom - topo, altura - 4) - Math.max(r.top - topo, altura - MAX / 2) >= 6) jaCorta = true
      if (y <= limite && y > corte) corte = y
    }
  }
  for (const linha of el.querySelectorAll(LINHA)) {
    const b = linha.getBoundingClientRect()
    if (b.top - topo > limite || b.bottom - topo < limite - 2 * FAIXA) continue
    olhar(textosDe(linha))
  }
  // Nenhuma linha perto do corte (ele caiu entre um formulário e o título da lista): vale o texto mais próximo.
  if (!corte && !jaCorta) {
    olhar(textosDe(el))
    if (corte < limite - 2 * FAIXA) corte = 0
  }
  // Sem texto perto do corte (linha muito alta, gráfico), fica como está.
  if (!jaCorta && corte && altura - corte > 1 && corte > altura / 2) {
    const pai = el.nextElementSibling && el.parentElement
    const alturaPai = pai && pai.offsetHeight
    el.style.maxHeight = `${corte}px`
    el.dataset.recuo = String(Math.round(altura - corte))
    // O pai não encolheu junto (coluna de altura fixa): o que vem embaixo, rodapé ou legenda, fica onde estava.
    if (pai && Math.abs(pai.offsetHeight - alturaPai!) < 1) el.style.marginBottom = `${parseFloat(getComputedStyle(el).marginBottom) + altura - corte}px`
  }
  if (el.scrollTop !== rolado) el.scrollTo({ top: rolado, behavior: 'instant' })
}

/**
 * Mede com as áreas inteiras: o recuo do corte sai da raiz e de tudo dentro
 * dela, e volta depois. Quem decide altura (a grade, o "Ver tudo" do widget)
 * mede assim; senão a altura depende do recuo, o recuo da altura, e a tela se
 * redesenha até quebrar.
 */
export function semRecuo<T>(raiz: HTMLElement, medir: () => T): T {
  const areas = [...raiz.querySelectorAll<HTMLElement>('[data-recuo]')]
  if (raiz.dataset.recuo) areas.push(raiz)
  const antes = areas.map((a) => ({ altura: a.style.maxHeight, margem: a.style.marginBottom, rolado: a.scrollTop }))
  areas.forEach((a) => {
    a.style.maxHeight = ''
    a.style.marginBottom = ''
  })
  try {
    return medir()
  } finally {
    areas.forEach((a, i) => {
      a.style.maxHeight = antes[i].altura
      a.style.marginBottom = antes[i].margem
      if (a.scrollTop !== antes[i].rolado) a.scrollTo({ top: antes[i].rolado, behavior: 'instant' })
    })
  }
}

let instalado = false

export function instalarEsmaecerRolagem() {
  if (typeof window === 'undefined' || instalado) return
  instalado = true
  // Rolar: mede só a área que rolou.
  document.addEventListener(
    'scroll',
    (e) => {
      const el = e.target
      if (el instanceof HTMLElement) medirAreaRolagem(el)
    },
    { capture: true, passive: true },
  )
  // Conteúdo que chega ou muda de tamanho (mensagens novas, troca de aba): mede todas, com folga.
  const todas = () => {
    document.querySelectorAll<HTMLElement>(SELETOR_VERTICAL).forEach(medirVertical)
    document.querySelectorAll<HTMLElement>(SELETOR_LADOS).forEach(medirLados)
  }
  let pendente = 0
  const agendar = () => {
    if (pendente) return
    pendente = window.setTimeout(() => {
      pendente = 0
      todas()
    }, 120)
  }
  new MutationObserver(agendar).observe(document.body, { childList: true, subtree: true, characterData: true })
  window.addEventListener('resize', agendar, { passive: true })
  agendar()
}

// Detector de defeitos de interface (UI Lab e telas reais). A função `detectar`
// roda dentro da página (page.evaluate) e devolve os achados por regra:
//   texto-cortado          texto cortado sem reticências, ou com reticências e sem título
//   sobreposicao           dois irmãos que se cobrem (inclui o conteúdo que vaza para o vizinho)
//   rolagem-sem-esmaecido  área que rola sem a máscara de esmaecer (ou com a máscara parada, ou esmaecendo o vazio entre duas linhas)
//   rolagem-lateral        a página rola de lado, ou o conteúdo é mais largo que a área e some
//   toque                  alvo de toque menor que 44px (só nas larguras com toque)
//   dado-cru               id, undefined, NaN ou separador dobrado ("· ·") à vista
//   casas-demais           porcentagem com mais de três casas ("33,333333%"): conta que ninguém arredondou
//   sem-centavos           valor em reais sem os centavos fora de resumo (`data-resumo`), de gráfico
//   resumo-com-acao        botão, campo, cartão ou linha de conta dentro de `data-resumo`
//   contraste              texto abaixo do AA (4,5:1; 3:1 no texto grande)
//   vao                    widget com mais da metade vazia, célula vazia no meio da grade, card vazio
//   fora-do-card           texto, botão ou selo que passa da borda do card
//   dado-some              data ou valor que a linha tem e o CSS esconde nesta largura, sem repetir em outro lugar
//   lista-sem-teto         mais de 60 linhas de uma vez esticando a página, ou mais de 12 num card do app do cliente, sem "Ver todos (N)" nem rolagem própria
//   plural                 "(s)" em texto visível; "1" com plural ("1 dias", "São 1"), número de 2 em diante ou 0 com singular
//                          ("2 rejeitado"), artigo com "1" ("o 1 cartão"); lê também o número e a legenda em elementos vizinhos
//   milhar                 inteiro de quatro algarismos ou mais sem o ponto ("2466 lançamentos"); ano, documento e código ficam de fora
//   botao-editar           botão "Editar" numa tela: o valor se edita no lugar, a ficha se "abre"
//   corte-livre            `data-corte-livre` fora de prévia de mensagem (só `data-corte-livre="mensagem"` vale)
//   texto-espremido        numa linha flex, o texto vira coluna estreita enquanto os vizinhos ficam inteiros
// Cada achado: { regra, detalhe, caixa: [x, y, largura, altura] }.

/* eslint-disable */
function detectar(opcoes) {
  const toque = !!(opcoes && opcoes.toque)
  const W = window.innerWidth
  const H = window.innerHeight
  const achados = []
  const vistos = new Set()
  const add = (regra, detalhe, el) => {
    const k = regra + '|' + detalhe
    if (vistos.has(k)) return
    vistos.add(k)
    const b = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null
    achados.push({ regra, detalhe, caixa: b ? [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)] : null })
  }
  const cls = (el) => (typeof el.className === 'string' ? el.className : el.className && el.className.baseVal) || ''
  const desc = (el) => {
    const t = (el.innerText || el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50)
    const c = cls(el).split(' ').filter(Boolean).slice(0, 3).join('.')
    return `${el.tagName.toLowerCase()}${c ? '.' + c : ''} "${t}"`
  }
  const estilos = new Map()
  const cs = (el) => {
    let s = estilos.get(el)
    if (!s) estilos.set(el, (s = getComputedStyle(el)))
    return s
  }
  const corta = (el) => !/visible/.test(cs(el).overflowX) || !/visible/.test(cs(el).overflowY)
  const rola = (el) => /(auto|scroll)/.test(cs(el).overflowY) || /(auto|scroll)/.test(cs(el).overflowX)
  const decorativo = (el) => !!el.closest('svg, orb-avatar, heild-logo, canvas, .sr-only')
  // Visível de verdade: tem caixa, não está escondido e não foi rolado para fora de quem o corta.
  const visivel = (el) => {
    const b = el.getBoundingClientRect()
    if (b.width < 1 || b.height < 1) return false
    // Fora da tela pelos lados (gaveta fechada, empurrada para fora): não aparece.
    if (b.right <= 0 || b.left >= window.innerWidth) return false
    const s = cs(el)
    if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity) < 0.05) return false
    // Conteúdo de <details> fechado tem caixa, mas não aparece: não cobre nem vaza.
    const fechado = el.closest('details:not([open])')
    if (fechado && el !== fechado && !el.closest('summary')) return false
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const sa = cs(a)
      if (sa.display === 'none' || parseFloat(sa.opacity) < 0.05) return false
      if (corta(a)) {
        const ab = a.getBoundingClientRect()
        if (b.right <= ab.left + 1 || b.left >= ab.right - 1 || b.bottom <= ab.top + 1 || b.top >= ab.bottom - 1) return false
      }
    }
    return true
  }
  const ehCard = (el) => {
    const s = cs(el)
    const raio = parseFloat(s.borderTopLeftRadius) || 0
    const fundo = s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent'
    return raio >= 12 && (fundo || s.boxShadow !== 'none') && el.getBoundingClientRect().width > 120
  }
  const todos = [...document.body.querySelectorAll('*')].filter((el) => !decorativo(el))
  const comTexto = todos.filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
  const caixaTexto = (el) => {
    const r = document.createRange()
    let l = Infinity
    let rt = -Infinity
    let t = Infinity
    let bt = -Infinity
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue
      r.selectNodeContents(n)
      for (const q of r.getClientRects()) {
        if (!q.width) continue
        l = Math.min(l, q.left)
        rt = Math.max(rt, q.right)
        t = Math.min(t, q.top)
        bt = Math.max(bt, q.bottom)
      }
    }
    return rt === -Infinity ? null : { left: l, right: rt, top: t, bottom: bt }
  }
  const temTitulo = (el) => {
    for (let a = el, i = 0; a && i < 5; a = a.parentElement, i++) if (a.getAttribute('title') || a.getAttribute('aria-label')) return true
    return false
  }
  const reticencias = (el) => {
    const s = cs(el)
    return s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none')
  }

  // 1. Texto cortado e texto fora do card.
  for (const el of comTexto) {
    if (!visivel(el)) continue
    const s = cs(el)
    // a) o próprio elemento corta o texto
    if (corta(el) && !rola(el)) {
      const cortaLado = el.scrollWidth > el.clientWidth + 1
      const cortaBaixo = el.scrollHeight > el.clientHeight + 2 && s.webkitLineClamp && s.webkitLineClamp !== 'none'
      if (cortaLado || cortaBaixo) {
        if (!reticencias(el)) add('texto-cortado', `cortado sem reticências: ${desc(el)}`, el)
        // Com o título automático instalado (src/lib/titulo-automatico.ts), o texto inteiro aparece ao apontar.
        else if (!temTitulo(el) && document.documentElement.dataset.tituloAutomatico !== '1') add('texto-cortado', `com reticências e sem título: ${desc(el)}`, el)
        continue
      }
    }
    // b) um ancestral corta (sem rolar) ou o texto passa da borda do card
    const tb = caixaTexto(el)
    if (!tb) continue
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const ab = a.getBoundingClientRect()
      const passa = tb.right > ab.right + 2 || tb.left < ab.left - 2
      if (corta(a)) {
        if (passa && !rola(a) && !reticencias(a)) add('texto-cortado', `cortado pela caixa de fora: ${desc(el)}`, el)
        break
      }
      if (ehCard(a)) {
        if (passa) add('fora-do-card', `texto ${Math.round(Math.max(tb.right - ab.right, ab.left - tb.left))}px fora do card: ${desc(el)}`, el)
        break
      }
    }
    if (tb.right > W + 1 || tb.left < -1) {
      let cortado = false
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) if (corta(a)) cortado = true
      if (!cortado) add('fora-do-card', `texto fora da tela: ${desc(el)}`, el)
    }
  }
  // Texto espremido: numa linha flex, o texto vira uma coluna estreita (três linhas ou mais em menos de 7em)
  // enquanto os vizinhos ficam inteiros; o certo é os vizinhos descerem de linha.
  // Em qualquer arranjo (grade ou botão), quatro linhas ou mais em menos de 4em é uma letra ou sílaba por linha.
  const linhasDe = (el) => {
    const r = document.createRange()
    const topos = new Set()
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue
      r.selectNodeContents(n)
      for (const q of r.getClientRects()) if (q.width > 1) topos.add(Math.round(q.top))
    }
    return topos.size
  }
  for (const el of comTexto) {
    if (!visivel(el)) continue
    const n = linhasDe(el)
    const w = el.getBoundingClientRect().width
    if (n >= 4 && (w < (parseFloat(cs(el).fontSize) || 14) * 4 || n * 3 > (el.innerText || '').trim().length)) {
      add('texto-espremido', `${n} linhas em ${Math.round(w)}px: ${desc(el)}`, el)
      continue
    }
    const pai = el.closest('div, li, section, article, header, footer, button, label, a')
    const linha = pai && pai.parentElement
    if (!linha) continue
    const sl = cs(linha)
    if (!/flex/.test(sl.display) || /column/.test(sl.flexDirection) || linha.children.length < 2) continue
    const r = document.createRange()
    const topos = new Set()
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue
      r.selectNodeContents(n)
      for (const q of r.getClientRects()) if (q.width > 1) topos.add(Math.round(q.top))
    }
    const largura = el.getBoundingClientRect().width
    const em = parseFloat(cs(el).fontSize) || 14
    if (topos.size >= 3 && largura < em * 7 && (el.textContent || '').trim().split(/\s+/).length >= 3) add('texto-espremido', `${topos.size} linhas em ${Math.round(largura)}px: ${desc(el)}`, el)
  }

  // As siglas com hífen (src/lib/siglas.json) são uma palavra só: "NF-" e "e" em duas linhas é defeito.
  const siglas = (opcoes && opcoes.siglas) || []
  const INTEIRAS = new RegExp(`${siglas.length ? `(?<![\\p{L}\\d-])(?:${siglas.join('|')})s?(?![\\p{L}\\d])|` : ''}\\p{Lu}{2,4}-\\d{2,4}(?!\\d)|\\d[\\d.,]*\\d|\\p{L}{2,}`, 'gu')
  // Partido no meio: um número ("119980" e "0 min"), uma palavra ("co", "ncl", "uir") ou um código ("FIS-" e "019") cai em duas linhas.
  for (const el of comTexto) {
    if (!visivel(el)) continue
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue
      const r = document.createRange()
      const linhasDe = (de, ate) => {
        r.setStart(n, de)
        r.setEnd(n, ate)
        return new Set([...r.getClientRects()].filter((q) => q.width > 1).map((q) => Math.round(q.top))).size
      }
      if (linhasDe(0, n.length) < 2) continue
      // Sequência sem espaço muito comprida (chave de nota, linha digitável, endereço) quebra de propósito.
      // Conta no texto do elemento inteiro: o valor e a sigla que não quebram ficam num nó à parte e a dividem.
      r.setStart(el, 0)
      r.setEnd(n, 0)
      const antes = r.toString().length
      const compridas = [...el.textContent.matchAll(/\S{25,}/g)].map((m) => [m.index - antes, m.index + m[0].length - antes])
      for (const m of n.textContent.matchAll(INTEIRAS)) {
        if (m[0].length > 18 || compridas.some(([de, ate]) => m.index >= de && m.index < ate)) continue
        const linhas = linhasDe(m.index, m.index + m[0].length)
        // Valor no meio de uma frase e mais largo que a coluna inteira: não há linha em que caiba.
        const largo = [...r.getClientRects()].reduce((t, q) => t + q.width, 0) > el.getBoundingClientRect().width
        const frase = (cs(el).display === 'inline-block' ? el.parentElement : el).textContent
        if (largo && m[0].length > 12 && frase.trim().split(/\s+/).length > 3) continue
        if (linhas > 1) add('texto-espremido', `"${m[0]}" partido em ${linhas} linhas: ${desc(el)}`, el)
      }
    }
  }

  // Corte que esconde dado: nome, empresa e e-mail podem terminar em reticências; data, hora, prazo e valor, nunca.
  const TETO_DA_PAGINA = 60
  const TETO_DO_CARD = 12
  const DADO = /(?<![\d.\/])\d{1,2}\/\d{2,4}(?:\/\d{2,4})?|\d{1,2}:\d{2}|\d{1,2}h(?:\d{2})?(?![\p{L}\d])|R\$\s?[\d.,]*\d|\d[\d.,]*\s?%/gu
  for (const el of todos) {
    const s = cs(el)
    const linhas = s.webkitLineClamp && s.webkitLineClamp !== 'none'
    const umaLinha = s.textOverflow === 'ellipsis' && s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1
    if (!umaLinha && !(linhas && el.scrollHeight > el.clientHeight + 2)) continue
    // Prévia de mensagem é texto livre, que a pessoa abre para ler: `data-corte-livre="mensagem"`. Só ela.
    if (el.closest('[data-corte-livre="mensagem"]') || !visivel(el)) continue
    const b = el.getBoundingClientRect()
    // As reticências ocupam o fim da linha: o que passa dali também some.
    const fim = b.right - parseFloat(s.paddingRight) - (umaLinha ? parseFloat(s.fontSize) * 0.6 : 0)
    const nos = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const r = document.createRange()
    let visto = ''
    let escondido = ''
    while (nos.nextNode()) {
      const n = nos.currentNode
      if (n.parentElement.closest('.sr-only')) continue
      for (const m of n.textContent.matchAll(/\S+/g)) {
        // Sequência sem espaço muito comprida não é dado que se lê (chave de nota, endereço).
        if (m[0].length > 24) continue
        r.setStart(n, m.index)
        r.setEnd(n, m.index + m[0].length)
        const q = r.getBoundingClientRect()
        if (umaLinha ? q.right > fim : q.bottom > b.bottom + 2) escondido += m[0] + ' '
        else visto += m[0] + ' '
      }
    }
    const dados = escondido.match(DADO)
    if (dados) add('corte-esconde-dado', `"${dados.slice(0, 2).join('", "')}" some no corte: ${desc(el)}`, el)
    // Quantidade no fim ("Carteira · 146"): cortada, vira outro número ("Carteira · 1…").
    else if (/·\s*\d+\s*$/.test(el.textContent) && /\d\s*$/.test(escondido)) add('corte-esconde-dado', `o corte esconde a quantidade "${el.textContent.trim().split(' ').pop()}": ${desc(el)}`, el)
    else if (escondido && /(?:^|\s)(até|às|desde)\s*$/i.test(visto)) add('corte-esconde-dado', `o corte cai depois de "${visto.trim().split(' ').pop()}": ${desc(el)}`, el)
  }

  // Botões, selos e campos que passam da borda do card.
  for (const el of document.body.querySelectorAll('button, a[href], input, select, textarea, [data-slot="badge"], img')) {
    if (decorativo(el) || !visivel(el)) continue
    if (/(absolute|fixed)/.test(cs(el).position)) continue
    const b = el.getBoundingClientRect()
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      if (corta(a)) break
      if (ehCard(a)) {
        const ab = a.getBoundingClientRect()
        if (b.right > ab.right + 2 || b.left < ab.left - 2) add('fora-do-card', `${Math.round(Math.max(b.right - ab.right, ab.left - b.left))}px fora do card: ${desc(el)}`, el)
        break
      }
    }
  }

  // 2. Sobreposição entre irmãos: a caixa de cada um soma o conteúdo que vaza dele (sem os absolutos e sem o que é cortado).
  const tinta = new Map()
  // Fora do fluxo: absoluto, fixo e a barra sticky (que flutua sobre o conteúdo ao rolar, de propósito).
  const fluxo = (el) => !/(absolute|fixed|sticky)/.test(cs(el).position)
  // Caixa de tinta: a do elemento somada à dos filhos em fluxo que não são cortados. Elemento sem caixa
  // (display: contents, vazio) não conta o ponto (0,0) que o navegador devolve; filho invisível não conta.
  const tintaDe = (el) => {
    if (tinta.has(el)) return tinta.get(el)
    const b = el.getBoundingClientRect()
    const semCaixa = cs(el).display === 'contents' || (b.width < 1 && b.height < 1)
    let r = semCaixa ? null : { left: b.left, right: b.right, top: b.top, bottom: b.bottom }
    if (!corta(el)) {
      for (const f of el.children) {
        const sf = cs(f)
        if (!fluxo(f) || decorativo(f) || (el.tagName === 'DETAILS' && !el.open && f.tagName !== 'SUMMARY') || sf.display === 'none' || sf.visibility === 'hidden' || parseFloat(sf.opacity) < 0.05) continue
        const fb = tintaDe(f)
        if (!fb || fb.right - fb.left < 1) continue
        r = r ? { left: Math.min(r.left, fb.left), right: Math.max(r.right, fb.right), top: Math.min(r.top, fb.top), bottom: Math.max(r.bottom, fb.bottom) } : { ...fb }
      }
    }
    tinta.set(el, r)
    return r
  }
  const margemNegativa = (el) => {
    const s = cs(el)
    return parseFloat(s.marginLeft) < 0 || parseFloat(s.marginRight) < 0 || parseFloat(s.marginTop) < 0 || parseFloat(s.marginBottom) < 0
  }
  const temConteudo = (el) => (el.innerText || '').trim().length > 0 || !!el.querySelector('button, input, select, img, svg')
  for (const pai of todos) {
    const filhos = [...pai.children].filter((f) => fluxo(f) && !decorativo(f) && cs(f).display !== 'contents' && visivel(f))
    if (filhos.length < 2) continue
    if (/-space-[xy]-/.test(cls(pai))) continue
    const caixas = filhos.map((f) => tintaDe(f) || { left: 0, right: 0, top: 0, bottom: 0 })
    const n = filhos.length
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < Math.min(n, i + 10); j++) {
        const a = caixas[i]
        const b = caixas[j]
        const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        if (ix <= 2 || iy <= 2) continue
        if (margemNegativa(filhos[i]) || margemNegativa(filhos[j])) continue
        // Aviso ainda entrando ou saindo (a animação deixa um transform no próprio elemento): parado, não se cobrem.
        if (filhos[i].closest('[aria-live]') && [filhos[i], filhos[j]].some((k) => k.style?.transform && k.style.transform !== 'none')) continue
        if (!temConteudo(filhos[i]) || !temConteudo(filhos[j])) continue
        // Pilha de propósito (o rótulo em negrito invisível sob o visível; o mesmo lugar da grade).
        const gi = cs(filhos[i]).gridArea
        if (gi && gi !== 'auto' && gi === cs(filhos[j]).gridArea && !/auto/.test(gi)) continue
        // Texto corrido: um span em linha que quebra tem a caixa da largura toda; o que conta são as caixas de cada linha.
        if (cs(filhos[i]).display === 'inline' || cs(filhos[j]).display === 'inline') {
          const li = [...filhos[i].getClientRects()]
          const lj = [...filhos[j].getClientRects()]
          const cruza = li.some((x) => lj.some((y) => Math.min(x.right, y.right) - Math.max(x.left, y.left) > 2 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 2))
          if (!cruza) continue
        }
        add('sobreposicao', `${desc(filhos[i])} × ${desc(filhos[j])} (${Math.round(ix)}×${Math.round(iy)}px)`, filhos[j])
      }
  }

  // 3. Rolagem: toda área que rola tem a máscara de esmaecer, e ela esmaece o lado que tem mais.
  const se = document.scrollingElement
  if (se.scrollWidth > W + 1) add('rolagem-lateral', `a página rola ${se.scrollWidth - W}px de lado`, se)
  const px = (v) => parseFloat(v) || 0
  for (const el of todos) {
    if (el === se || el === document.body || /^(TEXTAREA|SELECT|INPUT)$/.test(el.tagName)) continue
    const s = cs(el)
    const y = /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 2
    const x = /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 2
    if ((y || x) && visivel(el)) {
      const mascara = s.maskImage && s.maskImage !== 'none' ? s.maskImage : s.webkitMaskImage
      if (!mascara || mascara === 'none') {
        add('rolagem-sem-esmaecido', `${y ? 'vertical' : 'horizontal'} sem máscara: ${desc(el)}`, el)
        continue
      }
      if (y) {
        const abaixo = el.scrollHeight - el.clientHeight - el.scrollTop > 4
        const fim = Math.max(px(s.getPropertyValue('--esmaecer-fim')), px(s.getPropertyValue('--esmaecer-js-fim')))
        if (abaixo && fim < 1) add('rolagem-sem-esmaecido', `há conteúdo abaixo e o fim não esmaece: ${desc(el)}`, el)
        // Lista dentro da página: o esmaecido precisa cair sobre algo que se vê. Se cai no respiro entre duas linhas, nada diz que há mais.
        // Vale a metade de baixo da faixa: na de cima o texto ainda está quase inteiro e não parece cortado.
        // Só em repouso: depois de rolar, o corte cai onde a pessoa parou. Com menos de 16px de sobra não há o que esmaecer.
        else if (abaixo && fim >= 16 && el.scrollTop < 1 && el.tagName !== 'MAIN' && el.clientHeight < innerHeight * 0.8 && el.querySelector('li, tr') && !el.querySelector('.pagina, [data-area-rolagem=y]')) {
          const b = el.getBoundingClientRect()
          const naFaixa = (r) => r.width > 2 && Math.min(r.bottom, b.bottom - 4) - Math.max(r.top, b.bottom - fim / 2) >= 4
          const visto = [...el.querySelectorAll('*')].some((f) => {
            if (!naFaixa(f.getBoundingClientRect())) return false
            if (/^(svg|IMG|CANVAS|INPUT|BUTTON)$/.test(f.tagName)) return true
            return [...f.childNodes].some((t) => {
              if (t.nodeType !== 3 || !t.data.trim()) return false
              const faixa = document.createRange()
              faixa.selectNodeContents(t)
              return [...faixa.getClientRects()].some(naFaixa)
            })
          })
          if (!visto) add('rolagem-sem-esmaecido', `há conteúdo abaixo e o esmaecido cai no vazio entre as linhas: ${desc(el)}`, el)
        }
      }
      // Widget que rola sem mostrar uma linha: o título e a ação em duas linhas mais o "Ver tudo" tomaram o lugar do conteúdo.
      if (y && el.matches('[data-corpo-widget]') && el.clientHeight < 1.75 * px(cs(document.documentElement).fontSize)) add('corpo-sem-linha', `${el.clientHeight}px à vista de ${el.scrollHeight}px: ${desc(el)}`, el)
      // Conversa abre na última mensagem. No topo, com mais embaixo, a pessoa vê a mais antiga.
      if (y && el.matches('[data-conversa]') && el.scrollTop < 1 && el.scrollHeight - el.clientHeight > 60) add('conversa-no-topo', `abre na mensagem mais antiga: ${desc(el)}`, el)
      // A área que recua (corte sobre um texto) não puxa para cima o rodapé, o campo ou a legenda que vêm embaixo dela.
      if (el.dataset.recuo && el.parentElement) {
        const depois = [...el.parentElement.children].slice([...el.parentElement.children].indexOf(el) + 1).filter((f) => f.offsetHeight && !/absolute|fixed/.test(cs(f).position))
        const p = cs(el.parentElement)
        const vao = depois.length ? el.parentElement.getBoundingClientRect().bottom - px(p.paddingBottom) - px(p.borderBottomWidth) - depois.at(-1).getBoundingClientRect().bottom : 0
        if (vao > 6) add('vao', `${Math.round(vao)}px embaixo de ${desc(depois.at(-1))}: subiu com a área que rola`, depois.at(-1))
      }
      if (x) {
        const direita = el.scrollWidth - el.clientWidth - el.scrollLeft > 4
        if (direita && px(s.getPropertyValue('--esmaecer-direita')) < 1) add('rolagem-sem-esmaecido', `há conteúdo à direita e a borda não esmaece: ${desc(el)}`, el)
      }
    }
    // Conteúdo mais largo que a área que só rola para baixo: o que passa some sem aviso.
    // (A área de toque invisível dos botões, um ::after, aumenta o scrollWidth sem mostrar nada: só conta elemento de verdade fora da área.)
    if (/(auto|scroll)/.test(s.overflowY) && /(hidden|clip)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 2 && el.clientHeight > 120 && visivel(el)) {
      const ab = el.getBoundingClientRect()
      const fora = [...el.querySelectorAll('*')].find((f) => {
        if (decorativo(f) || /(absolute|fixed)/.test(cs(f).position)) return false
        const fb = f.getBoundingClientRect()
        if (!(fb.width > 0 && fb.height > 0 && fb.right > ab.right + 2 && fb.left < ab.right)) return false
        // Cortado por um ancestral (truncamento) dentro da área: não é ele que vaza.
        for (let a = f.parentElement; a && a !== el; a = a.parentElement) if (/(hidden|clip)/.test(cs(a).overflowX)) return false
        return true
      })
      if (fora) add('rolagem-lateral', `${Math.round(fora.getBoundingClientRect().right - ab.right)}px escondidos à direita da área: ${desc(fora)}`, el)
    }
  }

  // 4. Alvos de toque (só com toque).
  if (toque) {
    const sel = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=radio], [role=checkbox], [role=switch], [role=menuitem], [role=option]'
    for (const el of document.body.querySelectorAll(sel)) {
      if (decorativo(el) || el.disabled || !visivel(el)) continue
      if (el.parentElement && el.parentElement.closest(sel)) continue
      // Bloco de gráfico que repete uma linha da lista ao lado (a linha tem o alvo inteiro; WCAG 2.5.8, equivalente).
      if (el.hasAttribute('data-espelho')) continue
      if (el.tagName === 'A' && el.parentElement && [...el.parentElement.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue
      const b = el.getBoundingClientRect()
      let w = b.width
      let h = b.height
      const lab = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
      for (const l of [lab, el.closest('label')]) {
        if (!l) continue
        const lb = l.getBoundingClientRect()
        w = Math.max(w, lb.width)
        h = Math.max(h, lb.height)
      }
      for (const ps of ['::after', '::before']) {
        const s = getComputedStyle(el, ps)
        if (s.content === 'none' || s.position !== 'absolute') continue
        w = Math.max(w, b.width - px(s.left) - px(s.right))
        h = Math.max(h, b.height - px(s.top) - px(s.bottom))
        // Área com tamanho próprio (ex.: a do .valor-editavel, 44 px centrada no toque).
        w = Math.max(w, px(s.width), px(s.minWidth))
        h = Math.max(h, px(s.height), px(s.minHeight))
      }
      const minimo = el.type === 'checkbox' || el.type === 'radio' ? 23.5 : 43.5
      if (w < minimo || h < minimo) add('toque', `${Math.round(w)}×${Math.round(h)}px: ${desc(el)}`, el)
    }
  }

  // 5. Contraste do texto (WCAG AA).
  const tela = document.createElement('canvas')
  tela.width = tela.height = 1
  const ctx = tela.getContext('2d', { willReadFrequently: true })
  const cores = new Map()
  const rgba = (cor) => {
    if (cores.has(cor)) return cores.get(cor)
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = 'rgba(0,0,0,0)'
    ctx.fillStyle = cor
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    const v = [d[0], d[1], d[2], d[3] / 255]
    cores.set(cor, v)
    return v
  }
  const sobre = (c, f) => [c[0] * c[3] + f[0] * (1 - c[3]), c[1] * c[3] + f[1] * (1 - c[3]), c[2] * c[3] + f[2] * (1 - c[3]), 1]
  const luz = (c) => {
    const f = (v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
  }
  const razao = (a, b) => {
    const [l1, l2] = [luz(a), luz(b)].sort((m, n) => n - m)
    return (l1 + 0.05) / (l2 + 0.05)
  }
  const raizFundo = rgba(getComputedStyle(document.documentElement).getPropertyValue('--background').trim() || '#fff')
  const RE_COR = /(rgba?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|lab\([^)]*\)|lch\([^)]*\)|color\([^)]*\)|hsla?\([^)]*\)|#[0-9a-fA-F]{3,8})/g
  /** Fundos possíveis atrás do elemento (mais de um quando há gradiente): compõe as camadas até achar uma opaca. */
  const fundos = (el) => {
    const camadas = []
    for (let a = el; a; a = a.parentElement) {
      const s = cs(a)
      const c = rgba(s.backgroundColor)
      if (c[3] > 0) camadas.push(c)
      if (c[3] >= 0.99) return { bases: [camadas.pop()], camadas }
      if (s.backgroundImage && s.backgroundImage !== 'none' && /gradient/.test(s.backgroundImage)) {
        const stops = (s.backgroundImage.match(RE_COR) || []).map(rgba).filter((x) => x[3] > 0.5)
        // Gradiente de cima para baixo com duas cores: a cor na altura do elemento. Outros: o pior caso.
        if (stops.length === 2 && /^linear-gradient\(/.test(s.backgroundImage) && !/\bto (right|left|top)\b|[\d.](deg|turn|rad|grad)\b/.test(s.backgroundImage)) {
          const gb = a.getBoundingClientRect()
          const eb = el.getBoundingClientRect()
          const t = Math.min(1, Math.max(0, (eb.top + eb.height / 2 - gb.top) / Math.max(1, gb.height)))
          const [c0, c1] = stops
          return { bases: [[c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t, 1]], camadas }
        }
        if (stops.length) return { bases: stops.map((x) => [x[0], x[1], x[2], 1]), camadas }
      }
    }
    return { bases: [raizFundo], camadas }
  }
  for (const el of comTexto) {
    if (!visivel(el)) continue
    // Texto de componente inativo (WCAG 1.4.3): o controle desabilitado e o rótulo que o envolve.
    if (el.closest(':disabled, [aria-disabled="true"], [data-disabled], [inert], label:has(:disabled)')) continue
    const s = cs(el)
    let cor = rgba(s.color)
    if (cor[3] === 0) continue
    // Opacidade do elemento e dos ancestrais (até o fundo) clareia o texto.
    let op = 1
    let animando = false
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      op *= parseFloat(cs(a).opacity)
      // Opacidade em linha abaixo de 1 é a de uma animação de entrada (Motion): mede depois, não no meio.
      if (a.style && a.style.opacity !== '' && parseFloat(a.style.opacity) < 1) animando = true
      // Animação em curso pela Web Animations API (o Motion anima a opacidade assim): o aviso ainda está entrando.
      if (a.getAnimations && a.getAnimations().some((an) => an.playState === 'running' && !(typeof CSSTransition !== 'undefined' && an instanceof CSSTransition) && an.effect?.getComputedTiming?.().iterations !== Infinity)) animando = true
    }
    if (animando) continue
    const { bases, camadas } = fundos(el)
    let pior = Infinity
    for (const base of bases) {
      let f = base
      for (let i = camadas.length - 1; i >= 0; i--) f = sobre(camadas[i], f)
      const t = sobre([cor[0], cor[1], cor[2], cor[3] * op], f)
      pior = Math.min(pior, razao(t, f))
    }
    const tamanho = parseFloat(s.fontSize)
    const grande = tamanho >= 24 || (tamanho >= 18.66 && parseInt(s.fontWeight) >= 700)
    const minimo = grande ? 3 : 4.5
    if (pior < minimo - 0.05) add('contraste', `${pior.toFixed(2).replace('.', ',')}:1 (mínimo ${String(minimo).replace('.', ',')}): ${desc(el)}`, el)
  }

  // 6. Vão: widget com mais da metade vazia, card vazio, célula vazia no meio da grade de widgets.
  for (const art of document.body.querySelectorAll('article[aria-label]')) {
    if (!visivel(art)) continue
    const corpo = art.querySelector('[data-corpo-widget]')
    if (!corpo || corpo.querySelector('[data-estado-vazio]')) continue
    const cb = corpo.getBoundingClientRect()
    // Só nos widgets altos (G, XL): num widget de uma linha, um item só ocupar o corpo é natural.
    if (cb.height < 200) continue
    let fim = cb.top
    let algo = false
    for (const f of corpo.querySelectorAll('*')) {
      if (f.children.length && f.tagName !== 'svg' && !f.tagName.includes('-')) continue
      const fb = f.getBoundingClientRect()
      if (!fb.width || !fb.height) continue
      algo = true
      fim = Math.max(fim, Math.min(fb.bottom, cb.top + corpo.scrollHeight))
    }
    const usado = (fim - cb.top) / cb.height
    if (!algo) add('vao', `widget vazio: ${art.getAttribute('aria-label')}`, art)
    else if (usado < 0.45) add('vao', `widget ${Math.round(usado * 100)}% ocupado (${Math.round(cb.height)}px): ${art.getAttribute('aria-label')}`, art)
  }
  for (const el of document.body.querySelectorAll('section, article, div, li')) {
    if (decorativo(el) || !ehCard(el) || !visivel(el)) continue
    // Área de escolha (saturação e brilho, plano de dois eixos): é um controle, não um card sem conteúdo.
    if (el.getAttribute('role') === 'slider') continue
    const b = el.getBoundingClientRect()
    if (b.height < 120 || b.width < 120) continue
    if ((el.innerText || '').trim().length > 2 || el.querySelector('svg, img, canvas, input, textarea, select, orb-avatar, heild-logo, video, iframe, [role="status"]')) continue
    add('vao', `card vazio ${Math.round(b.width)}×${Math.round(b.height)}: ${desc(el)}`, el)
  }
  // Fora da grade de widgets: card esticado bem além do conteúdo e vão sob a coluna mais curta (PADRAO_DE_INTERFACE.md, 5).
  for (const g of todos) {
    const sg = cs(g)
    // Linha de lista (li, tr) em grade não é composição de página: a célula alta de uma linha não é vão.
    // Vitrine do UI Lab (cards lado a lado para comparar) não é composição de tela.
    if (sg.display !== 'grid' || g.style.gridAutoRows || !visivel(g) || /^(LI|TR)$/.test(g.tagName) || g.getAttribute('role') === 'row' || g.hasAttribute('data-vitrine')) continue
    const colsG = sg.gridTemplateColumns.split(' ').filter((x) => /px$/.test(x))
    if (colsG.length < 2) continue
    // Presença, não visibilidade na janela de rolagem: o card abaixo da dobra (cortado pela área que rola) existe.
    const existe = (k) => {
      const sk = cs(k)
      const b = k.getBoundingClientRect()
      return sk.display !== 'none' && sk.visibility !== 'hidden' && b.width > 0 && b.height > 0 && sk.position !== 'absolute'
    }
    const filhosG = [...g.children].filter(existe)
    if (filhosG.length < 2) continue
    const gbG = g.getBoundingClientRect()
    if (gbG.height < 150) continue
    const rsG = filhosG.map((k) => k.getBoundingClientRect())
    filhosG.forEach((k, i) => {
      const kb = rsG[i]
      if (kb.width < 100) return
      const abaixo = rsG.some((o, j) => j !== i && o.top >= kb.bottom - 2 && o.left < kb.right - 4 && o.right > kb.left + 4)
      // Coluna lateral sticky (DuasPilhas, CCT no XL): fica parada enquanto a outra rola; o vão é de propósito.
      // Pilha da DuasPilhas: cada coluna tem a altura do que carrega; o fim da mais curta é o desenho do padrão.
      // Rótulo com o valor ao lado (dt e dd na mesma linha): tem a altura dele; o valor é que pode ser longo.
      if (!abaixo && !(k.tagName === 'DT' && k.nextElementSibling?.tagName === 'DD' && Math.abs(k.nextElementSibling.getBoundingClientRect().top - kb.top) < 24) && cs(k).position !== 'sticky' && !k.hasAttribute('data-pilha')) {
        const vizinhos = rsG.filter((o, j) => j !== i && o.top < kb.bottom && o.bottom > kb.top)
        const vao = Math.min(Math.max(kb.bottom, ...vizinhos.map((o) => o.bottom)), gbG.bottom) - kb.bottom
        if (vao > 96) add('vao', `${Math.round(vao)}px vazios sob ${desc(k)}`, k)
      }
      if (kb.height >= 200 && k.tagName !== 'ARTICLE' && g.getAttribute('role') !== 'grid') {
        // Invólucro `display: contents` não tem caixa: quem ocupa o espaço são os filhos dele.
        const abrir = (n) => (cs(n).display === 'contents' ? [...n.children].flatMap(abrir) : [n])
        const netos = [...k.children].flatMap(abrir).filter(existe)
        if (netos.length) {
          const fimConteudo = Math.max(...netos.map((n) => n.getBoundingClientRect().bottom))
          const vao = kb.bottom - px(cs(k).paddingBottom) - fimConteudo
          if (ehCard(k) ? vao > 160 && vao > kb.height * 0.35 : vao > 120 && vao > kb.height * 0.3) add('vao', `${Math.round(vao)}px vazios no fim de ${ehCard(k) ? 'card esticado' : 'coluna'} ${desc(k)}`, k)
        }
      }
    })
  }
  for (const g of document.body.querySelectorAll('[style*="grid-auto-rows"]')) {
    const s = cs(g)
    // A vitrine do Lab força todos os widgets num tamanho só (os que não aceitam ficam no mais próximo): buraco ali é da vitrine.
    if (s.display !== 'grid' || !visivel(g) || g.closest('[data-vitrine]')) continue
    const cols = s.gridTemplateColumns.split(' ').filter((x) => /px$/.test(x)).map(parseFloat)
    const linhas = s.gridTemplateRows.split(' ').filter((x) => /px$/.test(x)).map(parseFloat)
    if (cols.length < 2 || linhas.length < 2) continue
    const rs = [...g.children].filter((k) => visivel(k) && cs(k).position !== 'absolute').map((k) => k.getBoundingClientRect())
    const gb = g.getBoundingClientRect()
    const gap = px(s.columnGap)
    const rgap = px(s.rowGap)
    const xs = []
    let x = gb.left + px(s.paddingLeft)
    for (const c of cols) {
      xs.push([x, x + c])
      x += c + gap
    }
    const ys = []
    let yy = gb.top + px(s.paddingTop)
    for (const l of linhas) {
      ys.push([yy, yy + l])
      yy += l + rgap
    }
    let area = 0
    ys.forEach(([y0, y1]) =>
      xs.forEach(([x0, x1]) => {
        const cx = (x0 + x1) / 2
        const cy = (y0 + y1) / 2
        if (rs.some((q) => cx > q.left && cx < q.right && cy > q.top && cy < q.bottom)) return
        if (rs.some((q) => cx > q.left && cx < q.right && q.top >= y1 - 1)) area += (y1 - y0 + rgap) * (x1 - x0)
      }),
    )
    const vazias = Math.round((area / ((xs[0][1] - xs[0][0]) * 172)) * 10) / 10
    if (vazias >= 0.5) add('vao', `${String(vazias).replace('.', ',')} célula(s) vazia(s) no meio da grade de widgets`, g)
  }

  // Alíquota guardada tem até três casas; mais que isso é resultado de conta, e quem calcula arredonda.
  for (const el of comTexto) {
    const m = visivel(el) && /\d+[,.]\d{4,}\s?%/.exec(el.textContent)
    if (m) add('casas-demais', `"${m[0].slice(0, 20)}": ${desc(el)}`, el)
  }

  // Conta, fatura, cobrança, pagamento, guia e linha de extrato mostram os centavos. Arredonda só o resumo: indicador, gráfico
  // e total de painel, que se declaram com `data-resumo` (o número ali não decide nem paga nada).
  for (const el of comTexto) {
    if (!visivel(el) || el.closest('[data-resumo], svg, code, pre, [data-tecnico]')) continue
    const m = /R\$\s?\d{1,3}(?:\.?\d{3})*(?![\d.,]*\d)(?!\s?(?:mil|mi|bi|milh\p{L}+|bilh\p{L}+)(?!\p{L}))(?! a \d+ mil)/u.exec(el.textContent)
    if (m) add('sem-centavos', `"${el.textContent.trim().slice(Math.max(0, m.index - 30), m.index + 30)}": ${desc(el)}`, el)
  }

  // O resumo pode arredondar porque não decide nem paga: nada de ação, campo ou linha de conta dentro dele. O próprio
  // botão pode ser o resumo (o indicador que filtra), desde que não aprove, pague nem envie.
  // "3 a pagar", "5 para aprovar" é o que falta, e não a ordem.
  const DECIDE = /(?<!\p{L})(?<!(?:^|\P{L})(?:a|para|por) )(?:aprovar|pagar|enviar|mandar|cobrar|faturar|transmitir|emitir|assinar|liberar|agendar|gerar|confirmar)(?!\p{L})/iu
  for (const el of document.querySelectorAll('[data-resumo]')) {
    if (!visivel(el)) continue
    const acao = [...el.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [contenteditable=true], [role=button], [role=checkbox], [role=switch], [role=combobox], [data-cartao-pendente], [data-cartao-envio]')].find(visivel)
    if (acao) add('resumo-com-acao', `ação ou campo dentro de resumo: ${desc(acao)}`, acao)
    const eAcao = el.matches('button, a, [role=button]') && DECIDE.test(`${el.textContent} ${el.getAttribute('aria-label') ?? ''}`)
    if (eAcao) add('resumo-com-acao', `botão que decide marcado como resumo: ${desc(el)}`, el)
    // O indicador dentro de um botão que decide ("Aprovar R$ 50 mil") é a mesma coisa vista por fora.
    const acima = el.parentElement?.closest('button, a[href], [role=button]')
    if (acima && DECIDE.test(`${acima.textContent} ${acima.getAttribute('aria-label') ?? ''}`)) add('resumo-com-acao', `resumo dentro de botão que decide: ${desc(acima)}`, acima)
    const conta = [...(el.matches('li, tr') ? [el] : []), ...el.querySelectorAll('li, tr')].find((l) => visivel(l) && /R\$/.test(l.textContent) && /(?<!\p{L})(?:[Vv]ence|[Vv]enceu|[Vv]encimento|[Vv]encid[ao]|[Ff]atura|[Bb]oleto|[Cc]obrança|[Gg]uia|DAS|DARF|Pix|PIX)(?!\p{L})/u.test(l.textContent))
    if (conta) add('resumo-com-acao', `linha de conta dentro de resumo: ${desc(conta)}`, conta)
  }

  // Dado cru na tela: id no lugar do nome, valor que faltou virando "undefined" ou separador dobrado.
  const cru = /(^|[\s·(])((h-)?[cu]\d{1,2}|undefined|null|NaN|Invalid Date|\[object Object\])(?=$|[\s·).,])|·\s*·/
  // E o resto da frase: "1 lançamento acima da faixa (R$ 4,00) vão", "1 guia gerada que somam", "São 1 decisão".
  const VERBO = '(?:são|vão|estão|foram|eram|serão|ficam|somam|esperam|faltam|restam|vencem|entram|saem|precisam|passam|chegaram|voltaram|ficaram)'
  const PLURAIS = '(?:enviad|transmitid|aplicad|aprovad|gerad|abert|entregue|repetid|descartad|recebid|pendente|atrasad|marcad|cadastrad|conciliad|conferid|criad|excluíd|arquivad|importad|publicad|vencid|pag|feit)(?:o|a)?s'
  const UM_FRASE = new RegExp(`(?<![\\d.,:/\\-+−]|\\d |de |e |R\\$ )1 (?:\\(${VERBO}|(?!(?:h|min|mês|dia|de|mil|mi)(?!\\p{L}))\\p{L}[\\p{L}-]*(?<!s)(?: (?!e |com )[^\\s.;:,·?!]+){0,6}? (?:${VERBO}|(?<!s )${PLURAIS})(?!\\p{L})|\\p{Lu}[\\p{L}-]+ ${PLURAIS}(?!\\p{L}))`, 'u')
  const VARIOS_DE_UM = /(?:^|[\s(])(?:São|são|Faltam|faltam|Restam|restam|Foram|foram|Vão|vão|[Oo]s|[Aa]s|[Aa]os|últimos|últimas) 1 (?!\p{Ll}*[^\s]s(?!\p{L})|h(?!\p{L}))\p{Ll}/u
  for (const el of document.querySelectorAll('p, span, td, th, li, button, a, dd, dt, h1, h2, h3, h4, label, option')) {
    if ([...el.children].some((k) => !/^(svg|b|strong|em|i|br)$/i.test(k.tagName)) || el.closest('code, pre, [data-tecnico]')) continue
    const t = (el.textContent ?? '').trim()
    const m = t.length < 300 && t.match(cru)
    if (m && (visivel(el) || el.tagName === 'OPTION')) add('dado-cru', `"${m[0].trim()}" em "${t.slice(0, 80)}"`, el)
  }

  // "0" ou "NaN" solto: sobra de uma condição com número (`{total && <div>…}`), nunca um dado de propósito. O React
  // põe o número num nó de texto só dele. É sobra quando gruda na letra do vizinho ("Rafael0"), ou quando os vizinhos
  // são elementos (com texto, ou uma barra vazia) e nada o liga a eles; ícone ou bolinha de cor (fora do leitor de tela) com "0" ao lado é contador. É dado quando há texto em volta ("há 0 dias", "(0)", "0 de 3").
  for (const el of document.querySelectorAll('div, section, article, main, ul, ol, li, p, span, dd, dt, td, th, button, a, label, h1, h2, h3, h4')) {
    if (el.childNodes.length < 2 || !visivel(el)) continue
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !/^\s*(?:0|NaN)\s*$/.test(n.textContent)) continue
      // A sobra vem do React sozinha no nó ("0"). Com o espaço junto ("0 " antes de "NFS-e", que é um elemento para não quebrar), é contagem escrita.
      if (/^\s*0\s+$/.test(n.textContent) && n.nextSibling?.nodeType === 1 && /^\p{L}/u.test(n.nextSibling.textContent)) continue
      const vizinho = (dir) => {
        let v = n[dir]
        while (v && (v.nodeType === 8 || (v.nodeType === 3 && !v.textContent) || (v.nodeType === 1 && (cs(v).display === 'none' || v.matches('.sr-only'))))) v = v[dir]
        return v
      }
      const [antes, depois] = [vizinho('previousSibling'), vizinho('nextSibling')]
      const gruda = (antes?.nodeType === 3 && /[\p{L}\d]$/u.test(antes.textContent)) || (depois?.nodeType === 3 && /^\p{L}/u.test(depois.textContent))
      const elementos = [antes, depois].filter((v) => v?.nodeType === 1 && (/[\p{L}\d]/u.test(v.textContent) || !(v.matches('svg, img, [aria-hidden=true]') || v.querySelector('svg, img'))) && v.getBoundingClientRect().height > 0)
      const ligado = [antes, depois].some((v) => v?.nodeType === 3)
      if (n.textContent.trim() === 'NaN' || gruda || (elementos.length && !ligado)) add('dado-cru', `"${n.textContent.trim()}" solto dentro de ${desc(el)}`, el)
    }
  }

  // Dado que some numa largura: a linha tem a data (ou o valor) escrita, mas o CSS a esconde e nada na linha a repete.
  // Esconder é `display: none`, transparente ou sem largura; a linha pode ser item de lista, linha de tabela ou um cartão solto.
  const some = (el) => {
    const s = cs(el)
    if (s.display === 'none') return true
    if (s.visibility === 'hidden' || s.display === 'contents') return false
    const b = el.getBoundingClientRect()
    return parseFloat(s.opacity) < 0.05 || (b.width < 1 && /hidden|clip/.test(s.overflowX))
  }
  const CARTAO = 'button, a[href], article, .rounded-campo, .rounded-md, .rounded-lg, .rounded-cartao'
  const escondidos = [...document.querySelectorAll('main *, [role=dialog] *')].filter((el) => el.childElementCount < 12 && el.textContent.length < 300 && el.textContent.search(DADO) >= 0 && some(el))
  for (const el of escondidos) {
    if (el.closest('[hidden], [aria-hidden=true], svg, details:not([open]), .sr-only, [role=tooltip], [data-sobe-no-foco]') || escondidos.some((x) => x !== el && x.contains(el))) continue
    const linha = (el.parentElement?.closest('li, tr, [role=row], [role=listitem]') ?? el.parentElement?.closest(CARTAO))
    if (!linha || !visivel(linha)) continue
    let aVista = linha.innerText.replace(/\s+/g, ' ')
    for (const x of escondidos) if (linha.contains(x) && cs(x).display !== 'none') aVista = aVista.replace(x.innerText.replace(/\s+/g, ' ').trim(), ' ')
    const falta = (el.textContent.replace(/\s+/g, ' ').match(DADO) ?? []).find((d) => !aVista.includes(d))
    if (falta) add('dado-some', `"${falta}" existe na linha e não aparece nesta largura: ${desc(linha)}`, linha)
  }

  // Lista sem teto: dezenas de linhas esticando a própria página. Lista longa corta e diz "Ver todos (N)", ou rola por dentro.
  for (const lista of document.querySelectorAll('ul, ol, tbody, .grade-colunas')) {
    if (!visivel(lista)) continue
    const linhas = [...lista.children].filter((x) => x.getBoundingClientRect().height > 0)
    if (linhas.length <= TETO_DA_PAGINA) continue
    let rola = lista
    while (rola && !(/(auto|scroll)/.test(cs(rola).overflowY) && rola.scrollHeight > rola.clientHeight + 2)) rola = rola.parentElement
    if (!rola || rola === se || rola.querySelector('.pagina, h1, h2')) add('lista-sem-teto', `${linhas.length} linhas de uma vez na página: ${desc(lista)}`, lista)
  }

  // No app do cliente cada card do Início é um resumo: as linhas são irmãs do título, dentro do próprio card.
  // Conta a marca que mais se repete: um "Ver todos" no fim não esconde as linhas de cima.
  for (const card of /^#\/app\/inicio/.test(location.hash) ? document.querySelectorAll('section') : []) {
    const porMarca = Object.values(Object.groupBy([...card.children].filter((x) => x.getBoundingClientRect().height > 0), (x) => x.tagName))
    const linhas = porMarca.sort((a, b) => b.length - a.length)[0] ?? []
    if (linhas.length > TETO_DO_CARD) add('lista-sem-teto', `${linhas.length} linhas de uma vez no card: ${desc(card)}`, card)
  }

  // Lista com filho que não é item: o leitor de tela perde a contagem.
  for (const el of document.querySelectorAll('ul > :not(li, script, template, [role=none], [role=presentation]), ol > :not(li, script, template, [role=none], [role=presentation])')) if (visivel(el) && !/^(?:tree|listbox|menu|grid|table|rowgroup|tablist)$/.test(el.parentElement.getAttribute('role') ?? '')) add('lista-sem-item', `${el.tagName.toLowerCase()} direto na lista: ${desc(el)}`, el)

  // Contagem que não concorda: "3 conta(s)", "1 dias". Lê o texto como a pessoa lê (o React parte "1 dias" em dois nós).
  const PARENTESES = /\p{L}{3,}\((?:s|es|ões|ns|is)\)/u
  const UM = /(?<![\d.,:/\-+−]|\d )1 (?!(?:às|mas|nas|nos|dos|das|aos|mais|menos|mês|três|após|atrás|ms|lápis|ônibus|atlas|gás|pires|vírus|reais|status|bônus|ônus|país|campus|corpus|viés|revés|ás|jus|invés)(?!\p{L}))(?:\p{Ll}+-)?\p{Ll}{2,}s(?!\p{L})/u
  // O verbo também concorda: "1 esperam você". Nome no singular que termina igual (item, mensagem) fica de fora.
  const UM_VERBO = /(?<![\d.,:/\-+−]|\d )1 (?!(?:item|nuvem|ordem|homem|jovem|em|sem|bem|quem|também|além|ontem|\p{Ll}*gem)(?!\p{L}))(?:\p{Ll}{2,}(?:am|em|êm)|são|vão|estão)(?!\p{L})/u
  // A sigla no plural conta ("1 XMLs"); "1 de 5 pastas casaram": quem casou foi uma.
  const UM_SIGLA = /(?<![\d.,:/\-+−]|\d )1 \p{Lu}{2,}s(?!\p{L})/u
  const UM_DE = /(?<![\d.,:/\-+−]|\d )1 (?:de|dos|das) (?:\d+ )?\p{Ll}+s (?:\p{Ll}{2,}(?<!qu)(?:am|em)|são|vão|estão)(?!\p{L})/u
  // "Ver 1 já tratado (lançados, anexados)": o que está entre parênteses fala do mesmo item.
  const UM_LISTA = /(?<![\d.,:/\-+−]|\d )1 [^()\d]{2,40} \((?:\p{Ll}+(?:ad|id)[oa]s(?:, | e | ou )?)+\)/u
  // "o 1 cartão", "ao 1 atrasado": com um só, fica o artigo e sai o número. "a 1 dia do prazo" é distância.
  const ARTIGO_UM = /(?:^|[\s(“])(?:[Oo]|[Aa]o|à|[Dd][oa]|[Nn][oa]|[Pp]el[oa]|[Ee]st[ea]|[Ee]ss[ea]|seu|sua) 1 (?!(?:de|a|ao|e|ou|h|min|dia|hora|minuto|segundo|semana|mês|ano|clique|toque|passo|real|para)(?!\p{L}))\p{L}{2,}/u
  // "Aprovar a 1 decisão" é artigo; "enviado a 1 pessoa", "cartas a 1 cliente" é preposição: só depois do começo da frase ou de um infinitivo.
  const ARTIGO_A = /(?:^|[.;:·—“(] ?|\p{L}[aei]r |lote )[Aa] 1 (?!(?:dia|hora|semana)(?!\p{L}))\p{L}*(?:[^d]a|ão|ade|agem|ada)(?!\p{L})/u
  // "2 rejeitado", "0 decisão": o singular conhecido é o que o próprio código passa a `plural` e `concorda`. Só no
  // começo de um pedaço: "Lote 4 enviado" e "competência 11 fechada" são nome, não contagem.
  const singulares = (opcoes && opcoes.singulares) || []
  // Verbo no singular depois do número: "2 ficou sem conferir".
  const VERBO_DE_UM = 'está|ficou|foi|espera|esperava|falta|falhou|precisa|chegou|entrou|saiu|passou|voltou|venceu|vai|tem|mudou|sobrou|virou|veio'
  // O número que é nome da coisa: "Lote 4 enviado", "competência 11 fechada". Lista fechada.
  const E_NOME = 'nsu|lote|competência|passo|etapa|fase|versão|parcela|página|dia|dias|nível|regra|nota|número|nº|anexo|trimestre|item|linha|opção|série|semana|quadro|bloco|coluna|e|a|às|das|até|modelo|fatura|contrato|pedido|conta|agência|protocolo|nfs-e|nf-e|v|ano|de'
  const DE_DOIS = '(?:0|[2-9]|[1-9]\\d{1,2}|\\d{1,3}(?:\\.\\d{3})+)'
  const VARIOS = singulares.length
    ? new RegExp(`(?:(?:^|(?<!\\d)[·,;:—(] ?|(?<=\\d)[,;:] | e )|(?<!(?:^|[^\\p{L}])(?:${E_NOME}))(?<=\\p{L}) )${DE_DOIS} (?:${singulares.join('|')}|${VERBO_DE_UM})(?![\\p{L}-])`, 'iu')
    : null
  // "Falta 2 documentos", "Existe 3 contas": o verbo antes do número também concorda.
  const VERBO_ANTES = /(?:^|[\s(“])(?:[Ff]alta|[Rr]esta|[Ss]obra|[Ee]xiste|[Cc]hegou|[Ee]ntrou|[Ss]aiu|[Ff]icou|[Ff]oi|É) (?:[2-9]|[1-9]\d{1,2}) (?!(?:h|min|dias?|horas?|semanas?|mês|meses|de|vezes|x)(?!\p{L}))\p{Ll}/u
  // "São 1", "Faltam 1" e mais nada; "Nenhum itens", "Nenhuma pendências".
  const VERBO_E_UM = /(?:^|[\s(“])(?:[Ss]ão|[Ff]altam|[Rr]estam|[Ss]obram|[Ff]oram|[Ee]xistem|[Cc]hegaram|[Ee]ntraram|[Ss]aíram|[Ee]stão) 1(?=$|[.;!?)”]| [·—])/u
  const NENHUM = /(?:^|[\s(“])[Nn]enhuma? (?!(?:status|bônus|ônus|lápis|mês|país|viés|atlas|vírus|campus|dos|das|mais|gás)(?!\p{L}))(?:\p{Ll}+-)?\p{Ll}{2,}s(?!\p{L})/u
  // "falta documentos do cliente", "faltam o recibo": o verbo concorda com o que vem depois dele, com ou sem número.
  // Fica de fora o que termina em "s" e é um só, e a lista ("faltam CPF, RG"; "faltam o nome e o valor").
  const FALTA_VARIOS = /(?:^|[\s(“·:])(?:[Ff]alta|[Cc]hegou|[Rr]esta|[Ss]obra):? [“"]?(?:(?:os|as) |(?!(?:às|mas|nas|nos|dos|das|aos|mais|menos|após|atrás|depois|antes|lápis|ônibus|atlas|vírus|status|bônus|ônus|campus|dias|horas|semanas|meses|simples|todos|todas)(?!\p{L}))(?:\p{Ll}*[^\P{Ll}éêíáú]|\p{Lu}{2,})s(?!\p{L}))/u
  const FALTAM_UM = /(?:^|[\s(“·:])(?:[Ff]altam|[Cc]hegaram|[Rr]estam|[Ss]obram):? [“"]?(?:o|a|um|uma) [^,.;:·()]*(?=$|[.;:·()])/u
  const faltaErrada = (t) => {
    const um = t.match(FALTAM_UM)
    return t.match(FALTA_VARIOS) || (um && !/ e /.test(um[0]) ? um : null)
  }
  // "falta aguardando o cliente": situação no lugar do que falta.
  const FALTA_SITUACAO = /(?:^|[\s(“·:])[Ff]altam? (?:aguardando|esperando|parad[oa]s?|vencid[oa]s?|atrasad[oa]s?|desconectad[oa]s?)(?!\p{L})/u
  // "2 em implantação ainda não conta": o verbo no meio da frase também é do número.
  const VERBO_ADIANTE = /(?<![\d.,:/\-+−]|\d |\p{L})(?:0|[2-9]|[1-9]\d{1,2}) (?!(?:de|do|da|h|min|x|vezes)(?!\p{L}))(?:(?!que |e |ou |se )\p{Ll}[\p{L}-]* ){0,5}?(?:ainda|já|também)(?: não)? (?:conta|vence|falta|espera|precisa|entra|passa|fica|chega|existe|volta|muda|está|vai|tem|foi|ficou|chegou|venceu|entrou|saiu|passou|falhou)(?!\p{L})/u
  const adiante = (t) => {
    const m = t.match(VERBO_ADIANTE)
    // O número que é nome da coisa ("a etapa 3 ainda não conta") não é quantidade.
    return m && !new RegExp(`(?:^|[^\\p{L}])(?:${E_NOME}) $`, 'iu').test(t.slice(0, m.index)) ? m : null
  }
  const naoConcorda = (t) => {
    const m = faltaErrada(t) || t.match(FALTA_SITUACAO) || adiante(t) || t.match(PARENTESES) || t.match(UM) || t.match(UM_VERBO) || t.match(VARIOS_DE_UM) || t.match(UM_FRASE) || t.replace(/ \([^()]*\)/g, '').match(UM_FRASE) || t.match(UM_SIGLA) || t.match(UM_DE) || t.match(UM_LISTA) || t.match(ARTIGO_UM) || t.match(ARTIGO_A) || t.match(VERBO_ANTES) || t.match(VERBO_E_UM) || t.match(NENHUM) || (VARIOS && t.match(VARIOS))
    return m ? m[0].trim() : null
  }
  for (const el of document.querySelectorAll('p, span, td, th, li, button, a, dd, dt, h1, h2, h3, h4, label, option, div, strong, em, text, caption, legend, b')) {
    if (el.closest('[contenteditable], [data-previa-mensagem], [data-corte-livre="mensagem"]') || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue
    const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
    const m = t.length < 400 && naoConcorda(t)
    if (m && (visivel(el) || el.tagName === 'OPTION')) add('plural', `"${m}" em "${t.slice(0, 80)}"`, el)
  }
  // O número e a legenda em elementos vizinhos ("1" grande e "divergências" embaixo): lê os dois juntos. A legenda
  // começa em minúscula; com maiúscula é título ao lado de um passo ou de uma posição ("1 Dados da empresa").
  const CELULA = 'td, th, [role=cell], [role=gridcell], [role=columnheader], [role=radio], option, time, li'
  for (const el of document.querySelectorAll('span, strong, b, em, p, div, dd, dt, text, tspan')) {
    const n = (el.textContent ?? '').trim()
    if (n.length > 7 || !/^\d{1,3}(?:\.\d{3})*$/.test(n) || el.closest('option, time, [role=radio]') || !visivel(el)) continue
    let no = el
    // Sobe enquanto ele é o único texto de quem o contém.
    while (no.parentElement && no.parentElement !== document.body && !no.matches(CELULA) && (no.parentElement.textContent ?? '').trim() === n) no = no.parentElement
    // O número é a célula inteira: a célula ao lado é outra coluna, com o próprio cabeçalho.
    if ((no !== el && el.children.length) || no.matches(CELULA)) continue
    // A legenda em cima ("respostas" e, embaixo, "1") também é o nome do que se conta.
    let a = no.previousSibling
    while (a && (a.nodeType === 8 || !(a.textContent ?? '').trim())) a = a.previousSibling
    const emCima = a?.nodeType === 1 && !a.matches('button, a, [role=button]') ? a.textContent.trim().replace(/\s+/g, ' ') : ''
    if (/^\p{Ll}[\p{L} -]{2,40}$/u.test(emCima)) {
      const x = naoConcorda(`${n} ${emCima}`)
      if (x) add('plural', `"${x}" (legenda antes do número) em "${emCima} ${n}"`, no)
    }
    let v = no.nextSibling
    while (v && (v.nodeType === 8 || !(v.textContent ?? '').trim() || (v.nodeType === 1 && (v.matches('svg, .sr-only') || cs(v).display === 'none')))) v = v.nextSibling
    // Botão ao lado do número é outra coisa, não a legenda dele.
    if (!v || (v.nodeType === 1 && v.matches('button, a, [role=button]'))) continue
    const legenda = ((v.nodeType === 1 ? v.innerText : null) ?? v.textContent).trim().split('\n')[0].replace(/\s+/g, ' ').slice(0, 90)
    if (!/^\p{Ll}/u.test(legenda) && !/^\p{Lu}{2,}s(?!\p{L})/u.test(legenda)) continue
    const m = naoConcorda(`${n} ${legenda}`)
    if (m) add('plural', `"${m}" (número e legenda) em "${n} ${legenda.slice(0, 70)}"`, no)
  }

  // Inteiro de quatro algarismos ou mais sem o ponto do milhar: "2466 lançamentos". Fica de fora o que é nome, e não
  // quantidade: ano, documento, código, telefone, CEP (lista fechada, pela palavra antes ou pela letra de código).
  const SEM_PONTO = /(?<![\d.,/\-–:#+()_\p{L}*•]|[+#] |\d )\d{4,}(?![\d./\-–:_\p{L}*•]|,\d| \d)/gu
  const NUMERO_E_NOME = /(?:nº|n\.º|no|nf|nfs?-e|nfc-e|ct-e|mdf-e|nota|notas|protocolo|série|cep|cnae|cnpj|cpf|crc|oab|cst|csosn|cfop|ncm|cbo|rubrica|darf|receita|código|códigos|cod|ramal|conta|agência|ag|cc|recibo|chave|lote|pedido|final|porta|inscrição|matrícula|norma|lei|decreto|portaria|instrução|in|convênio|artigo|tabela|evento|s|r|id|nsu|nire|intimação|notificação|ofício|auto|versão|registro|boleto|fatura|documento|processo|tarefa|banco|em|de|desde|até|ano|e|janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s*$/iu
  const doc = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (doc.nextNode()) {
    const el = doc.currentNode.parentElement
    if (!el || !/\d{4}/.test(doc.currentNode.textContent) || el.closest('code, .font-mono, script, style, [contenteditable], [data-previa-mensagem], [data-corte-livre="mensagem"], input, textarea') || !visivel(el)) continue
    const t = (el.textContent ?? '').replace(/\s+/g, ' ')
    for (const m of t.matchAll(SEM_PONTO)) {
      const antes = t.slice(Math.max(0, m.index - 24), m.index)
      if (/^(?:19|20)\d\d$/.test(m[0]) || NUMERO_E_NOME.test(antes)) continue
      add('milhar', `"${m[0]}" sem o ponto do milhar em "${t.slice(Math.max(0, m.index - 30), m.index + 40).trim()}"`, el)
    }
  }

  // Botão "Editar" numa tela: valor se edita no lugar; o que abre a ficha diz "Abrir ficha".
  for (const el of document.querySelectorAll('button, a[href], [role=button], [role=menuitem]')) if (/^editar$/i.test((el.innerText ?? '').trim()) && visivel(el)) add('botao-editar', `botão "Editar": ${desc(el.closest('li, tr, section, article') ?? el)}`, el)

  // `data-corte-livre` desliga a regra do corte: só prévia de mensagem pode.
  for (const el of document.querySelectorAll('[data-corte-livre]')) if (el.dataset.corteLivre !== 'mensagem') add('corte-livre', `corte livre fora de prévia de mensagem: ${desc(el)}`, el)

  // Pilha de avisos em repouso: cobre a faixa de um aviso (mais a borda de até dois atrás), e só o da frente recebe clique.
  for (const pilha of document.querySelectorAll('[data-pilha-avisos=repouso]')) {
    const frente = pilha.querySelector('[data-aviso=inteiro]')?.getBoundingClientRect()
    if (!frente) continue
    const vivos = [...pilha.querySelectorAll('[data-aviso]:not([data-aviso=saindo])')]
    const topo = Math.min(...vivos.map((v) => v.getBoundingClientRect().top))
    if (vivos.length > 3) add('sobreposicao', `${vivos.length} avisos vivos na pilha (o teto é 3)`, pilha)
    if (frente.top - topo > 20) add('sobreposicao', `a pilha de avisos em repouso passa ${Math.round(frente.top - topo)}px da altura de um aviso`, pilha)
    if (vivos.some((v) => v.dataset.aviso === 'recolhido' && cs(v).pointerEvents !== 'none')) add('sobreposicao', 'aviso recolhido recebe clique', pilha)
  }

  // Lista em colunas: a mesma coluna começa no mesmo x em todas as linhas e no cabeçalho (a alinhada ao fim termina no
  // mesmo x). Compara a caixa das células, não o texto; a centralizada e a que desceu para a linha de baixo não contam.
  for (const lista of document.querySelectorAll('.lista-colunas')) {
    if (!visivel(lista)) continue
    const linhas = [...lista.querySelectorAll('.linha-colunas')].filter((l) => l.closest('.lista-colunas') === lista && visivel(l))
    const ref = new Map()
    linhas: for (const l of linhas) {
      const topo = l.firstElementChild?.getBoundingClientRect()
      for (const [k, c] of [...l.children].entries()) {
        const b = c.getBoundingClientRect()
        const lado = cs(c).justifySelf
        if (!b.width || !topo || b.top >= topo.bottom || /center/.test(lado)) continue
        const fim = /end|right/.test(lado)
        const x = fim ? b.right : b.left
        const chave = `${k}${fim}`
        if (!ref.has(chave)) ref.set(chave, x)
        else if (Math.abs(ref.get(chave) - x) > 1) {
          add('colunas-desalinhadas', `coluna ${k + 1} em ${Math.round(x)}px e, na primeira linha, em ${Math.round(ref.get(chave))}px`, c)
          break linhas
        }
      }
    }
  }

  // Controle coberto por outro que flutua (o botão Chat sobre o "enviar"). Só conta onde rolar não resolve:
  // o que está numa área com rolagem sai de baixo, a não ser que os dois rolem juntos; gaveta, menu e aviso cobrem de propósito.
  const controle = 'button, a[href], input, select, textarea'
  for (const el of document.querySelectorAll(controle)) {
    if (!visivel(el) || el.disabled) continue
    const b = el.getBoundingClientRect()
    // Espelho de uma linha da lista fino demais para separar (200 sessões num dia): abre pela linha.
    if (el.hasAttribute('data-espelho') && b.width < 4) continue
    const x = (b.left + b.right) / 2
    const y = (b.top + b.bottom) / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
    const cobre = document.elementFromPoint(x, y)?.closest(controle)
    if (!cobre || cobre === el || cobre.contains(el) || el.contains(cobre) || cobre.closest('label')?.contains(el)) continue
    if (cobre.closest('[role=dialog], [role=menu], [role=listbox], [role=status], [role=alert], [aria-live], [data-radix-popper-content-wrapper]')) continue
    // Barra presa ao rolar (Confirmações): o que passa por baixo dela sai rolando.
    let rola = false
    for (let a = cobre; a && !a.contains(el) && !rola; a = a.parentElement) rola = /sticky|fixed/.test(cs(a).position)
    for (let a = el.parentElement; a && !rola && !a.contains(cobre); a = a.parentElement) rola = (/auto|scroll/.test(cs(a).overflowY) && a.scrollHeight > a.clientHeight + 1) || (/auto|scroll/.test(cs(a).overflowX) && a.scrollWidth > a.clientWidth + 1)
    if (!rola) add('sobreposicao', `controle coberto: ${desc(cobre)} sobre ${desc(el)}`, el)
  }
  return achados
}

const regras = ['texto-cortado', 'texto-espremido', 'sobreposicao', 'rolagem-sem-esmaecido', 'rolagem-lateral', 'toque', 'contraste', 'vao', 'fora-do-card', 'corte-esconde-dado', 'corte-livre', 'dado-some', 'lista-sem-teto', 'casas-demais', 'sem-centavos', 'resumo-com-acao', 'dado-cru', 'plural', 'milhar', 'botao-editar', 'conversa-no-topo', 'corpo-sem-linha', 'pisca', 'colunas-desalinhadas', 'erro']

module.exports = { detectar, regras }

// QA automatizado sobre o UI Lab (#/lab/ui) e as telas reais.
//
// Lab: percorre a matriz componente × estado × itens × texto × tamanho × tema ×
// largura × densidade de cada ficha (lida do próprio Lab, window.__fichasLab),
// por amostragem combinatória por pares (todo par de valores de dois eixos
// aparece em pelo menos um caso, então todo estado aparece em toda largura).
// Telas: as 67 rotas do qa-interface.cjs, em seis larguras e quatro variantes
// (demonstração; escritório pequeno, com as listas quase vazias; "ver como"
// Membro; modo escuro).
//
// O detector (scripts/lib/detector.cjs) acusa: texto cortado sem reticências
// ou sem título, sobreposição entre irmãos, rolagem sem esmaecido, rolagem
// lateral, alvo de toque < 44px, contraste abaixo do AA, vão grande e conteúdo
// fora do card.
//
// Uso: app servido (npx vite --port 6300 --strictPort) e
//   URL_APP=http://localhost:6300/ node scripts/ui-lab-qa.cjs <pasta-fora-do-git> [opções]
//     --frente=lab|telas|widgets|ambas|tudo   (padrão: ambas = lab e telas; tudo = as três)
//     --filtro=<regex>           fichas (Lab) ou rotas (telas)
//     --casos=<arquivo.json>     (Lab: só estes casos, [{ ficha, estado, itens, texto, variante, tema, densidade, largura }])
//     --larguras=390,1440        (padrão: 390,768,1024,1080,1440,1920)
//     --variantes=demo,escuro    (telas; padrão: demo,horizonte,membro,escuro,cen:i0,cen:i1,cen:i2,cen:i15: com poucos itens a concordância aparece)
//     --itens=i0,i1,i2           (widgets; padrão: 0, 1, 2, 3, 15, 50 e 200 itens)
//     --variantes=cen:i50,cen:i15.tl.ve:escuro   telas reais com um cenário de dados (semente/cenario.ts): abre o
//                                escritório `esc-cenario:<nome>` só em memória, com a moldura e as rotas de verdade
//     --doc                      reescreve a contagem em docs/wireframe/UI_LAB_QA.md
// Widgets: cada widget real (Início e as oito abas do Painel, com cliente e na carteira) com os
// cenários de dados (semente/cenario.ts): todo cenário de quantidade (0, 1, 3, 15, 50, 200) roda em
// todo tamanho que o widget aceita em 390, 1024 e 1440; texto, valores, datas, opcionais, estado
// (serviços falhando, sem permissão), tema, densidade e as larguras 768 e 1920 entram por pares.
// Prints: <pasta>/widgets/<aba.widget>/<versao>/<cenario>__<tamanho>__<tema>__<largura>.png
// Prints: <pasta>/<componente>/<estado>__<itens>__<texto>__<tamanho>__<tema>__<largura>.png
//         <pasta>/telas/<rota>/<variante>__<largura>.png
// Relatório: <pasta>/ui-lab-qa.json e <pasta>/resumo.md.
const { chromium, vigiar, avisosDoReact, semResumo } = require('./lib/navegador.cjs')
semResumo()
const fs = require('fs')
const path = require('path')
const { detectar, regras } = require('./lib/detector.cjs')
const SINGULARES = require('./lib/singulares.cjs').singulares()
const siglas = require('../src/lib/siglas.json')
const { entrar, entrarApp, espera } = require('./lib/entrar.cjs')
const { rotas, rotasApp, rotasContratantes, rotasDetalhe } = require('./lib/rotas-qa.cjs')

const pasta = process.argv[2]
if (!pasta || pasta.startsWith('--')) {
  console.error('Uso: node scripts/ui-lab-qa.cjs <pasta> [--frente=lab|telas|widgets|ambas|tudo] [--filtro=] [--larguras=] [--variantes=] [--doc] [--resumo]  (a mesma pasta retoma de onde parou)')
  process.exit(2)
}
const opcao = (nome, padrao) => {
  const a = process.argv.find((x) => x.startsWith(`--${nome}=`))
  return a ? a.slice(nome.length + 3) : padrao
}
const frente = opcao('frente', 'ambas')
const filtro = opcao('filtro', '') ? new RegExp(opcao('filtro', '')) : null
const base = process.env.URL_APP || 'http://localhost:6300/'
const todasLarguras = { 390: { h: 844, toque: true }, 768: { h: 1024, toque: true }, 1024: { h: 768 }, 1080: { h: 810 }, 1440: { h: 900 }, 1920: { h: 1080 } }
const larguras = opcao('larguras', '390,768,1024,1080,1440,1920').split(',').map(Number).filter((l) => todasLarguras[l])
const variantesTelas = opcao('variantes', 'demo,horizonte,membro,escuro,cen:i0,cen:i1,cen:i2,cen:i15').split(',')
const escreverDoc = process.argv.includes('--doc')
const temas = ['fabrica', 'horizonte', 'verde-campo', 'condesp', 'requinte']

/** Espera as transições e animações finitas da página acabarem (troca de tema anima as cores): mede o estado final, nunca o meio. */
async function assentar(p) {
  await p
    .evaluate(() =>
      Promise.race([
        Promise.all(
          document
            .getAnimations()
            // Só as transições de CSS (a troca de tema anima as cores); as animações longas de enfeite (orbe) não seguram o QA.
            .filter((a) => typeof CSSTransition !== 'undefined' && a instanceof CSSTransition)
            .map((a) => a.finished.catch(() => {})),
        ),
        new Promise((r) => setTimeout(r, 800)),
      ]),
    )
    .catch(() => {})
  // Os avisos flutuantes entram por mola (não é transição de CSS): espera cada um parar, opaco e no lugar, por até 2 s.
  await p
    .evaluate(async () => {
      const quadro = () => new Promise((r) => requestAnimationFrame(() => r()))
      const foto = () => [...document.querySelectorAll('[aria-live] > div')].map((e) => `${getComputedStyle(e).opacity}|${JSON.stringify(e.getBoundingClientRect())}`).join()
      const fim = performance.now() + 2000
      for (let antes = '', iguais = 0; iguais < 4 && performance.now() < fim; ) {
        await quadro()
        const agora = foto()
        iguais = agora === antes ? iguais + 1 : 0
        antes = agora
      }
    })
    .catch(() => {})
}

/* ---------- Amostragem por pares (determinística) ---------- */

function aleatorio(semente) {
  let a = semente >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Casos que cobrem todo par de valores de quaisquer dois fatores. */
function porPares(fatores, semente = 7) {
  const rnd = aleatorio(semente)
  const n = fatores.length
  const chave = (i, a, j, b) => (i < j ? `${i}:${a}|${j}:${b}` : `${j}:${b}|${i}:${a}`)
  const falta = new Set()
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (const a of fatores[i].valores) for (const b of fatores[j].valores) falta.add(chave(i, a, j, b))
  const casos = []
  if (n === 1) return fatores[0].valores.map((v) => ({ [fatores[0].nome]: v }))
  while (falta.size) {
    let melhor = null
    let melhorN = -1
    const pendentes = [...falta]
    for (let tentativa = 0; tentativa < 16; tentativa++) {
      const [p1, p2] = pendentes[Math.floor(rnd() * pendentes.length)].split('|')
      const [i, a] = [Number(p1.split(':')[0]), p1.slice(p1.indexOf(':') + 1)]
      const [j, b] = [Number(p2.split(':')[0]), p2.slice(p2.indexOf(':') + 1)]
      const caso = new Array(n).fill(null)
      caso[i] = a
      caso[j] = b
      const ordem = [...Array(n).keys()].filter((k) => k !== i && k !== j).sort(() => rnd() - 0.5)
      for (const k of ordem) {
        let vm = null
        let nm = -1
        for (const v of fatores[k].valores) {
          let c = 0
          for (let m = 0; m < n; m++) if (caso[m] !== null && falta.has(chave(k, v, m, caso[m]))) c++
          if (c > nm || (c === nm && rnd() < 0.5)) {
            nm = c
            vm = v
          }
        }
        caso[k] = vm
      }
      let novos = 0
      for (let x = 0; x < n; x++) for (let y = x + 1; y < n; y++) if (falta.has(chave(x, caso[x], y, caso[y]))) novos++
      if (novos > melhorN) {
        melhorN = novos
        melhor = caso
      }
    }
    for (let x = 0; x < n; x++) for (let y = x + 1; y < n; y++) falta.delete(chave(x, melhor[x], y, melhor[y]))
    casos.push(Object.fromEntries(fatores.map((f, k) => [f.nome, melhor[k]])))
  }
  return casos
}

/**
 * Casos que contêm a `base` inteira (produto dos fatores obrigatórios) e cobrem
 * por pares o resto: cada caso da base ganha, em cada fator livre, o valor que
 * cobre mais pares ainda faltando; o que sobrar vira caso novo.
 */
function cobrirComBase(base, livres, semente = 11) {
  const rnd = aleatorio(semente)
  const nomes = [...Object.keys(base[0] || {}), ...livres.map((f) => f.nome)]
  const valores = Object.fromEntries([...Object.keys(base[0] || {}).map((k) => [k, [...new Set(base.map((c) => c[k]))]]), ...livres.map((f) => [f.nome, f.valores])])
  const chave = (a, va, b, vb) => (a < b ? `${a}=${va}|${b}=${vb}` : `${b}=${vb}|${a}=${va}`)
  const falta = new Set()
  for (const f of livres) for (const v of f.valores) for (const n of nomes) if (n !== f.nome) for (const w of valores[n]) falta.add(chave(f.nome, v, n, w))
  const preencher = (caso) => {
    for (const f of [...livres].sort(() => rnd() - 0.5)) {
      if (caso[f.nome] !== undefined) continue
      let melhor = f.valores[0]
      let n = -1
      for (const v of f.valores) {
        let c = 0
        for (const [k, w] of Object.entries(caso)) if (falta.has(chave(f.nome, v, k, w))) c++
        if (c > n || (c === n && rnd() < 0.3)) {
          n = c
          melhor = v
        }
      }
      caso[f.nome] = melhor
    }
    const ks = Object.keys(caso)
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) falta.delete(chave(ks[i], caso[ks[i]], ks[j], caso[ks[j]]))
    return caso
  }
  const casos = base.map((c) => preencher({ ...c }))
  // O que ficou de fora: um caso por par, preenchendo o resto (os fatores da base pelo primeiro valor que cobre mais).
  let guarda = 0
  while (falta.size && guarda++ < 400) {
    const [p1, p2] = [...falta][0].split('|')
    const caso = { [p1.split('=')[0]]: p1.slice(p1.indexOf('=') + 1), [p2.split('=')[0]]: p2.slice(p2.indexOf('=') + 1) }
    for (const k of Object.keys(base[0] || {})) if (caso[k] === undefined) caso[k] = valores[k][Math.floor(rnd() * valores[k].length)]
    casos.push(preencher(caso))
  }
  return casos
}

/* ---------- Comum ---------- */

const resultado = { geradoEm: new Date().toISOString(), base, lab: { casos: 0, achados: [] }, telas: { casos: 0, achados: [] }, widgets: { casos: 0, achados: [], porCaso: [] }, errosDePagina: [], semPrint: [] }

async function novoContexto(navegador, largura, extra = {}) {
  const v = todasLarguras[largura]
  const ctx = await navegador.newContext({ viewport: { width: largura, height: v.h }, ...(v.toque ? { hasTouch: true, isMobile: true } : {}), ...extra })
  const p = await ctx.newPage()
  p.setDefaultTimeout(10000)
  p.setDefaultNavigationTimeout(90000)
  return { ctx, p }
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
  const mo = new MutationObserver((l) => {
    for (const { target, addedNodes, removedNodes } of l) {
      const pecas = contas.get(target) ?? new Map()
      contas.set(target, pecas)
      const contar = (nos, qual) => {
        for (const n of nos) {
          if (n.nodeType !== 1) continue
          // A conta é uma só para o elemento e para o nome dele: o React pode pôr de volta outro elemento igual.
          const assinatura = `${n.tagName} ${n.getAttribute('aria-label') ?? ''} ${(n.textContent ?? '').trim()}`
          const c = pecas.get(n) ?? pecas.get(assinatura) ?? { pos: 0, tirou: 0, peca: n }
          c[qual]++
          pecas.set(n, c)
          pecas.set(assinatura, c)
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
 * Mede com a tela parada. Um aviso flutuante pode chegar entre a espera e a medida: se dois avisos aparecem
 * sobrepostos, espera e mede de novo (até três vezes). Sobreposição de verdade continua lá e é acusada.
 */
async function medirParado(p, extras) {
  const opcoes = { ...extras, singulares: SINGULARES, siglas }
  const avisos = (a) => a.regra === 'sobreposicao' && a.detalhe.split(' × ').every((x) => x.startsWith('div.pointer-events-auto.w-full'))
  const piscando = await p.evaluate(pisca, extras.quadros ?? 12)
  let achados = await p.evaluate(detectar, opcoes)
  for (let i = 0; i < 2 && achados.some(avisos); i++) {
    await espera(p, 300)
    await assentar(p)
    achados = await p.evaluate(detectar, opcoes)
  }
  return [...achados, ...piscando]
}

/**
 * Print: a tela; se o conteúdo é mais alto, a página toda (até 4000px). Com `medir`, mede também com a página
 * aberta (até 9000px): na altura da janela, o detector não vê o que está abaixo da dobra.
 */
async function fotografar(p, arquivo, largura, medir) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true })
  const alto = await p.evaluate(() => {
    let maior = 0
    for (const el of document.querySelectorAll('[data-qa-raiz], main, main *')) {
      const s = getComputedStyle(el)
      if (/(auto|scroll)/.test(s.overflowY) && el.clientHeight > window.innerHeight * 0.5) maior = Math.max(maior, el.scrollHeight - el.clientHeight)
    }
    return maior
  })
  const h = todasLarguras[largura].h
  if (alto > 40) {
    if (medir) {
      await p.setViewportSize({ width: largura, height: Math.min(h + alto, 9000) })
      await espera(p, 500)
      await assentar(p)
      await medir()
    }
    if (!medir || h + alto > 4000) {
      await p.setViewportSize({ width: largura, height: Math.min(h + alto, 4000) })
      await espera(p, 350)
    }
  }
  // Máquina carregada ou página grande demais: tenta de novo uma vez. Falhou de novo, fica registrado e a rodada segue.
  await p.screenshot({ path: arquivo }).catch(() => p.screenshot({ path: arquivo, timeout: 45000 })).catch((e) => {
    resultado.semPrint.push({ arquivo: path.relative(pasta, arquivo), erro: String(e).slice(0, 160) })
    console.log(`  SEM PRINT: ${path.relative(pasta, arquivo)}`)
  })
  if (alto > 40) await p.setViewportSize({ width: largura, height: h })
}

/* ---------- Frente 1: o Lab ---------- */

async function frenteLab(navegador) {
  const { ctx, p } = await novoContexto(navegador, 1440)
  await p.goto(base + '#/lab/ui?isolado=1')
  await p.waitForFunction(() => Array.isArray(window.__fichasLab), null, { timeout: 60000 })
  const fichas = (await p.evaluate(() => window.__fichasLab)).filter((f) => !filtro || filtro.test(f.id))
  await ctx.close()
  // Os casos de cada ficha, divididos por largura.
  const porLargura = Object.fromEntries(larguras.map((l) => [l, []]))
  for (const f of fichas) {
    const e = f.eixos
    const fatores = [{ nome: 'estado', valores: e.estados }]
    if (e.itens) fatores.push({ nome: 'itens', valores: ['0', '1', 'poucos', 'muitos', 'dobro'] })
    if (e.texto) fatores.push({ nome: 'texto', valores: ['curto', 'longo', 'muito-longo', 'sem-espaco', 'numeros'] })
    if (e.tamanhos) fatores.push({ nome: 'tamanho', valores: e.tamanhos })
    if (e.variantes) fatores.push({ nome: 'variante', valores: e.variantes.map((v) => v.valor) })
    fatores.push({ nome: 'tema', valores: temas.flatMap((t) => [`${t}:claro`, `${t}:escuro`]) })
    fatores.push({ nome: 'densidade', valores: ['padrao', 'grande'] })
    fatores.push({ nome: 'largura', valores: larguras.map(String) })
    for (const c of porPares(fatores, f.id.length * 31 + 7)) porLargura[c.largura].push({ ficha: f.id, ...c })
  }
  // Os casos que outra medição acusou, um a um: a amostra por pares pode não sortear a mesma combinação.
  if (opcao('casos', '')) {
    for (const l of larguras) porLargura[l] = []
    for (const c of JSON.parse(fs.readFileSync(opcao('casos', ''), 'utf8'))) porLargura[c.largura].push(c)
  }
  const total = Object.values(porLargura).reduce((s, l) => s + l.length, 0)
  console.log(`Lab: ${fichas.length} fichas, ${total} casos (por pares) em ${larguras.length} larguras`)
  let feitos = 0
  await Promise.all(
    larguras.map(async (largura) => {
      const { ctx, p } = await novoContexto(navegador, largura)
      const erros = []
      vigiar(p, erros)
      await p.goto(base + '#/lab/ui?isolado=1')
      await p.waitForFunction(() => Array.isArray(window.__fichasLab), null, { timeout: 60000 })
      for (const c of porLargura[largura]) {
        const [tema, modo] = c.tema.split(':')
        const q = new URLSearchParams({ isolado: '1', estado: c.estado, tema, modo, densidade: c.densidade })
        if (c.itens) q.set('itens', c.itens)
        if (c.texto) q.set('texto', c.texto)
        if (c.tamanho) q.set('tamanho', c.tamanho)
        if (c.variante) q.set('variante', c.variante)
        const hash = `#/lab/ui/${c.ficha}?${q}`
        erros.length = 0
        await p.evaluate((h) => (window.location.hash = h), hash)
        const quebra = await desenhou(p, await p.evaluate(() => window.location.hash))
        await espera(p, c.ficha === 'widgets-reais' ? 600 : 250)
        if (c.estado === 'hover') {
          const alvo = p.locator('[data-qa-raiz] :is(button, a[href], [role=row], tr, [role=tab])').first()
          if (await alvo.count()) await alvo.hover({ timeout: 3000 }).catch(() => {})
        }
        if (c.estado === 'foco') await p.keyboard.press('Tab')
        if (c.estado === 'hover' || c.estado === 'foco') await espera(p, 250)
        let achados
        try {
          await assentar(p)
          achados = await medirParado(p, { toque: !!todasLarguras[largura].toque })
        } catch (e) {
          achados = [{ regra: 'erro', detalhe: String(e).slice(0, 200) }]
        }
        if (quebra) achados.push(quebra)
        const nome = `${c.estado}__${c.itens ?? 'na'}__${c.texto ?? 'na'}__${c.tamanho ?? 'na'}__${tema}-${modo}${c.densidade === 'grande' ? '-grande' : ''}__${largura}${c.variante ? `__${c.variante.replace(/:/g, '-')}` : ''}.png`
        const arquivo = path.join(pasta, c.ficha, nome)
        await fotografar(p, arquivo, largura)
        for (const a of achados) resultado.lab.achados.push({ ficha: c.ficha, ...c, print: path.relative(pasta, arquivo), ...a })
        if (erros.length) resultado.errosDePagina.push({ ficha: c.ficha, hash, largura, erros: [...new Set(erros)].slice(0, 5) })
        resultado.lab.casos++
        if (++feitos % 50 === 0) console.log(`  Lab: ${feitos}/${total}`)
      }
      await ctx.close()
    }),
  )
}

/* ---------- Frente 2: as telas reais ---------- */

/** O escritório de cenário não vai para o localStorage (200 clientes passam da cota): cada carga da página o monta de novo. */
function naoGuardarCenario() {
  const guardar = Storage.prototype.setItem
  Storage.prototype.setItem = function (k, v) {
    if (!String(k).startsWith('heild:banco:esc-cenario:')) guardar.call(this, k, v)
  }
}

/**
 * O Lab diz quando desenhou o endereço pedido. Se não disser, a página quebrou (um erro derruba tudo até recarregar):
 * recarrega, para os casos seguintes não saírem em branco contando como certos, e devolve o achado.
 */
async function desenhou(p, hash) {
  const pronto = () => p.waitForFunction((h) => window.__labDesenhado === h && window.location.hash === h, hash, { timeout: 15000 })
  try {
    await pronto()
    return null
  } catch (e) {
    if (/crash|closed|Target|has been disconnected/i.test(String(e))) throw e
  }
  await p.goto('about:blank')
  await p.goto(base + hash)
  const voltou = await pronto().then(() => true, () => false)
  return { regra: 'erro', detalhe: voltou ? 'a tela quebrou ao trocar para este caso (desenhou depois de recarregar)' : 'a tela não desenhou, nem recarregando' }
}

async function frenteTelas(navegador) {
  const lista = [...rotas, ...rotasDetalhe, ...rotasContratantes, ...rotasApp].filter((r) => !filtro || filtro.test(r.passo ? `${r.rota}#${r.passo}` : r.rota))
  console.log(`Telas: ${lista.length} rotas × ${larguras.length} larguras × ${variantesTelas.length} variantes`)
  const tarefas = []
  for (const variante of variantesTelas) for (const largura of larguras) tarefas.push({ variante, largura })
  // Até cinco navegadores em paralelo (QA_NAVEGADORES muda; com mais de um processo, dividir).
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(Number(process.env.QA_NAVEGADORES) || 5, tarefas.length) }, async () => {
      while (i < tarefas.length) {
        const { variante, largura } = tarefas[i++]
        const [tipo, cenario, modo] = variante.split(':')
        const { ctx, p } = await novoContexto(navegador, largura, variante === 'escuro' || modo === 'escuro' ? { colorScheme: 'dark' } : {})
        const erros = []
        vigiar(p, erros)
        if (tipo === 'cen') await p.addInitScript(naoGuardarCenario)
        let contexto = null
        try {
          await entrar(p, base, tipo === 'cen' ? { escritorio: `esc-cenario:${cenario}`, pessoa: /Fernanda ?Lima/ } : variante === 'horizonte' ? { escritorio: 'esc-horizonte', pessoa: /Helena Duarte/ } : {})
          if (variante === 'membro') {
            await p.waitForFunction(() => window.__demonstracao && window.__demonstracao.verComo, null, { timeout: 15000 })
            await p.evaluate(() => window.__demonstracao.verComo({ papel: 'colaborador', vinculos: [{ setor: 'fiscal', modo: 'execucao' }] }))
            await espera(p, 500)
          }
        } catch (e) {
          resultado.errosDePagina.push({ variante, largura, erros: [`não entrou: ${String(e).slice(0, 160)}`] })
          await ctx.close()
          continue
        }
        let entrouApp = false
        for (const r of lista) {
          if (r.app && variante !== 'demo' && variante !== 'escuro' && tipo !== 'cen') continue
          if (r.app && !entrouApp) {
            await entrarApp(p, base).catch(() => {})
            entrouApp = true
          }
          erros.length = 0
          await p.goto(base + r.rota)
          await espera(p, 1700)
          // Prova de que entrou: o menu do app à vista. Sem ele, o que está na tela é a entrada (ou outra tela), não a aba:
          // não conta, e a rodada falha com a lista.
          if (r.app && !(await p.getByRole('navigation', { name: 'Menu do app' }).count())) {
            resultado.telas.naoMedidas = [...(resultado.telas.naoMedidas ?? []), `${r.rota} · ${variante} · ${largura}`]
            continue
          }
          if (r.contratante !== undefined && r.contratante !== contexto) {
            // A frente e o contexto ficam lembrados: só troca quando muda.
            if (!(await p.getByRole('radio', { name: 'Contratantes' }).or(p.getByRole('button', { name: 'Contratantes' })).count())) continue
            try {
              await p.getByRole('radio', { name: 'Contratantes' }).or(p.getByRole('button', { name: 'Contratantes' })).first().click()
              await p.getByLabel('Contexto do BPO entre escritórios').selectOption(r.contratante)
            } catch (e) {
              // Contexto que não abre vira achado; as outras rotas seguem.
              resultado.telas.achados.push({ rota: r.rota, grupo: r.grupo, variante, largura, print: '', regra: 'erro', detalhe: `contexto ${r.contratante || 'mãe'}: ${String(e).slice(0, 900)}` })
              continue
            }
            contexto = r.contratante
            await espera(p, 1200)
          }
          // Rota de detalhe: a gaveta é o que se quer ver, então nada de Escape; os passos são cliques pelo rótulo.
          if (!r.passo) await p.keyboard.press('Escape').catch(() => {})
          let semPasso = false
          for (const rotulo of r.abrir ?? []) {
            const alvo = p.getByRole('radio', { name: rotulo, exact: true }).or(p.getByRole('tab', { name: rotulo, exact: true })).or(p.getByRole('button', { name: rotulo, exact: true })).first()
            if (!(await alvo.count())) semPasso = true
            else await alvo.click({ timeout: 4000 }).catch((e) => erros.push(`passo "${rotulo}": ${String(e).slice(0, 900)}`))
            await espera(p, 700)
          }
          if (semPasso) {
            // O botão não existe neste estado (sem permissão, sem dado): não é caso medido. Fica contado para não passar despercebido.
            resultado.telas.semPasso = [...(resultado.telas.semPasso ?? []), `${r.rota}#${r.passo} · ${variante} · ${largura}`]
            continue
          }
          await espera(p, 250)
          let achados
          try {
            await assentar(p)
            achados = await medirParado(p, { toque: !!todasLarguras[largura].toque })
          } catch (e) {
            achados = [{ regra: 'erro', detalhe: String(e).slice(0, 200) }]
          }
          const nomeRota = r.rota.replace(/^#\//, '').replace(/[?=&/]+/g, '_') + (r.contratante === undefined ? '' : `_contratantes_${r.contratante || 'mae'}`) + (r.passo ? `__${r.passo}` : '')
          const arquivo = path.join(pasta, 'telas', nomeRota, `${variante.replace(/:/g, '-')}__${largura}.png`)
          await fotografar(p, arquivo, largura, async () => {
            const vistos = new Set(achados.map((a) => `${a.regra}|${a.detalhe}`))
            try {
              for (const a of await medirParado(p, { toque: !!todasLarguras[largura].toque })) if (!vistos.has(`${a.regra}|${a.detalhe}`)) achados.push({ ...a, dobra: true })
            } catch (e) {
              achados.push({ regra: 'erro', detalhe: `página aberta: ${String(e).slice(0, 180)}` })
            }
          })
          for (const a of achados) resultado.telas.achados.push({ rota: r.passo ? `${r.rota}#${r.passo}` : r.rota, grupo: r.grupo, variante, largura, print: path.relative(pasta, arquivo), ...a })
          if (erros.length) resultado.errosDePagina.push({ rota: r.passo ? `${r.rota}#${r.passo}` : r.rota, variante, largura, erros: [...new Set(erros)].slice(0, 5) })
          resultado.telas.casos++
          // Fecha o que o passo abriu: a próxima rota pode ser o mesmo endereço.
          if (r.passo) await p.keyboard.press('Escape').catch(() => {})
        }
        const daqui = [
          ...resultado.telas.achados.filter((a) => a.variante === variante && a.largura === largura),
          ...resultado.errosDePagina.filter((e) => e.variante === variante && e.largura === largura).map((e) => ({ rota: e.rota, regra: 'console', detalhe: e.erros[0] })),
        ]
        console.log([`  Telas: ${variante} · ${largura} pronto · ${daqui.length} achados`, ...daqui.slice(0, 5).map((a) => `    ACHADO ${a.rota} | ${a.regra} | ${String(a.detalhe).slice(0, 160)}`)].join('\n'))
        await ctx.close()
      }
    }),
  )
}

/* ---------- Frente 3: os widgets reais com os cenários de dados ---------- */

const PESO = { sobreposicao: 4, 'conversa-no-topo': 4, 'corpo-sem-linha': 4, 'dado-some': 4, 'lista-sem-teto': 3, 'casas-demais': 3, 'sem-centavos': 3, 'resumo-com-acao': 4, 'dado-cru': 4, plural: 2, 'botao-editar': 2, 'corte-livre': 4, 'colunas-desalinhadas': 4, 'fora-do-card': 4, 'corte-esconde-dado': 4, 'rolagem-lateral': 3, 'texto-espremido': 3, 'rolagem-sem-esmaecido': 3, 'texto-cortado': 2, vao: 2, toque: 1, contraste: 1, erro: 5 }

async function frenteWidgets(navegador) {
  const { ctx, p } = await novoContexto(navegador, 1440)
  await p.goto(base + '#/lab/ui/widget?isolado=1')
  await p.waitForFunction(() => Array.isArray(window.__widgetsLab) && window.__widgetsLab.length > 0, null, { timeout: 60000 })
  const widgets = (await p.evaluate(() => window.__widgetsLab)).filter((w) => !filtro || filtro.test(w.chave))
  await ctx.close()
  const principais = larguras.filter((l) => [390, 1024, 1080, 1440].includes(l))
  const extras = larguras.filter((l) => !principais.includes(l))
  const porLargura = Object.fromEntries(larguras.map((l) => [l, []]))
  for (const w of widgets) {
    const base = []
    for (const itens of opcao('itens', 'i0,i1,i2,i3,i15,i50,i200').split(',')) for (const tamanho of w.tamanhos) for (const largura of principais) base.push({ itens, tamanho, largura: String(largura) })
    const livres = [
      { nome: 'texto', valores: ['', 'tc', 'tl', 'ts'] },
      { nome: 'valores', valores: ['', 've'] },
      { nome: 'datas', valores: ['', 'dv', 'dh', 'df'] },
      { nome: 'opcionais', valores: ['', 'oa'] },
      { nome: 'estado', valores: ['padrao', 'carregando', 'erro', 'sem-permissao'] },
      { nome: 'tema', valores: temas.flatMap((t) => [`${t}:claro`, `${t}:escuro`]) },
      { nome: 'densidade', valores: ['padrao', 'grande'] },
    ]
    // Volume (50 e 200) mede quantidade: texto, valores, datas e opcionais ficam no padrão (as variações de
    // conteúdo já passam por 0, 1, 2, 3 e 15). Assim cada largura monta um banco de cenário por volume, não um por caso.
    const casos = cobrirComBase(base, livres, w.chave.length * 13 + 5).map((c) => (c.itens === 'i50' || c.itens === 'i200' ? { ...c, texto: '', valores: '', datas: '', opcionais: '' } : c))
    // As larguras de fora do produto (768, 1920) entram por pares com estado, tamanho e itens.
    for (const l of extras) for (const c of porPares([{ nome: 'itens', valores: ['i0', 'i15', 'i200'] }, { nome: 'tamanho', valores: w.tamanhos }, { nome: 'estado', valores: ['padrao', 'carregando', 'erro', 'sem-permissao'] }, { nome: 'tema', valores: ['fabrica:claro', 'fabrica:escuro', 'condesp:claro', 'requinte:escuro'] }], l + w.id.length)) casos.push({ ...c, texto: '', valores: '', datas: '', opcionais: '', densidade: 'padrao', largura: String(l) })
    for (const c of casos) porLargura[c.largura].push({ w, ...c })
  }
  // Ordena por cenário: o banco em memória do Lab guarda os últimos escritórios de cenário, e casos vizinhos o reaproveitam.
  const nomeDoCenario = (c) => [c.itens, c.texto, c.valores, c.datas, c.opcionais].filter(Boolean).join('.')
  for (const l of Object.keys(porLargura)) porLargura[l].sort((a, b) => nomeDoCenario(a).localeCompare(nomeDoCenario(b)) || a.w.chave.localeCompare(b.w.chave))
  // Um segundo inteiro de observação em um caso por widget e largura: o de 15 itens, onde "Ver tudo" e o recuo da lista brigam.
  for (const l of Object.values(porLargura))
    for (const chave of new Set(l.map((c) => c.w.chave))) {
      const dele = l.filter((c) => c.w.chave === chave)
      ;(dele.find((c) => c.itens === 'i15' && c.estado === 'padrao') ?? dele[0]).umSegundo = true
    }
  const total = Object.values(porLargura).reduce((s, l) => s + l.length, 0)
  // Retomada: cada caso feito vai para widgets.jsonl; uma nova rodada na mesma pasta pula os já feitos.
  const diario = path.join(pasta, 'widgets.jsonl')
  const feitosAntes = new Set()
  if (fs.existsSync(diario))
    for (const linha of fs.readFileSync(diario, 'utf8').split('\n')) {
      if (!linha.trim()) continue
      const r = JSON.parse(linha)
      feitosAntes.add(r.print)
      resultado.widgets.achados.push(...r.achados)
      resultado.widgets.porCaso.push(r.caso)
      resultado.widgets.casos++
    }
  console.log(`Widgets: ${widgets.length} widgets, ${total} casos${feitosAntes.size ? ` (${feitosAntes.size} já feitos)` : ''}`)
  let feitos = feitosAntes.size
  const caiu = (e) => /crash|closed|Target|has been disconnected/i.test(String(e))

  async function rodarCaso(s, c, largura) {
    const { p } = s
    const [tema, modo] = c.tema.split(':')
    const cenario = nomeDoCenario(c)
    const q = new URLSearchParams({ isolado: '1', variante: c.w.chave, tamanho: c.tamanho, cenario, estado: c.estado, tema, modo, densidade: c.densidade })
    s.erros.length = 0
    await p.evaluate((h) => (window.location.hash = h), `#/lab/ui/widget?${q}`)
    // Espera o Lab dizer que desenhou ESTE endereço (window.__labDesenhado), nunca o caso anterior;
    // depois, um respiro para os observadores do widget (transbordo, esmaecido) assentarem.
    const quebra = await desenhou(p, await p.evaluate(() => window.location.hash))
    await espera(p, 250)
    let achados
    try {
      await assentar(p)
      achados = await medirParado(p, { toque: !!todasLarguras[largura].toque, quadros: c.umSegundo ? 60 : 12 })
    } catch (e) {
      if (caiu(e)) throw e
      achados = [{ regra: 'erro', detalhe: String(e).slice(0, 200) }]
    }
    if (s.erros.length) achados.push(...[...new Set(s.erros)].slice(0, 3).map((e) => ({ regra: 'erro', detalhe: `erro de página: ${e.slice(0, 160)}` })))
    if (quebra) achados.push(quebra)
    const nomeCaso = `${cenario || 'base'}${c.estado !== 'padrao' ? `.${c.estado}` : ''}`
    const arquivo = path.join(pasta, 'widgets', `${c.w.aba}.${c.w.id}`, c.w.versao, `${nomeCaso}__${c.tamanho}__${tema}-${modo}${c.densidade === 'grande' ? '-grande' : ''}__${largura}.png`)
    fs.mkdirSync(path.dirname(arquivo), { recursive: true })
    await p
      .locator(`[data-lab-widget="${c.w.chave}"]`)
      .screenshot({ path: arquivo, timeout: 20000, animations: 'disabled', caret: 'hide' })
      .catch((e) => {
        if (caiu(e)) throw e
        return p.screenshot({ path: arquivo, timeout: 20000, animations: 'disabled', caret: 'hide' })
      })
      .catch((e) => {
        if (caiu(e)) throw e
        achados.push({ regra: 'erro', detalhe: `sem print: ${String(e).slice(0, 120)}` })
      })
    return { arquivo, nomeCaso, achados }
  }

  function registrar(c, largura, print, nomeCaso, achados) {
    const lista = achados.map((a) => ({ widget: `${c.w.aba}.${c.w.id}`, versao: c.w.versao, chave: c.w.chave, cenario: nomeCaso, tamanho: c.tamanho, tema: c.tema, largura, print, ...a }))
    const caso = { chave: c.w.chave, print, pontos: achados.reduce((s, a) => s + (PESO[a.regra] || 1), 0), regras: [...new Set(achados.map((a) => a.regra))] }
    resultado.widgets.achados.push(...lista)
    resultado.widgets.porCaso.push(caso)
    resultado.widgets.casos++
    fs.appendFileSync(diario, JSON.stringify({ print, achados: lista, caso }) + '\n')
    if (++feitos % 200 === 0) console.log(`  Widgets: ${feitos}/${total}`)
  }

  const printDe = (c, largura) => {
    const [tema, modo] = c.tema.split(':')
    const cenario = nomeDoCenario(c)
    const nomeCaso = `${cenario || 'base'}${c.estado !== 'padrao' ? `.${c.estado}` : ''}`
    return { nomeCaso, print: path.join('widgets', `${c.w.aba}.${c.w.id}`, c.w.versao, `${nomeCaso}__${c.tamanho}__${tema}-${modo}${c.densidade === 'grande' ? '-grande' : ''}__${largura}.png`) }
  }

  await Promise.all(
    larguras.map(async (largura) => {
      let s = null
      let desdeRecarga = 0
      const abrir = async () => {
        if (s) await s.ctx.close().catch(() => {})
        s = { ...(await novoContexto(navegador, largura)), erros: [] }
        vigiar(s.p, s.erros)
        await s.p.goto(base + '#/lab/ui/widget?isolado=1')
        await s.p.waitForFunction(() => Array.isArray(window.__widgetsLab), null, { timeout: 60000 })
        desdeRecarga = 0
      }
      const pendentes = porLargura[largura].filter((c) => !feitosAntes.has(printDe(c, largura).print))
      if (!pendentes.length) return
      await abrir()
      for (const c of pendentes) {
        // Recarrega de tempos em tempos (cada cenário abre um escritório novo e a página acumula memória).
        if (++desdeRecarga > 30) await abrir().catch(() => abrir())
        let feito = false
        for (let tentativa = 0; tentativa < 2 && !feito; tentativa++) {
          try {
            const r = await rodarCaso(s, c, largura)
            registrar(c, largura, path.relative(pasta, r.arquivo), r.nomeCaso, r.achados)
            feito = true
          } catch (e) {
            // A página caiu (memória): abre outra e tenta o caso de novo; na segunda queda, registra o erro.
            await abrir().catch(() => {})
            if (tentativa === 1) {
              const { print, nomeCaso } = printDe(c, largura)
              registrar(c, largura, print, nomeCaso, [{ regra: 'erro', detalhe: `a página caiu: ${String(e).slice(0, 120)}` }])
            }
          }
        }
      }
      await s.ctx.close().catch(() => {})
    }),
  )
}

/* ---------- Resumo ---------- */

function tabela(achados, chave, rotuloChave) {
  const linhas = new Map()
  for (const a of achados) {
    const k = a[chave]
    if (!linhas.has(k)) linhas.set(k, Object.fromEntries(regras.map((r) => [r, 0])))
    const l = linhas.get(k)
    l[a.regra] = (l[a.regra] || 0) + 1
  }
  const cab = `| ${rotuloChave} | ${regras.join(' | ')} | Total |\n| --- | ${regras.map(() => '---').join(' | ')} | --- |`
  const corpo = [...linhas.entries()]
    .sort((a, b) => Object.values(b[1]).reduce((s, x) => s + x, 0) - Object.values(a[1]).reduce((s, x) => s + x, 0))
    .map(([k, l]) => `| ${k} | ${regras.map((r) => l[r] || 0).join(' | ')} | ${Object.values(l).reduce((s, x) => s + x, 0)} |`)
  const tot = regras.map((r) => achados.filter((a) => a.regra === r).length)
  return `${cab}\n${corpo.join('\n')}${corpo.length ? '\n' : ''}| **Total** | ${tot.map((n) => `**${n}**`).join(' | ')} | **${achados.length}** |`
}

function resumo() {
  const lab = resultado.lab
  const telas = resultado.telas
  return [
    `Gerado em ${resultado.geradoEm} contra ${resultado.base}. Larguras: ${larguras.join(', ')}.`,
    '',
    `### Lab: ${lab.casos} casos, ${lab.achados.length} achados`,
    '',
    tabela(lab.achados, 'ficha', 'Componente'),
    '',
    `### Telas reais: ${telas.casos} casos, ${telas.achados.length} achados`,
    '',
    tabela(telas.achados, 'grupo', 'Grupo de telas'),
    '',
    ...(resultado.widgets.casos
      ? [
          `### Widgets reais com cenários: ${resultado.widgets.casos} casos, ${resultado.widgets.achados.length} achados`,
          '',
          tabela(resultado.widgets.achados.map((a) => ({ ...a, linha: `${a.widget} · ${a.versao}` })), 'linha', 'Widget · versão'),
          '',
          '**Os 10 piores casos** (pontos: sobreposição e fora do card 4, rolagem 3, texto espremido 3, texto cortado e vão 2, contraste e toque 1):',
          '',
          ...[...resultado.widgets.porCaso].sort((a, b) => b.pontos - a.pontos).slice(0, 10).map((c, i) => `${i + 1}. ${c.chave} · ${c.pontos} pontos (${c.regras.join(', ')}) · \`${c.print}\``),
          '',
        ]
      : []),
    `Casos com erro de página ou de console: ${resultado.errosDePagina.length}. Casos sem medir: ${(telas.naoMedidas ?? []).length}.`,
  ].join('\n')
}

;(async () => {
  fs.mkdirSync(pasta, { recursive: true })
  const arquivoJson = path.join(pasta, 'ui-lab-qa.json')
  // Retomada: o que uma rodada anterior na mesma pasta já fez (Lab e Telas) fica; os widgets vêm do widgets.jsonl.
  if (fs.existsSync(arquivoJson)) {
    const antes = JSON.parse(fs.readFileSync(arquivoJson, 'utf8'))
    for (const k of ['lab', 'telas']) if (antes[k]?.casos) resultado[k] = antes[k]
    if (process.argv.includes('--resumo')) Object.assign(resultado, { base: antes.base ?? resultado.base, geradoEm: antes.geradoEm ?? resultado.geradoEm })
    resultado.errosDePagina = antes.errosDePagina || []
  }
  const salvar = () => fs.writeFileSync(arquivoJson, JSON.stringify({ ...resultado, widgets: { casos: resultado.widgets.casos, achados: [], porCaso: [], noDiario: 'widgets.jsonl' } }, null, 1))
  const somenteResumo = process.argv.includes('--resumo')
  const navegador = somenteResumo ? null : await chromium.launch()
  if (!somenteResumo && ['lab', 'ambas', 'tudo'].includes(frente) && !resultado.lab.casos) {
    await frenteLab(navegador)
    salvar()
  }
  if (!somenteResumo && ['telas', 'ambas', 'tudo'].includes(frente) && !resultado.telas.casos) {
    await frenteTelas(navegador)
    salvar()
  }
  if (somenteResumo || ['widgets', 'tudo'].includes(frente)) {
    if (somenteResumo) {
      const diario = path.join(pasta, 'widgets.jsonl')
      if (fs.existsSync(diario))
        for (const linha of fs.readFileSync(diario, 'utf8').split('\n').filter((l) => l.trim())) {
          const r = JSON.parse(linha)
          resultado.widgets.achados.push(...r.achados)
          resultado.widgets.porCaso.push(r.caso)
          resultado.widgets.casos++
        }
    } else await frenteWidgets(navegador)
    salvar()
  }
  if (navegador) await navegador.close()
  const md = resumo()
  fs.writeFileSync(path.join(pasta, 'resumo.md'), md + '\n')
  console.log('\n' + md)
  const naoMedidas = resultado.telas.naoMedidas ?? []
  if (naoMedidas.length) {
    console.error(`\nFALHA: o app do cliente não abriu e ${naoMedidas.length} ${naoMedidas.length === 1 ? 'caso ficou' : 'casos ficaram'} sem medir:\n${naoMedidas.map((x) => '  ' + x).join('\n')}`)
    process.exitCode = 1
  }
  if (resultado.errosDePagina.length) {
    const porTexto = new Map()
    for (const x of resultado.errosDePagina) for (const e of x.erros) porTexto.set(e, [...(porTexto.get(e) ?? []), `${x.rota ?? x.hash ?? '?'} · ${x.variante ?? ''} · ${x.largura ?? ''}`])
    console.error(`\nFALHA: erro de página ou de console em ${resultado.errosDePagina.length} ${resultado.errosDePagina.length === 1 ? 'caso' : 'casos'}:`)
    for (const [e, onde] of [...porTexto].slice(0, 30)) console.error(`  ${onde.length} × ${e}\n      ${onde.slice(0, 3).join(' | ')}`)
    process.exitCode = 1
  }
  // Sem o React em modo de desenvolvimento, "0 erros de console" não quer dizer nada: chave repetida não avisa.
  if (!somenteResumo && !avisosDoReact()) {
    console.error('\nFALHA: build de produção. Os avisos do React não aparecem nele: rode num build de desenvolvimento (ver scripts/lib/navegador.cjs) ou no servidor de desenvolvimento.')
    process.exitCode = 1
  }
  if (escreverDoc) {
    const doc = path.join(__dirname, '..', '..', 'docs', 'wireframe', 'UI_LAB_QA.md')
    const atual = fs.existsSync(doc) ? fs.readFileSync(doc, 'utf8') : '# QA do UI Lab\n\n<!-- contagem:inicio -->\n<!-- contagem:fim -->\n'
    const novo = atual.replace(/<!-- contagem:inicio -->[\s\S]*<!-- contagem:fim -->/, `<!-- contagem:inicio -->\n${md}\n<!-- contagem:fim -->`)
    fs.writeFileSync(doc, novo)
    console.log(`Contagem escrita em ${path.relative(process.cwd(), doc)}`)
  }
})()

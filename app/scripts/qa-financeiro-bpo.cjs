// WF-QA-B · Financeiro e BPO em todos os estados: o que a passada de interface prometeu, conferido sobre
// o banco. Doze contextos em paralelo, cada um com o seu banco (cerca de um minuto):
//   vazio     escritório de cenário sem itens: toda aba explica o vazio, sem "NaN", "undefined" nem data inválida;
//   novo      escritório sem contrato: o Fluxo de caixa explica a projeção vazia;
//   volume    200 itens: a página tem teto (listas rolam por dentro), "Mostrar mais" anda de 12 em 12;
//   parado    50 itens e ninguém mexendo: cada trabalho simulado termina uma vez, sem gravar para sempre;
//   cnpj      numérico e alfanumérico, conferido pelos dígitos e casado com o cadastro em qualquer pontuação;
//   lista     lista com teto (ficha do Lab com 0, 1, 8, 9 e 200 itens; claro, escuro e toque): esmaece só do lado com
//             mais conteúdo, e no fim a rolagem do dedo passa para a página;
//   edição    contrato entre escritórios, alçadas e paralelo editados no lugar, gravados e recusados com motivo;
//             nenhum botão "Editar" nas abas do Financeiro e do BPO;
//   toque     no celular, lista que cabe inteira não rola à toa; e a resposta do contato no WhatsApp não vira erro.
// Uso: app servido em http://localhost:6100/ (npx vite --port 6100) e
//      node scripts/qa-financeiro-bpo.cjs [pasta-das-capturas]
const { chromium } = require('./lib/navegador.cjs')
const { entrar, espera } = require('./lib/entrar.cjs')

const base = process.env.URL_APP || 'http://localhost:6100/'
const pasta = process.argv[2]?.startsWith('--') ? undefined : process.argv[2]
const financeiro = ['visao', 'contratos', 'cobranca', 'pagar', 'conciliacao', 'caixa', 'resultado'].map((a) => `#/financeiro/${a}`)
const bpo = ['visao', 'carteira', 'fila', 'rotinas', 'aprovacoes', 'entregas', 'volume', 'rentabilidade', 'configuracao'].map((a) => `#/bpo/${a}?cliente=todos`)
const quebrado = /\bNaN\b|\bundefined\b|\bnull\b|Invalid Date|\[object Object\]|Infinity/

let falhas = 0
const ok = (r, m, detalhe = '') => {
  if (!r) falhas++
  console.log(`${r ? 'ok   ' : 'FALHA'} ${m}${!r && detalhe ? ` (${detalhe})` : ''}`)
}

/** O escritório de cenário não vai para o localStorage (200 clientes passam da cota). */
function naoGuardarCenario() {
  const guardar = Storage.prototype.setItem
  Storage.prototype.setItem = function (k, v) {
    if (!String(k).startsWith('heild:banco:esc-cenario:')) guardar.call(this, k, v)
    else if (String(k).endsWith('item_fila')) window.__filaDoTime = v
  }
}

/** `--so=resposta,volume` roda só esses contextos. */
const so = (process.argv.find((a) => a.startsWith('--so=')) || '').slice(5).split(',').filter(Boolean)

async function contexto(b, nome, { viewport = { width: 1440, height: 900 }, toque = false, cenario, conta } = {}, roteiro) {
  if (so.length && !so.includes(nome)) return
  const ctx = await b.newContext({ viewport, ...(toque ? { hasTouch: true, isMobile: true } : {}) })
  const p = await ctx.newPage()
  p.setDefaultTimeout(15000)
  p.setDefaultNavigationTimeout(90000)
  const erros = []
  p.on('pageerror', (e) => erros.push(e.message))
  try {
    if (cenario) await p.addInitScript(naoGuardarCenario)
    await entrar(p, base, cenario ? { escritorio: `esc-cenario:${cenario}`, pessoa: /Fernanda ?Lima/ } : conta ?? {})
    await roteiro(p)
  } catch (e) {
    ok(false, `${nome}: o roteiro parou`, String(e).slice(0, 300))
    if (pasta) await p.screenshot({ path: `${pasta}/qa-fb-${nome}.png` }).catch(() => {})
  }
  ok(!erros.length, `${nome}: nenhum erro de JavaScript`, erros[0])
  await ctx.close()
}

const ir = async (p, rota, ms = 1300) => {
  await p.goto(base + rota)
  await espera(p, ms)
}
/** Confere uma condição até ela valer (o banco e o React levam um instante). */
const ate = async (f, ms = 8000) => {
  const fim = Date.now() + ms
  while (Date.now() < fim) {
    if (await f().catch(() => false)) return true
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

async function vazio(p) {
  for (const r of [...financeiro, ...bpo]) {
    await ir(p, r)
    const t = await p.locator('main').innerText()
    ok(!quebrado.test(t), `vazio ${r}: sem texto quebrado`, (t.match(quebrado) || [])[0])
    // Nenhum card só com o título e a descrição: ou tem conteúdo ou explica o vazio.
    ok(t.trim().length > 60, `vazio ${r}: a tela se explica`)
  }
  await ir(p, '#/financeiro/cobranca')
  const pix = await p.locator('main').innerText()
  ok(!/\b41\b/.test(pix) && /nenhum cliente autorizou ainda/i.test(pix), 'vazio: sem contratos, nenhuma autorização de Pix Automático')
  await ir(p, '#/financeiro/resultado')
  const dre = await p.locator('main').innerText()
  ok(!/198\.400|\b142\s+clientes|78\.400|Rota Sul|1\.950|2\.400/.test(dre), 'vazio: Resultado sem os números da demonstração', (dre.match(/198\.400|\b142\s+clientes|78\.400|Rota Sul|1\.950|2\.400/) || [])[0])
  ok(/nenhum contrato ainda/.test(dre) && /Nenhum custo variável/.test(dre) && /Nenhuma comissão/.test(dre), 'vazio: Resultado explica cada zero')
  await ir(p, '#/financeiro/conciliacao')
  ok(!/de exemplo/.test(pix) && !/\([^)]*\(/.test(pix), 'vazio: Cobranças sem "de exemplo" e sem parênteses dentro de parênteses')
  ok(await p.getByText(/Nenhuma regra ainda/).count(), 'vazio: Regras de categorização explicam de onde vem a primeira')
}

/** Escritório novo, sem contrato nem histórico: a projeção se explica, em vez de um gráfico só com os meses. */
async function novo(p) {
  await ir(p, '#/financeiro/caixa')
  ok(await p.getByText('Ainda sem o que projetar').count(), 'novo: o Fluxo de caixa explica a projeção vazia')
  await p.getByRole('button', { name: 'Do meu jeito' }).or(p.getByRole('radio', { name: 'Do meu jeito' })).first().click()
  await p.getByLabel(/Entradas/).fill('5')
  ok(await ate(async () => (await p.getByText('Ainda sem o que projetar').count()) === 0), 'novo: com um valor simulado, o gráfico aparece')
}

async function volume(p) {
  for (const r of ['#/financeiro/contratos', '#/financeiro/cobranca', '#/financeiro/pagar', '#/bpo/carteira?cliente=todos', '#/bpo/fila?cliente=todos', '#/bpo/aprovacoes?cliente=todos', '#/bpo/entregas?cliente=todos']) {
    await ir(p, r, 2200)
    const alto = await p.evaluate(() => Math.max(...[...document.querySelectorAll('main, main *')].filter((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY) && !e.parentElement.closest("[data-area-rolagem]")).map((e) => e.scrollHeight), 0))
    ok(alto > 0 && alto < 6500, `volume ${r}: 200 itens cabem numa página com teto`, `${alto}px`)
    const lado = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ok(lado <= 0, `volume ${r}: nada vaza para o lado`, `${lado}px`)
  }
  const mais = p.getByRole('button', { name: /^Mostrar mais \d+$/ }).first()
  const contagem = p.getByText(/^\d+ de \d+ /).first()
  const antes = parseInt(await contagem.innerText())
  await mais.click()
  ok(await ate(async () => parseInt(await contagem.innerText()) === antes + 12), 'volume: "Mostrar mais" traz mais 12 entregas')
}

/** Cada trabalho simulado termina uma vez só: o clone do cenário acompanha o próprio id (senão "termina" a cada 400 ms, para sempre). */
async function parado(p) {
  await ir(p, '#/bpo/fila?cliente=todos')
  const ler = () => p.evaluate(() => [JSON.parse(window.__filaDoTime ?? '[]')].flat().map((x) => ({ id: x.id, uid: x.extras?.trabalho?.uid, status: x.status })))
  ok(await ate(async () => (await ler()).some((x) => x.status === 'concluido'), 40000), 'parado: os trabalhos do cenário terminam')
  const trocados = (await ler()).filter((x) => x.uid && x.uid !== x.id)
  ok(!trocados.length, 'parado: todo trabalho do cenário guarda o próprio id', trocados.slice(0, 3).map((x) => `${x.id} guarda ${x.uid}`).join('; '))
}

async function edicao(p) {
  for (const r of [...financeiro, ...bpo]) {
    await ir(p, r, 1000)
    const n = await p.locator('main').getByRole('button', { name: /^Editar\b/ }).count()
    ok(n === 0, `edição ${r}: nenhum botão "Editar"`, `${n}`)
  }
  const caixa = () => p.locator('[data-radix-popper-content-wrapper]').last()

  // Alçada no lugar: recusa a que passa da de dois aprovadores e grava a que cabe.
  await ir(p, '#/financeiro/pagar')
  await p.getByRole('button', { name: /^Gestor.*alterar$/ }).first().click()
  const campo = caixa().getByRole('textbox').first()
  await campo.fill('999999')
  await caixa().getByRole('button', { name: 'Aplicar' }).click()
  ok(await ate(async () => (await caixa().getByRole('alert').count()) > 0 || (await caixa().getByText(/máximo/i).count()) > 0), 'edição: alçada acima do teto é recusada com o motivo')
  await campo.fill('6000')
  await caixa().getByRole('button', { name: 'Aplicar' }).click()
  ok(await ate(async () => /6\.000/.test(await p.getByRole('button', { name: /^Gestor.*alterar$/ }).first().innerText())), 'edição: alçada nova fica no lugar')

  // Contrato entre escritórios.
  await ir(p, '#/bpo/configuracao?cliente=todos')
  await p.getByRole('radio', { name: 'Contratantes' }).or(p.getByRole('button', { name: 'Contratantes' })).first().click()
  await p.getByLabel('Contexto do BPO entre escritórios').selectOption('sb-alfa')
  await espera(p, 1200)
  await p.getByRole('button', { name: /^SLA por pedido completo/ }).click()
  await caixa().getByRole('textbox').or(caixa().getByRole('spinbutton')).first().fill('36')
  await caixa().getByRole('button', { name: 'Aplicar' }).click()
  ok(await ate(async () => (await p.getByRole('button', { name: /^SLA por pedido completo: 36/ }).count()) > 0), 'edição: SLA do contrato entre escritórios muda no lugar')
  await p.reload()
  await espera(p, 2500)
  ok(await ate(async () => (await p.getByRole('button', { name: /^SLA por pedido completo: 36/ }).count()) > 0), 'edição: o SLA novo continua depois de recarregar')
}

/** "Limpar" na data: a empresa sai do paralelo e volta à implantação. */
async function paralelo(p) {
  await ir(p, '#/bpo/carteira?cliente=todos')
  await p.getByRole('button', { name: /Ver a ficha BPO de AutoPeças Rota 9/ }).click()
  const valor = p.getByRole('button', { name: /^Paralelo até/ })
  await valor.click()
  await p.getByRole('button', { name: 'Fora do paralelo', exact: true }).click()
  ok(await ate(async () => /fora do paralelo/.test(await valor.innerText())), 'paralelo: "Fora do paralelo" limpa a data')
  await p.keyboard.press('Escape')
  await espera(p, 800)
  const linha = p.locator('main li', { hasText: 'AutoPeças Rota 9' }).first()
  ok(await ate(async () => /em implantação/.test(await linha.innerText()) && !/em paralelo/.test(await linha.innerText())), 'paralelo: a carteira mostra "em implantação"')
}

async function celular(p) {
  for (const r of ['#/bpo/rentabilidade?cliente=todos', '#/bpo/configuracao?cliente=todos', '#/financeiro/pagar', '#/financeiro/cobranca', '#/financeiro/resultado']) {
    await ir(p, r)
    // Sobra de poucos pixels = área de toque passando do fim, não lista longa.
    const fantasmas = await p.evaluate(() => [...document.querySelectorAll('main [data-area-rolagem="y"]')].filter((e) => { const s = e.scrollHeight - e.clientHeight; return s > 1 && s < 20 }).map((e) => (e.innerText || '').slice(0, 40)))
    ok(!fantasmas.length, `toque ${r}: nenhuma lista rola à toa`, fantasmas.join(' | '))
  }
}

/** Gaveta recém-aberta não acusa erro; o erro vem quando a pessoa mexe e deixa em branco. */
async function formularios(p) {
  for (const [rota, abrir, campo, erro] of [
    ['#/financeiro/contratos', 'Novo contrato', /^Descrição do item 1/, 'Todo item precisa de descrição e valor.'],
    ['#/bpo/carteira?cliente=todos', 'Pôr empresa no BPO', /^Razão social/, 'Informe a razão social.'],
  ]) {
    await ir(p, rota)
    await p.getByRole('button', { name: abrir }).first().click()
    const gaveta = p.getByRole('dialog')
    const alvo = gaveta.getByLabel(campo)
    await alvo.waitFor()
    ok((await gaveta.getByText(erro).count()) === 0, `formulário "${abrir}": abre sem acusar erro`)
    const aviso = gaveta.getByText(/^(Faltam? .+\.|Obrigatóri[oa] para .+\.)$/).first()
    const rodape = await gaveta.locator('footer').last().boundingBox()
    const onde = await aviso.boundingBox().catch(() => null)
    ok(onde && rodape && onde.y + onde.height <= rodape.y && (await gaveta.locator('button[type=submit]').isDisabled()), `formulário "${abrir}": com o botão apagado, o que falta está à vista`, JSON.stringify({ onde, rodape }))
    const caixa = await alvo.boundingBox()
    ok(caixa && caixa.width > 250, `formulário "${abrir}": no celular o campo cabe o texto`, `${caixa?.width}px`)
    await alvo.fill('x')
    await alvo.fill('')
    ok(await ate(async () => (await gaveta.getByText(erro).count()) > 0), `formulário "${abrir}": o erro aparece depois de mexer`)
    await p.keyboard.press('Escape')
  }
}

/** A lista com teto no Lab: o esmaecido (a máscara que o navegador aplica) existe só do lado que tem mais conteúdo. */
const lista = (modo) => async (p) => {
  const medir = () =>
    p.locator('[data-area-rolagem=y]:has(li)').last().evaluate((el) => {
      const e = getComputedStyle(el)
      const n = (v) => parseFloat(e.getPropertyValue(v)) || 0
      const borda = el.getBoundingClientRect().bottom
      const cortada = [...el.querySelectorAll('li')].some((l) => {
        const r = l.getBoundingClientRect()
        return r.top < borda - 10 && r.bottom > borda + 5
      })
      return { rola: el.scrollHeight - el.clientHeight, topo: Math.max(n('--esmaecer'), n('--esmaecer-js-topo')), fim: Math.max(n('--esmaecer-fim'), n('--esmaecer-js-fim')), mascara: e.maskImage !== 'none', cortada, conta: document.querySelector('[data-conta-lista]')?.textContent ?? '' }
    })
  const rolar = (y) => p.locator('[data-area-rolagem=y]:has(li)').last().evaluate((el, y) => el.scrollTo(0, y < 0 ? el.scrollHeight : y), y)
  for (const n of [0, 1, 8, 9, 200]) {
    await ir(p, `#/lab/ui/lista-rolavel?variante=${n}${modo === 'escuro' ? '&modo=escuro' : ''}&isolado=1`, 700)
    // O código do Lab só é baixado na primeira visita, e isso não conta no tempo da conferência: espera a ficha montar.
    await p.getByText(new RegExp(`^Lista com ${n} ite`)).waitFor({ timeout: 60000 })
    if (n === 0) {
      ok(await ate(async () => (await p.getByText('Nada por aqui').count()) === 1), `lista ${modo}: sem itens, explica o vazio`)
      continue
    }
    let m
    const cabe = n <= 8
    ok(await ate(async () => ((m = await medir()), cabe ? m.rola === 0 && !m.topo && !m.fim && !m.conta : m.rola > 0 && !m.topo && m.fim > 0 && m.mascara && m.cortada && m.conta === `8 de ${n}`)), `lista ${modo}: ${n} item(ns), ${cabe ? 'cabe e não esmaece' : 'no topo, a 8ª linha aparece cortada e esmaecida, com o total'}`, JSON.stringify(m))
    if (cabe) continue
    await rolar(n === 9 ? 24 : 2000)
    // A tela responde quando pode: espera o estado certo, e não um tempo fixo. O que não chega em 8 s é falha.
    let meio
    ok(await ate(async () => (meio = await medir()).topo > 0 && meio.fim > 0), `lista ${modo}: ${n} itens, no meio as duas bordas esmaecem`, JSON.stringify(meio))
    // A lista cresce ao chegar perto do fim: rola de novo até não haver mais o que mostrar.
    let fim
    ok(await ate(async () => (await rolar(-1), (fim = await medir()).topo > 0 && fim.fim < 1 && fim.conta === `${n} de ${n}`)), `lista ${modo}: ${n} itens, no fim só o topo esmaece`, JSON.stringify(fim))
  }
}

/** No celular, com a lista já no fim, o dedo sobre ela rola a página. */
async function encadeia(p) {
  await ir(p, '#/financeiro/cobranca', 2500)
  const achou = await p.evaluate(() => {
    const el = [...document.querySelectorAll('[data-area-rolagem=y] [data-area-rolagem=y]')].find((x) => x.scrollHeight - x.clientHeight > 20 && x.clientHeight > 150)
    const fora = el?.parentElement.closest('[data-area-rolagem=y]')
    if (!el || !fora) return null
    fora.scrollTop += el.getBoundingClientRect().top - 200
    el.scrollTop = el.scrollHeight
    window.__fora = fora
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: Math.min(r.bottom, innerHeight - 120) - 40, antes: fora.scrollTop, resta: fora.scrollHeight - fora.clientHeight - fora.scrollTop }
  })
  if (!achou) return ok(false, 'lista no celular: há uma lista com rolagem própria em Cobranças')
  const cdp = await p.context().newCDPSession(p)
  const toque = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: achou.x, y }] })
  await toque('touchStart', achou.y)
  for (let i = 1; i <= 20; i++) {
    await toque('touchMove', achou.y - i * 12)
    await p.waitForTimeout(16)
  }
  await toque('touchEnd')
  await p.waitForTimeout(400)
  const andou = (await p.evaluate(() => window.__fora.scrollTop)) - achou.antes
  ok(achou.resta > 50 && andou > 40, 'lista no celular: no fim da lista, o dedo rola a página', `andou ${andou}, restava ${achou.resta}`)
}

/** CNPJ alfanumérico (em vigor desde julho de 2026): aceito com ou sem pontuação, conferido pelos dígitos e guardado formatado. */
async function cnpj(p) {
  await ir(p, '#/bpo/carteira?cliente=todos')
  await p.getByRole('button', { name: 'Pôr empresa no BPO' }).first().click()
  const ficha = p.getByRole('dialog')
  const campo = ficha.getByLabel('CNPJ')
  await campo.fill('12.ABC.345/01DE-34')
  ok(await ate(async () => (await ficha.getByText('Os dígitos verificadores do CNPJ não conferem.').count()) > 0), 'cnpj: dígito verificador errado é acusado')
  await campo.fill('12.ABC.345/01DE-35')
  ok(await ate(async () => (await ficha.getByText(/CNPJ (com|não)|não conferem/).count()) === 0), 'cnpj: 12.ABC.345/01DE-35 é aceito na empresa nova')
  await ficha.getByLabel('Razão social').fill('Alfanumérica Ltda')
  await campo.fill('12abc34501de35')
  await ficha.getByRole('button', { name: 'Começar a implantação' }).click()
  await espera(p, 900)
  await p.reload() // O app abre a ficha da empresa criada; volta à carteira.
  await ir(p, '#/bpo/carteira?cliente=todos')
  await p.getByRole('button', { name: 'Pôr empresa no BPO' }).first().click()
  await p.getByRole('dialog').getByLabel('CNPJ').fill('12abc34501de35')
  ok(await ate(async () => (await p.getByRole('dialog').getByText(/Já cadastrado: .*Alfanumérica/).count()) > 0), 'cnpj: digitado sem pontuação e em minúsculas, é o mesmo cadastro')
  await p.keyboard.press('Escape')
  await ir(p, '#/bpo/visao')
  await p.getByRole('radio', { name: 'Contratantes' }).first().click()
  await p.getByRole('button', { name: 'Novo contratante' }).first().click()
  const novo = p.getByRole('dialog')
  await novo.getByLabel('CNPJ').fill('12.ABC.345/01DE-3')
  ok(await ate(async () => (await novo.getByText(/CNPJ incompleto/).count()) > 0), 'cnpj: contratante com CNPJ incompleto é acusado')
  await novo.getByLabel('CNPJ').fill('12.ABC.345/01DE-35')
  ok(await ate(async () => (await novo.getByText(/CNPJ incompleto|não conferem/).count()) === 0), 'cnpj: contratante aceita o alfanumérico')
}

/** O contato responde no WhatsApp: a conversa muda de situação sem aviso de permissão na tela. */
async function resposta(p) {
  await ir(p, '#/bpo/aprovacoes?cliente=c2')
  await p.getByRole('button', { name: 'Lembrar' }).first().click()
  ok(await ate(async () => (await p.getByText('Vi agora, aprovo depois do almoço.').count()) > 0, 45000), 'resposta: o contato responde no WhatsApp')
  await espera(p, 600)
  ok((await p.getByText('Isso não está disponível no app do cliente.').count()) === 0, 'resposta: sem aviso de permissão na tela do escritório')
}

;(async () => {
  const b = await chromium.launch()
  await Promise.all([
    contexto(b, 'vazio', { cenario: 'i0' }, vazio),
    contexto(b, 'novo', { conta: { escritorio: 'esc-horizonte', pessoa: /Helena ?Duarte/ } }, novo),
    contexto(b, 'volume', { cenario: 'i200' }, volume),
    contexto(b, 'parado', { cenario: 'i50' }, parado),
    contexto(b, 'parado', { cenario: 'i15.ts.oa' }, parado),
    contexto(b, 'edicao', {}, edicao),
    contexto(b, 'cnpj', {}, cnpj),
    contexto(b, 'lista', {}, lista('claro')),
    contexto(b, 'lista', { viewport: { width: 390, height: 844 }, toque: true }, lista('escuro')),
    contexto(b, 'encadeia', { viewport: { width: 390, height: 844 }, toque: true, cenario: 'i200' }, encadeia),
    contexto(b, 'celular', { viewport: { width: 390, height: 844 }, toque: true }, async (p) => {
      await celular(p)
      await formularios(p)
    }),
    contexto(b, 'resposta', {}, async (p) => {
      await paralelo(p)
      await resposta(p)
    }),
  ])
  await b.close()
  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo')
  process.exit(falhas ? 1 : 0)
})()

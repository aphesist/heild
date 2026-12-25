// A propriedade de todo valor que se edita no lugar, conferida nas telas reais:
//   1. editar grava (o banco muda);
//   2. "Desfazer" devolve as linhas idênticas às de antes, o registro inteiro, e o
//      texto na tela; nunca refaz a edição ao contrário;
//   3. duas edições seguidas e desfazer a primeira: só ela volta, a segunda fica;
//   4. editar, sair da tela e então desfazer: volta do mesmo jeito;
//   5. editar, sair da tela, recarregar e voltar: o valor novo está lá.
// E o roteiro passa por todo `<ValorEditavel` do código (lib/editaveis.cjs): lugar
// novo que ele não alcança é falha. O histórico (evento) só cresce e o carimbo
// `atualizado_em` e a hora de leitura da conversa são do relógio: ficam fora da comparação.
const { entrar, entrarApp } = require('./entrar.cjs')
const { lugares } = require('./editaveis.cjs')
const { roteiro, soDaTela, semDesfazer, semAlcance } = require('./roteiro-edicao.cjs')

const espera = (p, ms) => p.waitForTimeout(ms)
const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim()

/** O banco como ficou gravado no navegador (`tabela:id → linha em texto`): o que a pessoa encontra quando voltar. */
const lerBanco = (p) =>
  p.evaluate(() => {
    const ordenar = (v) => (Array.isArray(v) ? v.map(ordenar) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordenar(v[k])])) : v)
    const r = {}
    for (const chave of Object.keys(localStorage)) {
      const tabela = chave.match(/^heild:banco:[^:]+:(\w+)$/)?.[1]
      if (!tabela || tabela === 'evento' || tabela.startsWith('_')) continue
      for (const l of JSON.parse(localStorage.getItem(chave))) if (!/:lidas:/.test(l.id)) r[`${tabela}:${l.id}`] = JSON.stringify(ordenar({ ...l, atualizado_em: undefined }))
    }
    return r
  })
const diferenca = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])

/** Onde duas linhas em texto diferem, para o relatório. */
function onde(a, b) {
  if (!a || !b) return a ? 'a linha sumiu' : 'sobrou uma linha'
  let i = 0
  while (a[i] === b[i]) i++
  return `…${a.slice(Math.max(0, i - 40), i + 50)}… virou …${b.slice(Math.max(0, i - 40), i + 50)}…`
}

/** O mesmo banco sem a hora em que a prova rodou: duas rodadas da mesma edição têm carimbos diferentes. */
const comecou = Date.now()
const semHora = (banco) => Object.fromEntries(Object.entries(banco).map(([k, v]) => [k, v.replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, (t, d) => (Date.parse(d) >= comecou ? '"agora"' : t))]))

/** O contador de versão não volta: é da linha, não da edição. */
const semVersao = (banco) => Object.fromEntries(Object.entries(banco).map(([k, v]) => [k, v.replace(/,"versao":\d+(?=})|"versao":\d+,?/g, '')]))
const semCarimbos = (banco) => semVersao(semHora(banco))

/** Guarda e repõe o que o navegador tem: cada caso parte do mesmo ponto. */
const guardar = (p) => p.evaluate(() => JSON.stringify({ ...localStorage }))
async function repor(p, base, foto) {
  // Fora do app, para nenhuma escrita pendente da tela que sai cair por cima.
  await p.goto(base + 'favicon.svg')
  await p.evaluate((f) => {
    localStorage.clear()
    for (const [k, v] of Object.entries(JSON.parse(f))) localStorage.setItem(k, v)
  }, foto)
}

/** Tira os avisos da tela, para o "Desfazer" seguinte ser o da edição seguinte. */
const limparAvisos = async (p) => {
  for (let i = 0; i < 8; i++) {
    const x = p.locator('button[aria-label="Fechar notificação"]').first()
    if (!(await x.count())) break
    await x.dispatchEvent('click')
    await espera(p, 120)
  }
  await espera(p, 250)
}
/** O "Desfazer" do aviso que acabou de aparecer (a tela foi limpa antes): com outra edição depois, continua sendo o dele. */
const avisoNovo = async (p) => {
  const b = p.getByRole('button', { name: 'Desfazer', exact: true })
  if ((await b.count()) !== 1) throw new Error(`devia haver um aviso com "Desfazer", há ${await b.count()}`)
  return b.elementHandle()
}

const mesmo = (x, y) => JSON.stringify(x) === JSON.stringify(y)
/** Objeto, ou lista cujos itens têm id (vira um objeto por id): dá para olhar por dentro. */
const partes = (v) => (Array.isArray(v) ? (v.length && v.every((x) => typeof x?.id === 'string') ? Object.fromEntries(v.map((x) => [x.id, x])) : null) : v && typeof v === 'object' ? v : null)
/** Listas do mesmo tamanho (os horários por setor): item a item, pela posição. */
const mesmaLista = (...xs) => xs.every((x) => Array.isArray(x) && x.length === xs[0].length)
const chaves = (...xs) => [...new Set(xs.flatMap((x) => Object.keys(x ?? {})))]

/** Caminho do dado em que a primeira e a segunda mudança mexeram, se for o mesmo. */
function mesmoPonto(inicio, comA, comAB) {
  const pontos = (x, y, em = '') => {
    if (mesmo(x, y)) return []
    const [p, q] = mesmaLista(x, y) ? [x, y] : [partes(x), partes(y)]
    if (!p && q && (x ?? null) === null) return Object.keys(q).flatMap((k) => pontos(undefined, q[k], `${em}.${k}`))
    return p && q ? chaves(p, q).flatMap((k) => pontos(p[k], q[k], `${em}.${k}`)) : [em]
  }
  const ler = (t) => (t ? JSON.parse(t) : {})
  for (const k of diferenca(inicio, comA)) {
    const [a, b] = [pontos(ler(inicio[k]), ler(comA[k])), pontos(ler(comA[k]), ler(comAB[k]))]
    const igual = a.find((x) => b.some((y) => x === y || x.startsWith(`${y}.`) || y.startsWith(`${x}.`)))
    if (igual) return `${k}${igual}`
  }
}

/**
 * Desfeita só a primeira de duas edições, ponto a ponto: o que só ela mudou volta
 * ao começo; o que só a segunda mudou fica como está. O ponto que está como a segunda sozinha o deixa (`so`) está
 * certo: ela grava junto o que a tela mostrava no mesmo grupo. Devolve o primeiro ponto errado.
 */
function pontoErrado(inicio, comA, comAB, fim, so, em = '') {
  if (mesmo(fim, so)) return null
  if (mesmo(comA, comAB)) return mesmo(fim, inicio) ? null : `${em} devia voltar a ${JSON.stringify(inicio)?.slice(0, 60)} e está ${JSON.stringify(fim)?.slice(0, 60)}`
  if (mesmo(inicio, comA)) return mesmo(fim, comAB) ? null : `${em} devia ficar ${JSON.stringify(comAB)?.slice(0, 60)} e está ${JSON.stringify(fim)?.slice(0, 60)}`
  const todos = [inicio, comA, comAB, fim]
  const [i, a, ab, f] = mesmaLista(...todos) ? todos : todos.map(partes)
  const s = mesmaLista(...todos) ? so : partes(so)
  if (a && ab && f && (i || (inicio ?? null) === null || mesmo(inicio, []))) {
    for (const k of chaves(i, a, ab, f)) {
      // Carimbo e contador de versão não são conteúdo: fica o mais novo.
      if (k === 'atualizado_em' || (k === 'versao' && f[k] === ab[k])) continue
      const erro = pontoErrado(i?.[k], a[k], ab[k], f[k], s?.[k], `${em}.${k}`)
      if (erro) return erro
    }
    return null
  }
  // Lista sem id (o histórico de versões): sai o que a primeira pôs, fica o que a segunda pôs.
  if ([comA, comAB, fim].every(Array.isArray)) {
    const tem = (xs, x) => (xs ?? []).some((y) => mesmo(x, y))
    const deA = comA.filter((x) => !tem(inicio, x))
    const deB = comAB.filter((x) => !tem(comA, x))
    if (fim.some((x) => tem(deA, x))) return `${em} guarda o que a primeira edição pôs`
    return deB.every((x) => tem(fim, x)) ? null : `${em} perdeu o que a segunda edição pôs`
  }
  return `${em}: as duas edições mexeram aqui e o desfazer não recusou`
}

/** Os valores à vista: com uma gaveta aberta, só os dela (os de trás não recebem clique). */
const editaveis = (p) =>
  p.evaluate(() => {
    window.__editaveis = () => [...([...document.querySelectorAll('[role=dialog][data-state=open]')].at(-1) ?? document).querySelectorAll('button.valor-editavel')].filter((e) => e.getClientRects().length)
    return window.__editaveis().map((e) => e.getAttribute('aria-label').replace(/\s+/g, ' ').trim())
  })

/** A tela montou: os botões dela existem e a quantidade parou de mudar. Tempo fixo não serve, a máquina pode estar ocupada. */
async function assentar(p) {
  const quantos = () => p.evaluate(() => document.querySelectorAll('main button, main [role=tab], [role=dialog] button').length).catch(() => 0)
  let era = -1
  let iguais = 0
  for (const fim = Date.now() + 15000; Date.now() < fim && iguais < 3; await espera(p, 100)) {
    const n = await quantos()
    iguais = n > 0 && n === era ? iguais + 1 : 0
    era = n
  }
}

async function clicarPorNome(p, pedido) {
  const nome = pedido.replace(/\?$/, '')
  const procurar = () => p.evaluateHandle((n) => {
    const alvo = '[role=dialog] button, [role=dialog] [role=tab], [role=menuitem], [data-radix-popper-content-wrapper] button, main button, main [role=tab], main a[href], button'
    const nomeDe = (e) => (e.getAttribute('aria-label') || e.innerText || '').replace(/\s+/g, ' ').trim()
    const xs = [...document.querySelectorAll(alvo)].filter((e) => e.getClientRects().length)
    return xs.find((e) => nomeDe(e) === n) ?? xs.find((e) => nomeDe(e).startsWith(n))
  }, nome)
  let el = (await procurar()).asElement()
  if (!el && nome !== pedido) return
  // O que tem de estar lá pode demorar a montar.
  for (const fim = Date.now() + 10000; !el && Date.now() < fim; el = (await procurar()).asElement()) await espera(p, 150)
  if (!el) throw new Error(`o roteiro não achou "${nome}"`)
  await el.click({ timeout: 3000 }).catch(() => el.dispatchEvent('click'))
  await espera(p, 500)
}

const caixa = (p) => p.locator('[data-radix-popper-content-wrapper], [role=dialog][data-state=open]').last()
const aberta = (p) => p.locator('[data-valor-editavel][aria-expanded=true]').count()

/** Textos a tentar, do mais comum ao de formato próprio: o campo aceita o primeiro que valida. */
const candidatos = (v) => [v ? `${v} QA` : 'Texto do QA', '(11) 91234-5678', 'qa@exemplo.com.br', '11.222.333/0001-81', 'qa.exemplo.com.br', '7', '3550308', 'QA', '10/2026', '09/2026', 'SP-123456/O-1', 'https://exemplo.com.br/qa']

/**
 * Escolhe outro valor, seja qual for o tipo. Devolve o texto da opção (ou `true`), e `false` quando não há outro para
 * escolher. `repetir` é a opção de uma vez anterior: a lista muda de ordem com a outra edição, e a escolha tem de ser a mesma.
 */
async function escolherOutro(p, tipo, preferido, repetir) {
  const c = caixa(p)
  if (preferido && tipo === 'escolha') await c.locator('[role=option]').filter({ hasText: preferido }).first().click()
  else if (preferido) {
    await c.getByRole('textbox').first().fill(preferido)
    await p.keyboard.press('Enter')
  } else if (tipo === 'escolha' || tipo === 'entidade') {
    const outras = c.locator('[role=option][aria-selected=false]')
    const textos = (await outras.allInnerTexts()).map(norm)
    if (!textos.length) return false
    const qual = Math.max(0, textos.indexOf(repetir))
    await outras.nth(qual).click()
    return textos[qual] || true
  } else if (tipo === 'multipla') {
    const livre = c.locator('[aria-pressed=false]').first()
    const marcado = c.locator('[aria-pressed=true]').first()
    if (await livre.count()) await livre.click()
    else if (await marcado.count()) await marcado.click()
    else return false
    await c.getByRole('button', { name: /^Pronto/ }).click()
  } else if (tipo === 'intervalo') {
    const polo = c.locator('input[type=range]').first()
    await polo.focus()
    const antes = await polo.inputValue()
    await p.keyboard.press('ArrowRight')
    if ((await polo.inputValue()) === antes) await p.keyboard.press('ArrowLeft')
    await c.getByRole('button', { name: 'Aplicar' }).click()
  } else if (tipo === 'numero' || tipo === 'dinheiro') {
    const campo = c.locator('input').first()
    const n = Number((await campo.inputValue()).replace(/\./g, '').replace(',', '.')) || 0
    for (const v of [n + 1, n - 1, n + 10, 1, 5, 50]) {
      await campo.fill(String(v).replace('.', ','))
      await p.keyboard.press('Enter')
      await espera(p, 150)
      if (!(await aberta(p))) break
    }
  } else if (tipo === 'data') {
    const campo = c.locator('input[type=date]')
    const v = (await campo.inputValue()) || '2026-11-20'
    const d = new Date(`${v}T12:00:00Z`)
    d.setUTCDate(d.getUTCDate() + 1)
    await campo.fill(d.toISOString().slice(0, 10))
    await p.keyboard.press('Enter')
  } else if (tipo === 'competencia') await c.locator('[role=option][aria-selected=false]').first().click()
  else if (tipo === 'hora') {
    const campo = c.getByRole('textbox')
    const [h, m] = ((await campo.inputValue()) || '09:00').split(':').map(Number)
    for (const min of [h * 60 + m + 15, h * 60 + m - 15, h * 60 + m + 60]) {
      await campo.fill(`${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`)
      await p.keyboard.press('Enter')
      await espera(p, 150)
      if (!(await aberta(p))) break
    }
  } else if (tipo === 'cor') {
    const outra = c.locator('[role=radio][aria-checked=false]').first()
    if (await outra.count()) await outra.click()
    else {
      await c.getByRole('textbox').fill('#3388ff')
      await p.keyboard.press('Enter')
    }
  } else if (tipo === 'plano') {
    await c.getByRole('slider').focus()
    await p.keyboard.press('ArrowRight')
    await c.getByRole('button', { name: /Aplicar|Pronto|Usar/ }).first().click()
  } else {
    const campo = c.locator('textarea, input').first()
    const v = await campo.inputValue()
    const varias = await campo.evaluate((e) => e.tagName === 'TEXTAREA')
    for (const t of candidatos(v)) {
      if (t === v) continue
      await campo.fill(t)
      await p.keyboard.press(varias ? 'Control+Enter' : 'Enter')
      await espera(p, 150)
      if (!(await aberta(p))) break
    }
  }
  await espera(p, 250)
  if (await aberta(p)) {
    await p.keyboard.press('Escape')
    throw new Error('o roteiro não achou um valor que o campo aceite')
  }
  return true
}

/**
 * Abre o lugar, escolhe outro valor e confirma o que a tela perguntar. `pergunta`
 * é o que este campo tem de perguntar com este valor (o prazo depois do legal):
 * sem o diálogo, falha.
 */
async function mudar(p, indice, preferido, pergunta, repetir) {
  await editaveis(p)
  const g = (await p.evaluateHandle((i) => window.__editaveis()[i], indice)).asElement()
  if (!g) throw new Error('o valor saiu da tela')
  const tipo = await g.getAttribute('data-valor-editavel')
  await g.scrollIntoViewIfNeeded()
  // O aviso flutua 8 s por cima do canto da página: a pessoa espera ou fecha; a prova clica direto. Coberto por outra coisa, falha.
  await g.click({ timeout: 3000 }).catch((e) => (/aria-label="Notificações"/.test(e.message) ? g.dispatchEvent('click') : Promise.reject(e)))
  await espera(p, 350)
  const escolheu = await escolherOutro(p, tipo, preferido, repetir)
  if (!escolheu) {
    await p.keyboard.press('Escape')
    return false
  }
  await espera(p, 350)
  // Confirmação (prazo legal, teto, papel): o diálogo a mais, com "Voltar" ao lado; o botão que confirma é o último.
  const confirma = p.locator('[role=dialog][data-state=open]').filter({ has: p.locator('[data-slot=dialog-footer]') }).last()
  const perguntou = (await confirma.count()) && (await confirma.locator('[data-slot=dialog-footer] button').count()) === 2
  if (pergunta && !(perguntou && pergunta.test(norm(await confirma.innerText())))) throw new Error(`devia perguntar (${pergunta.source}) antes de gravar`)
  if (perguntou) {
    const motivo = confirma.locator('textarea')
    if (await motivo.count()) await motivo.fill('Motivo do QA')
    await confirma.locator('[data-slot=dialog-footer] button').last().click()
    await espera(p, 400)
  }
  await espera(p, 350)
  return escolheu
}

/** Roda também na prévia do e-mail, um quadro isolado que não tem armazenamento e não tem rotina nenhuma. */
const semRotinas = () => window.origin !== 'null' && sessionStorage.setItem('heild:sem-rotinas', '1')

/**
 * O contato é achado pelo id, não pela posição: muda o segundo, tira o primeiro (a
 * lista anda) e desfaz a mudança. O nome volta em quem mudou, e o outro segue fora.
 */
async function contatoTirado({ navegador, base, registrar }) {
  const ctx = await navegador.newContext({ viewport: { width: 1440, height: 1000 } })
  await ctx.addInitScript(semRotinas)
  const p = await ctx.newPage()
  p.setDefaultTimeout(12000)
  const nome = 'ficha do cliente | mudar um contato, tirar outro e desfazer a mudança'
  try {
    await entrar(p, base)
    await p.goto(base + '#/painel/societario?cliente=todos&ficha=c1')
    await espera(p, 1500)
    const nomes = () => p.locator('[role=group][aria-label^="Contato "]').evaluateAll((xs) => xs.map((x) => x.getAttribute('aria-label').slice(8)))
    const antes = await nomes()
    if (antes.length < 2) throw new Error(`a ficha precisa de dois contatos, tem ${antes.length}`)
    const segundo = (await editaveis(p)).findIndex((x) => x === `Nome do contato: ${antes[1]}, alterar` || x.startsWith(`Nome do contato: ${antes[1]}`))
    await mudar(p, segundo, 'Contato do QA')
    const aviso = await avisoNovo(p)
    await p.getByRole('group', { name: `Contato ${antes[0]}` }).getByRole('button', { name: 'Tirar contato' }).click()
    await espera(p, 500)
    const meio = await nomes()
    if (meio.includes(antes[0]) || meio[0] !== 'Contato do QA') throw new Error(`tirar o primeiro deixou ${meio.join(', ')}`)
    await aviso.dispatchEvent('click')
    await espera(p, 500)
    const fim = await nomes()
    registrar(nome, fim.join('|') === antes.slice(1).join('|') ? null : `ficou ${fim.join(', ') || 'sem contato'}; devia ficar ${antes.slice(1).join(', ')}`)
  } catch (e) {
    registrar(nome, norm(e.message.split('\n')[0]).slice(0, 200))
  }
  await ctx.close()
}

async function conferirRoteiro({ navegador, base, largura = 1440, altura = 1000, filtro, registrar, paralelo = Number(process.env.QA_NAVEGADORES) || 4 }) {
  const todos = lugares()
  const casa = todos.map((l) => ({ ...l, chave: `${l.arquivo}:${l.rotulo}`, com: new RegExp(l.regra.source.slice(0, -1) + ': ', 's') }))
  const vistos = new Set()
  const conta = { duas: 0, volta: 0, sair: 0 }
  const passos = roteiro.filter((r) => !filtro || filtro.test(`${r.rota} ${(r.abrir ?? []).join(' ')}`))
  const fila = [...passos]
  const umaTela = async (p, r, estado) => {
    const nome = `${r.rota}${r.abrir?.length ? ` › ${r.abrir.join(' › ')}` : ''}`
    const abrir = async () => {
      if (r.app && !estado.app) {
        await entrarApp(p, base)
        estado.app = true
      }
      await p.goto(base + (r.app ? '#/app/mais' : '#/inicio/time'))
      await espera(p, 300)
      await p.goto(base + r.rota)
      await espera(p, 1200)
      await assentar(p)
      for (const b of r.abrir ?? []) await clicarPorNome(p, b)
      if (r.abrirCom) await r.abrirCom(p)
    }
    if (r.preparar) {
      await p.goto(base + r.rota)
      await espera(p, 1200)
      await assentar(p)
      await r.preparar(p)
    }
    await abrir()
    const lugarDe = (rotulo) => casa.filter((l) => (r.de ? l.arquivo.includes(r.de) : true) && !l.solto && l.com.test(rotulo))
    // Uma amostra de cada lugar: a primeira com valor e a primeira vazia (desfazer para o vazio é outro caminho).
    const amostra = []
    const ja = new Set()
    for (const [i, rotulo] of (await editaveis(p)).entries()) {
      const achados = lugarDe(rotulo)
      achados.forEach((l) => vistos.add(l.chave))
      const chave = `${achados[0]?.chave ?? rotulo.split(':')[0].replace(/\d+/g, '#')}|${/sem valor, alterar$/.test(rotulo)}`
      if (r.todos || !ja.has(chave)) amostra.push({ i, rotulo })
      ja.add(chave)
    }
    if (r.so) amostra.splice(0, amostra.length, ...amostra.filter((a) => r.so.includes(a.rotulo.split(': ')[0])))
    if (!amostra.length) return registrar(nome, 'o roteiro abriu a tela e não achou nada para editar')
    const daTela = (campo) => soDaTela[campo]?.some((a) => (r.de ? r.de.includes(a) || a.includes(r.de) : casa.some((l) => l.arquivo.includes(a) && l.com.test(`${campo}: `))))
    const mudaram = []
    for (const { i, rotulo } of amostra) {
      const campo = rotulo.split(': ')[0]
      const caso = `${nome} | ${campo}`
      const preferido = r.valores?.[campo]
      const pergunta = r.pergunta?.[campo]
      try {
        const antes = await lerBanco(p)
        const telaAntes = await editaveis(p)
        if (!(await mudar(p, i, preferido, pergunta))) {
          registrar(caso, null, 'só tem uma opção')
          continue
        }
        const depois = await lerBanco(p)
        const mexeu = diferenca(antes, depois)
        if (daTela(campo)) {
          registrar(caso, null)
          // Um filtro muda o que está à vista: volta ao começo antes do próximo valor.
          await abrir()
          continue
        }
        if (!mexeu.length) {
          registrar(caso, 'mudou na tela e não gravou nada')
          continue
        }
        const botao = p.getByRole('button', { name: 'Desfazer', exact: true }).last()
        if (!(await botao.count())) {
          const motivo = Object.entries(semDesfazer).find(([k]) => campo.startsWith(k))?.[1]
          registrar(caso, motivo ? null : 'gravou e não ofereceu Desfazer', motivo)
          mudaram.push({ i, campo, rotulo, preferido, pergunta, ja: true })
          continue
        }
        await botao.dispatchEvent('click')
        await espera(p, 450)
        const voltou = await lerBanco(p)
        const sobrou = diferenca(antes, voltou)
        const telaVoltou = await editaveis(p)
        if (sobrou.length) registrar(caso, `depois de desfazer, ${sobrou.join(', ')} não voltou igual: ${onde(antes[sobrou[0]], voltou[sobrou[0]])}`)
        else if (telaVoltou.join('|') !== telaAntes.join('|')) registrar(caso, `o banco voltou e a tela não: ${telaVoltou.find((x, k) => x !== telaAntes[k]) ?? 'um valor sumiu'}`)
        else {
          registrar(caso, null)
          mudaram.push({ i, campo, rotulo, preferido, pergunta })
        }
      } catch (e) {
        await p.keyboard.press('Escape').catch(() => {})
        registrar(caso, norm(e.message.split('\n')[0]).slice(0, 200))
        await abrir().catch(() => {})
      }
    }
    // Edita A, edita B, desfaz A pelo aviso dele: A volta, B fica. E, à parte, sai da tela antes de desfazer.
    const podem = mudaram.filter((m) => !m.ja)
    await espera(p, 400)
    const foto = await guardar(p)
    for (const [k, a] of podem.entries()) {
      const b = podem.length > 1 ? podem[(k + 1) % podem.length] : null
      const caso = `${nome} | ${a.campo}`
      if (b) {
        const nomeDuas = `${caso} e depois ${b.campo}, desfazer o primeiro`
        try {
          await repor(p, base, foto)
          await abrir()
          const inicio = await lerBanco(p)
          // Só B, para saber como B fica sozinho; depois tudo de volta e o par.
          const escolhaB = await mudar(p, b.i, b.preferido, b.pergunta)
          if (!escolhaB) continue
          const soB = await lerBanco(p)
          await (await avisoNovo(p)).dispatchEvent('click')
          await espera(p, 450)
          await limparAvisos(p)
          const resto = diferenca(inicio, await lerBanco(p))
          if (resto.length) throw new Error(`desfazer a segunda sozinha não voltou ao ponto de partida: ${resto.join(', ')}`)
          const antesTela = (await editaveis(p)).length
          if (!(await mudar(p, a.i, a.preferido, a.pergunta))) continue
          // A primeira mudança pode levar a segunda junto (trocar o cliente tira a tarefa): aí o par não é independente.
          const mudouA = await lerBanco(p)
          const aviso = await avisoNovo(p)
          const lugar = (await editaveis(p)).findIndex((x) => x === b.rotulo)
          if (lugar < 0 || (await editaveis(p)).length !== antesTela) {
            registrar(nomeDuas, null, 'a primeira mudança tira a segunda da tela')
            continue
          }
          if (!(await mudar(p, lugar, b.preferido, b.pergunta, escolhaB))) continue
          const comOsDois = await lerBanco(p)
          if (!diferenca(mudouA, comOsDois).length) throw new Error('a segunda edição não gravou')
          await aviso.dispatchEvent('click')
          await espera(p, 450)
          const fim = await lerBanco(p)
          // Depois de um ato que consome a edição (concluir, enviar), recusar é o certo, com o porquê.
          const consumida = await p.getByText(/[Ii]sto já foi/).count()
          const recusou = await p.getByText(/então nada voltou|Nada voltou\./).count()
          conta.duas++
          if (recusou) {
            // Recusar só vale quando as duas mexem no mesmo dado; e aí nada pode ter mudado.
            const comum = mesmoPonto(inicio, mudouA, comOsDois)
            registrar(nomeDuas, diferenca(comOsDois, fim).length ? 'recusou e mesmo assim gravou' : comum || consumida ? null : 'recusou desfazer, e as duas mudanças são de dados diferentes', comum ? `mesmo dado: ${comum}` : consumida ? 'a segunda mudança consumiu a primeira' : undefined)
          } else {
            // E a segunda também volta: no fim, tudo como no começo.
            await (await avisoNovo(p)).dispatchEvent('click')
            await espera(p, 450)
            const voltou = await lerBanco(p)
            const linha = (banco, x) => (banco[x] ? JSON.parse(banco[x]) : undefined)
            // Desfeita a primeira, o banco é o de quem só fez a segunda. Se a segunda depende da primeira (uma hora, um id novo), ponto a ponto.
            const errados = diferenca(semCarimbos(soB), semCarimbos(fim))
              .map((x) => {
                const e = pontoErrado(...[inicio, mudouA, comOsDois, fim, soB].map((b) => linha(semCarimbos(b), x)))
                return e && `${x}${e}`
              })
              .filter(Boolean)
            // Desfeitas as duas, o estado inteiro é o de antes: nem chave vazia sobra.
            const tudo = diferenca(semVersao(inicio), semVersao(voltou))
            registrar(nomeDuas, errados.length ? errados[0] : tudo.length ? `desfeitas as duas, ${tudo[0]} não voltou inteiro: ${onde(inicio[tudo[0]], voltou[tudo[0]])}` : null)
          }
        } catch (e) {
          await p.keyboard.press('Escape').catch(() => {})
          registrar(nomeDuas, norm(e.message.split('\n')[0]).slice(0, 200))
        }
      }
      if (b) {
        const nomeVolta = `${caso} e depois ${b.campo}, desfazer a segunda e então a primeira`
        try {
          await repor(p, base, foto)
          await abrir()
          const inicio = await lerBanco(p)
          const quantos = (await editaveis(p)).length
          if (!(await mudar(p, a.i, a.preferido, a.pergunta))) continue
          const mudouA = await lerBanco(p)
          const doA = await avisoNovo(p)
          const lugar = (await editaveis(p)).findIndex((x) => x === b.rotulo)
          if (lugar >= 0 && (await editaveis(p)).length === quantos && (await mudar(p, lugar, b.preferido, b.pergunta))) {
            const avisos = await p.getByRole('button', { name: 'Desfazer', exact: true }).elementHandles()
            let doB
            for (const x of avisos) if (!(await x.evaluate((n, m) => n === m, doA))) doB = x
            if (!doB) throw new Error('a segunda edição não abriu o aviso dela')
            await doB.dispatchEvent('click')
            await espera(p, 450)
            const semB = diferenca(semCarimbos(mudouA), semCarimbos(await lerBanco(p)))
            await doA.dispatchEvent('click')
            await espera(p, 450)
            const fim = await lerBanco(p)
            const tudo = diferenca(semVersao(inicio), semVersao(fim))
            conta.volta++
            registrar(nomeVolta, semB.length ? `desfeita a segunda, ${semB[0]} não é o de quem só fez a primeira` : tudo.length ? `desfeitas as duas, ${tudo[0]} não voltou inteiro: ${onde(inicio[tudo[0]], fim[tudo[0]])}` : null)
          }
        } catch (e) {
          await p.keyboard.press('Escape').catch(() => {})
          registrar(nomeVolta, norm(e.message.split('\n')[0]).slice(0, 200))
        }
      }
      if (k > 2) continue
      const nomeSair = `${caso}, sair e desfazer`
      try {
        await repor(p, base, foto)
        await abrir()
        const inicio = await lerBanco(p)
        if (!(await mudar(p, a.i, a.preferido, a.pergunta))) continue
        if (!diferenca(inicio, await lerBanco(p)).length) throw new Error('a edição não gravou')
        await avisoNovo(p)
        await p.goto(base + (r.app ? '#/app/mais' : '#/inicio/time'))
        await espera(p, 500)
        await (await avisoNovo(p)).dispatchEvent('click')
        await espera(p, 450)
        const sobrou = diferenca(inicio, await lerBanco(p))
        conta.sair++
        registrar(nomeSair, sobrou.length ? `${sobrou.join(', ')} não voltou igual: ${onde(inicio[sobrou[0]], (await lerBanco(p))[sobrou[0]])}` : null)
      } catch (e) {
        await p.keyboard.press('Escape').catch(() => {})
        registrar(nomeSair, norm(e.message.split('\n')[0]).slice(0, 200))
      }
    }
    if (podem.length) {
      await repor(p, base, foto)
      await abrir()
    }

    // De novo, agora para ficar: sai, recarrega, volta, e a tela mostra o mesmo.
    const ficou = []
    for (const m of mudaram) {
      try {
        const antes = await lerBanco(p)
        // Outra edição pode ter mudado este de lugar, ou tirado da tela.
        const lugar = (await editaveis(p)).findIndex((x) => x === m.rotulo)
        if (lugar < 0) {
          if (!mudaram.length || mudaram[0] === m) throw new Error('o valor saiu da tela antes de ser editado')
          registrar(`${nome} | ${m.campo}, para ficar`, null, 'outra edição desta tela o tirou de lugar')
          continue
        }
        if (!(await mudar(p, lugar, m.preferido, m.pergunta))) continue
        if (!diferenca(antes, await lerBanco(p)).length) throw new Error('editou de novo e não gravou nada')
        ficou.push(m.campo)
      } catch (e) {
        await p.keyboard.press('Escape').catch(() => {})
        registrar(`${nome} | ${m.campo}, para ficar`, norm(e.message.split('\n')[0]).slice(0, 200))
      }
    }
    if (!ficou.length) return registrar(`${nome} | sair e voltar`, mudaram.length ? 'nenhuma edição ficou para conferir ao voltar' : null)
    const esperado = (await editaveis(p)).filter((x) => !daTela(x.split(': ')[0]))
    const banco = await lerBanco(p)
    await espera(p, 300)
    await p.goto(base + (r.app ? '#/app/mais' : '#/inicio/time'))
    await p.reload()
    await espera(p, 1500)
    try {
      await abrir()
      const voltou = (await editaveis(p)).filter((x) => !daTela(x.split(': ')[0]))
      const [a, b] = [[...esperado].sort(), [...voltou].sort()]
      const perdido = a.find((x, k) => x !== b[k])
      const depois = await lerBanco(p)
      const [antesDeSair, aoVoltar] = [semHora(banco), semHora(depois)]
      const linhas = diferenca(antesDeSair, aoVoltar)
      registrar(`${nome} | sair e voltar`, perdido || a.length !== b.length ? `sumiu "${perdido ?? 'um valor'}"; no lugar, "${b.find((x, k) => x !== a[k]) ?? 'nada'}"` : linhas.length ? `o banco mudou só de sair e voltar: ${linhas.slice(0, 3).join(', ')}: ${onde(antesDeSair[linhas[0]], aoVoltar[linhas[0]])}` : null)
    } catch (e) {
      registrar(`${nome} | sair e voltar`, norm(e.message.split('\n')[0]).slice(0, 200))
    }
  }
  await Promise.all(
    Array.from({ length: paralelo }, async () => {
      while (fila.length) {
        const r = fila.shift()
        // Cada tela com o seu banco limpo: o que uma mudou não muda o ponto de partida da outra.
        const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, ...(largura < 1024 ? { hasTouch: true, isMobile: true } : {}) })
        // Sem o trabalho de fundo do time, que grava ao mesmo tempo e se confundiria com a edição.
        await ctx.addInitScript(semRotinas)
        // O aviso dura 8 s; com a máquina cheia, a segunda edição chega depois dele. Aqui dura um minuto.
        await ctx.addInitScript(() => {
          const st = window.setTimeout
          window.setTimeout = (f, ms, ...a) => st(f, ms === 8000 ? 60000 : ms, ...a)
        })
        const p = await ctx.newPage()
        p.setDefaultTimeout(12000)
        const erros = []
        p.on('pageerror', (e) => erros.push(e.message))
        try {
          await entrar(p, base)
          await umaTela(p, r, {})
        } catch (e) {
          registrar(`${r.rota} ${(r.abrir ?? []).join(' › ')}`, norm(e.message.split('\n')[0]).slice(0, 200))
        }
        if (erros.length) registrar(`${r.rota} | erro da página`, erros[0].slice(0, 200))
        await ctx.close()
      }
    }),
  )
  if (!filtro || filtro.test('contato')) await contatoTirado({ navegador, base, registrar })
  console.log(`Duas edições seguidas: ${conta.duas} pares desfeitos da primeira para a segunda e ${conta.volta} da segunda para a primeira. Sair e desfazer: ${conta.sair}.`)
  if (!filtro)
    for (const l of casa) {
      if (l.solto || vistos.has(l.chave)) continue
      const motivo = semAlcance[l.chave]
      registrar(`alcance | ${l.arquivo}:${l.linha} ${l.rotulo}`, motivo ? null : 'o roteiro não passa por este valor editável: acrescente a tela em lib/roteiro-edicao.cjs', motivo)
    }
}
module.exports = { conferirRoteiro }

// A propriedade de todo valor que se edita no lugar, conferida nas telas reais:
//   1. editar grava (o banco muda);
//   2. "Desfazer" devolve as linhas idênticas às de antes, o registro inteiro, e o
//      texto na tela; nunca refaz a edição ao contrário;
//   3. editar, sair da tela, recarregar e voltar: o valor novo está lá.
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
      if (!tabela || tabela === 'evento' || tabela === '_semeado') continue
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

/** Os valores à vista: com uma gaveta aberta, só os dela (os de trás não recebem clique). */
const editaveis = (p) =>
  p.evaluate(() => {
    window.__editaveis = () => [...([...document.querySelectorAll('[role=dialog][data-state=open]')].at(-1) ?? document).querySelectorAll('button.valor-editavel')].filter((e) => e.getClientRects().length)
    return window.__editaveis().map((e) => e.getAttribute('aria-label').replace(/\s+/g, ' ').trim())
  })

async function clicarPorNome(p, pedido) {
  const nome = pedido.replace(/\?$/, '')
  const h = await p.evaluateHandle((n) => {
    const alvo = '[role=dialog] button, [role=dialog] [role=tab], [role=menuitem], [data-radix-popper-content-wrapper] button, main button, main [role=tab], main a[href], button'
    const nomeDe = (e) => (e.getAttribute('aria-label') || e.innerText || '').replace(/\s+/g, ' ').trim()
    const xs = [...document.querySelectorAll(alvo)].filter((e) => e.getClientRects().length)
    return xs.find((e) => nomeDe(e) === n) ?? xs.find((e) => nomeDe(e).startsWith(n))
  }, nome)
  const el = h.asElement()
  if (!el && nome !== pedido) return
  if (!el) throw new Error(`o roteiro não achou "${nome}"`)
  await el.click({ timeout: 3000 }).catch(() => el.dispatchEvent('click'))
  await espera(p, 500)
}

const caixa = (p) => p.locator('[data-radix-popper-content-wrapper], [role=dialog][data-state=open]').last()
const aberta = (p) => p.locator('[data-valor-editavel][aria-expanded=true]').count()

/** Textos a tentar, do mais comum ao de formato próprio: o campo aceita o primeiro que valida. */
const candidatos = (v) => [v ? `${v} QA` : 'Texto do QA', '(11) 91234-5678', 'qa@exemplo.com.br', '11.222.333/0001-81', 'qa.exemplo.com.br', '7', '3550308', 'QA', '10/2026', '09/2026', 'SP-123456/O-1', 'https://exemplo.com.br/qa']

/** Escolhe outro valor, seja qual for o tipo. Devolve `false` quando não há outro para escolher. */
async function escolherOutro(p, tipo, preferido) {
  const c = caixa(p)
  if (preferido && tipo === 'escolha') await c.locator('[role=option]').filter({ hasText: preferido }).first().click()
  else if (preferido) {
    await c.getByRole('textbox').first().fill(preferido)
    await p.keyboard.press('Enter')
  } else if (tipo === 'escolha' || tipo === 'entidade') {
    const outra = c.locator('[role=option][aria-selected=false]').first()
    if (!(await outra.count())) return false
    await outra.click()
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

/** Abre o lugar, escolhe outro valor e confirma o que a tela perguntar. */
async function mudar(p, indice, preferido) {
  await editaveis(p)
  const g = (await p.evaluateHandle((i) => window.__editaveis()[i], indice)).asElement()
  if (!g) throw new Error('o valor saiu da tela')
  const tipo = await g.getAttribute('data-valor-editavel')
  await g.scrollIntoViewIfNeeded()
  await g.click()
  await espera(p, 350)
  const dialogos = await p.locator('[role=dialog][data-state=open], [role=alertdialog]').count()
  if (!(await escolherOutro(p, tipo, preferido))) {
    await p.keyboard.press('Escape')
    return false
  }
  await espera(p, 350)
  // Confirmação (prazo legal, teto, papel): o diálogo a mais, com "Voltar" ao lado; o botão que confirma é o último.
  const confirma = p.locator('[role=dialog][data-state=open]').filter({ has: p.locator('[data-slot=dialog-footer]') }).last()
  if (dialogos >= 0 && (await confirma.count()) && (await confirma.locator('[data-slot=dialog-footer] button').count()) === 2) {
    const motivo = confirma.locator('textarea')
    if (await motivo.count()) await motivo.fill('Motivo do QA')
    await confirma.locator('[data-slot=dialog-footer] button').last().click()
    await espera(p, 400)
  }
  await espera(p, 350)
  return true
}

async function conferirRoteiro({ navegador, base, largura = 1440, altura = 1000, filtro, registrar, paralelo = 4 }) {
  const todos = lugares()
  const casa = todos.map((l) => ({ ...l, chave: `${l.arquivo}:${l.rotulo}`, com: new RegExp(l.regra.source.slice(0, -1) + ': ', 's') }))
  const vistos = new Set()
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
      for (const b of r.abrir ?? []) await clicarPorNome(p, b)
      if (r.abrirCom) await r.abrirCom(p)
    }
    if (r.preparar) {
      await p.goto(base + r.rota)
      await espera(p, 1200)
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
    if (!amostra.length) return registrar(nome, 'o roteiro abriu a tela e não achou nada para editar')
    const daTela = (campo) => soDaTela[campo]?.some((a) => (r.de ?? '').includes(a) || a.includes(r.de ?? '-'))
    const mudaram = []
    for (const { i, rotulo } of amostra) {
      const campo = rotulo.split(': ')[0]
      const caso = `${nome} | ${campo}`
      const preferido = r.valores?.[campo]
      try {
        const antes = await lerBanco(p)
        const telaAntes = await editaveis(p)
        if (!(await mudar(p, i, preferido))) {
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
          mudaram.push({ i, campo, preferido, ja: true })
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
          mudaram.push({ i, campo, preferido })
        }
      } catch (e) {
        await p.keyboard.press('Escape').catch(() => {})
        registrar(caso, norm(e.message.split('\n')[0]).slice(0, 200))
        await abrir().catch(() => {})
      }
    }
    // De novo, agora para ficar: sai, recarrega, volta, e a tela mostra o mesmo.
    const ficou = []
    for (const m of mudaram) {
      try {
        const antes = await editaveis(p)
        if (!m.ja) await mudar(p, m.i, m.preferido)
        const depois = await editaveis(p)
        // Outra edição pode ter mudado de lugar ou tirado este da tela: confere só o que ficou à vista.
        if (depois.length === antes.length) ficou.push(m.campo)
      } catch {
        await p.keyboard.press('Escape').catch(() => {})
      }
    }
    if (!ficou.length) return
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
      const linhas = diferenca(banco, depois).filter((k) => /^registro_tela:/.test(k) === false)
      registrar(`${nome} | sair e voltar`, perdido || a.length !== b.length ? `sumiu "${perdido ?? 'um valor'}"; no lugar, "${b.find((x, k) => x !== a[k]) ?? 'nada'}"` : null, linhas.length ? `mudou ao voltar: ${linhas.slice(0, 3).join(', ')}: ${onde(banco[linhas[0]], depois[linhas[0]])}` : undefined)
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
        await ctx.addInitScript(() => sessionStorage.setItem('heild:sem-rotinas', '1'))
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
  if (!filtro)
    for (const l of casa) {
      if (l.solto || vistos.has(l.chave)) continue
      const motivo = semAlcance[l.chave]
      registrar(`alcance | ${l.arquivo}:${l.linha} ${l.rotulo}`, motivo ? null : 'o roteiro não passa por este valor editável: acrescente a tela em lib/roteiro-edicao.cjs', motivo)
    }
}
module.exports = { conferirRoteiro }

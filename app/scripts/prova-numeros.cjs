// Prova da ida e volta dos números (src/lib/numeros.ts): o que o campo mostra tem de ser lido de volta igual, e a
// planilha recebe número que planilha lê. Primeiro a conta, carregada pelo Vite; com URL_APP, também na tela:
//   - contrato com centavos aberto em "Criar nova versão" (o campo já nasceu com "1234.56", lido como 123456);
//   - número com vírgula editado no lugar (juros de 1,5% já viraram 15%).
//
// Uso: node scripts/prova-numeros.cjs                                 (só a conta)
//      URL_APP=http://localhost:6100/ node scripts/prova-numeros.cjs  (a conta e a tela)
// Na tela também abre, um a um, os campos de número e de dinheiro que se editam no lugar: o foco cai no campo, e Enter
// sem mexer não muda o texto nem o banco.
const path = require('path')

let falhas = 0
const ok = (r, m) => {
  if (!r) falhas++
  console.log(`${r ? 'ok   ' : 'FALHA'} ${m}`)
}

async function conta() {
  const { createServer } = await import('vite')
  const vite = await createServer({ root: path.join(__dirname, '..'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', cacheDir: path.join(require('os').tmpdir(), 'heild-prova-vite'), optimizeDeps: { noDiscovery: true } })
  const n = await vite.ssrLoadModule('/src/lib/numeros.ts')
  const valores = [0, 0.01, 0.1, 0.5, 1, 1.5, 9.99, 49.9, 100, 999.99, 1000, 1000.5, 1234, 1234.5, 1234.56, 12345.67, 123456.78, 1234567.89, 98765432.1, 0.1 + 0.2, 1234.1 + 0.46, -0.01, -1234.56, -5]
  const centavos = (v) => Math.round(v * 100) / 100
  const erra = (f) => valores.filter((v) => centavos(f(v)) !== centavos(v))
  const volta = { paraCampo: erra((v) => n.lerNumero(n.paraCampo(v))), decimal: erra((v) => n.lerNumero(n.decimal(v, 2))), dinheiro: erra((v) => n.lerNumero(n.dinheiro(v))), paraPlanilha: erra((v) => Number(n.paraPlanilha(v).replace(',', '.'))) }
  for (const [nome, ruins] of Object.entries(volta)) ok(!ruins.length, `ida e volta por ${nome} (${valores.length} valores)${ruins.length ? `: ${ruins.join(', ')}` : ''}`)
  ok(valores.every((v) => /^-?\d+(,\d{1,2})?$/.test(n.paraCampo(centavos(v))) && /^-?\d+,\d{2}$/.test(n.paraPlanilha(v))), 'o campo e a planilha não levam ponto de milhar nem resto de conta')
  const lidos = { '1.234,56': 1234.56, '1234,56': 1234.56, 'R$ 1.234,56': 1234.56, '1.234': 1234, '1.234.567': 1234567, '49.90': 49.9, '1234.56': 1234.56, '0,5': 0.5, '0.5': 0.5, ',5': 0.5, '12': 12, '-1.234,56': -1234.56, '−30': -30, '4,62%': 4.62, ' 80 ': 80 }
  const errados = Object.entries(lidos).filter(([t, v]) => n.lerNumero(t) !== v)
  ok(!errados.length, `lerNumero lê ${Object.keys(lidos).length} jeitos de escrever${errados.length ? `: ${errados.map(([t]) => `"${t}" deu ${n.lerNumero(t)}`).join(', ')}` : ''}`)
  ok(['', 'abc', '-', '1,2,3', '10-20', '1.2.3'].every((t) => Number.isNaN(n.lerNumero(t))), 'o que não se lê como número é NaN, e não um palpite')
  const extremos = [
    [n.porcento(999), '999%'], [n.porcento(999.01), 'acima de 999%'], [n.porcento(-1000), 'abaixo de −999%'], [n.porcento(0), '0%'], [n.porcento(-30), '−30%'],
    [n.variacao(4.5), '+4,5%'], [n.variacao(0), '0%'], [n.variacao(5000), 'acima de 999%'],
    [n.duracao(0), '0 min'], [n.duracao(59.6), '1h'], [n.duracao(440), '7h20'], [n.duracao(86400), '1.440h'],
    [n.horas(31.5), '31,5 h'], [n.horas(19997.4), '19.997 h'], [n.dinheiro(1234.5).replace(/\s/g, ' '), 'R$ 1.234,50'],
  ].filter(([a, b]) => a !== b)
  ok(!extremos.length, `extremos de cada conta${extremos.length ? `: ${JSON.stringify(extremos)}` : ''}`)
  const t = await vite.ssrLoadModule('/src/lib/tamanho.ts')
  const l = await vite.ssrLoadModule('/src/lib/plural.ts')
  const confere = (nome, pares) => {
    const ruins = pares.filter(([deu, certo]) => String(deu).replace(/\s/g, ' ') !== certo)
    ok(!ruins.length, `${nome} (${pares.length} casos)${ruins.length ? `: ${JSON.stringify(ruins)}` : ''}`)
  }
  confere('zero nunca tem sinal', [
    [n.porcento(-0.4, 0), '0%'], [n.porcento(-0), '0%'], [n.porcento(-0.04, 1, 1), '0,0%'], [n.variacao(-0.4, 0), '0%'], [n.variacao(0.4, 0), '0%'], [n.variacao(-0.0000001), '0%'],
    [n.decimal(-0.04), '0,0'], [n.decimal(-0, 0), '0'], [n.horas(-0.04), '0 h'], [n.horas(-0), '0 h'], [n.dinheiro(-0.004), 'R$ 0,00'], [n.dinheiro(-0.4, 0), 'R$ 0'], [n.duracao(-0.4), '0 min'], [l.comMilhar(-0), '0'],
  ])
  const vazios = [null, undefined, NaN, Infinity, -Infinity]
  confere('dado que falta sai “—”, sem quebrar', [
    ...['porcento', 'variacao', 'decimal', 'horas', 'duracao', 'dinheiro', 'confianca', 'confiancaPct'].flatMap((f) => vazios.map((v) => [n[f](v), '—'])),
    ...vazios.map((v) => [t.tamanhoLegivel(v), '—']), [l.comMilhar(NaN), '—'], [l.plural(NaN, 'dia', 'dias'), '— dias'], [n.paraCampo(null), ''], [n.paraPlanilha(undefined), ''],
  ])
  confere('alíquota e taxa mostram as casas que têm', [
    [n.porcento(0.076 * 100), '7,6%'], [n.porcento(7.625), '7,625%'], [n.porcento(1.77), '1,77%'], [n.porcento(0.0354 * 100), '3,54%'], [n.porcento(0.033), '0,033%'], [n.porcento(2), '2%'], [n.porcento(-12.5), '−12,5%'], [n.variacao(2.125), '+2,125%'],
  ])
  confere('confiança só é 1 quando é exatamente 1', [
    [n.confianca(1), '1,00'], [n.confianca(0.995), '0,99'], [n.confianca(0.9999), '0,99'], [n.confianca(0.29), '0,29'], [n.confianca(0.57), '0,57'], [n.confianca(0), '0,00'], [n.confiancaPct(1), '100%'], [n.confiancaPct(0.999), '99%'], [n.confiancaPct(0.57), '57%'],
  ])
  confere('horas e minutos', [
    [n.horas(1.25, 2), '1,25 h'], [n.horas(1234.25, 2), '1.234,25 h'], [n.horas(1.5, 2), '1,5 h'], [n.duracao(-1294), '−21h34'], [n.duracao(-20), '−20 min'],
  ])
  confere('tamanho de arquivo vira no 1.000', [
    [t.tamanhoLegivel(0), '0 B'], [t.tamanhoLegivel(999), '999 B'], [t.tamanhoLegivel(1000), '1 KB'], [t.tamanhoLegivel(320 * 1024), '320 KB'], [t.tamanhoLegivel(999.4 * 1024), '999 KB'], [t.tamanhoLegivel(999.6 * 1024), '1,0 MB'],
    [t.tamanhoLegivel(999.9 * 1024 ** 2), '999,9 MB'], [t.tamanhoLegivel(999.96 * 1024 ** 2), '1,0 GB'], [t.tamanhoLegivel(1024 ** 3), '1,0 GB'],
  ])
  const falta = (x) => l.faltam(x)
  confere('“falta” concorda com o item', [
    [falta('13º salário'), 'falta 13º salário'], [falta('2ª via'), 'falta 2ª via'], [falta('alvarás'), 'faltam alvarás'], [falta('alvará'), 'falta alvará'], [falta('doze notas'), 'faltam doze notas'], [falta('uma nota'), 'falta uma nota'], [falta('1.200 notas'), 'faltam 1.200 notas'],
    [falta([]), ''], [falta(''), ''], [falta(['', 'CPF']), 'falta CPF'], [l.faltam('os documentos do cliente final', ['Chegou:', 'Chegaram:']), 'Chegaram: os documentos do cliente final'], [l.faltam('boleto ou nota', ['Chegou:', 'Chegaram:']), 'Chegou: boleto ou nota'],
  ])
  const m = await vite.ssrLoadModule('/src/nucleo/mapeadores/index.ts')
  const lidoComo = (tamanho) => m.documentoParaModelo({ id: 'x', nome: 'a.pdf', pasta: [], tamanho }, false).tamanho_bytes
  confere('o tamanho escrito se lê de volta', [
    [lidoComo('1.000,0 MB'), String(1000 * 1024 ** 2)], [lidoComo('1,5 MB'), String(1.5 * 1024 ** 2)], [lidoComo('1.5 MB'), String(1.5 * 1024 ** 2)], [lidoComo('320 KB'), String(320 * 1024)], [lidoComo('1,0 GB'), String(1024 ** 3)],
  ])
  const { excecoesDa } = await vite.ssrLoadModule('/src/telas/bpo/regras-s08c.ts')
  const acima = (valor, ...antes) => {
    const conta = (id, v, etapa) => ({ id, valor: v, etapa, contraparte: 'Papelaria', vencimento: '2026-11-20' })
    const nova = conta('nova', valor, 'conferir')
    return excecoesDa(nova, { fornecedores: [], faixa1: 1e9, contas: [nova, ...antes.map((v, i) => conta(`h${i}`, v, 'paga'))] }).some((e) => e.tipo === 'acima_media')
  }
  confere('conta a pagar: “mais de 30% acima” na borda', [
    [acima(130, 100), 'false'], [acima(130.01, 100), 'true'], [acima(129.99, 100), 'false'], [acima(961.09, 739.3), 'false'], [acima(961.1, 739.3), 'true'], [acima(1.43, 1.1), 'false'], [acima(1.44, 1.1), 'true'], [acima(130, 99.99, 100.01), 'false'], [acima(130.01, 99.99, 100.01), 'true'],
  ])
  await vite.close()
}

async function tela(base) {
  const { chromium } = require('playwright')
  const { entrar } = require('./lib/entrar.cjs')
  const b = await chromium.launch()
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage()
  const espera = (ms = 500) => p.waitForTimeout(ms)
  const tabela = (nome) => p.evaluate((n) => JSON.parse(localStorage.getItem(`heild:banco:esc-andrade:${n}`) || '[]'), nome)
  const vigentes = async () => (await tabela('item_contrato')).filter((i) => i.contrato_id === 'ch-c1' && !i.vigente_ate && !i.arquivado_em).map((i) => i.valor)
  await entrar(p, base)
  const versao = async (valor) => {
    await p.goto(base + '#/financeiro/contratos?contrato=ch-c1')
    await espera(1500)
    if (!(await p.getByRole('button', { name: 'Criar nova versão' }).count())) await p.getByRole('button', { name: /Metalúrgica Andrade Ltda/ }).first().click()
    await p.getByRole('button', { name: 'Criar nova versão' }).click()
    await espera()
    const campo = p.getByLabel('Valor do item 3')
    const veio = await campo.inputValue()
    if (valor) await campo.fill(valor)
    await p.getByRole('button', { name: 'Ver o que muda' }).click()
    await espera()
    const muda = await p.getByRole('dialog').last().innerText()
    if (valor) await p.getByRole('button', { name: /Gravar versão/ }).click()
    else await p.keyboard.press('Escape')
    await espera(900)
    return { veio, muda }
  }
  await versao('2.300,55')
  ok((await vigentes()).includes(2300.55), 'contrato: "2.300,55" grava 2300,55')
  const { veio, muda } = await versao()
  ok(veio === '2300,55' && !/230\.055/.test(muda), `contrato: a nova versão abre com ${veio} e não acusa mudança de valor`)
  await p.goto(base + '#/financeiro/visao')
  await p.reload()
  await espera(1500)
  const juros = async () => (await tabela('politica_financeira'))[0].juros_mes
  await p.goto(base + '#/financeiro/cobranca')
  await espera(1500)
  await p.getByRole('button', { name: 'Configurar' }).first().click()
  await p.getByRole('menuitem', { name: /Política de inadimplência/ }).click()
  await espera(700)
  const editar = async (acao) => {
    await p.getByRole('button', { name: /^Juros ao mês/ }).click()
    await espera(300)
    await acao(p.locator('[data-radix-popper-content-wrapper] input').first())
    await p.keyboard.press('Enter')
    await espera(600)
  }
  await editar((c) => c.fill('1,5'))
  ok((await juros()) === 1.5, 'editar no lugar: "1,5" grava 1,5')
  await editar((c) => c.press('End'))
  ok((await juros()) === 1.5, `editar no lugar: abrir e confirmar sem mexer não muda o número (${await juros()})`)
  await b.close()
}

/** Onde há número editável no lugar: a rota e os cliques que levam até ele. */
const CAMPOS = [
  ['#/config/escritorio'], ['#/config/integrantes'], ['#/config/conectores', 'Custo e teto'], ['#/crm/numeros', 'Prazos de resposta'], ['#/crm/numeros', 'Fluxo do chatbot'],
  ['#/timesheet/meu', 'Configurar', 'Configurações do módulo'], ['#/financeiro/cobranca'], ['#/financeiro/pagar'],
  ...['Política de inadimplência', 'Alçadas de aprovação', 'Tabela de avulsos'].map((m) => ['#/financeiro/cobranca', 'Configurar', m]),
  ['#/bpo/configuracao?cliente=todos'], ['#/bpo/configuracao?cliente=c2'], ['#/bpo/rentabilidade?cliente=todos'], ['#/bpo/carteira?cliente=todos', 'Ver a ficha BPO de Padaria'], ['#/bpo/configuracao', '@sb-alfa'],
  ['#/inicio/time?integrante=i-fiscal', 'Mais opções do integrante', 'Configurar'],
]
async function campos(base) {
  const { chromium } = require('playwright')
  const { entrar } = require('./lib/entrar.cjs')
  const b = await chromium.launch()
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage()
  const espera = (ms) => p.waitForTimeout(ms)
  await entrar(p, base)
  // A demonstração recebe mensagem e aviso sozinha: essas tabelas mudam sem ninguém editar nada.
  const banco = () => p.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => /^heild:banco/.test(k) && !/:(?:evento|mensagem|mensagem_\w+|conversa|notificacao|item_fila|registro_uso|sessao\w*)$/.test(k)).map((k) => [k, localStorage.getItem(k).replace(/"atualizado_em":"[^"]*"/g, '')])))
  const vistos = new Set()
  const vazios = new Set()
  for (const [rota, ...cliques] of CAMPOS) {
    await p.goto(base + rota)
    await p.reload() // a gaveta da volta anterior fecha
    await espera(1500)
    for (const c of cliques) {
      if (c.startsWith('@')) {
        await p.getByRole('radio', { name: 'Contratantes' }).or(p.getByRole('button', { name: 'Contratantes' })).first().click()
        await p.getByLabel('Contexto do BPO entre escritórios').selectOption(c.slice(1))
      } else {
        const nome = new RegExp(`^${c}`)
        await p.getByRole('menuitem', { name: nome }).or(p.getByRole('tab', { name: nome })).or(p.getByRole('radio', { name: nome })).or(p.getByRole('button', { name: nome })).first().click({ timeout: 6000 }).catch(() => ok(false, `campos: não achei “${c}” em ${rota}`))
      }
      await espera(700)
    }
    const gaveta = p.getByRole('dialog').last()
    const onde = (await gaveta.count()) ? gaveta : p
    const lista = onde.locator('[data-valor-editavel="numero"]:enabled:visible, [data-valor-editavel="dinheiro"]:enabled:visible')
    for (let i = 0; i < (await lista.count()); i++) {
      const alvo = lista.nth(i)
      const nome = (await alvo.getAttribute('aria-label')) ?? (await alvo.innerText())
      const chave = `${rota}${cliques.join('>')}|${nome}`
      if (vistos.has(chave)) continue
      vistos.add(chave)
      const antes = await banco()
      const texto = await alvo.innerText()
      await alvo.click({ timeout: 5000 })
      const campo = p.locator('[data-radix-popper-content-wrapper] input').first()
      await campo.waitFor({ timeout: 4000 })
      await espera(250)
      const veio = await campo.inputValue()
      if (!(await campo.evaluate((x) => x === document.activeElement))) ok(false, `campos: ${nome}: o foco não abriu no campo`)
      if (!veio) vazios.add(chave) // "sem valor": nada a devolver
      await p.keyboard.press(veio ? 'Enter' : 'Escape')
      await campo.waitFor({ state: 'detached', timeout: 3000 }).catch(() => ok(false, `campos: ${nome}: Enter não confirmou “${veio}”`))
      await espera(150)
      const depois = await banco()
      const mudou = Object.keys({ ...antes, ...depois }).filter((k) => antes[k] !== depois[k])
      const ficou = await alvo.innerText().catch(() => texto)
      if (mudou.length || ficou !== texto) ok(false, `campos: ${nome}: abriu com “${veio}”, era “${texto}”, ficou “${ficou}” (${mudou.join(', ')})`)
    }
  }
  if (process.env.VER) for (const v of vistos) console.log(`      ${v}`)
  ok(vistos.size >= 45, `campos: ${vistos.size} números editáveis abertos e confirmados sem mexer (${vazios.size} sem valor), nenhum muda`)
  await b.close()
}

;(async () => {
  await conta()
  for (const f of process.env.URL_APP ? [tela, campos] : []) await f(process.env.URL_APP).catch((e) => ok(false, `parou: ${e.message.split('\n')[0]}`))
  console.log(falhas ? `${falhas} ${falhas === 1 ? 'falha' : 'falhas'}` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})()

// Prova da ida e volta dos números (src/lib/numeros.ts): o que o campo mostra tem de ser lido de volta igual, e a
// planilha recebe número que planilha lê. Primeiro a conta, carregada pelo Vite; com URL_APP, também na tela:
//   - contrato com centavos aberto em "Criar nova versão" (o campo já nasceu com "1234.56", lido como 123456);
//   - número com vírgula editado no lugar (juros de 1,5% já viraram 15%).
//
// Uso: node scripts/prova-numeros.cjs                                 (só a conta)
//      URL_APP=http://localhost:6100/ node scripts/prova-numeros.cjs  (a conta e a tela)
//      PARTE=digitados VER=1 … (partes: tela, campos, comanda, digitados, gravado, largos) só uma parte, dizendo o que viu
// Na tela também abre, um a um, os campos de número e de dinheiro que se editam no lugar: o foco cai no campo, e Enter
// sem mexer não muda o texto nem o banco. E digita “2.300”, “2,5”, “1.234,5” e “1,234.56” em cada `CampoNumero` do código: ou ele
// lê o que se vê, ou recusa dizendo por quê; e digita acima do máximo, tecla a tecla: nada se grava e nenhum botão aceita.
const path = require('path')

let falhas = 0
const ok = (r, m) => {
  if (!r) falhas++
  console.log(`${r ? 'ok   ' : 'FALHA'} ${m}`)
}

const confere0 = (nome, pares) => {
  const ruins = pares.filter(([a, b]) => a !== b)
  ok(!ruins.length, `${nome} (${pares.length} casos)${ruins.length ? `: ${JSON.stringify(ruins)}` : ''}`)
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
  const recusa = ['', 'abc', '-', '1,2,3', '10-20', '1.2.3', '1,234.56', '1e3', '45+45', 'R$ 1.500.', '360,-', '360,00 -', 'aprox. 360', 'R$', '12,', '1 234', '1.23,4', '0.125.000', '- -5', '12%%', '2x180', '1/2', '١٢', 'Infinity', '0x10']
  const lidas = recusa.filter((t) => !Number.isNaN(n.lerNumero(t)))
  ok(!lidas.length, `lerNumero recusa ${recusa.length} escritas que não são um número, sem palpite${lidas.length ? `: ${lidas.map((t) => `"${t}" deu ${n.lerNumero(t)}`).join(', ')}` : ''}`)
  // O valor de um texto livre (resumo da comanda, comunicado): só quando há um, e um só.
  const noTexto = { 'R$ 1.500.': 1500, 'R$ 1.500,00.': 1500, '360,00 -': 360, 'R$ 360,-': 360, 'aprox. R$ 360': 360, '360 reais': 360, 'R$ 360 ref. 10/2026': 360, 'R$360 (2 vias)': 360, '360': 360, 'R$ 360,00': 360, 'ref. 360': null, '2x R$ 180': null, 'R$ 180 + R$ 180': null, 'mil e quinhentos': null, 'R$ 1,5 mil': null, '-360': null, '100 200': null, '10%': null, '': null, 'a combinar': null }
  const trocados = Object.entries(noTexto).filter(([x, v]) => n.valorNoTexto(x) !== v)
  ok(!trocados.length, `valorNoTexto: ${Object.keys(noTexto).length} textos, um valor ou nenhum${trocados.length ? `: ${trocados.map(([x]) => `"${x}" deu ${n.valorNoTexto(x)}`).join(', ')}` : ''}`)
  const mudam = ['R$ 1 500,00', 'R$ 1,5 mi', 'R$ 1,5 milhão', 'R$ 2 mil', 'R$ 1.500 a 2.000', 'R$ 1.500 a R$ 2.000', 'R$ 1.500 ou 2000', 'R$ 1.500 até 2.000', 'R$ 1.500-2.000', 'R$ 1.500 – 2.000', 'R$ 180/h', 'R$ 180 / hora', 'R$ 180 por hora', 'R$ 180 cada', 'R$ 360 menos 10%', 'R$ 360 mais taxa', 'R$ 360 + 20', 'R$ 360 x 3', '3 x R$ 360', '2x R$ 180', '10% de R$ 360', 'R$ 360 em 3 parcelas', 'de R$ 300 até 360', '1 500 reais', '1 500,00', '1.500 mil reais']
  const lidosErrado = mudam.filter((x) => n.valorNoTexto(x) !== null)
  ok(!lidosErrado.length, `valorNoTexto pergunta quando há mais do que um valor escrito (${mudam.length} textos)${lidosErrado.length ? `: ${lidosErrado.map((x) => `"${x}" deu ${n.valorNoTexto(x)}`).join(', ')}` : ''}`)
  const s = await vite.ssrLoadModule('/src/lib/suposicoes.ts')
  const doChat = (x) => s.suporDoTexto(x, { clientes: [], setores: [] }).find((y) => y.campo === 'valor')?.valor ?? null
  const chat = [['Cobrar R$ 1.500,00 do cliente', 1500], ['Cobrar R$ 1 500,00 do cliente', null], ['Cobrar R$ 1,5 mi', null], ['Cobrar 360 reais', 360], ['Pedir 12 notas', null]].filter(([x, v]) => doChat(x) !== v)
  ok(!chat.length, `a sugestão do chat lê o valor pela mesma conta${chat.length ? `: ${chat.map(([x]) => `"${x}" deu ${doChat(x)}`).join(', ')}` : ''}`)
  // O rateio: a soma fecha no total, nenhuma parte é negativa e quem tem a maior parte leva a sobra.
  const sete = Array.from({ length: 7 }, () => 1 / 7)
  const totais = [0, 0.01, 0.02, 0.04, 0.05, 1, 99.99, 28405, 1234567.89]
  const pesos = [[1], [55, 45], [0.55, 0.45], [0.55, 0.45, 0.45], [0.6, 0.6, 0.6, 0.6], sete, [1, 0, 0], [3, 2, 2, 1, 1, 1], [0.001, 99.999]]
  const cent = (v) => Math.round(v * 100)
  const maus = totais.flatMap((v) => pesos.filter((w) => {
    const partes = n.repartir(v, w)
    return partes.length !== w.length || partes.some((x) => x < 0 || centavos(x) !== x) || partes.reduce((a, b) => a + cent(b), 0) !== cent(v) || w.some((x, i) => x === 0 && partes[i] !== 0)
  }).map((w) => `${v} por ${w.length}`))
  ok(!maus.length, `rateio: em ${totais.length * pesos.length} casos a soma fecha e ninguém fica negativo${maus.length ? `; falhou em ${maus.join(', ')}` : ''}`)
  confere0('rateio', [[n.repartir(28405, [0.55, 0.45]).join(), '15622.75,12782.25'], [n.repartir(0.04, sete).join(), '0.04,0,0,0,0,0,0'], [n.repartir(-10, [1, 1]).join(), '0,0'], [n.repartir(10, [0, 0]).join(), '0,0'], [n.repartir(100, [1, 2]).join(), '33.33,66.67']])
  confere0('centavos', [[n.centavos(15622.749999), 15622.75], [n.centavos(1.005), 1.01], [n.centavos(0.1 + 0.2), 0.3], [n.centavos(-2.345), -2.34], [n.centavos(100), 100]])
  confere0('R$ mil com três casas', [['1,234', 1.234], ['-1,5', -1.5], ['1.234,5', 1234.5], ['1,2345', null]].map(([x, v]) => [n.conferirNumero(x, { tipo: 'dinheiro', emMil: true, min: -999999, max: 999999 }).valor, v]))
  const conferidos = [
    ['2.125', { tipo: 'porcento' }, null, /Use a vírgula para as casas: 2,125/], ['2,125', { tipo: 'porcento' }, 2.125], ['150', { tipo: 'porcento' }, null, /./], ['1,5', { tipo: 'quantidade' }, null, /./],
    ['45+45', { tipo: 'dias' }, null, /./], ['2.300', { tipo: 'dinheiro' }, 2300], ['-5', { tipo: 'dinheiro' }, null, /./], ['1,234', { tipo: 'dinheiro' }, null, /./], ['1.234,5', { tipo: 'dinheiro' }, 1234.5], ['-5', { tipo: 'dias', min: -10 }, -5],
  ].filter(([x, faixa, v, erro]) => {
    const r = n.conferirNumero(x, faixa, 'Juros')
    return r.valor !== v || (erro ? !erro.test(r.erro ?? '') : !!r.erro)
  })
  ok(!conferidos.length, `fora da faixa do campo recusa com a frase${conferidos.length ? `: ${conferidos.map(([x, faixa]) => `"${x}" (${faixa.tipo}) deu ${JSON.stringify(n.conferirNumero(x, faixa, 'Juros'))}`).join(', ')}` : ''}`)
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
    [acima(130, 100), 'false'], [acima(130.01, 100), 'true'], [acima(129.99, 100), 'false'], [acima(961.09, 739.3), 'false'], [acima(961.1, 739.3), 'true'], [acima(132.08, 101.6), 'false'], [acima(132.09, 101.6), 'true'], [acima(1.43, 1.1), 'false'], [acima(1.44, 1.1), 'true'], [acima(130, 99.99, 100.01), 'false'], [acima(130.01, 99.99, 100.01), 'true'],
  ])
  await vite.close()
}

async function tela(base) {
  const { chromium } = require('./lib/navegador.cjs')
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
  const { chromium } = require('./lib/navegador.cjs')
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

/** A comanda digital: o valor vem do que está escrito, da tabela ou da pessoa. Sem nenhum, ou com dois, não fatura. */
async function comanda(base) {
  const { chromium } = require('./lib/navegador.cjs')
  const { entrar } = require('./lib/entrar.cjs')
  const b = await chromium.launch()
  for (const [escrito, valor] of [['aprox. R$ 360', 360], ['R$ 1.500,00.', 1500], ['R$ 300 ou R$ 350', null], ['a combinar', null], [undefined, null]]) {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } })
    const p = await ctx.newPage()
    p.setDefaultTimeout(9000)
    try {
      await entrar(p, base)
      const tabela = (nome) => p.evaluate((n) => JSON.parse(localStorage.getItem(`heild:banco:esc-andrade:${n}`) || '[]'), nome)
      // Uma atividade fora da tabela de avulsos: sem valor escrito, não há de onde tirar.
      await p.evaluate((x) => {
        const k = 'heild:banco:esc-andrade:tarefa'
        localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k)).map((t) => (t.titulo.includes('Rescisão de 2 empregados') ? { ...t, atividade_id: 'DP-777', extras: { ...t.extras, extra_valor: x ?? undefined } } : t))))
      }, escrito)
      await p.reload()
      await p.waitForTimeout(1500)
      const antes = (await tabela('servico_avulso')).length
      await p.goto(base + '#/financeiro/contratos')
      const linha = p.locator('li', { hasText: 'Comanda de serviço extra: Rescisão de 2 empregados' }).first()
      await linha.waitFor()
      const botao = linha.getByRole('button', { name: 'Faturar comanda' })
      const parado = await botao.isDisabled()
      const diz = await linha.innerText()
      if (!parado) await botao.click()
      await p.waitForTimeout(600)
      const novo = (await tabela('servico_avulso')).slice(antes).concat((await tabela('servico_avulso')).filter((x) => x.origem === 'comanda' && x.descricao.includes('Rescisão de 2 empregados'))).at(-1)
      ok(valor === null ? parado && /diga quanto cobrar/.test(diz) && !novo : novo?.valor === valor, `comanda com ${escrito ? `“${escrito}”` : 'nada escrito'}: ${valor === null ? 'não fatura e pede o valor' : `fatura ${valor}`}`)
    } catch (e) {
      ok(false, `comanda com “${escrito}”: ${e.message.split('\n')[0]}`)
    }
    await ctx.close()
  }
  await b.close()
}

/**
 * Onde há `CampoNumero`: o arquivo, quantos o código dele tem ali, a rota e os cliques até o campo. A soma por arquivo é
 * conferida com o código: campo novo sem caminho aqui faz a prova falhar.
 */
const editarFicha = async (p) => {
  await p.getByRole('button', { name: 'Pôr empresa no BPO' }).click()
  const g = p.getByRole('dialog').last()
  await g.getByLabel('Razão social').fill('Oficina dos Números Ltda')
  await g.getByLabel('CNPJ').fill('22.333.444/0001-81')
  await g.getByRole('button', { name: 'Começar a implantação' }).click()
  await p.getByRole('list', { name: 'Passos da implantação' }).waitFor()
}
const passo = (n) => async (p) => {
  const b = p.getByRole('button', { name: new RegExp(`^Passo ${n}:`) }).last()
  if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click()
}
/** O pedido da Assistec só vira conta com o boleto lido e anexado. */
const documentoLido = async (p) => {
  const doc = p.locator('li', { hasText: 'boleto-assistec-forno.pdf' }).first()
  await doc.getByRole('button', { name: 'Ler', exact: true }).click()
  await doc.getByText('lido pelo integrante').waitFor({ timeout: 30000 })
  return doc
}
const pedidoPronto = async (p) => {
  const doc = await documentoLido(p)
  await doc.getByRole('button', { name: /Ações de boleto-assistec/ }).click()
  await p.getByRole('menuitem', { name: /^Anexar ao pedido/ }).first().click()
}
const DIGITADOS = [
  ['cliente/servicos.tsx', 1, '#/app/servico/nfse'],
  ['cliente/servicos.tsx', 1, '#/app/servico/simulador_dp'],
  ['cliente/servicos.tsx', 1, '#/app/servico/cobranca_clientes'],
  ['telas/crm/config/Atendimento.tsx', 1, '#/crm/numeros', 'Mensagens automáticas'],
  ['telas/crm/config/Atendimento.tsx', 2, '#/crm/numeros', 'Prazos de resposta', /^Regra por etiqueta/],
  ['telas/crm/ComunicadosTela.tsx', 1, '#/crm/comunicados', /Nova régua/],
  ['telas/config/assinatura-s09.tsx', 2, '#/config/assinatura', 'Configurar preço'],
  ['telas/bpo/ImplantacaoBpo.tsx', 1, '#/bpo/carteira?cliente=todos', editarFicha, passo(1)],
  ['telas/bpo/ImplantacaoBpo.tsx', 1, '#/bpo/carteira?cliente=todos', editarFicha, passo(3)],
  ['telas/bpo/GestaoBpo.tsx', 1, '#/bpo/volume?cliente=c3', 'Registrar contestação'],
  ['telas/bpo/ConfigBpo.tsx', 1, '#/bpo/configuracao?cliente=c2', /^M2/],
  ['telas/bpo/ConfigBpo.tsx', 5, '#/bpo/configuracao?cliente=c2', /^Propor/],
  ['telas/bpo/operacao/fila.tsx', 1, '#/bpo/fila?cliente=c2', pedidoPronto, 'Lançar a conta'],
  ['telas/bpo/operacao/fila.tsx', 1, '#/bpo/fila?cliente=todos', 'Pedido'],
  ['telas/bpo/operacao/secoes.tsx', 1, '#/bpo/rotinas?cliente=c2', 'Contas a pagar', (p) => p.locator('main').getByRole('button', { name: 'Conta', exact: true }).click()],
  ['telas/bpo/operacao/documentos.tsx', 1, '#/bpo/fila?cliente=c2', documentoLido, 'Revisar e lançar'],
  ['telas/bpo/operacao/documentos.tsx', 1, '#/bpo/fila?cliente=c2', 'Documento'],
  ['telas/bpo/AprovacoesBpo.tsx', 1, '#/bpo/aprovacoes?cliente=c2', 'Lançar conta'],
  ['telas/bpo/Contratantes.tsx', 2, '#/bpo/visao', 'Contratantes', /contratante$/i],
  ['telas/painel/gestao.tsx', 2, '#/painel/gestao', (p) => p.getByLabel('Molde', { exact: true }).selectOption({ index: 1 })],
  ['telas/painel/dp.tsx', 1, '#/painel/dp?cliente=c1', 'Programar'],
  ['telas/painel/ficha-cliente.tsx', 3, '#/painel/societario?cliente=c2&ficha=c2', async (p) => p.getByRole('dialog').last().getByRole('tab', { name: /App/ }).click()],
  ['telas/timesheet/acoes.tsx', 1, '#/timesheet/equipe', 'Adotar'],
  ['telas/timesheet/acoes.tsx', 1, '#/timesheet/rentabilidade', 'Propor reajuste'],
  ['telas/timesheet/lancamento.tsx', 1, '#/timesheet/meu', 'Lançar tempo'],
  ['telas/timesheet/configuracao.tsx', 2, '#/timesheet/rentabilidade', /^Custo-hora/],
  ['telas/timesheet/configuracao.tsx', 2, '#/timesheet/rentabilidade', /^Custo-hora/, 'Informar o valor', async (p) => { if (!(await p.getByLabel('Custo-hora da equipe do BPO').count())) await p.getByLabel(/^Custo-hora por pacote/).click() }],
  ['telas/financeiro/configuracao.tsx', 1, '#/financeiro/cobranca', 'Configurar', 'Tabela de avulsos', /^Preço$/],
  ['telas/financeiro/CaixaTela.tsx', 2, '#/financeiro/caixa', /Do meu jeito/],
  ['telas/financeiro/ConciliacaoTela.tsx', 1, '#/financeiro/conciliacao', /^Mais ações de/, 'Ajuste manual'],
  ['telas/financeiro/ContratosTela.tsx', 1, '#/financeiro/contratos', 'Novo contrato'],
  ['telas/financeiro/ContratosTela.tsx', 1, '#/financeiro/contratos', 'Registrar extra ou despesa'],
  ['telas/financeiro/ContasPagarTela.tsx', 1, '#/financeiro/pagar', 'Conta a pagar'],
  ['telas/financeiro/ContasPagarTela.tsx', 1, '#/financeiro/pagar', /^Ações de/, 'Classificar e ratear'],
  ['telas/financeiro/CobrancaTela.tsx', 1, '#/financeiro/cobranca?fatura=cb-c3-11', 'Ações da fatura', 'Registrar pagamento fora'],
  ['telas/financeiro/CobrancaTela.tsx', 1, '#/financeiro/cobranca?fatura=cb-c3-11', 'Ações da fatura', 'Substituir'],
  ['telas/tarefas/FichaTarefa.tsx', 1, '#/painel/fiscal?cliente=todos&tarefa=t1', 'Serviço extra'],
]
/** Acima do máximo de qualquer campo. As primeiras teclas ainda valem: é o pedaço que não pode ficar guardado. */
const ACIMA = '99999999999999'
/** O banco e o que a tela guarda, sem o que a demonstração muda sozinha. */
const guardado = (p) => p.evaluate(() => JSON.stringify(Object.keys(localStorage).filter((k) => !/:(?:evento|mensagem|mensagem_\w+|conversa|notificacao|item_fila|registro_uso|sessao\w*|aviso\w*|trabalho\w*)$/.test(k)).sort().map((k) => {
  const texto = localStorage.getItem(k)
  if (!k.endsWith(':registro_tela')) return [k, texto]
  // Abrir a ficha dispara a regra do certificado, e o integrante grava a renovação segundos depois: não é o campo.
  return [k, JSON.stringify(JSON.parse(texto || '[]').filter((x) => !['s02:gatilho-certificado', 's02:credenciais'].includes(x.id)))]
})))
/** Os botões que levam o que está no campo: o da gaveta, ou os do bloco em volta dele. */
const LEVAM = '^(?:Salvar|Propor|Atualizar a proposta|Programar|Gravar|Incluir|Conferir e emitir|Mandar|Gerar|Criar|Enviar|Registrar|Lançar|Adicionar|Receber|Adotar|Pedir|Aplicar|Continuar|Marcar|Faturar|Ver o que muda|Substituir|Começar)'
/** Digita acima do máximo, tecla a tecla, e sai do campo: nada se grava, o erro aparece e nenhum botão aceita. */
async function acimaDoMaximo(p, campo) {
  const ruins = []
  const valor = () => campo.getAttribute('data-valor')
  const grava = (await campo.getAttribute('data-grava')) !== null
  const era = await valor()
  const antes = await guardado(p)
  await campo.fill('')
  for (const tecla of ACIMA) {
    await campo.press(tecla)
    if (grava && (await valor()) !== era) {
      ruins.push(`gravou ${await valor()} no meio da digitação de "${ACIMA}" (era ${era})`)
      break
    }
  }
  await campo.press('Tab')
  await p.waitForTimeout(200)
  if ((await valor()) !== (grava ? era : '')) ruins.push(`acima do máximo ficou com ${await valor()}`)
  if ((await campo.getAttribute('aria-invalid')) !== 'true') ruins.push('acima do máximo sem erro')
  const depois = JSON.parse(await guardado(p))
  const era1 = new Map(JSON.parse(antes))
  const mudadas = [...new Set([...depois.filter(([k, v]) => era1.get(k) !== v).map(([k]) => k), ...[...era1.keys()].filter((k) => !depois.some(([d]) => d === k))])]
  if (mudadas.length) ruins.push(`acima do máximo mudou o que estava guardado (${mudadas.map((k) => {
    const linhas = (t) => { try { const v = JSON.parse(t); return Array.isArray(v) ? v : [v] } catch { return [t] } }
    const de = new Set(linhas(era1.get(k) ?? '[]').map((x) => JSON.stringify(x)))
    return `${k}: ${linhas(depois.find(([d]) => d === k)?.[1] ?? '[]').map((x) => JSON.stringify(x)).filter((x) => !de.has(x)).join(' ; ').slice(0, 260)}`
  }).join(', ')})`)
  const botoes = await campo.evaluate((x, fonte) => {
    const re = new RegExp(fonte)
    const nome = (b) => (b.getAttribute('aria-label') ?? b.innerText).trim()
    const gaveta = x.closest('[role=dialog]')
    const envia = [...(gaveta?.querySelectorAll('button[type=submit]') ?? [])]
    if (envia.length) return envia.map((b) => [nome(b), b.disabled])
    for (let y = x.parentElement, i = 0; y && i < 7; y = y.parentElement, i++) {
      const achados = [...y.querySelectorAll('button')].filter((b) => re.test(nome(b)))
      if (achados.length) return achados.map((b) => [nome(b), b.disabled])
    }
    return []
  }, LEVAM)
  const aceitam = botoes.filter(([, parado]) => !parado).map(([n]) => n)
  if (!grava && !botoes.length) ruins.push('sem botão que o leve: quem grava?')
  if (!grava && aceitam.length) ruins.push(`com o campo inválido, “${aceitam.join('”, “')}” aceita`)
  return { ruins, grava }
}
/** O que uma pessoa lê em cada escrita; e uma que não é número nenhum. */
const ESCRITAS = [['2.300', 2300], ['2,5', 2.5], ['1.234,5', 1234.5], ['1,234.56', null]]

async function digitados(base) {
  const fs = require('fs')
  const { chromium } = require('./lib/navegador.cjs')
  const { entrar, entrarApp } = require('./lib/entrar.cjs')
  const src = path.join(__dirname, '..', 'src')
  const noCodigo = {}
  const contar = (dir) => {
    for (const x of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, x.name)
      if (x.isDirectory()) contar(f)
      else if (/\.tsx$/.test(x.name) && !/^(?:lab|components)\//.test(path.relative(src, f))) {
        const n = (fs.readFileSync(f, 'utf8').match(/<CampoNumero\b/g) ?? []).length
        if (n) noCodigo[path.relative(src, f)] = n
      }
    }
  }
  contar(src)
  const naTabela = {}
  for (const [f, n] of DIGITADOS) naTabela[f] = (naTabela[f] ?? 0) + n
  const semCaminho = [...new Set([...Object.keys(noCodigo), ...Object.keys(naTabela)])].filter((f) => noCodigo[f] !== naTabela[f])
  ok(!semCaminho.length, `digitar: todo CampoNumero do código tem caminho na prova (${Object.values(noCodigo).reduce((s, x) => s + x, 0)} em ${Object.keys(noCodigo).length} arquivos)${semCaminho.length ? `: ${semCaminho.map((f) => `${f} tem ${noCodigo[f] ?? 0}, a prova conhece ${naTabela[f] ?? 0}`).join('; ')}` : ''}`)
  const b = await chromium.launch()
  let vistos = 0
  let recusas = 0
  let diretos = 0
  for (const [arquivo, quantos, rota, ...cliques] of DIGITADOS) {
    if (process.env.SO && !`${arquivo} ${rota} ${cliques.join(' ')}`.includes(process.env.SO)) continue
    const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } })
    const p = await ctx.newPage()
    p.setDefaultTimeout(9000)
    const onde = `${rota} ${cliques.map((c) => (typeof c === 'function' ? '…' : c)).join(' > ')}`.trim()
    try {
      await entrar(p, base)
      if (rota.startsWith('#/app')) await entrarApp(p, base)
      await p.goto(base + rota)
      await p.waitForTimeout(1500)
      for (const c of cliques) {
        if (typeof c === 'function') await c(p)
        else {
          const nome = c instanceof RegExp ? c : new RegExp(`^${c.replace(/[()]/g, '\\$&')}(?:$|[ :(·])`)
          const alvo = p.getByRole('menuitem', { name: nome }).or(p.getByRole('tab', { name: nome })).or(p.getByRole('radio', { name: nome })).or(p.getByRole('button', { name: nome })).filter({ visible: true }).and(p.locator(':not(:disabled):not([aria-disabled="true"])'))
          await alvo.first().waitFor()
          await alvo.first().click()
        }
        await p.waitForTimeout(600)
      }
      const gaveta = p.getByRole('dialog').last()
      const raiz = (await gaveta.count()) ? gaveta : p.locator('body')
      const campos = raiz.locator('input[data-numero]:enabled:visible')
      await campos.first().waitFor()
      const nomes = await campos.evaluateAll((xs) => xs.map((x) => x.getAttribute('aria-label') ?? x.labels?.[0]?.innerText ?? '?'))
      // O mesmo campo repetido em cada linha de uma tabela: os três primeiros.
      const familias = {}
      const escolhidos = nomes.map((n, i) => [n, i]).filter(([n]) => {
        const f = n.replace(/(?<=(?:item|etapa) )\d+/g, '#').replace(/^((?:Horas|Alçada|Prazo relativo) de) .*/, '$1')
        return (familias[f] = (familias[f] ?? 0) + 1) <= 3
      })
      if (Object.keys(familias).length < quantos) ok(false, `digitar: ${onde}: ${Object.keys(familias).length} de ${quantos} campos à vista (${Object.keys(familias).join(', ')})`)
      for (const [nome, i] of escolhidos) {
        const campo = campos.nth(i)
        const ruins = []
        for (const [texto, certo] of ESCRITAS) {
          await campo.fill(texto)
          await campo.evaluate((x) => x.blur())
          await p.waitForTimeout(120)
          const r = await campo.evaluate((x) => ({ texto: x.value, valor: x.dataset.valor, invalido: x.getAttribute('aria-invalid') === 'true', erro: document.getElementById(x.getAttribute('aria-describedby') ?? '')?.innerText ?? '' }))
          const leu = certo !== null && !r.invalido && r.valor === String(certo)
          const recusou = r.invalido && r.erro.trim().length > 5
          if (recusou) recusas++
          if (r.texto !== texto || !(leu || recusou)) ruins.push(`"${texto}" ficou "${r.texto}", valor ${r.valor || 'nenhum'}${r.invalido ? ', com erro sem frase' : ', sem erro'}`)
        }
        const acima = await acimaDoMaximo(p, campo).catch((e) => ({ ruins: [`acima do máximo: ${e.message.split('\n')[0]}`] }))
        ruins.push(...acima.ruins)
        if (acima.grava) diretos++
        vistos++
        if (process.env.VER) console.log(`      ${arquivo} · ${nome}${acima.grava ? ' (grava ao confirmar)' : ''}`)
        if (ruins.length) ok(false, `digitar: ${onde} · ${nome}: ${ruins.join('; ')}`)
      }
    } catch (e) {
      ok(false, `digitar: ${onde}: ${e.message.split('\n')[0]}`)
      if (process.env.CAPTURAS) await p.screenshot({ path: `${process.env.CAPTURAS}/num-${arquivo.replace(/\W+/g, '-')}-${cliques.length}.png` }).catch(() => {})
    }
    await ctx.close()
  }
  ok(vistos >= (process.env.SO ? 1 : 49), `digitar: ${ESCRITAS.map(([x]) => `“${x}”`).join(', ')} em ${vistos} campos: cada um lê o número que se vê ou recusa com a frase (${recusas} recusas)`)
  ok(process.env.SO || diretos >= 3, `digitar: “${ACIMA}” tecla a tecla nos mesmos campos (${diretos} gravam ao confirmar): nada se grava, e nenhum botão aceita campo inválido`)
  await b.close()
}

/** O que se grava é o que se mostrou, ao centavo; campo inválido não salva; a mesma data não entra duas vezes. */
async function gravado(base) {
  const { chromium } = require('./lib/navegador.cjs')
  const { entrar } = require('./lib/entrar.cjs')
  const b = await chromium.launch()
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage()
  p.setDefaultTimeout(9000)
  const espera = (ms = 600) => p.waitForTimeout(ms)
  const tabela = (nome) => p.evaluate((n) => JSON.parse(localStorage.getItem(`heild:banco:esc-andrade:${n}`) || '[]'), nome)
  const emReais = (t) => Number(t.replace(/[^\d,]/g, '').replace(',', '.'))
  await entrar(p, base)
  const ir = async (rota) => {
    await p.goto(base + rota)
    await p.reload()
    await espera(1500)
  }
  for (const [reserva, regra] of [[5, 'Resultado da carteira'], [5, 'Participação no capital'], [35, 'Resultado da carteira']]) {
    await ir('#/financeiro/resultado')
    await p.getByRole('button', { name: /^Antecipar lucros|^Distribuir|Antecipação/ }).first().click()
    const g = p.getByRole('dialog').last()
    const fatia = g.getByRole('slider').first()
    await fatia.focus()
    await fatia.press('Home')
    for (let i = 0; i < reserva / 5; i++) await fatia.press('ArrowRight')
    await g.getByRole('radio', { name: regra }).or(g.getByRole('button', { name: regra })).first().click()
    await espera()
    const linhas = (await g.locator('li').allInnerTexts()).map((t) => emReais(t.match(/R\$\s*[\d.]+,\d{2}\s*$/)[0]))
    const antes = new Set((await tabela('conta_pagar')).map((c) => c.id))
    await g.getByRole('button', { name: 'Gerar antecipação' }).click()
    await espera(900)
    const contas = (await tabela('conta_pagar')).filter((c) => !antes.has(c.id)).map((c) => c.valor)
    const soma = Math.round(contas.reduce((s, v) => s + v, 0) * 100) / 100
    ok(contas.length === 2 && JSON.stringify([...contas].sort()) === JSON.stringify(linhas.slice(1).sort()) && soma === linhas[0], `gravado: antecipação com reserva de ${reserva}%, ${regra.toLowerCase()}: a tela mostra ${linhas.slice(1).join(' e ')}, as contas são ${contas.join(' e ')}, a soma é ${soma}`)
  }
  // Sem lucro a antecipar (nenhum contrato, resultado zero), a ação não acontece nem diz que aconteceu.
  const eramContratos = JSON.stringify(await tabela('contrato_honorarios'))
  await p.evaluate(() => localStorage.setItem('heild:banco:esc-andrade:contrato_honorarios', '[]'))
  await ir('#/financeiro/resultado')
  ok((await p.getByRole('button', { name: /^Antecipar lucros/ }).first().isDisabled()) && /Nada a antecipar/.test(await p.evaluate(() => document.body.innerText)), 'gravado: sem lucro a antecipar, o botão fica desligado e a tela diz por quê')
  await p.evaluate((c) => localStorage.setItem('heild:banco:esc-andrade:contrato_honorarios', c), eramContratos)
  await ir('#/financeiro/caixa')
  await p.getByRole('radio', { name: /Do meu jeito/ }).or(p.getByRole('button', { name: /Do meu jeito/ })).first().click()
  const salvar = p.getByRole('button', { name: 'Salvar cenário' })
  const cenarios = async () => (await tabela('cenario_caixa')).length
  const eram = await cenarios()
  for (const texto of ['1,2345', 'abc', '']) {
    await p.getByLabel(/^Entradas \(R\$ mil/).fill(texto)
    ok((await salvar.isDisabled()) && /projeção acima é a base/.test(await p.evaluate(() => document.body.innerText)), `gravado: cenário do Caixa com ${texto ? `“${texto}”` : 'o campo vazio'} não salva, e a tela diz por quê`)
  }
  await p.getByLabel(/^Entradas \(R\$ mil/).fill('1,234')
  await p.getByLabel(/^Saídas \(R\$ mil/).fill('-2,5')
  await salvar.click()
  await espera()
  const novo = (await tabela('cenario_caixa')).at(-1)
  ok((await cenarios()) === eram + 1 && novo.ajuste_entradas === 1.234 && novo.ajuste_saidas === -2.5, `gravado: cenário do Caixa com “1,234” e “-2,5” em R$ mil guarda ${novo?.ajuste_entradas} e ${novo?.ajuste_saidas}`)
  // Os campos que gravam sozinhos: só ao sair ou no Enter, e o que ficou é o que se escreveu.
  await ir('#/crm/numeros')
  await p.getByRole('tab', { name: /^Mensagens automáticas/ }).or(p.getByRole('button', { name: /^Mensagens automáticas/ })).or(p.getByRole('radio', { name: /^Mensagens automáticas/ })).filter({ visible: true }).first().click()
  const minutos = p.getByLabel('Espera, em minutos')
  await minutos.fill('45')
  await minutos.press('Enter')
  await espera(300)
  await ir('#/financeiro/caixa')
  await ir('#/crm/numeros')
  await p.getByRole('tab', { name: /^Mensagens automáticas/ }).or(p.getByRole('button', { name: /^Mensagens automáticas/ })).or(p.getByRole('radio', { name: /^Mensagens automáticas/ })).filter({ visible: true }).first().click()
  ok((await minutos.inputValue()) === '45', 'gravado: a espera do atendimento continua 45 depois de sair da tela e voltar')
  // Escape cancela: volta o valor guardado e nada se grava, nem ao sair do campo depois. Olha só a chave deste campo: o resto do
  // banco muda sozinho enquanto os integrantes trabalham.
  const naChave = async () => JSON.stringify((await tabela('registro_tela')).filter((r) => r.id.includes('crm.cfg.atend.espera')).map((r) => r.valor))
  const guardada = await naChave()
  ok(/45/.test(guardada), `gravado: a espera está no banco (${guardada})`)
  for (const texto of ['90', '', 'abc', '45,5']) {
    await minutos.fill(texto)
    await minutos.press('Escape')
    const voltou = await minutos.inputValue()
    await minutos.press('Tab')
    await espera(700)
    const fim = JSON.stringify([voltou, await minutos.inputValue(), (await naChave()) === guardada, (await minutos.getAttribute('aria-invalid')) === 'true'])
    ok(fim === '["45","45",true,false]', `gravado: Escape com ${texto ? `“${texto}”` : 'o campo vazio'} volta a 45 e nada se grava${fim === '["45","45",true,false]' ? '' : ` (${fim})`}`)
  }
  // A mesma data não entra duas vezes no calendário: nem no do atendimento, nem no do escritório.
  for (const [rota, abrir, data] of [
    ['#/crm/numeros', async () => p.getByRole('tab', { name: /^Horário/ }).or(p.getByRole('button', { name: /^Horário/ })).or(p.getByRole('radio', { name: /^Horário/ })).filter({ visible: true }).first().click().then(() => espera()).then(() => p.getByRole('switch', { name: /Atender só dentro do horário/ }).or(p.getByRole('checkbox', { name: /Atender só dentro do horário/ })).first().click()), '25/12'],
    ['#/config/escritorio', async () => {}, '25/12/2026'],
  ]) {
    await ir(rota)
    await abrir()
    await p.getByRole('button', { name: /^(?:Novo )?[Ff]eriado$/ }).first().click()
    const g = p.getByRole('dialog').last()
    await g.getByLabel('Nome').fill('Prova')
    const diz = []
    for (const d of [data, data.replace('25/12', '26/12')]) {
      await g.getByLabel('Data').fill(d)
      await espera(200)
      diz.push([await g.getByRole('button', { name: 'Adicionar' }).isDisabled(), /já está na lista/.test(await g.innerText())])
    }
    ok(JSON.stringify(diz) === '[[true,true],[false,false]]', `gravado: ${rota} recusa o feriado repetido (${data}) e aceita o dia seguinte`)
  }
  await b.close()
}

// O valor em reais não parte no meio ("R$ 1.234.567.890,1" e um "2" embaixo), na tela nem na gaveta, que a régua não abre.
// Em 390 e em 360, a largura de muito celular, com os valores longos do cenário e com os comuns.
async function largos(base) {
  const { chromium } = require('./lib/navegador.cjs')
  const { entrar } = require('./lib/entrar.cjs')
  const b = await chromium.launch()
  for (const cenario of ['i15.tl.ve', null]) {
    for (const width of [360, 390]) {
      const p = await (await b.newContext({ viewport: { width, height: 844 } })).newPage()
      // O escritório de cenário não vai para o localStorage (passa da cota).
      await p.addInitScript(() => {
        const guardar = Storage.prototype.setItem
        Storage.prototype.setItem = function (k, v) {
          if (!String(k).startsWith('heild:banco:esc-cenario:')) guardar.call(this, k, v)
        }
      })
      await entrar(p, base, cenario ? { escritorio: `esc-cenario:${cenario}` } : {})
      await p.goto(base + '#/timesheet/rentabilidade?cliente=todos')
      const valores = (raiz) =>
        p.locator(raiz).last().evaluate((el) => {
          const todos = []
          const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          while (w.nextNode()) {
            for (const m of w.currentNode.data.matchAll(/R\$\s?[\d.]+,\d\d/g)) {
              const r = document.createRange()
              r.setStart(w.currentNode, m.index)
              r.setEnd(w.currentNode, m.index + m[0].length)
              const linhas = new Set([...r.getClientRects()].filter((q) => q.width > 1).map((q) => Math.round(q.top))).size
              const caixa = w.currentNode.parentElement.closest('dl > div')?.getBoundingClientRect()
              if (linhas) todos.push({ valor: m[0], linhas, vaza: !!caixa && r.getBoundingClientRect().right > caixa.right })
            }
          }
          return todos
        })
      const conferir = async (nome, raiz) => {
        const xs = await valores(raiz)
        const ruins = xs.filter((x) => x.linhas > 1 || x.vaza)
        ok(xs.length > 3 && !ruins.length, `largos: ${nome} em ${width}, ${cenario ? 'valores longos' : 'valores comuns'}: ${xs.length} valores inteiros${ruins.length ? `; partem ou vazam: ${ruins.map((x) => x.valor).join(', ')}` : ''}`)
      }
      const propor = p.getByRole('button', { name: /Propor reajuste/ }).first()
      await propor.waitFor({ timeout: 45000 })
      await p.waitForTimeout(600)
      await conferir('Rentabilidade', 'main')
      await propor.click()
      await p.getByRole('dialog').getByText('Custo medido').waitFor()
      await p.waitForTimeout(500)
      await conferir('gaveta “Propor reajuste”', '[role=dialog]')
      await p.context().close()
    }
  }
  await b.close()
}

;(async () => {
  await conta()
  const partes = { tela, campos, comanda, digitados, gravado, largos }
  for (const f of process.env.URL_APP ? (process.env.PARTE ? [partes[process.env.PARTE]] : Object.values(partes)) : []) await f(process.env.URL_APP).catch((e) => ok(false, `parou: ${e.message.split('\n')[0]}`))
  console.log(falhas ? `${falhas} ${falhas === 1 ? 'falha' : 'falhas'}` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})()

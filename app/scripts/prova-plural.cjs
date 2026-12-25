// Prova da regra "plural" do detector (scripts/lib/detector.cjs), numa página em branco: o que ela tem de acusar e o
// que tem de deixar passar, no texto corrido e no número com a legenda em elementos vizinhos.
//
// Uso: node scripts/prova-plural.cjs
const { chromium } = require('./lib/navegador.cjs')
const { detectar } = require('./lib/detector.cjs')
const { singulares } = require('./lib/singulares.cjs')

const p = (t) => `<p>${t}</p>`
const vizinhos = (n, t) => `<div style="display:flex;flex-direction:column"><span><span>${n}</span></span><span>${t}</span></div>`
const ACUSA = [
  p('1 dias'), p('São 1 decisão'), p('Ver 1 já tratado (lançados, anexados, descartados)'), p('Último em 18/11: 1 de 5 pastas casaram; falta aplicar.'),
  p('41 aceitos, 2 rejeitado'), p('0 decisão na carteira'), p('Aprovar o 1 cartão do Fiscal?'), p('Aprovar a 1 decisão?'), p('Lembrete ao 1 atrasado de Padaria'), p('Aprovou em lote a 1 sugestão do Raio-X'),
  p('3 conta(s)'), p('1 esperam você'), p('<strong>1</strong> guias geradas'),
  vizinhos(1, 'divergências'), vizinhos(1, 'precisam de decisão'), vizinhos(1, 'atrasadas ou em risco'), vizinhos(1, 'eventos a tratar'), vizinhos(1, 'casaram com clientes'), vizinhos(1, 'XMLs capturados em 11/2026'),
  vizinhos(1, 'conferidas, esperando lote'), vizinhos(2, 'divergência'), vizinhos(0, 'lançamento'), vizinhos(1, 'passaram da faixa contratada'), '<div><b>1</b> <span>recibos guardados</span></div>',
  // Os contornos da releitura do 1621abaf.
  p('São 1'), p('Faltam 1.'), p('Nenhum itens'), p('Nenhuma pendências no mês'), p('Você tem 2 pendência'), p('Falta 2 documentos'), p('1 e-mails'), p('Cobrar 1 pré-requisitos'), p('2 ficou sem conferir'), p('Sugiro passar 5 item'),
  // A releitura do 31c7fc60.
  p('falta documentos do cliente final'), p('SLA não começou: falta documentos do cliente final'), p('Falta as guias'), p('Falta os dados do banco.'), p('falta XMLs de outubro'), p('Chegou documentos do cliente final'), p('faltam o recibo'), p('Padaria · faltam a guia'),
  // A releitura do f9c448fe.
  p('Chegou: os documentos do cliente final'), p('Chegou “os documentos do cliente final” para o pedido'), p('Falta: documentos do cliente'), p('Faltam: o recibo.'),
  p('falta aguardando 3 notas sem XML'), p('Conta a partir do paralelo; 2 em implantação ainda não conta.'), p('2 em implantação ainda não conta'), p('3 sem cliente já venceu'),
  '<div style="display:flex;flex-direction:column"><span>respostas</span><span>1</span></div>',
  '<table><tr><td><b>1</b> <span>contratos ativos</span></td></tr></table>', '<table><tr><th>1 contratos</th></tr></table>',
  '<svg width="200" height="60"><text x="5" y="20">1 contratos</text></svg>', '<svg width="200" height="60"><text x="5" y="20">1</text><text x="5" y="45">contratos</text></svg>',
  '<div role="grid"><div role="row"><div role="gridcell"><span>1</span> <span>tarefas</span></div></div></div>',
]
const PASSA = [
  p('1 dia'), p('É 1 decisão'), p('Ver 1 já tratado (lançado, anexado ou descartado)'), p('1 de 5 pastas casou'), p('3 de 5 pastas casaram'), p('41 aceitos, 2 rejeitados'), p('Aprovar o cartão do Fiscal?'),
  p('Cartas enviadas a 1 cliente'), p('Convite enviado a 1 pessoa'), p('a 1 dia do prazo'), p('1 mês'), p('1 lápis'), p('1 status'), p('1 bônus'), p('1 país'), p('Lote 4 enviado'), p('competência 11 fechada'), p('R$ 1,00 pagos'),
  p('às 14:02, 2 pessoas'), p('dia 30 vence'), p('1 clique'), p('de 1 a 3 dias'), p('2 para hoje'), p('novembro de 2026 fechado'),
  vizinhos(1, 'divergência'), vizinhos(2, 'divergências'), vizinhos(1, 'sem cliente'), vizinhos(1, 'com o BPO ativo'), vizinhos(1, 'Dados da empresa'), vizinhos('12', 'em implantação'), vizinhos(1, 'para conferir'),
  '<table><tr><td>1</td><td>contratos ativos</td></tr></table>',
  p('São 10 itens'), p('1,4 dia'), p('tempo médio 0,8 dia'), p('NSU 18.442 certificado vence em 23 dias'), p('Nenhum item'), p('Nenhum status'), p('Você tem 2 pendências'), p('Falta 1 documento'), p('Faltam 2 documentos'), p('1 e-mail'), p('1 pré-requisito'), p('O lote 4 ficou pronto'), p('A nota 12 foi emitida'), p('no dia 5 vence'),
  p('Chegaram: os documentos do cliente final'), p('Chegou: boleto ou nota'), p('Chegou “o boleto” para o pedido'), p('Faltam: o acesso, os bancos.'), p('faltam documentos do cliente final'), p('falta o recibo'), p('faltam o nome e o valor.'), p('faltam o CPF, o RG'), p('falta DAS de outubro'), p('falta 1 compra'), p('falta CT-e 0912'), p('falta status'), p('falta mais um'), p('Falta o que os clientes mandam'), p('falta conferência FIS-004'),
  p('2 em implantação ainda não contam'), p('1 em implantação ainda não conta'), p('3 de novembro já conta'), p('A etapa 3 ainda não conta'), p('3 clientes e a guia já venceu'), p('parado: aguardando 3 notas sem XML'),
  '<div style="display:flex;flex-direction:column"><span>respostas</span><span>2</span></div>', '<div role="grid"><div role="row"><div role="gridcell">1</div><div role="gridcell">tarefas</div></div></div>',
]
/** Inteiro sem o ponto do milhar. */
const SEM_PONTO = [p('2466 lançamentos'), '<div><span>12500</span><span>itens</span></div>', p('Capturou 1240 XMLs em outubro'), p('de 3 a 1500 notas')]
const COM_NOME = [p('Responder intimação 1234'), p('2.466 lançamentos'), p('Balanço de 2026'), p('CNPJ 12.345.678/0001-95'), p('NF-e 88120 emitida'), p('CEP 01310-100'), p('(11) 98765-4321'), p('R$ 1.234,56'), p('conta 12345-6'), p('protocolo 202611180001'), p('CNAE 4711'), '<code>123456</code>', p('08:15')]
;(async () => {
  const navegador = await chromium.launch()
  const pagina = await navegador.newPage({ viewport: { width: 1000, height: 800 } })
  let falhas = 0
  for (const [lista, deve, regra] of [[ACUSA, true, 'plural'], [PASSA, false, 'plural'], [SEM_PONTO, true, 'milhar'], [COM_NOME, false, 'milhar']])
    for (const html of lista) {
      await pagina.setContent(`<body style="font:16px sans-serif">${html}</body>`)
      const achou = (await pagina.evaluate(detectar, { singulares: singulares() })).filter((a) => a.regra === regra)
      const certo = !!achou.length === deve
      if (!certo) falhas++
      console.log(`${certo ? 'ok   ' : 'FALHA'} ${deve ? 'acusa' : 'passa'}: ${html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}${certo ? '' : ` ${JSON.stringify(achou.map((a) => a.detalhe))}`}`)
    }
  await navegador.close()
  console.log(falhas ? `${falhas} falha(s)` : 'tudo certo') // plural: saída de script
  process.exit(falhas ? 1 : 0)
})()

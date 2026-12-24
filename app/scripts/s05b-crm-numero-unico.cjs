// Teste de ponta a ponta do CRM com número único (04-CRM, adendo A.1 a A.13):
// os números e os modos com o aceite do risco, a triagem do integrante, o
// repasse e a transferência sem trocar de número, o chatbot sem IA (edição,
// conferência, teste e publicação), o horário de atendimento (com a prova de data), o envio ao
// cliente por categoria e a sugestão com lacunas. Cada bloco roda num navegador
// próprio, em paralelo, com o banco de demonstração limpo.
// Uso: app servido em URL_APP (padrão http://localhost:6100/) e
//      node scripts/s05b-crm-numero-unico.cjs <pasta-das-capturas> [--so=numeros,triagem,...]
const { chromium } = require('./lib/navegador.cjs')
const { entrar } = require('./lib/entrar.cjs')
const { deslocarRelogio, esperasDe } = require('./lib/esperas.cjs')

const out = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '.'
const base = process.env.URL_APP || 'http://localhost:6100/'
/**
 * Prova de data: estes blocos rodam de novo com o relógio do navegador em
 * 15/06/2027, às 3h da manhã, e dois deles também num sábado. As mesmas conferências têm de dar o mesmo
 * resultado, porque a tela segue o dia da demonstração.
 */
const relogios = { madrugada: '2027-06-15T03:00:00-03:00', sabado: '2027-06-19T12:00:00-03:00' }
const comRelogio = [...['numeros', 'triagem', 'chatbot', 'horario', 'envio', 'remetente', 'perguntas', 'naoContato', 'fila'].map((n) => `${n}@madrugada`), 'triagem@sabado', 'horario@sabado']
const so = (process.argv.find((a) => a.startsWith('--so=')) || '').slice(5).split(',').filter(Boolean)
let falhas = 0

const blocos = {
  async numeros({ p, ok, espera, recarregar, shot, visivel }) {
    await p.goto(base + '#/crm/numeros')
    await espera(1200)
    const cartoes = p.locator('[data-numero]')
    ok((await cartoes.count()) === 3 && (await visivel(cartoes.filter({ hasText: 'Compartilhado' }))) && (await visivel(cartoes.filter({ hasText: 'De um setor' }))), 'números compartilhado e de setor convivem na mesma tela')
    ok(await visivel(cartoes.first().getByText(/Risco aceito por .+ versão \d/)), 'o cartão mostra quem aceitou o risco, quando e a versão do texto')

    // Conectar: sem o aceite, o QR não aparece.
    await p.getByRole('button', { name: 'Conectar número' }).click()
    await espera(300)
    ok(await p.getByRole('radio', { name: /De um setor/ }).isVisible() && await p.getByRole('radio', { name: /Compartilhado/ }).isVisible(), 'conectar começa pelo uso do número: compartilhado ou de um setor')
    await p.getByRole('radio', { name: /De um setor/ }).click()
    await p.getByRole('dialog').getByLabel('Setor', { exact: true }).selectOption({ label: 'Contábil' }).catch(async () => {
      await p.getByRole('dialog').getByLabel('Setor', { exact: true }).click()
      await p.getByRole('option', { name: 'Contábil' }).click()
    })
    await p.getByRole('button', { name: 'Continuar' }).click()
    await espera(300)
    const aceitar = p.getByRole('button', { name: 'Aceitar e mostrar o QR' })
    ok((await aceitar.isDisabled()) && !(await visivel(p.getByRole('img', { name: /QR/ }))), 'sem marcar “Li e aceito”, o QR não aparece e não dá para seguir')
    await shot('01-aceite')
    await p.getByRole('checkbox', { name: /Li e aceito/ }).check()
    await aceitar.click()
    await espera(400)
    ok(await visivel(p.getByRole('img', { name: /QR/ })), 'com o aceite, o QR aparece')
    await p.getByRole('button', { name: /Simular a leitura/ }).click()
    await espera(1900)
    await p.getByRole('button', { name: 'Concluir' }).click()
    await espera(500)
    const novo = p.locator('[data-numero]').filter({ hasText: 'Contábil' }).filter({ hasText: 'De um setor' })
    ok((await visivel(novo)) && /Risco aceito por Fernanda Lima em 18\/11\/2026/.test(await novo.innerText()), 'o número novo entra ligado, com o aceite de quem conectou no dia da demonstração')
    await novo.getByRole('button', { name: 'Ver o texto aceito' }).click()
    await espera(300)
    ok(/Fernanda Lima/.test(await p.getByRole('dialog').innerText()) && (await p.getByRole('dialog').innerText()).length > 400, 'o texto aceito fica guardado inteiro')
    await shot('02-texto-aceito')
    await p.keyboard.press('Escape')
    await espera(300)

    // O modo muda no lugar.
    await novo.getByRole('button', { name: /^Uso do número/ }).click()
    await p.getByRole('option', { name: /Compartilhado/ }).or(p.getByRole('radio', { name: /Compartilhado/ })).or(p.getByRole('dialog').getByRole('button', { name: /Compartilhado/ })).first().click()
    await espera(500)
    ok((await p.locator('[data-numero]').filter({ hasText: 'Triagem:' }).count()) === 2, 'mudar o uso no próprio cartão: o de setor vira compartilhado, com a triagem do integrante')

    // Desconectar e religar: o aceite vale, não pergunta de novo.
    const primeiro = p.locator('[data-numero="num-principal"]')
    await primeiro.getByRole('button', { name: /Mais ações/ }).click()
    await p.getByRole('menuitem', { name: /Desconectar/ }).click()
    await p.getByRole('button', { name: 'Desconectar', exact: true }).click()
    await espera(500)
    ok((await primeiro.getAttribute('data-estado')) === 'desconectada', 'desconectar pede confirmação e o cartão diz que está desligado')
    await p.goto(base + '#/crm/conversas?conversa=cv10')
    await espera(1000)
    ok((await visivel(p.getByText(/nada sai pelo WhatsApp até reconectar/))) && (await p.getByRole('button', { name: 'Enviar', exact: true }).isDisabled()), 'com o número desligado, a conversa explica e não envia')
    await p.goto(base + '#/crm/numeros')
    await espera(900)
    await primeiro.getByRole('button', { name: 'Ligar de novo' }).click()
    await espera(300)
    ok(await visivel(p.getByRole('img', { name: /QR/ })), 'religar vai direto ao QR: o aceite continua valendo')
    await p.getByRole('button', { name: /Simular a leitura/ }).click()
    await espera(1900)
    await p.getByRole('button', { name: 'Concluir' }).click()
    await espera(400)
    ok((await primeiro.getAttribute('data-estado')) === 'conectada', 'o número volta a enviar e receber')
    await recarregar(1500)
    ok((await p.locator('[data-numero]').count()) === 4, 'depois de recarregar, o número conectado continua')
    await shot('03-numeros')
  },

  async semPermissao({ p, ok, espera, visivel }) {
    await p.goto(base + '#/crm/numeros')
    await espera(1200)
    ok((await visivel(p.getByText(/Só o Administrador muda/).first())) && (await p.locator('[data-numero] [data-valor-editavel]').count()) === 0, 'quem não é Administrador lê os números, sem mudar')
    await p.getByRole('button', { name: /Base de perguntas/ }).click()
    await espera(300)
    const base3 = p.locator('[data-base-perguntas]')
    ok((await base3.locator('[data-pergunta]').count()) === 3 && (await base3.getByRole('button', { name: /^(Aprovar|Nova pergunta|Tirar)/ }).count()) === 0 && (await base3.locator('[data-valor-editavel]').count()) === 0, 'de outro setor, lê a base de perguntas: não escreve nem aprova')
  },

  async triagem({ p, ok, espera, ate, shot, visivel, demo }) {
    await demo('Cliente escreve no número compartilhado')
    const id = (await p.evaluate(() => location.hash)).match(/conversa=([^&]+)/)?.[1]
    ok(!!id, `a mensagem no compartilhado abre uma conversa (${id})`)
    ok(await visivel(p.locator('[data-faixa-numero="triagem"]')), 'enquanto não chega a um setor, a conversa diz que o integrante está na triagem')
    await espera(1800)
    const falas = p.locator('[data-quem-fala="integrante"]')
    ok(await ate(async () => (await falas.count()) >= 1), 'o integrante responde conversando')
    const hist = await p.getByRole('region', { name: 'Conversa', exact: true }).innerText()
    ok(!/\n\s*[1-9][.)-] /.test(hist) && /\?/.test(hist), 'a triagem faz uma pergunta, sem menu nem lista de opções')
    ok(/Integrante de Atendimento \(IA\)/.test(hist), 'o cliente vê que fala com o integrante (IA)')
    await shot('10-triagem')
    await demo('O mesmo cliente responde: é da folha')
    await espera(1900)
    const faixa = p.locator('[data-faixa-numero="integrante"]')
    await ate(() => visivel(faixa))
    ok((await visivel(faixa)) && /para DP/.test(await faixa.innerText()) && /falou de/.test(await faixa.innerText()), `com certeza, repassa ao DP e diz por quê (${(await faixa.innerText().catch(() => '')).split('\n')[0]})`)
    await shot('11-repassada')

    // Responder: no compartilhado, a mensagem diz o setor e o nome.
    await p.getByPlaceholder(/^Responder/).fill('Oi, Rogério! Já vou abrir a admissão.')
    await p.getByRole('button', { name: 'Enviar', exact: true }).click()
    await espera(500)
    ok(await visivel(p.getByText(/^DP · Fernanda:$/).last()), 'a resposta da pessoa leva o setor e o nome (DP · Fernanda)')
    const antes = await p.locator('[data-quem-fala]').count()

    // Transferir a outro setor, sem trocar de número.
    await p.getByRole('button', { name: 'Transferir' }).click()
    await p.getByRole('menuitem', { name: /^Contábil/ }).click()
    await espera(400)
    ok(/continue por aqui/.test(await p.locator('[data-previa-transferencia]').innerText()), 'antes de transferir, a pessoa vê o que o cliente recebe')
    await p.getByLabel('Motivo (opcional)').fill('a dúvida é do balanço')
    await shot('12-transferir')
    await p.getByRole('button', { name: 'Transferir e avisar o cliente' }).click()
    await espera(600)
    ok(await visivel(p.getByText(/Transferida para Contábil/).first()), 'a origem fica só para leitura e diz para onde foi')
    ok((await p.locator('[data-quem-fala]').count()) >= antes + 1, 'nenhuma mensagem some da origem')
    await p.getByRole('button', { name: 'Abrir a conversa de lá' }).click()
    await espera(700)
    ok((await visivel(p.locator('[data-conversa-anterior]'))) && /Já vou abrir a admissão/.test(await p.locator('[data-conversa-anterior]').innerText()), 'no destino, a conversa anterior aparece junto')
    ok(/a dúvida é do balanço/.test(await p.locator('[data-faixa-numero]').innerText()) && /93000-0001/.test(await p.locator('[data-faixa-numero]').innerText()), 'o destino mostra o motivo e continua no mesmo número')
    await shot('13-destino')

    // Assunto delicado vai a uma pessoa.
    await demo('Cliente reclama no compartilhado')
    await espera(1900)
    ok(await ate(async () => /assunto delicado/.test(await p.locator('[data-faixa-numero]').innerText())), 'reclamação vai direto a uma pessoa')

    // Desconhecido: pergunta quem é antes de repassar.
    await demo('Número desconhecido escreve')
    await espera(1900)
    ok(await ate(() => visivel(p.getByText(/Com quem eu falo, e de qual empresa/).last())), 'número desconhecido: o integrante pergunta quem é')
    await p.goto(base + '#/crm/conversas')
    await espera(900)
    const filtro = p.getByRole('button', { name: /Em triagem/ })
    ok(await visivel(filtro), 'a lista tem o filtro das conversas em triagem')
    await filtro.click()
    await espera(300)
    await shot('14-em-triagem')
  },

  async chatbot({ p, ok, espera, shot, visivel, demo }) {
    await p.goto(base + '#/crm/numeros')
    await espera(1000)
    await p.getByRole('tab', { name: 'Fluxo do chatbot' }).click()
    await espera(400)
    ok(await visivel(p.getByText(/nenhum cliente vê este menu hoje/)), 'com integrante, a tela diz que o chatbot é reserva e o cliente não vê o menu')
    ok(await p.getByRole('button', { name: 'Publicar' }).isDisabled(), 'sem mudança, não há o que publicar')

    // Opção nova sem destino: acusa e não publica.
    await p.getByRole('button', { name: 'Opção', exact: true }).first().click()
    await espera(400)
    const linha = p.locator('[data-opcao="6"]').first()
    ok((await visivel(p.getByRole('status', { name: 'Conferência do fluxo' }))) && (await p.getByRole('button', { name: 'Publicar' }).isDisabled()), 'opção sem nome e sem destino: a conferência acusa e não deixa publicar')
    await shot('20-conferencia')
    await linha.getByRole('button', { name: /^Opção 6/ }).click()
    await p.getByRole('textbox', { name: /Opção 6/ }).fill('Certidões')
    await p.keyboard.press('Enter')
    await espera(300)
    await linha.getByRole('button', { name: /^Destino da opção 6/ }).click()
    await espera(200)
    await p.locator('[data-radix-popper-content-wrapper]').getByText('Societário', { exact: true }).click()
    await espera(400)
    ok(!(await visivel(p.getByText(/Falta 1 acerto|Faltam \d+ acertos/))), 'com nome e setor, a conferência fica limpa')

    // Teste do fluxo na própria tela.
    const sim = p.getByRole('region', { name: 'Testar o fluxo' })
    const falar = async (t) => {
      await sim.getByLabel('Mensagem como cliente no teste do fluxo').fill(t)
      await p.keyboard.press('Enter')
      await espera(300)
    }
    await falar('Oi')
    ok(/6 ?[-.)–] ?Certidões|Certidões/.test(await sim.innerText()) && /Falar com uma pessoa/.test(await sim.innerText()), 'o teste mostra o menu do rascunho, com “Falar com uma pessoa” no fim')
    await falar('banana')
    await falar('6')
    ok(/Societário/.test(await sim.locator('[data-desfecho]').innerText()), 'o teste chega ao setor da opção escolhida')
    await sim.scrollIntoViewIfNeeded()
    await shot('21-teste')
    await p.getByRole('button', { name: 'Publicar' }).click()
    await espera(400)
    ok(await visivel(p.getByText(/Versão 2 no ar/).first()), 'publicar cria a versão 2')

    // Pergunta de CNPJ: a regra do núcleo (com letras e no meio da frase), e o de um cliente cadastrado.
    const caixaAberta = p.locator('[data-radix-popper-content-wrapper]')
    await p.getByRole('button', { name: /^Destino da opção 1/ }).first().click()
    await caixaAberta.getByText('Uma pergunta (CNPJ, nome)', { exact: true }).click()
    await espera(400)
    await p.getByRole('button', { name: /^Depois de pergunta/ }).first().click()
    await espera(200)
    await caixaAberta.getByText('Fiscal', { exact: true }).first().click()
    await espera(400)
    const perguntar = async (cnpj) => {
      const recomecar = sim.getByRole('button', { name: 'Recomeçar' })
      if (await recomecar.count()) await recomecar.click()
      await espera(200)
      await falar('Oi')
      await falar('1')
      await falar(cnpj)
      return sim.innerText()
    }
    ok(/Esse CNPJ não confere/.test(await perguntar('12.ABC.345/01DE-36')), 'chatbot: CNPJ com dígito errado é recusado, e ele pede de novo')
    ok(/Fiscal/.test((await perguntar('é o 12abc34501de35, tá?')) && (await sim.locator('[data-desfecho]').innerText())), 'chatbot: CNPJ alfanumérico vale, no meio da frase e em minúsculas')
    await perguntar('12345678000190')
    ok((await sim.locator('[data-desfecho]').count()) === 1, 'chatbot: o CNPJ de um cliente cadastrado vale, mesmo sem pontuação')
    await p.getByRole('button', { name: 'Descartar' }).click()
    await espera(300)

    // Laço: duas mensagens que apontam uma para a outra.
    await p.getByRole('button', { name: /^Destino da opção 1/ }).first().click()
    await p.locator('[data-radix-popper-content-wrapper]').getByText('Uma mensagem', { exact: true }).click()
    await espera(400)
    await p.getByRole('button', { name: /^Depois de mensagem/ }).first().click()
    await p.locator('[data-radix-popper-content-wrapper]').getByText('Uma mensagem', { exact: true }).first().click()
    await espera(400)
    await p.getByRole('button', { name: /^Depois de mensagem/ }).last().click()
    await p.locator('[data-radix-popper-content-wrapper]').getByText('já existe no fluxo').last().click()
    await espera(400)
    const conf = await p.getByRole('status', { name: 'Conferência do fluxo' }).innerText()
    ok(/volta|laço|círculo|repete/i.test(conf), `caminho que dá voltas é acusado (${conf.split('\n').slice(1, 3).join(' / ')})`)
    await p.getByRole('button', { name: 'Descartar' }).click()
    await espera(300)

    // Triagem do número no chatbot: o cliente recebe o menu e o relógio anda.
    const cartao = p.locator('[data-numero="num-principal"]')
    await cartao.getByRole('button', { name: /^Quem faz a triagem/ }).click()
    await p.locator('[data-radix-popper-content-wrapper]').getByText(/chatbot|menu/i).first().click()
    await espera(400)
    await demo('Cliente escreve no número compartilhado')
    await espera(600)
    ok((await visivel(p.locator('[data-quem-fala="chatbot"]'))) && (await visivel(p.locator('[data-faixa-numero="menu"]'))), 'com a triagem no chatbot, o menu sai marcado como “chatbot, sem IA”')
    await shot('22-chatbot-na-conversa')
    await demo('Cliente some no meio do chatbot')
    await demo('Cliente some no meio do chatbot')
    await espera(500)
    ok(/não escolheu uma opção a tempo/.test(await p.locator('[data-faixa-numero]').innerText()), 'sem resposta: lembrete e, depois, uma pessoa assume')
  },

  async horario({ p, ok, espera, ate, shot, visivel, demo }) {
    await p.goto(base + '#/crm/numeros')
    await espera(1000)
    await p.getByRole('tab', { name: 'Horário', exact: true }).click()
    await espera(300)
    const chave = p.getByRole('switch', { name: /Atender só dentro do horário/ })
    ok((await chave.getAttribute('aria-checked')) === 'false', 'o horário de atendimento nasce desligado')
    await chave.click()
    await espera(300)
    ok(/segunda a sexta/.test(await p.locator('main, body').first().innerText()) && (await visivel(p.locator('[data-previa-horario]'))), 'ligar sugere segunda a sexta, das 8h às 18h, com a resposta fixa à vista')
    // O momento da demonstração decide (quarta, 18/11, às 10h), não a hora em que o teste roda.
    const teste = p.locator('[data-teste-horario]')
    ok((await teste.getAttribute('data-teste-horario')) === 'aberto' && /quarta, 18\/11 às 10:00/.test((await teste.innerText()).replace(/\s+/g, ' ')), 'o Testar começa na quarta, 18/11, às 10h: aberto')
    const porHora = async (rotulo, hora) => {
      await p.getByRole('button', { name: new RegExp(`^${rotulo}`) }).click()
      await espera(200)
      await p.locator('[data-radix-popper-content-wrapper]').getByRole('textbox').fill(hora)
      await p.keyboard.press('Enter')
      await espera(300)
    }
    await porHora('Fecha às', '17h30')
    ok(/das 08:00 às 17:30/.test((await p.locator('body').innerText()).replace(/\s+/g, ' ')), 'a hora de fechar muda no seletor de hora (“17h30” vira 17:30)')
    await porHora('Hora do teste', '17:29')
    ok((await teste.getAttribute('data-teste-horario')) === 'aberto', 'um minuto antes de fechar: aberto')
    await porHora('Hora do teste', '17:30')
    ok((await teste.getAttribute('data-teste-horario')) === 'fechado' && /começa no dia seguinte, às 8h/.test(await teste.innerText()), 'na hora de fechar: fechado, e a tela diz quando abre')
    await shot('30-horario')
    // Fim de semana, por escolha: sábado, 21/11, ao meio-dia.
    await p.getByRole('button', { name: /^Dia do teste/ }).click()
    await espera(250)
    await p.locator('[data-radix-popper-content-wrapper]').getByText('sábado, 21/11', { exact: true }).click()
    await espera(300)
    await porHora('Hora do teste', '12h')
    ok((await teste.getAttribute('data-teste-horario')) === 'fechado' && /sábado, 21\/11/.test(await teste.innerText()) && /começa segunda, às 8h/.test(await teste.innerText()), 'no sábado: fechado, e abre na segunda')
    await p.getByRole('button', { name: /^Dia do teste/ }).click()
    await espera(250)
    await p.locator('[data-radix-popper-content-wrapper]').getByText('quarta, 18/11', { exact: true }).click()
    await espera(300)
    await porHora('Hora do teste', '17:30')
    await demo('Cliente escreve no número compartilhado')
    await espera(1900)
    const hist = await p.getByRole('region', { name: 'Conversa', exact: true }).innerText()
    ok(/resposta automática, sem IA · fora do horário/.test(hist) && /das 8h às 17h30/.test(hist) && hist.includes('17:30'), 'fora do horário, sai a resposta fixa, sem IA, com o horário e a hora testada')
    ok((await p.locator('[data-quem-fala="integrante"]').count()) === 0 && (await visivel(p.locator('[data-faixa-numero="aguardando_abertura"]'))), 'a triagem não começa até abrir')
    await shot('31-fora-do-horario')
    await demo('O expediente abre')
    await espera(1900)
    ok(await ate(async () => (await p.locator('[data-quem-fala="integrante"]').count()) >= 1), 'quando abre: o integrante retoma do que o cliente escreveu')
    await p.goto(base + '#/crm/numeros')
    await espera(900)
    await p.getByRole('tab', { name: 'Horário', exact: true }).click()
    await espera(300)
    ok((await teste.getAttribute('data-teste-horario')) === 'aberto' && /quinta, 19\/11 às 08:00/.test((await teste.innerText()).replace(/\s+/g, ' ')), 'o relógio da demonstração anda até a abertura (quinta, às 8h)')
    // Dentro do horário a triagem começa na hora.
    await demo('Cliente reclama no compartilhado')
    await espera(1900)
    ok(!/fora do horário/.test(await p.getByRole('region', { name: 'Conversa', exact: true }).innerText()), 'dentro do horário, nenhuma resposta fixa')
  },

  async envio({ p, ok, espera, acionar, shot, visivel, demo }) {
    await p.goto(base + '#/config/integrantes')
    await espera(1200)
    const linha = p.locator('[data-categoria-envio="guia_emitida"]')
    ok((await linha.count()) === 1 && (await p.locator('[data-categoria-envio][data-modo="cartao"]').count()) === (await p.locator('[data-categoria-envio]').count()), 'Configurações › Integrantes: todas as categorias começam no cartão')
    await linha.scrollIntoViewIfNeeded()
    await shot('40-categorias')

    await demo('Guia emitida: avisar o cliente')
    await espera(500)
    const cartao = p.locator('[data-cartao-envio]').last()
    ok((await visivel(cartao)) && /R\$\s?1\.284,10/.test(await cartao.locator('[data-previa-envio]').innerText()), 'no cartão: o envio espera a pessoa, com a prévia do que o cliente recebe')
    await cartao.getByRole('button', { name: /^Valor/ }).click()
    await espera(200)
    const campo = p.locator('[data-radix-popper-content-wrapper] input').first()
    await campo.fill('1500,00')
    await p.keyboard.press('Enter')
    await espera(500)
    ok(/R\$\s?1\.500,00/.test(await cartao.locator('[data-previa-envio]').innerText()), 'corrigir o valor no próprio cartão muda a mensagem')
    await shot('41-cartao')
    await cartao.getByRole('button', { name: /^Aprovar/ }).click()
    await espera(700)
    const conversa = p.getByRole('region', { name: 'Conversa', exact: true })
    ok(/aprovado e enviado/.test(await conversa.innerText()) && /1\.500,00/.test(await conversa.innerText()), 'aprovar envia ao cliente com o valor corrigido')
    const enviadas = await p.locator('[data-quem-fala="integrante"]').count()

    // A mesma lista em CRM › Números: automático e desligado.
    await p.goto(base + '#/crm/numeros')
    await espera(900)
    await acionar(linha.getByRole('radio', { name: 'Automático' }))
    await espera(300)
    await demo('Guia emitida: avisar o cliente')
    await espera(600)
    ok((await p.locator('[data-quem-fala="integrante"]').count()) === enviadas + 1 && (await p.locator('[data-cartao-envio]').count()) === 1, 'no automático, a mensagem sai sozinha, sem cartão')
    await p.goto(base + '#/crm/numeros')
    await espera(900)
    await acionar(linha.getByRole('radio', { name: 'Desligado' }))
    await espera(300)
    await demo('Guia emitida: avisar o cliente', false)
    ok(await visivel(p.getByText(/está desligado: nada foi ao cliente/)), 'desligado: nada vai ao cliente')

    // Clientes-piloto (D-31): o automático só existe com a lista, e vale só para quem está nela.
    const pilotos = p.locator('[data-lista-pilotos] button')
    const escolher = async (nome) => (await pilotos.filter({ hasText: nome }).first().click(), espera(250))
    const marcados = async () => p.locator('[data-lista-pilotos] button[aria-pressed="true"]').allInnerTexts()
    const auto = linha.getByRole('radio', { name: 'Automático' })
    await auto.click()
    await espera(300)
    ok((await linha.getAttribute('data-modo')) === 'automatico' && (await marcados()).length === 2, 'com clientes-piloto na lista, o automático pode ser ligado')
    const [primeiro, segundo] = await marcados()
    await escolher(primeiro)
    // O aviso de guia emitida da demonstração é para o c1 (o primeiro da lista).
    await demo('Guia emitida: avisar o cliente')
    await espera(600)
    ok((await p.locator('[data-cartao-envio]').count()) === 2, 'cliente fora da lista: mesmo no automático, a mensagem vai no cartão')
    await p.goto(base + '#/crm/numeros')
    await espera(900)
    await escolher(segundo)
    ok((await linha.getAttribute('data-modo')) === 'cartao' && (await visivel(p.getByText(/no automático voltou ao cartão/))), 'lista vazia: a categoria volta ao cartão, e a tela avisa')
    ok((await auto.getAttribute('aria-disabled')) === 'true' && /clientes-piloto/.test((await auto.getAttribute('title')) ?? '') && (await visivel(p.getByText(/só pode ser ligado depois que o escritório escolher os clientes-piloto/))), 'sem a lista, o automático aparece desabilitado, com o motivo')
    await linha.scrollIntoViewIfNeeded()
    await shot('42-sem-pilotos')
    await auto.click({ force: true })
    await espera(250)
    ok((await linha.getAttribute('data-modo')) === 'cartao', 'sem a lista, tocar em Automático não muda nada')
    await escolher(primeiro)
    ok((await auto.getAttribute('aria-disabled')) !== 'true' && (await linha.getAttribute('data-modo')) === 'cartao', 'escolher um cliente libera o automático, sem religar nada sozinho')
  },

  // A base de perguntas frequentes: escrever, aprovar, voltar a rascunho e o automático que depende dela.
  async perguntas({ p, ok, espera, acionar, ate, recarregar, shot, visivel, demo }) {
    const abrir = async () => {
      await p.goto(base + '#/crm/numeros')
      await espera(900)
      if (!(await p.locator('[data-base-perguntas]').count())) await p.getByRole('button', { name: /Base de perguntas/ }).click()
      await espera(300)
    }
    const linha = p.locator('[data-categoria-envio="resposta_factual"]')
    const automatico = linha.getByRole('radio', { name: 'Automático' })
    const itens = p.locator('[data-pergunta]')
    const gaveta = p.getByRole('dialog')
    await abrir()
    ok(/Base de perguntas \(3\)/.test(await linha.innerText()) && (await itens.count()) === 3, 'a linha “Pergunta frequente” abre a base, com a quantidade')
    ok(/por Fernanda Lima, 03\/11/.test(await itens.first().innerText()) && (await p.locator('[data-situacao="rascunho"]').count()) === 1, 'cada pergunta diz se é rascunho ou aprovada, por quem e quando')
    ok(/não entra data, valor nem situação de cliente/.test(await linha.innerText()), 'o aviso fixo diz o que não entra na base')
    await shot('62-perguntas')

    await linha.getByRole('button', { name: 'Nova pergunta' }).click()
    await gaveta.getByLabel('Pergunta').fill('Quando vence a minha guia?')
    await gaveta.getByLabel('Resposta').fill('Dia 20.')
    ok((await gaveta.getByRole('button', { name: 'Salvar rascunho' }).isDisabled()) && /isso sai das outras respostas/.test(await gaveta.innerText()), 'pergunta que pede data do cliente não entra')
    await gaveta.getByLabel('Pergunta').fill('como envio os documentos do mês')
    ok(/já está na base/.test(await gaveta.innerText()), 'pergunta repetida é avisada')
    await gaveta.getByLabel('Pergunta').fill('Vocês têm estacionamento?')
    await gaveta.getByLabel('Resposta').fill('Temos, no subsolo do prédio.')
    await gaveta.getByRole('button', { name: 'Salvar rascunho' }).click()
    await espera(500)
    const nova = itens.filter({ hasText: 'estacionamento' })
    ok((await nova.getAttribute('data-situacao')) === 'rascunho', 'pergunta criada na gaveta entra como rascunho')
    await acionar(nova.getByRole('button', { name: 'Aprovar' }))
    await espera(400)
    ok((await nova.getAttribute('data-situacao')) === 'aprovada' && /por Fernanda Lima, 18\/11/.test(await nova.innerText()), 'aprovar guarda quem aprovou e quando')
    await nova.getByRole('button', { name: /^Resposta/ }).click()
    await p.keyboard.press('ControlOrMeta+A')
    await p.keyboard.type('Temos vaga na rua ao lado.')
    await p.keyboard.press('ControlOrMeta+Enter')
    await espera(500)
    ok((await nova.getAttribute('data-situacao')) === 'rascunho' && /rua ao lado/.test(await nova.innerText()), 'mudar a resposta no lugar volta a pergunta a rascunho')
    await recarregar(1200)
    await abrir()
    ok((await itens.count()) === 4 && (await nova.getAttribute('data-situacao')) === 'rascunho', 'depois de recarregar, a base continua como ficou')

    // Um envio à espera cuja resposta voltou a rascunho não pode ser aprovado.
    await demo('Cliente faz uma pergunta frequente')
    await espera(2200)
    const cartao = p.locator('[data-cartao-envio]').last()
    ok(await ate(async () => (await cartao.getByRole('button', { name: /^Aprovar/ }).count()) === 1), 'pergunta aprovada: o cartão espera a pessoa')
    const conversa = await p.evaluate(() => location.hash)
    await abrir()
    await acionar(itens.filter({ hasText: 'documentos do mês' }).getByRole('button', { name: /^Tirar da base/ }))
    await espera(400)
    ok(/Tirada da base: Como envio os documentos/.test(await p.getByLabel('Notificações', { exact: true }).innerText()), 'o aviso da retirada diz qual pergunta saiu')
    await p.goto(base + conversa)
    await espera(900)
    ok((await cartao.getByRole('button', { name: /^Aprovar/ }).count()) === 0 && /espera aprovar a resposta na base/.test(await cartao.innerText()), 'a resposta saiu da base: o cartão explica e não oferece aprovar')

    // Automático só com pergunta aprovada; sem nenhuma, volta ao cartão.
    await abrir()
    await acionar(automatico)
    await espera(400)
    ok((await linha.getAttribute('data-modo')) === 'automatico', 'com pergunta aprovada, o automático liga')
    // Começa sem avisos: a retirada de antes, se ainda estiver à vista, entraria na conta.
    const avisos = p.getByLabel('Notificações', { exact: true })
    const fechar = avisos.getByRole('button', { name: 'Fechar notificação' })
    await ate(async () => !(await fechar.count()) || (await fechar.last().press('Enter', { timeout: 1000 }).catch(() => {})))
    while (await itens.count()) {
      const n = await itens.count()
      await acionar(itens.first().getByRole('button', { name: /^Tirar da base/ }))
      if (!(await ate(async () => (await itens.count()) < n))) throw new Error('a pergunta tirada não saiu da lista')
    }
    await espera(400)
    ok(/3 perguntas tiradas da base\. O envio voltou ao cartão/.test(await avisos.innerText()) && (await avisos.getByText(/tirad.* da base/i).count()) === 1, 'retiradas seguidas trocam o aviso: um só, com a quantidade')
    ok((await linha.getAttribute('data-modo')) === 'cartao' && (await automatico.isDisabled()), 'sem nenhuma aprovada, volta ao cartão e o automático fica impedido')
    ok(/Sem pergunta aprovada, uma pessoa responde/.test(await linha.innerText()) && (await visivel(linha.getByRole('button', { name: 'Escrever a primeira' }))), 'a base vazia diz o que é e dá o primeiro passo')
    await shot('63-perguntas-vazia')
    await avisos.getByRole('button', { name: 'Desfazer' }).last().click()
    await espera(400)
    ok((await itens.count()) === 3 && (await linha.getAttribute('data-modo')) === 'automatico' && /segunda via/.test(await itens.first().innerText()), 'desfazer devolve as três, no lugar, e o automático volta')
    while (await itens.count()) {
      const n = await itens.count()
      await acionar(itens.first().getByRole('button', { name: /^Tirar da base/ }))
      if (!(await ate(async () => (await itens.count()) < n))) throw new Error('a pergunta tirada não saiu da lista')
    }
    await linha.getByRole('button', { name: /3 exemplos/ }).click()
    await espera(400)
    ok((await itens.count()) === 3 && (await p.locator('[data-situacao="aprovada"]').count()) === 0 && (await automatico.isDisabled()), 'os exemplos entram em rascunho: nada sai sem aprovação')
  },

  // O endereço é verdadeiro, mas de alguém que não é contato do cliente.
  async naoContato({ p, ok, espera, shot, visivel, demo }) {
    const conversa = p.getByRole('region', { name: 'Conversa', exact: true })
    const contatos = () => p.evaluate(() => document.body.innerText.includes('Paula Reis'))
    await demo('Outra pessoa responde o e-mail do cliente')
    ok(/Este endereço não é de um contato do cliente; confira quem é antes/.test(await conversa.innerText()) && /paula\.reis@/.test(await conversa.innerText()), 'a conversa diz que quem escreveu não é contato, e quem é')
    ok(await visivel(p.getByRole('region', { name: 'Lista de conversas' }).getByText('não é contato do cliente')), 'a lista diz “não é contato do cliente”')
    const envio = conversa.locator('[data-cartao-envio]').last()
    ok((await envio.getByRole('button', { name: /^Aprovar/ }).count()) === 0, 'a guia pedida não pode ser aprovada antes')
    await shot('64-nao-e-contato')
    await conversa.getByRole('button', { name: 'Confirmar remetente' }).click()
    await espera(300)
    await p.getByRole('button', { name: 'Conferi: esta pessoa fala pelo cliente' }).click()
    await espera(500)
    const texto = await conversa.innerText()
    ok(/fala pelo cliente: confirmado por Fernanda Lima, 18\/11/.test(texto) && (await envio.getByRole('button', { name: /^Aprovar/ }).count()) === 1, 'confirmado: a mensagem guarda quem e quando, e o envio volta')
    const adicionar = conversa.getByRole('button', { name: 'Adicionar como contato' })
    ok((await visivel(adicionar)) && /não está nos contatos/.test(texto), 'virar contato é um passo à parte: nada foi adicionado sozinho')
    await conversa.getByRole('button', { name: 'Agora não' }).click()
    await espera(300)
    ok((await adicionar.count()) === 0, '“Agora não” tira a oferta')

    await espera(1100)
    await demo('Outra pessoa responde o e-mail do cliente')
    await conversa.getByRole('button', { name: 'Confirmar remetente' }).click()
    await espera(300)
    await p.getByRole('button', { name: 'Conferi: esta pessoa fala pelo cliente' }).click()
    await espera(400)
    await adicionar.click()
    await espera(300)
    ok(/Entra sem receber guia nem aviso/.test(await p.getByRole('dialog').innerText()), 'a gaveta diz que o contato novo não recebe nada até alguém escolher')
    await p.getByRole('dialog').getByRole('button', { name: 'Adicionar contato' }).click()
    await espera(500)
    ok((await adicionar.count()) === 0, 'adicionado, a oferta sai')
    await p.goto(base + '#/painel/cliente/c1')
    await espera(1200)
    if (!(await contatos())) await p.getByRole('tab', { name: /Contatos|Cadastro/ }).first().click().catch(() => {})
    await espera(400)
    ok(await contatos(), 'a pessoa aparece nos contatos da ficha do cliente')
  },

  // O que chega ao cliente aparece inteiro antes do botão, também fora da conversa.
  async central({ p, ok, espera, ate, shot, visivel, demo }) {
    const conversa = p.getByRole('region', { name: 'Conversa', exact: true })
    /** O texto inteiro à vista: nada cortado nem com rolagem própria, e o botão depois do fim dele. */
    const antesDoBotao = (cartao) =>
      cartao.evaluate((el) => {
        const envio = el.querySelector('[data-ao-cliente]')
        const botao = [...el.querySelectorAll('button')].find((b) => /^\s*(Aprovar|Reenviar)/.test(b.textContent))
        if (!envio || !botao) return false
        const cortado = [envio, ...envio.querySelectorAll('span')].some((x) => x.scrollHeight > x.clientHeight + 1 && getComputedStyle(x).overflowY !== 'visible')
        return !cortado && envio.getBoundingClientRect().bottom <= botao.getBoundingClientRect().top
      })
    const textoDe = (cartao) => cartao.locator('[data-previa-envio]').innerText()
    const abrirCentral = async () => {
      await p.evaluate(() => (location.hash = `${location.hash.split('&aprovacoes')[0]}&aprovacoes=todas`))
      await espera(700)
    }

    await demo('Guia emitida: avisar o cliente')
    const naConversa = conversa.locator('[data-cartao-envio]').last()
    const mensagem = await textoDe(naConversa)
    ok(await antesDoBotao(naConversa), 'na conversa: a mensagem inteira vem antes do botão de aprovar')
    await abrirCentral()
    const cartao = p.getByRole('dialog').last().locator('[id^="aprovacao-s05b-"]').first()
    ok((await textoDe(cartao)) === mensagem && (await antesDoBotao(cartao)), 'na central: a mesma mensagem, até o fim, antes do botão de aprovar')
    ok(/Vai para .+ · WhatsApp · \+?\d/.test((await cartao.locator('[data-ao-cliente]').innerText()).replace(/\s+/g, ' ')), 'na central: quem recebe, o canal e o número')
    ok(/\.pdf · guia · \d\d\/2026/.test(await cartao.locator('[data-anexo-envio]').innerText()), 'na central: o anexo com nome, tipo e competência')
    await cartao.getByRole('button', { name: /^Valor/ }).click()
    await espera(200)
    await p.locator('[data-radix-popper-content-wrapper] input').first().fill('1500,00')
    await p.keyboard.press('Enter')
    ok(await ate(async () => /R\$\s?1\.500,00/.test(await textoDe(cartao)) && !/1\.284,10/.test(await textoDe(cartao))), 'na central: corrigir o valor muda a mensagem na hora')
    const corrigida = await textoDe(cartao)
    await shot('66-central')

    // O lote também mostra cada mensagem antes de confirmar.
    await p.keyboard.press('Escape')
    await espera(400)
    await demo('Guia emitida: avisar o cliente')
    await abrirCentral()
    await p.getByRole('dialog').last().locator('section, div').filter({ has: p.locator('[id^="aprovacao-s05b-"]') }).filter({ has: p.getByRole('button', { name: /^Aprovar os \d/ }) }).last().getByRole('button', { name: /^Aprovar os \d/ }).first().click()
    await espera(500)
    const lote = p.getByRole('alertdialog').or(p.getByRole('dialog')).last()
    const mensagens = await lote.locator('[data-previa-envio]').allInnerTexts()
    ok(mensagens.length === 2 && mensagens.map((t) => t.trim()).includes(corrigida.trim()) && (await lote.evaluate((el) => {
      const fim = Math.max(...[...el.querySelectorAll('[data-ao-cliente]')].map((x) => x.getBoundingClientRect().bottom))
      const botao = [...el.querySelectorAll('button')].find((b) => /^\s*Aprovar os/.test(b.textContent))
      return fim <= botao.getBoundingClientRect().top
    })), `no lote: as mensagens inteiras vêm antes de “Aprovar os N” (${mensagens.length})`)
    await shot('67-lote')
    await p.keyboard.press('Escape')
    await espera(300)
    await p.getByRole('dialog').last().locator('[id^="aprovacao-s05b-"]').filter({ hasText: '1.500,00' }).getByRole('button', { name: /^Aprovar/ }).click()
    await espera(700)
    await p.keyboard.press('Escape')
    await espera(400)
    const plano = (t) => t.replace(/\s+/g, ' ').trim()
    ok(await ate(async () => plano(await conversa.innerText()).includes(plano(corrigida.split('\n').filter((l) => l.trim() && !/\.pdf/.test(l)).join(' ')))), 'aprovado na central, sai exatamente a mensagem que o cartão mostrava')
  },

  // Reenviar por outro canal: a mensagem que sai aparece inteira no cartão.
  async reenvio({ p, ok, espera, ate, shot, demo }) {
    const conversa = p.getByRole('region', { name: 'Conversa', exact: true })
    // João Batista não tem e-mail na ficha: não há para onde mandar.
    await demo('Documento enviado há 3 dias úteis sem abrir')
    await conversa.getByRole('button', { name: /preparar reenvio por e-mail/ }).last().click()
    await espera(400)
    ok(/João Batista não tem e-mail na ficha/.test(await p.getByLabel('Notificações', { exact: true }).innerText()) && (await conversa.getByRole('button', { name: 'Reenviar', exact: true }).count()) === 0, 'reenviar: sem o endereço na ficha, a tela diz o que falta e não oferece enviar')

    await demo('E-mail ao cliente voltou (CRM)')
    await conversa.getByRole('button', { name: /preparar reenvio por WhatsApp/ }).last().click()
    await espera(500)
    const envio = conversa.locator('[data-ao-cliente]').last()
    const texto = await envio.locator('[data-previa-envio]').innerText()
    ok(/^Reenviando o documento por aqui[\s\S]+Segue a guia do ICMS/.test(texto) && /\.pdf · /.test(texto), 'reenviar: o cartão mostra a mensagem inteira e o anexo')
    ok(/Vai para .+ · (WhatsApp|e-mail) · \S+/.test((await envio.innerText()).replace(/\s+/g, ' ')), 'reenviar: quem recebe, o canal e o endereço')
    await shot('68-reenvio')
    await conversa.getByRole('button', { name: 'Reenviar', exact: true }).last().click()
    ok(await ate(async () => (await conversa.innerText()).split('Reenviando o documento por aqui').length === 2 && (await envio.count()) === 0), 'reenviar: sai a mensagem que o cartão mostrava')
  },

  // Lead sem número: nada sai até completar; com ele, a confirmação mostra para onde vai.
  async lead({ p, ok, espera, ate, shot, visivel, acionar }) {
    await p.goto(base + '#/crm/leads')
    await espera(1000)
    await p.getByRole('button', { name: /Studio Pilates Leve/ }).first().click()
    await espera(400)
    const ficha = p.getByRole('dialog').last()
    await ficha.getByRole('button', { name: /Qualificar pela conversa/ }).click()
    await ate(() => visivel(ficha.getByRole('button', { name: 'Confirmar', exact: true })))
    await ficha.getByRole('button', { name: 'Confirmar', exact: true }).click()
    await ficha.getByRole('button', { name: /Gerar proposta/ }).click()
    ok((await ate(() => visivel(ficha.locator('[data-falta-numero]')))) && (await ficha.getByRole('button', { name: 'Enviar', exact: true }).count()) === 0, 'lead sem número: a ficha diz o que falta e não oferece enviar a proposta')
    await shot('69-lead-sem-numero')
    await acionar(ficha.getByRole('button', { name: /^WhatsApp do lead/ }))
    await espera(300)
    const campo = p.locator('[data-radix-popper-content-wrapper] input, [data-radix-popper-content-wrapper] textarea').or(ficha.locator('dd input')).first()
    await campo.fill('+55 11 96543-2100')
    await p.keyboard.press('Enter')
    ok((await ate(() => visivel(ficha.getByRole('button', { name: 'Enviar', exact: true })))) && (await ficha.locator('[data-falta-numero]').count()) === 0, 'com o número completo ali mesmo, o envio volta')
    await ficha.getByRole('button', { name: 'Enviar', exact: true }).click()
    await espera(400)
    const pedido = p.getByRole('alertdialog').or(p.getByRole('dialog')).last()
    ok(/Vai para Camila, Studio Pilates Leve · WhatsApp · \+55 11 96543-2100/.test((await pedido.innerText()).replace(/\s+/g, ' ')) && /Proposta .+\.pdf · proposta/.test(await pedido.innerText()), 'a confirmação mostra quem recebe, o número e a proposta')
    await pedido.getByRole('button', { name: 'Aprovar e enviar' }).click()
    ok(await ate(() => visivel(ficha.getByText(/enviado, sem abrir|visto/))), 'aprovada, a proposta sai')
  },

  // Aviso automático só sai entre 8h e 20h.
  async fila({ p, ok, espera, acionar, recarregar, shot, demo }) {
    const historico = p.getByRole('region', { name: 'Conversa', exact: true })
    await p.goto(base + '#/crm/numeros')
    await espera(900)
    await acionar(p.locator('[data-categoria-envio="guia_emitida"]').getByRole('radio', { name: 'Automático' }))
    await espera(300)
    await demo('Guia emitida: avisar o cliente')
    ok((await p.locator('[data-na-fila]').count()) === 0 && /guia de DAS de 10\/2026 está pronta/.test(await historico.innerText()), 'às 10h o aviso sai na hora')
    await demo('Guia emitida às 22h: avisar o cliente')
    await espera(300)
    const naFila = p.locator('[data-na-fila]')
    ok((await naFila.count()) === 1 && /sai em 19\/11, às 8h/.test(await naFila.innerText()), 'às 22h fica na fila e diz o dia e a hora em que sai')
    await shot('65-na-fila')
    await recarregar(1300)
    ok((await naFila.count()) === 1, 'depois de recarregar, continua na fila')
    await demo('Dão 8h: sai o que estava na fila')
    ok((await naFila.count()) === 0, 'às 8h o aviso sai')
    ok(/08:00/.test(await historico.innerText()) && !/22:00/.test(await historico.innerText()), 'a mensagem fica com a hora em que saiu')
  },

  // Pergunta frequente, e-mail sem remetente confirmado e mensagem editada no aparelho.
  async remetente({ p, ok, espera, acionar, ate, recarregar, shot, visivel, demo }) {
    await p.goto(base + '#/crm/numeros')
    await espera(1000)
    const ids = await p.locator('[data-categoria-envio]').evaluateAll((xs) => xs.map((x) => x.dataset.categoriaEnvio))
    ok(ids.length === 10 && new Set(ids).size === 10, `dez categorias de envio, sem repetir (${ids.length})`)
    ok((await p.locator('[data-categoria-envio="resposta_factual"]').getAttribute('data-modo')) === 'cartao', 'a pergunta frequente nasce em aprovação no cartão')
    await demo('Cliente faz uma pergunta frequente')
    await espera(2200)
    const cartao = p.locator('[data-cartao-envio]').last()
    ok(await ate(async () => /Arquivos › Enviar/.test(await cartao.locator('[data-previa-envio]').innerText())), 'pergunta frequente: o cartão traz o texto aprovado da base')
    await demo('Cliente pergunta quando vence o DAS')
    await espera(2200)
    ok(await ate(async () => /DAS de \d\d\/2026 vence em/.test(await cartao.locator('[data-previa-envio]').innerText())), '“quando vence o DAS?” é data do cliente, não pergunta frequente')

    // O automático ligado não manda nada a quem não foi confirmado.
    await p.goto(base + '#/crm/numeros')
    await espera(900)
    await acionar(p.locator('[data-categoria-envio="resposta_guia"]').getByRole('radio', { name: 'Automático' }))
    await espera(300)
    await demo('E-mail chega sem o endereço confirmado')
    await espera(900)
    const conversa = p.getByRole('region', { name: 'Conversa', exact: true })
    const item = p.getByRole('region', { name: 'Lista de conversas' }).locator('ul > li').filter({ hasText: 'remetente não confirmado' })
    ok(/O endereço não foi confirmado; alguém pode estar se passando pelo cliente/.test(await conversa.innerText()), 'a conversa avisa e diz o que significa')
    ok((await item.count()) === 1, 'a lista mostra “remetente não confirmado” por extenso')
    const envio = conversa.locator('[data-cartao-envio]').last()
    ok(/espera confirmar o remetente/.test(await envio.innerText()) && (await envio.getByRole('button', { name: /^Aprovar/ }).count()) === 0 && (await conversa.locator('[data-quem-fala="integrante"]').count()) === 0, 'mesmo no automático, a guia não sai: fica um cartão sem o botão de aprovar')
    await shot('60-remetente')
    await conversa.getByRole('button', { name: 'Anexar' }).click()
    await espera(250)
    const itens = await p.getByRole('menuitem').allInnerTexts()
    ok(itens.length === 1 && /Confirmar remetente/.test(itens[0]), 'anexar: nenhum documento é oferecido, só confirmar o remetente')
    await p.keyboard.press('Escape')
    await espera(250)
    await conversa.getByRole('button', { name: 'Mais ações' }).click()
    await espera(250)
    const travados = await p.locator('[role="menuitem"]:disabled').allInnerTexts()
    ok(['Ligar a cliente', 'Registrar autorização'].every((n) => travados.some((t) => t.includes(n) && /depois de confirmar/.test(t))), 'ligar a cliente e registrar autorização ficam travados, com o motivo')
    await p.keyboard.press('Escape')
    await espera(250)
    // Pela central de aprovações também não sai.
    await p.getByRole('button', { name: /aprova/i }).first().click()
    await espera(500)
    const naCentral = p.getByRole('dialog').last().locator('[id^="aprovacao-s05b-"]').filter({ hasText: 'Enviar a Marcos Andrade' })
    ok(/Espera confirmar o remetente/.test(await naCentral.innerText()) && (await naCentral.getByRole('button', { name: /^Aprovar/ }).count()) === 0 && (await visivel(naCentral.getByRole('button', { name: 'Recusar' }))), 'na central também não dá para aprovar: o cartão diz que espera confirmar o remetente')
    await p.keyboard.press('Escape')
    await espera(400)
    await conversa.getByRole('button', { name: 'Confirmar remetente' }).click()
    await espera(300)
    ok(/telefone do cadastro/.test(await p.getByRole('alertdialog').or(p.getByRole('dialog')).last().innerText()), 'confirmar orienta a falar antes por um telefone do cadastro')
    await p.getByRole('alertdialog').or(p.getByRole('dialog')).last().getByRole('button', { name: 'Conferi: este e-mail é do cliente' }).click()
    await espera(500)
    ok(/remetente confirmado por Fernanda Lima, 18\/11/.test(await conversa.innerText()) && !/alguém pode estar/.test(await conversa.innerText()) && (await item.count()) === 0, 'confirmado depois: o aviso sai e a mensagem guarda quem confirmou e quando')
    await envio.getByRole('button', { name: /^Aprovar/ }).click()
    await espera(700)
    ok(/aprovado e enviado/.test(await conversa.innerText()), 'depois de confirmar, o envio volta a poder ser aprovado')
    await shot('61-confirmado')

    await conversa.getByRole('button', { name: 'Mais ações' }).click()
    await espera(250)
    await acionar(p.getByRole('menuitem', { name: /Registrar autorização/ }))
    await espera(300)
    ok(/não serve de prova/.test(await p.getByRole('dialog').last().innerText()), 'mesmo confirmada, a mensagem não vira prova de autorização')
    await p.keyboard.press('Escape')
    await espera(300)

    // Editada no aparelho: o texto novo no balão, o original num toque, depois de recarregar também.
    await demo('A equipe edita uma mensagem no celular')
    await espera(500)
    await recarregar(1200)
    const balao = conversa.getByRole('button', { name: /editada no celular às \d\d:\d\d/ })
    ok((await balao.count()) === 1 && /corrigido: vale a data do boleto/.test(await conversa.innerText()) && (await conversa.locator('[data-original]').count()) === 0, 'editada no celular: o balão mostra o texto atual e diz que foi editada')
    await balao.click()
    await espera(200)
    const original = await conversa.locator('[data-original]').innerText()
    ok(/^Original:/.test(original) && !/corrigido/.test(original), 'um toque mostra o original, que não se perde')
    await shot('62-editada')
  },

  async sugestao({ p, ok, espera, ate, recarregar, shot, visivel }) {
    // Sem conversa no link, a lista não vem filtrada por um cliente.
    await p.goto(base + '#/crm/conversas')
    await espera(1000)
    // A busca promete CNPJ: acha as conversas do cliente, com ou sem pontuação.
    const busca = p.getByPlaceholder('Buscar mensagem, pessoa, CNPJ…')
    await p.getByRole('tab', { name: /^Todas/ }).click()
    await busca.fill('12345678000190')
    await espera(300)
    const achadas = await p.getByRole('region', { name: 'Lista de conversas' }).locator('ul > li').allInnerTexts()
    ok(achadas.length > 1 && achadas.every((t) => /Metalúrgica Andrade/.test(t)), 'a busca por CNPJ acha as conversas do cliente')
    await busca.fill('99ZZZ99900ZZ99')
    await espera(300)
    ok(await visivel(p.getByText(/^Nada aqui/)), 'CNPJ que não é de cliente nenhum não acha conversa')
    await p.goto(base + '#/crm/conversas?conversa=cv10')
    await recarregar(1200)
    await p.getByRole('button', { name: /integrante sugere/ }).click()
    await espera(2100)
    const grupo = p.getByRole('group', { name: /Sugestão do integrante/ })
    const enviar = p.getByRole('button', { name: 'Enviar', exact: true })
    const lacunas = grupo.locator('button.lacuna')
    await ate(async () => (await lacunas.count()) > 0)
    const n = await lacunas.count()
    ok(n > 0 && (await enviar.getAttribute('aria-disabled')) === 'true', `a sugestão chega com ${n} lacuna(s) e o envio travado`)
    await shot('50-lacunas')
    const antes = await p.locator('[data-quem-fala="atendente"]').count()
    await enviar.click({ force: true })
    await espera(300)
    ok((await p.locator('[data-quem-fala="atendente"]').count()) === antes, 'com lacuna obrigatória aberta, nada sai')
    for (let i = 0; i < 8 && (await enviar.getAttribute('aria-disabled')) === 'true'; i++) {
      await grupo.locator('button.lacuna').filter({ hasNotText: /^\s*\S.*\d/ }).first().click()
      await espera(250)
      const caixa = p.locator('[data-radix-popper-content-wrapper]')
      const dia = caixa.locator('button:not([disabled])').filter({ hasText: /^(1?\d|2\d)$/ })
      const entrada = caixa.locator('input:not([type=search])')
      if (await dia.count()) await dia.last().click()
      else if (await caixa.getByRole('option').count()) await caixa.getByRole('option').first().click()
      else if (await entrada.count()) {
        if ((await entrada.first().getAttribute('type')) === 'date') await caixa.getByRole('button', { name: 'Amanhã' }).click()
        else {
          await entrada.first().fill('150')
          await p.keyboard.press('Enter')
        }
      } else await caixa.getByRole('button').first().click()
      await espera(250)
      if (await caixa.count()) await p.keyboard.press('Escape')
      await espera(150)
    }
    ok((await enviar.getAttribute('aria-disabled')) !== 'true', 'preenchidas as lacunas, o envio libera')
    await enviar.click()
    await espera(500)
    ok((await p.locator('[data-quem-fala="atendente"]').count()) === antes + 1 && !/·····|\{|lacuna/.test(await p.getByRole('region', { name: 'Conversa', exact: true }).innerText()), 'o cliente recebe texto puro, sem marcas')
    ok(await visivel(p.getByText(/^Contábil · Fernanda:$/).last()), 'e a mensagem diz quem escreve')
  },

  async celular({ p, ok, espera, shot, demo }) {
    await p.setViewportSize({ width: 390, height: 844 })
    for (const [rota, nome] of [['crm/numeros', 'numeros'], ['crm/conversas?conversa=cv10', 'conversa']]) {
      await p.goto(base + '#/' + rota)
      await espera(1100)
      const sobra = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      ok(sobra <= 0, `celular: ${nome} sem rolagem para o lado (${sobra})`)
      await shot(`60-celular-${nome}`)
    }
    void demo
    await demo('E-mail chega sem o endereço confirmado')
    ok(await p.getByRole('region', { name: 'Conversa', exact: true }).getByText('marcos.andrade@metalurgica-andrade.example', { exact: true }).first().isVisible(), 'no celular, o aviso de remetente mostra o endereço a conferir')
  },
}

;(async () => {
  const b = await chromium.launch()
  const nomes = [...Object.keys(blocos), ...comRelogio].filter((n) => !so.length || so.includes(n))
  const saidas = {}
  const fila = [...nomes]
  const rodar = async () => {
    for (let nome = fila.shift(); nome; nome = fila.shift()) {
      const linhas = (saidas[nome] = [])
      const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' })
      const [bloco, relogio] = nome.split('@')
      const p = await ctx.newPage()
      if (relogio) await deslocarRelogio(p, relogios[relogio])
      p.setDefaultTimeout(20000)
      const erros = []
      p.on('pageerror', (e) => erros.push(e.message))
      p.on('console', (m) => m.type() === 'error' && erros.push(m.text().slice(0, 300)))
      const ok = (r, m) => {
        if (!r) falhas++
        linhas.push(`${r ? 'ok   ' : 'FALHA'} ${m}`)
      }
      const { espera, ate, recarregar, acionar } = await esperasDe(p)
      const visivel = async (loc) => (await loc.count()) > 0 && (await loc.first().isVisible())
      const shot = (n) => p.screenshot({ path: `${out}/s05b-${n}${relogio ? `-${relogio}` : ''}.png` })
      /** Botão do painel Demonstração; abre a conversa que ele cria pelo aviso "Ver". */
      const demo = async (rotulo, abrir = true) => {
        if (!(await p.getByRole('button', { name: /Demonstração/ }).count())) await p.keyboard.press('Control+Shift+D')
        await acionar(p.getByRole('button', { name: /Demonstração/ }).first())
        await espera(300)
        await acionar(p.getByRole('button', { name: rotulo, exact: true }))
        await espera(350)
        if (!abrir) return
        await p.getByText('Ver', { exact: true }).last().click()
        await espera(700)
      }
      try {
        await entrar(p, base, bloco === 'semPermissao' ? { pessoa: /João Pereira/ } : {})
        await blocos[bloco]({ p, ok, espera, ate, recarregar, acionar, shot, visivel, demo })
      } catch (e) {
        ok(false, `parou: ${String(e.message).split('\n').slice(0, 3).join(' ')}`)
        await shot(`erro-${nome}`).catch(() => {})
      }
      ok(!erros.length, `sem erros no console${erros.length ? `: ${[...new Set(erros)].slice(0, 3).join(' | ')}` : ''}`)
      await ctx.close()
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, nomes.length) }, rodar))
  await b.close()
  for (const n of nomes) console.log(`\n[${n}]\n${saidas[n].join('\n')}`)
  console.log(`\n${falhas ? `${falhas} falha(s)` : 'Tudo certo.'}`)
  process.exit(falhas ? 1 : 0)
})()

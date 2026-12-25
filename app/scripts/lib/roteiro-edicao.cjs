// Por onde o qa-edicao.cjs passa para alcançar todo valor editável do sistema
// (desfazer-e-voltar.cjs). Cada passo abre uma rota e, se preciso, clica nos
// botões de `abrir`, pelo nome (com `?` no fim, só se estiver lá). `de` limita a procura do lugar no código quando
// o rótulo se repete ("Cliente", "Nome"); `preparar` cria o que a tela precisa;
// `todos` edita todos os valores à vista, e não um de cada lugar; `valores`
// escolhe o texto digitado num campo; `pergunta` diz o que o campo tem de
// perguntar antes de gravar aquele valor (falha se não perguntar).
const passo = (rota, abrir = [], mais = {}) => ({ rota, abrir, ...mais })

/** Cria um lançamento manual das 09:00 às 10:00 e abre a ficha dele. */
const lancamento = (valores) =>
  passo('#/timesheet/meu?cliente=todos', [], {
    de: 'timesheet/lancamento',
    valores,
    preparar: async (p) => {
      await p.getByRole('button', { name: 'Lançar tempo' }).first().click()
      const d = p.getByRole('dialog').last()
      await d.getByLabel('Cliente', { exact: true }).selectOption('c2')
      const atividade = d.getByLabel('Atividade', { exact: true })
      await atividade.selectOption(await atividade.evaluate((el) => [...el.options].find((o) => /Emissão de guia no portal/.test(o.text)).value))
      await d.getByRole('radio', { name: 'Início e fim' }).click()
      await d.getByLabel('Data').fill('2026-11-16')
      await d.getByLabel('Início').fill('19:00')
      await d.getByLabel('Fim').fill('20:00')
      await d.getByLabel('Descrição (opcional)').fill('Lançamento do QA')
      await p.waitForTimeout(300)
      await d.getByRole('button', { name: 'Lançar', exact: true }).click()
      await p.waitForTimeout(500)
    },
    abrirCom: async (p) => {
      // Depois de mudar a data e a atividade, a linha é outra: abre os lançamentos à mão até achar o do QA.
      for (let dia = 0; dia < 3; dia++) {
        const linhas = p.getByTestId('ts-lista-dia').locator('li', { hasText: /manual/ })
        for (let i = 0; i < (await linhas.count()); i++) {
          await linhas.nth(i).locator('button').first().click()
          await p.waitForTimeout(400)
          if (await p.getByRole('dialog').getByText(/Lançamento do QA/).count()) return
          await p.keyboard.press('Escape')
          await p.waitForTimeout(300)
        }
        await p.getByRole('button', { name: 'Período anterior' }).click()
        await p.waitForTimeout(400)
      }
      throw new Error('o lançamento do QA sumiu da lista')
    },
  })

/** Troca um valor de lista pelo nome da opção (o que a tela precisa ter escolhido para mostrar o resto). */
const escolher = async (p, valor, opcao) => {
  await p.locator('button.valor-editavel').filter({ visible: true }).and(p.getByRole('button', { name: valor })).first().click()
  await p.waitForTimeout(350)
  await p.locator('[data-radix-popper-content-wrapper] [role=option]').filter({ hasText: opcao }).first().click()
  await p.waitForTimeout(500)
}
const clicar = async (p, papel, nome) => {
  await p.getByRole(papel, { name: nome, exact: typeof nome === 'string' }).first().click()
  await p.waitForTimeout(500)
}

const roteiro = [
  // Tarefas: com responsável, sem responsável e com quem não está entre as opções.
  ...['t1', 't3', 't8', 't16'].map((t) => passo(`#/painel/fiscal?cliente=todos&tarefa=${t}`, [], { de: 'tarefas/FichaTarefa' })),
  // Prazo interno depois do legal: a ficha pergunta antes de gravar.
  passo('#/painel/fiscal?cliente=todos&tarefa=t1', [], { de: 'tarefas/FichaTarefa', so: ['Prazo interno'], valores: { 'Prazo interno': '2027-03-31' }, pergunta: { 'Prazo interno': /legal/i } }),
  lancamento({ Início: '21:00' }),
  lancamento({ Início: '19:15' }),
  // Início
  passo('#/inicio/time', ['Mais opções do integrante', 'Ver memória']),
  passo('#/inicio/time', ['Mais opções do integrante', 'Configurar'], { de: 'gavetas-integrante' }),
  passo('#/inicio/time?aprovacoes=1', [], { de: 'ambiente/aprovacoes' }),
  // Painel
  passo('#/painel/fiscal?cliente=c1', [], { de: 'painel/fiscal' }),
  passo('#/painel/notas?cliente=c1', [], { todos: true }),
  passo('#/painel/societario?cliente=todos&ficha=c1', [], { todos: true, de: 'ficha-cliente' }),
  ...['Responsáveis', 'App e serviços', 'Entrega'].map((x) => passo('#/painel/societario?cliente=todos&ficha=c1', [x], { de: 'ficha-cliente' })),
  passo('#/painel/societario?cliente=todos&ficha=c1', ['Entrega'], {
    de: 'ficha-cliente',
    // A rotina só existe com entrega física: troca por outra que também é.
    valores: { 'Como entrega': 'otoboy' },
    preparar: async (p) => {
      await clicar(p, 'tab', 'Entrega')
      await escolher(p, /^Como entrega: /, 'Malote')
    },
  }),
  passo('#/painel/societario?cliente=c1', ['Ações da ficha', 'Corrigir digitação'], { de: 'societario/gavetas' }),
  passo('#/painel/fiscal?cliente=c1', ['Ações de PIS/COFINS 10-2026.pdf', 'Mover ou reclassificar'], {
    de: 'documentos-aba',
    // Outro tipo leva o documento para outra aba do Painel: fica no Fiscal.
    valores: { Tipo: 'recibo' },
  }),
  // CRM e interna
  passo('#/crm/comunicados'),
  passo('#/crm/leads', [], { de: 'crm/LeadsTela', valores: { 'WhatsApp do lead': '+55 11 98888-7777' }, abrirCom: async (p) => clicar(p, 'button', /^Studio Pilates Leve/) }),
  passo('#/crm/numeros', [], { de: 'crm/numero-unico' }),
  passo('#/crm/numeros', [], {
    de: 'numero-unico/CartaoNumero',
    preparar: (p) => escolher(p, /^Quem faz a triagem: /, 'menu'),
  }),
  passo('#/crm/numeros', ['Horário'], {
    de: 'crm/',
    // Desligado de fábrica: liga o do escritório e o de cada setor.
    preparar: async (p) => {
      await clicar(p, 'tab', 'Horário')
      await clicar(p, 'switch', 'Atender só dentro do horário')
      await clicar(p, 'switch', /Cada setor com o seu horário/)
    },
  }),
  passo('#/crm/numeros', ['Fluxo do chatbot'], {
    de: 'crm/numero-unico',
    // Dois números compartilhados, e um bloco de cada tipo no fluxo.
    preparar: async (p) => {
      await escolher(p, /^Uso do número: De um setor/, 'Compartilhado')
      await clicar(p, 'tab', 'Fluxo do chatbot')
      await escolher(p, /^Destino da opção 1: Fiscal/, 'Uma pergunta')
      await escolher(p, /^Destino da opção 2: DP/, 'Conferir o horário')
    },
  }),
  passo('#/crm/numeros', ['Prazos de resposta'], { de: 'config/Atendimento' }),
  passo('#/crm/numeros', ['Mensagens automáticas'], { de: 'config/Atendimento' }),
  passo('#/crm/numeros', ['Base de perguntas'], { de: 'BasePerguntas' }),
  passo('#/interna/conversas?conversaInterna=ci-s05-grupo-fechamento', ['Entendi?', 'Detalhes da conversa'], { de: 'DetalhesConversa' }),
  // Timesheet
  passo('#/timesheet/equipe?cliente=todos', ['Configurar', 'Configurações do módulo'], { de: 'timesheet/configuracao' }),
  passo('#/timesheet/equipe?cliente=todos', ['Equivalências'], { de: 'timesheet/configuracao' }),
  // Financeiro
  passo('#/financeiro/cobranca', [], { de: 'financeiro/' }),
  passo('#/financeiro/pagar', [], { de: 'financeiro/' }),
  passo('#/financeiro/contratos', [], { de: 'financeiro/' }),
  passo('#/financeiro/visao', ['Configurar', 'NFS-e do escritório'], { de: 'financeiro/configuracao' }),
  passo('#/financeiro/visao', ['Configurar', 'Política de inadimplência'], { de: 'financeiro/configuracao' }),
  passo('#/financeiro/visao', ['Configurar', 'Tabela de avulsos'], { de: 'financeiro/configuracao' }),
  // BPO
  passo('#/bpo/rentabilidade?cliente=todos', [], { de: 'bpo/GestaoBpo' }),
  passo('#/bpo/configuracao?cliente=todos', [], { de: 'bpo/ConfigBpo' }),
  passo('#/bpo/configuracao?cliente=c2', [], { de: 'bpo/ConfigBpo' }),
  passo('#/bpo/visao?cliente=c2', ['Ficha BPO'], { de: 'bpo/FichaEmpresa' }),
  passo('#/bpo/rotinas?cliente=c2', ['Empresas', 'Configurar rotinas'], { de: 'bpo/operacao/rotinas' }),
  passo('#/bpo/configuracao', [], {
    de: 'bpo/Contratantes',
    // Um procedimento escrito, para haver o que editar. A frente e o contexto ficam lembrados no navegador.
    preparar: async (p) => {
      await p.getByRole('radio', { name: 'Contratantes' }).or(p.getByRole('button', { name: 'Contratantes' })).first().click()
      await p.getByLabel('Contexto do BPO entre escritórios').selectOption('sb-alfa')
      await p.waitForTimeout(800)
      await p.getByLabel('Novo procedimento').fill('Procedimento do QA')
      await clicar(p, 'button', 'Adicionar')
    },
  }),
  // Configurações
  passo('#/config/escritorio', [], { de: 'config/' }),
  passo('#/config/usuarios', ['julia.ramos@'], { de: 'equipe-ficha' }),
  passo('#/config/armazenamento', [], { de: 'config/' }),
  passo('#/config/armazenamento', [], {
    de: 'armazenamento-s09b',
    // Conecta o servidor do escritório: o cartão do agente nasce do pareamento.
    preparar: async (p) => {
      await clicar(p, 'button', 'Conectar nuvem')
      await p.getByRole('dialog').getByLabel('Onde estão os arquivos').selectOption('servidor_local')
      await clicar(p, 'button', 'Continuar')
      await clicar(p, 'button', /Já instalei/)
      await clicar(p, 'button', 'Usar estas pastas')
      for (const seguir of ['Continuar', 'Continuar', 'Continuar', 'Concluir']) await clicar(p, 'button', seguir)
    },
  }),
  passo('#/config/tema', [], { de: 'config/' }),
  // Duas cores seguidas: as duas mexem no mesmo rascunho.
  passo('#/config/tema', [], { de: 'config/', todos: true, so: ['Cor Primária', 'Cor Texto', 'Cor Fundo'] }),
  passo('#/config/integrantes', [], { de: 'config/' }),
  passo('#/config/assinatura', [], { de: 'config/' }),
  passo('#/config/conectores', ['Custo e teto'], { de: 'config/' }),
  passo('#/inicio/time', ['Conta', 'Minha conta'], { de: 'PerfilDeTrabalho' }),
  // App do cliente
  passo('#/app/aprovacoes', [], { app: true, de: 'cliente/bpo' }),
  // Assistente: a regra que ele propõe se corrige antes de ligar.
  passo('#/inicio/assistente', [], {
    de: 'compostos/cartoes-s01',
    preparar: async (p) => {
      const campo = p.locator('main textarea').filter({ visible: true }).first()
      await campo.fill('Me avise quando uma certidão vencer')
      await campo.press('Enter')
      await p.getByRole('button', { name: /^Regra: / }).waitFor({ timeout: 30000 })
    },
  }),
  // A página do kit usa as mesmas peças, com o banco de verdade.
  passo('#/kit', [], { de: 'telas/VitrineKit' }),
]

/** Muda só o que está na tela (um filtro, um teste, um rascunho que ainda vai ser confirmado): nada a gravar nem a desfazer. */
const soDaTela = {
  Cliente: ['ambiente/aprovacoes'],
  'Duplicar para o dia': ['timesheet/lancamento'],
  'Número do fluxo': ['crm/numero-unico/AbaFluxo'],
  'Dia do teste': ['crm/numero-unico/AbaHorario'],
  'Hora do teste': ['crm/numero-unico/AbaHorario'],
  'Contas a pagar neste lote': ['cliente/bpo'],
  Regra: ['compostos/cartoes-s01'],
}

/** Já saiu daqui: voltar atrás é outro envio. Com o porquê, pelo começo do rótulo. */
const semDesfazer = {
  'Nome de exibição de': 'a troca já foi para a Meta aprovar',
}

/** O roteiro não chega: com o porquê. Lista curta, e quem entra aqui explica. */
const semAlcance = {}

module.exports = { roteiro, soDaTela, semDesfazer, semAlcance }

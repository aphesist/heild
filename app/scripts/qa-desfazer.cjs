// Prova de dois passos de todo "Desfazer" do sistema. A vigia (lib/vigia-desfazer.cjs)
// confere cada ação no momento em que ela acontece: muda outra coisa em cada linha que
// a ação mexeu, desfaz, e a ação volta inteira com a outra mudança no lugar. Aqui ficam
// os fluxos que levam a cada ponto do inventário (lib/pontos-desfazer.cjs); os que
// outro roteiro já percorre rodam nele, com a mesma vigia. No fim, todo ponto precisa de
// pelo menos uma prova certa: ponto sem prova é falha, não silêncio.
//
// Uso: node scripts/qa-desfazer.cjs [--so=<regex do fluxo>] [--proprios] [--saida=arquivo.jsonl]
//   --proprios  só os fluxos deste arquivo (sem os outros roteiros e sem exigir o inventário inteiro)
// Variáveis: URL_APP (padrão http://localhost:6300/); URL_DEV, servidor de desenvolvimento, que o s09c pede.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const opcao = (n, padrao) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${padrao}`).slice(n.length + 3)
const base = process.env.URL_APP || 'http://localhost:6300/'
const saida = opcao('saida', path.join(os.tmpdir(), `qa-desfazer-${process.pid}.jsonl`))
const so = new RegExp(opcao('so', '.'), 'i')
const soProprios = process.argv.includes('--proprios')
const vigia = path.join(__dirname, 'lib', 'vigia-desfazer.cjs')
process.env.QA_DESFAZER = saida
fs.writeFileSync(saida, '')
require(vigia)
const { chromium } = require('./lib/navegador.cjs')
const { entrar } = require('./lib/entrar.cjs')
const PONTOS = require('./lib/pontos-desfazer.cjs')

const provas = () => fs.readFileSync(saida, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const botao = (p, nome, exact) => p.getByRole('button', { name: nome, exact }).first()
const clicar = async (alvo, ms = 350) => {
  await alvo.scrollIntoViewIfNeeded()
  await alvo.click()
  await alvo.page().waitForTimeout(ms)
}
/** O botão do diálogo aberto por cima (a confirmação ou a gaveta). */
const noDialogo = (p, nome) => p.locator('[role=dialog], [role=alertdialog]').last().getByRole('button', { name: nome, exact: typeof nome === 'string' }).last()
const confirmar = (p, nome) => clicar(noDialogo(p, nome), 500)
const motivo = (p, texto = 'Prova do desfazer') => p.locator('[role=dialog] textarea, [role=alertdialog] textarea, [role=dialog] input[type=text]').last().fill(texto)

const noMenu = async (p, nome, item, ms = 700) => {
  await clicar(botao(p, nome))
  await clicar(p.getByRole('menuitem', { name: item }).first(), ms)
}
/** Muda as linhas guardadas de uma tabela e recarrega: a situação que a demonstração não traz. */
const comTabela = async (p, tabela, mudar) => {
  await p.evaluate(
    ([tabela, f]) => {
      const chave = `heild:banco:esc-andrade:${tabela}`
      const linhas = JSON.parse(localStorage.getItem(chave))
      localStorage.setItem(chave, JSON.stringify(new Function('xs', `return (${f})(xs)`)(linhas)))
    },
    [tabela, mudar.toString()],
  )
  await p.reload()
  await p.waitForTimeout(2000)
}
/** Arrasta com o mouse até o meio do alvo, em passos (o quadro só pega depois de alguns pixels). */
const arrastar = async (p, de, para) => {
  await de.scrollIntoViewIfNeeded()
  const a = await de.boundingBox()
  const b = await para.boundingBox()
  await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await p.mouse.down()
  await p.mouse.move(b.x + b.width / 2, b.y + 60, { steps: 15 })
  await p.waitForTimeout(300)
  await p.mouse.up()
  await p.waitForTimeout(600)
}

/** A linha guardada, sem os campos de controle. */
const linhaDe = (p, tabela, id) =>
  p.evaluate(([t, id]) => {
    const { atualizado_em, versao, ...resto } = JSON.parse(localStorage.getItem(`heild:banco:esc-andrade:${t}`)).find((x) => x.id === id) ?? {}
    return resto
  }, [tabela, id])
/**
 * O botão "Desfazer" que não vem de um aviso (não passa pela vigia): faz A, muda B na mesma linha, clica em
 * "Desfazer" e confere: a linha volta ao que era antes de A, com B no lugar.
 */
const provarBotao = async (p, { ponto, nome, tabela, id, fazer, mudar, desfazer }) => {
  await comTabela(p, tabela, (xs) => xs)
  const antes = await linhaDe(p, tabela, id)
  await fazer()
  const comA = await linhaDe(p, tabela, id)
  await mudar()
  const comB = await linhaDe(p, tabela, id)
  await desfazer()
  const fim = await linhaDe(p, tabela, id)
  const falhas = []
  const folhas = (v, c = '') => (typeof v === 'object' && v !== null ? Object.entries(v).flatMap(([k, x]) => folhas(x, `${c}.${k}`)) : v === null || v === undefined ? [] : [[c, v]])
  const [a, b, c, d] = [antes, comA, comB, fim].map((x) => new Map(folhas(x)))
  if (JSON.stringify([...a]) === JSON.stringify([...b])) falhas.push('a ação não mudou a linha')
  if (JSON.stringify([...b]) === JSON.stringify([...c])) falhas.push('a segunda mudança não mudou a linha')
  for (const k of new Set([...a.keys(), ...b.keys(), ...c.keys(), ...d.keys()])) {
    const espera = b.get(k) !== c.get(k) ? c.get(k) : a.get(k)
    if (d.get(k) !== espera) falhas.push(`${k}: devia ser ${espera}, ficou ${d.get(k)}`)
  }
  fs.appendFileSync(saida, JSON.stringify({ roteiro: 'qa-desfazer', ponto, oQue: `botão: ${nome}`, rota: await p.evaluate(() => location.hash), linhas: [`${tabela}:${id}`], falhas, nasceram: [] }) + '\n')
}

/** Telas em que a linha que a ação mexe não tem outro campo que uma pessoa mude, e por quê. */
const SEM_OUTRO_CAMPO = {
  '#/interna/conversas': 'do grupo, só o nome se muda; as pessoas ficam em linhas próprias',
  '#/financeiro/caixa': 'excluir o cenário tira a linha inteira',
}

/** Arrasta um cartão para a coluna de outra pessoa. */
const reatribuirNoQuadro = async (p, qual = /^Arrastar/) => {
  await clicar(p.getByRole('tab', { name: 'Por responsável' }).first(), 700)
  const colunas = p.locator('section:has(> header), section[aria-label]').filter({ has: p.getByRole('list') })
  const pega = p.getByRole('button', { name: qual }).first()
  const dona = await pega.evaluate((x) => x.closest('section').getAttribute('aria-label'))
  const nomes = await colunas.evaluateAll((xs) => xs.map((x) => x.getAttribute('aria-label')))
  await arrastar(p, pega, colunas.nth(nomes.findIndex((n) => n && n !== dona && n !== 'Sem responsável')))
}

/** Um fluxo por ponto: a rota, e o caminho até a ação. */
const FLUXOS = {
  'conta: encerrar as outras sessões': ['#/inicio/visao', async (p) => {
    await clicar(botao(p, 'Conta', true))
    await clicar(p.getByText('Minha conta', { exact: true }).first(), 700)
    await clicar(botao(p, 'Encerrar as outras sessões'))
  }],
  'avisos: descartar um grupo': ['#/inicio/visao', async (p) => {
    // Três avisos do mesmo cliente e assunto formam o grupo.
    await comTabela(p, 'notificacao', (xs) => [...xs, ...[1, 2, 3].map((i) => ({ ...xs[0], id: `av-grupo-${i}`, categoria: 'documento', cliente_id: 'c1', titulo: `Documento ${i} chegou`, destinatario_tipo: 'todos', destinatario_ids: [], lida_por: [] }))])
    await clicar(botao(p, /^Notificações/), 600)
    await clicar(botao(p, 'Descartar o grupo'))
  }],
  'pendência recebida': ['#/painel/contabil?cliente=c1', async (p) => clicar(botao(p, /^Marcar .* como recebida|^Recebida?$/))],
  'arquivo: mostrar ou ocultar': ['#/arquivos/recentes', async (p) => noMenu(p, /^Ações de DAS/, /Ocultar do cliente|Mostrar ao cliente/)],
  'arquivo: renomear': ['#/arquivos/recentes', async (p) => {
    await noMenu(p, /^Ações de/, 'Mover ou renomear')
    await p.locator('[role=dialog]').last().getByLabel(/^Nome/).first().fill('prova-do-desfazer.pdf')
    await confirmar(p, 'Salvar')
  }],
  'kit: mover, arquivar e cancelar tarefa, em lote, e cancelar obrigação': ['#/kit', async (p) => {
    const acao = async (n, item) => {
      await clicar(p.getByRole('button', { name: /^(?:Ações|Opções|Mais ações)/ }).nth(n))
      await clicar(p.getByRole('menuitem', { name: item }).first(), 500)
    }
    await acao(0, 'Concluir')
    await acao(1, 'Arquivar')
    await acao(1, 'Cancelar com motivo')
    await motivo(p)
    await confirmar(p, 'Cancelar tarefa')
    await clicar(botao(p, 'Cancelar', true), 500)
    await motivo(p)
    await confirmar(p, 'Cancelar obrigação')
    await clicar(p.getByRole('checkbox').first())
    await clicar(p.getByRole('button', { name: /Concluir|Em andamento|Iniciar/ }).last())
  }],
  'BPO: faturar o volume do contratante': ['#/bpo/volume', async (p) => {
    await clicar(p.getByRole('radio', { name: 'Contratantes' }).first(), 900)
    await clicar(botao(p, 'Faturar', true), 600)
    await confirmar(p, 'Faturar')
  }],
  'BPO: excluir rotina': ['#/bpo/rotinas?cliente=c2', async (p) => {
    await clicar(botao(p, /Configurar/), 700)
    await clicar(botao(p, /^Excluir /), 500)
    await confirmar(p, 'Excluir')
  }],
  'tema: descartar o rascunho': ['#/config/tema', async (p) => {
    await p.getByLabel('Nome do produto', { exact: true }).fill('Prova do desfazer')
    await p.waitForTimeout(500)
    await clicar(botao(p, 'Descartar', true))
  }],
  'armazenamento: resolver pasta': ['#/config/armazenamento', async (p) => clicar(botao(p, /Arquivo morto|Renomear para o padrão|Ligar a/))],
  'escritório: tirar feriado': ['#/config/escritorio', async (p) => {
    await clicar(botao(p, /^Tirar /), 500)
    await confirmar(p, 'Tirar')
  }],
  'integrantes: envio por categoria': ['#/config/integrantes', async (p) => clicar(p.locator('[data-modo]').first().getByRole('radio', { checked: false }).first())],
  'CRM: apagar regra de prazo, desbloquear número e descartar o fluxo': ['#/crm/numeros', async (p) => {
    await clicar(p.getByRole('tab', { name: /SLA|Prazos/ }).first(), 600)
    await clicar(botao(p, /^(?:Apagar|Excluir|Tirar) /))
    await clicar(p.getByRole('tab', { name: 'Bloqueados' }).first(), 600)
    await clicar(botao(p, 'Desbloquear', true), 500)
    await confirmar(p, 'Desbloquear')
    await clicar(p.getByRole('tab', { name: 'Fluxo do chatbot' }).first(), 800)
    await clicar(botao(p, /Versões|Histórico/))
    await p.keyboard.press('Escape')
    // Rascunho é o que difere do que está no ar: muda um texto do fluxo.
    await clicar(botao(p, /Texto de falar com uma pessoa/))
    await p.locator('textarea').last().fill('Texto da prova do desfazer.')
    await p.keyboard.press('Control+Enter')
    await p.waitForTimeout(500)
    await clicar(botao(p, 'Descartar', true))
  }],
  'CRM: base de perguntas': ['#/config/integrantes', async (p) => {
    await clicar(botao(p, /base de perguntas|perguntas frequentes/i), 700)
    if (await botao(p, /exemplos/i).count()) await clicar(botao(p, /exemplos/i), 500)
    const base = p.locator('[data-pergunta]').first()
    await clicar(base.getByRole('button', { name: /Resposta/ }).first())
    await p.locator('textarea').last().fill('Resposta da prova do desfazer.')
    await p.keyboard.press('Control+Enter')
    await p.waitForTimeout(500)
    await clicar(botao(p, /^(?:Nova|Escrever|Adicionar).*pergunta/i), 500)
    const gaveta = p.locator('[role=dialog]').last()
    await gaveta.getByLabel(/^Pergunta/).fill('Pergunta da prova?')
    await gaveta.getByLabel(/^Resposta/).fill('Resposta nova da prova.')
    await confirmar(p, 'Salvar rascunho')
    await clicar(botao(p, 'Aprovar', true), 500)
    await clicar(botao(p, /^Tirar da base/), 500)
  }],
  'CRM: tirar a última pergunta aprovada volta o envio ao cartão': ['#/config/integrantes', async (p) => {
    const linha = p.locator('[data-modo]').filter({ hasText: 'Pergunta frequente' }).first()
    await clicar(botao(p, /base de perguntas/i), 700)
    await clicar(botao(p, 'Aprovar', true), 500)
    await clicar(linha.getByRole('radio', { name: /sozinh|automátic/i }).first(), 600)
    const tirar = p.getByRole('button', { name: /^Tirar da base/ })
    for (let i = await tirar.count(); i > 0; i--) await clicar(tirar.first(), 500)
    await clicar(botao(p, /exemplos/i), 500)
  }],
  // O outro caminho até o mesmo aviso: mudar o texto da única aprovada também tira o envio do automático.
  'CRM: mudar a última pergunta aprovada volta o envio ao cartão': ['#/config/integrantes', async (p) => {
    const linha = p.locator('[data-modo]').filter({ hasText: 'Pergunta frequente' }).first()
    await clicar(botao(p, /base de perguntas/i), 700)
    await clicar(linha.getByRole('radio', { name: /sozinh|automátic/i }).first(), 600)
    const aprovadas = p.locator('[data-pergunta][data-situacao=aprovada]')
    for (let i = await aprovadas.count(); i > 0; i--) {
      if ((await linha.getAttribute('data-modo')) !== 'automatico') throw new Error('com pergunta aprovada, o envio devia estar no automático')
      await clicar(aprovadas.first().getByRole('button', { name: /Resposta/ }).first())
      await p.locator('textarea').last().fill('Outra resposta, que ninguém aprovou.')
      await p.keyboard.press('Control+Enter')
      await p.waitForTimeout(500)
    }
    if ((await linha.getAttribute('data-modo')) !== 'cartao' || !(await p.getByText(/Voltou a rascunho:.*O envio voltou ao cartão/).count())) throw new Error('mudar a última aprovada não avisou que o envio voltou ao cartão')
  }],
  'CRM: tirar combinado': ['#/crm/comunicados', async (p) => {
    await clicar(botao(p, /^Tirar o combinado/), 500)
    await confirmar(p, 'Tirar')
  }],
  'financeiro: excluir cenário': ['#/financeiro/caixa', async (p) => {
    await clicar(botao(p, /^Excluir o cenário/), 500)
    await confirmar(p, 'Excluir')
  }],
  'financeiro: tirar passo da régua': ['#/financeiro/visao', async (p) => {
    await noMenu(p, 'Configurar', /Política de inadimplência/, 900)
    await clicar(botao(p, /^Tirar o passo/), 600)
  }],
  'financeiro: excluir preço de avulso': ['#/financeiro/visao', async (p) => {
    await noMenu(p, 'Configurar', /Tabela de avulsos/, 900)
    await clicar(botao(p, /^Excluir /), 500)
    await confirmar(p, 'Excluir')
  }],
  'início: reprogramar no calendário': ['#/inicio/visao', async (p) => {
    await clicar(botao(p, 'reprogramar', true))
    await p.getByLabel(/^Novo prazo interno de/).first().fill('2026-11-27')
    await clicar(botao(p, 'ok', true), 500)
  }],
  'contábil: documento chegou': ['#/painel/contabil?cliente=c1', async (p) => {
    // A competência aberta mora na mesma linha das chegadas: é o campo que outra pessoa muda no meio.
    await clicar(botao(p, 'Abrir competência', true))
    await clicar(botao(p, /^Marcar .* como chegou$/))
  }],
  'painel: forçar no app': ['#/painel/fiscal?cliente=c1&sub=documentos', async (p) => noMenu(p, /^Ações de/, /^Forçar/)],
  'ficha: app do contato e protocolo de devolução': ['#/painel/cliente?cliente=c1', async (p) => {
    await clicar(botao(p, 'Adicionar ou editar na ficha'), 900)
    await clicar(p.getByRole('switch', { name: /Usa o app do cliente/ }).first(), 500)
    const naFicha = p.locator('[role=dialog]').last()
    await clicar(naFicha.getByRole('tab', { name: 'Entrega' }).first(), 500)
    if (!(await p.getByRole('switch', { name: /Protocolo de devolução/ }).count())) {
      await clicar(naFicha.getByRole('button', { name: /^Como entrega/ }).first(), 400)
      await clicar(p.getByRole('option', { name: /malote|físic|papel|motoboy/i }).first(), 600)
    }
    for (let i = 0; i < 2; i++) await clicar(p.getByRole('switch', { name: /Protocolo de devolução/ }).first(), 500)
  }],
  'ficha: incluir, tornar principal e tirar contato': ['#/painel/cliente?cliente=c1', async (p) => {
    await clicar(botao(p, 'Adicionar ou editar na ficha'), 900)
    const ficha = p.locator('[role=dialog]').last()
    await clicar(ficha.getByRole('button', { name: 'Adicionar contato', exact: true }))
    await ficha.getByLabel('Nome').last().fill('Pessoa da Prova')
    await ficha.getByLabel('WhatsApp').last().fill('+55 11 98200-3301')
    await clicar(ficha.getByRole('button', { name: 'Incluir contato', exact: true }), 600)
    await clicar(ficha.getByRole('button', { name: /^Tornar principal/ }).first(), 600)
    await clicar(ficha.getByRole('button', { name: 'Tirar contato', exact: true }).first(), 600)
  }],
  'painel: concluir a tarefa em andamento': ['#/painel/fiscal', async (p) => {
    // A faixa "trabalhando em" pede uma tarefa do setor em andamento com quem está na tela.
    await comTabela(p, 'tarefa', (xs) => xs.map((x, i, t) => (i === t.findIndex((y) => y.setor_id === 'fiscal' && y.status === 'a_fazer') ? { ...x, status: 'em_andamento', responsavel_tipo: 'usuario', responsavel_id: JSON.parse(localStorage.getItem('heild:banco:esc-andrade:usuario')).find((u) => /Fernanda Lima/.test(u.nome)).id } : x)))
    await clicar(botao(p, 'concluir', true), 700)
  }],
  'fiscal: guia paga e desfazer a conferência': ['#/painel/fiscal?cliente=c1', async (p) => clicar(botao(p, 'Paga', true))],
  'notas: captura, aceitar e corrigir': ['#/painel/notas?cliente=c1', async (p) => {
    await clicar(botao(p, 'Conferir', true), 700)
    await confirmar(p, /Aceitar a sugestão/)
    await clicar(botao(p, 'Conferir', true), 700)
    await clicar(p.locator('[role=dialog]').last().getByRole('radio', { name: /Corrigir/ }).first())
    await p.locator('[role=dialog]').last().getByRole('textbox').last().fill('Usar o CST 060 nesta nota')
    await confirmar(p, /Salvar a correção/)
  }],
  'notas: configuração de captura': ['#/painel/notas?cliente=c-s03-mei', async (p) => {
    await clicar(botao(p, 'Cadastrar', true), 700)
    const gaveta = p.locator('[role=dialog]').last()
    await gaveta.getByLabel('CNPJs monitorados').fill('matriz')
    await gaveta.getByLabel('Inscrições estaduais').fill('isenta')
    await gaveta.getByLabel('E-mail de recepção').fill('notas@exemplo.com.br')
    await clicar(gaveta.getByRole('button', { name: 'NF-e', exact: true }).or(gaveta.getByRole('checkbox', { name: 'NF-e', exact: true })).first())
    await confirmar(p, 'Salvar')
  }],
  'obrigações: sem imposto e IBGE': ['#/painel/obrigacoes?cliente=c1', async (p) => {
    await clicar(botao(p, /IBGE/), 500)
    for (const b of await p.getByRole('button', { name: /^Ações de/ }).all()) {
      await clicar(b)
      const item = p.getByRole('menuitem', { name: /^Sem imposto no mês/ })
      if (await item.count()) return clicar(item.first())
      await p.keyboard.press('Escape')
    }
    throw new Error('nenhuma obrigação eventual com "Sem imposto no mês"')
  }],
  'societário: certificado A3': ['#/painel/societario?cliente=c1', async (p) => {
    // O botão só cabe no tamanho grande do widget.
    await p.getByRole('slider', { name: 'Mudar o tamanho de Certificados' }).focus()
    await p.keyboard.press('ArrowRight')
    await p.waitForTimeout(700)
    await clicar(botao(p, 'Registrar A3', true), 700)
    await p.locator('[role=dialog]').last().locator('input[type=date]').fill('2027-10-10')
    await confirmar(p, 'Registrar')
  }],
  'societário: revogar acesso ao app': ['#/painel/societario?cliente=c1', async (p) => {
    await noMenu(p, /^Ações de Marcos Andrade/, 'Revogar acesso', 500)
    await confirmar(p, 'Revogar acesso')
  }],
  'tarefas: reatribuir no quadro': ['#/painel/fiscal?sub=tarefas', (p) => reatribuirNoQuadro(p)],
  'timesheet: ausência': ['#/timesheet/equipe', async (p) => {
    await clicar(botao(p, /^Cancelar a ausência/), 500)
    await confirmar(p, 'Cancelar ausência')
  }],
  'timesheet: ajustes do módulo': ['#/timesheet/meu', async (p) => {
    await noMenu(p, 'Configurar', /Configurações do módulo/, 900)
    for (const nome of [/Extensão de navegador/, /Inferir por arquivos/, /benchmark/]) await clicar(p.locator('[role=dialog]').last().getByRole('switch', { name: nome }).first(), 500)
    await clicar(p.getByTestId('ts-tempos-padrao').getByRole('button', { name: /^Tirar / }).first(), 500)
  }],
  'timesheet: faturável': ['#/timesheet/meu', async (p) => {
    // Só o lançamento manual abre na ficha com a chave; o de ontem, que é interno, vira trabalho de cliente.
    await comTabela(p, 'sessao_trabalho', (xs) => xs.map((x) => (x.id === 'sm-s06b-7' ? { ...x, cliente_id: 'c1', atividade_id: 'FIS-010', setor_id: 'fiscal', rotulo: 'Lançamento da prova', faturavel: true } : x)))
    await clicar(botao(p, 'Período anterior'), 700)
    await clicar(botao(p, /Lançamento da prova/), 800)
    for (let i = 0; i < 2; i++) await clicar(p.getByRole('switch', { name: /Faturável/ }).first(), 500)
  }],
  'botão: conferência fiscal': ['#/painel/fiscal?cliente=c1', async (p) => {
    // O estado da aba precisa existir antes, para a comparação partir dele.
    await clicar(botao(p, 'Paga', true), 600)
    await provarBotao(p, {
      ponto: 'botao/fiscal/conferencia',
      nome: 'conferência fiscal',
      tabela: 'registro_tela',
      id: 's03:fiscal:c1',
      fazer: async () => {
        await clicar(botao(p, /^Aprovar conferência/), 700)
        await motivo(p)
        await confirmar(p, /^Aprovar/)
      },
      mudar: () => comTabela(p, 'registro_tela', (xs) => xs.map((x) => (x.id === 's03:fiscal:c1' ? { ...x, valor: { ...x.valor, resumoTexto: 'mudou depois' } } : x))),
      desfazer: () => clicar(p.locator('main').getByRole('button', { name: 'Desfazer', exact: true }).first(), 700),
    })
  }],
  'botão: conciliação do BPO': ['#/bpo/rotinas?cliente=c2', async (p) => {
    await clicar(p.getByRole('radio', { name: /^Conciliação/ }).first(), 800)
    const linha = p.locator('li').filter({ has: p.getByRole('button', { name: 'Ok', exact: true }) }).first()
    const descricao = (await linha.innerText()).split('\n')[0].trim()
    const id = await p.evaluate((d) => JSON.parse(localStorage.getItem('heild:banco:esc-andrade:bpo_transacao')).find((x) => x.cliente_id === 'c2' && x.situacao !== 'conciliada' && x.descricao === d).id, descricao)
    const naConciliacao = () => clicar(p.getByRole('radio', { name: /^Conciliação/ }).first(), 800)
    await provarBotao(p, {
      ponto: 'botao/bpo/conciliacao',
      nome: 'conciliação do BPO',
      tabela: 'bpo_transacao',
      id,
      fazer: async () => {
        await naConciliacao()
        await clicar(p.locator('li').filter({ hasText: descricao }).getByRole('button', { name: 'Ok', exact: true }).first(), 700)
      },
      mudar: async () => {
        await comTabela(p, 'bpo_transacao', (xs) => xs.map((x) => (x.conciliada_por ? { ...x, extras: { ...x.extras, observacao: 'mudou depois' } } : x)))
        await naConciliacao()
      },
      desfazer: () => clicar(botao(p, `Desfazer a conciliação de ${descricao}`), 700),
    })
  }],
  'botão: decisão do Raio-X': ['#/config/armazenamento', async (p) => {
    await clicar(botao(p, /Raio-X/), 1200)
    if (await botao(p, 'Rodar diagnóstico').count()) {
      await clicar(botao(p, 'Rodar diagnóstico'))
      await botao(p, 'Ignorar', true).waitFor({ timeout: 20000 })
    }
    const abrir = async () => { if (!(await botao(p, 'Ignorar', true).count())) await clicar(botao(p, /Raio-X/), 1200) }
    await abrir()
    await provarBotao(p, {
      ponto: 'botao/raio-x/decisao',
      nome: 'decisão do Raio-X',
      tabela: 'registro_tela',
      id: 's09:raiox',
      fazer: async () => { await abrir(); await clicar(botao(p, 'Ignorar', true), 600) },
      // A segunda decisão cai no mesmo mapa.
      mudar: () => clicar(botao(p, 'Ignorar', true), 600),
      desfazer: () => clicar(p.getByRole('button', { name: 'Desfazer', exact: true }).first(), 600),
    })
  }],
  'início: receber uma pendência': ['#/inicio/visao', async (p) => clicar(botao(p, /^Marcar recebida/))],
}

/**
 * A edição e o ato que a consome, na tela de verdade (os pares de `depois`, no
 * inventário): [ponto, ato, rota, a edição, o ato, o que o aviso diz, o que confere quando só uma parte fica].
 */
const editarFluxo = async (p, texto) => {
  if (!(await botao(p, /Texto de falar com uma pessoa/).count())) await clicar(p.getByRole('tab', { name: 'Fluxo do chatbot' }).first(), 800)
  await clicar(botao(p, /Texto de falar com uma pessoa/))
  await p.locator('textarea').last().fill(texto)
  await p.keyboard.press('Control+Enter')
  await p.waitForTimeout(500)
}
const publicarFluxo = (p) => clicar(botao(p, 'Publicar', true), 600)
const publicarTema = async (p) => {
  await clicar(botao(p, /^Publicar versão/), 600)
  await motivo(p, 'Prova do desfazer')
  await confirmar(p, 'Publicar')
}
const abrirBase = async (p) => {
  await clicar(botao(p, /base de perguntas|perguntas frequentes/i), 700)
  if (await botao(p, /exemplos/i).count()) await clicar(botao(p, /exemplos/i), 500)
}
const concluirATarefa = async (p) => {
  // Marcar uma tira da lista de abertas: sempre a primeira.
  const abertas = p.getByRole('dialog').getByRole('checkbox', { checked: false })
  for (let i = await abertas.count(); i > 0; i--) await clicar(abertas.first(), 250)
  await clicar(p.getByRole('toolbar', { name: 'Ações da tarefa' }).getByRole('button', { name: 'Concluir', exact: true }), 400)
  await clicar(p.getByRole('group', { name: 'Concluir' }).getByRole('button', { name: 'Concluir', exact: true }), 700)
}
const PARES = [
  ['valor/editavel', 'publicar o fluxo', '#/crm/numeros', (p) => editarFluxo(p, 'Texto do par.'), publicarFluxo, 'publicado'],
  ['crm/fluxo/descartar', 'publicar o fluxo', '#/crm/numeros', async (p) => {
    await editarFluxo(p, 'Texto descartado.')
    await clicar(botao(p, 'Descartar', true), 500)
  }, async (p) => {
    await editarFluxo(p, 'Outro texto, que vai ao ar.')
    await publicarFluxo(p)
  }, 'publicado'],
  ['valor/editavel', 'publicar o tema', '#/config/tema', async (p) => {
    await clicar(botao(p, /^Nome do integrante do/), 400)
    await p.keyboard.press('Control+A')
    await p.keyboard.type('Nome do par')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(500)
  }, publicarTema, 'publicado'],
  ['tema/rascunho/descartar', 'publicar o tema', '#/config/tema', async (p) => {
    await p.getByLabel('Nome do produto', { exact: true }).fill('Nome descartado')
    await p.waitForTimeout(400)
    await clicar(botao(p, 'Descartar', true))
  }, async (p) => {
    await p.getByLabel('Nome do produto', { exact: true }).fill('Nome que vai ao ar')
    await p.waitForTimeout(400)
    await publicarTema(p)
  }, 'publicado'],
  ['crm/pergunta/mudar', 'aprovar a pergunta', '#/config/integrantes', async (p) => {
    await abrirBase(p)
    await clicar(p.locator('[data-pergunta]').first().getByRole('button', { name: /Resposta/ }).first())
    await p.locator('textarea').last().fill('Resposta do par.')
    await p.keyboard.press('Control+Enter')
    await p.waitForTimeout(500)
  }, (p) => clicar(p.locator('[data-pergunta]').filter({ hasText: 'Resposta do par.' }).getByRole('button', { name: 'Aprovar', exact: true }).first(), 500), 'aprovado'],
  ['crm/pergunta/criar', 'aprovar a pergunta', '#/config/integrantes', async (p) => {
    await abrirBase(p)
    await clicar(botao(p, /^(?:Nova|Escrever|Adicionar).*pergunta/i), 500)
    const gaveta = p.locator('[role=dialog]').last()
    await gaveta.getByLabel(/^Pergunta/).fill('Pergunta do par?')
    await gaveta.getByLabel(/^Resposta/).fill('Resposta nova do par.')
    await confirmar(p, 'Salvar rascunho')
  }, (p) => clicar(p.locator('[data-pergunta]').filter({ hasText: 'Pergunta do par?' }).getByRole('button', { name: 'Aprovar', exact: true }).first(), 500), 'aprovado'],
  ['valor/editavel', 'concluir a tarefa', '#/painel/fiscal?tarefa=t5', async (p) => {
    await clicar(p.getByRole('dialog').getByRole('button', { name: /^Prazo interno/ }).first(), 400)
    await p.locator('input[type=date]').last().fill('2026-11-27')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(600)
  }, concluirATarefa, 'concluído'],
  ['tarefa/reatribuir', 'concluir a tarefa', '#/painel/fiscal?sub=tarefas', (p) => reatribuirNoQuadro(p, /^Arrastar .*(?:caixa postal|FIS-019|Ler)/), async (p) => {
    await p.goto(`${base}#/painel/fiscal?sub=tarefas&tarefa=t5`)
    await p.waitForTimeout(700)
    await concluirATarefa(p)
  }, 'concluído'],
  ['crm/pergunta/exemplos', 'aprovar a pergunta', '#/config/integrantes', async (p) => {
    await clicar(botao(p, /base de perguntas|perguntas frequentes/i), 700)
    const tirar = p.getByRole('button', { name: /^Tirar da base/ })
    for (let i = await tirar.count(); i > 0; i--) await clicar(tirar.first(), 400)
    await clicar(botao(p, /exemplos/i), 500)
  }, (p) => clicar(botao(p, 'Aprovar', true), 500), 'aprovado', async (p) => {
    // São três coisas: a aprovada fica, e as outras duas voltam.
    const n = await p.locator('[data-pergunta]').count()
    if (n !== 1 || !(await p.locator('[data-pergunta][data-situacao=aprovada]').count())) throw new Error(`devia ficar só a pergunta aprovada, ficaram ${n}`)
  }],
  // O envio passa pela aprovação: com o pedido feito, o texto já foi com ele.
  ['valor/editavel', 'enviar o resumo fiscal', '#/painel/fiscal?cliente=c1', async (p) => {
    await clicar(botao(p, /^Resumo do mês/))
    await p.locator('textarea').last().fill('Resumo do par.')
    await p.keyboard.press('Control+Enter')
    await p.waitForTimeout(500)
  }, (p) => clicar(botao(p, /^Enviar resumo/), 700), 'enviado'],
]
/** O contrário: o ato é de outra coisa, na mesma linha de estado, e o "Desfazer" devolve a edição. [nome, rota, edição, ato, o que prova que voltou] */
const DE_OUTRA_COISA = [
  ['guia paga, depois o resumo fiscal enviado', '#/painel/fiscal?cliente=c1', (p) => clicar(botao(p, 'Paga', true), 500), (p) => clicar(botao(p, /^Enviar resumo/), 700), async (p, antes) => (await p.getByRole('button', { name: 'Paga', exact: true }).count()) === antes],
]
/** O banco inteiro, sem o que não é conteúdo: a recusa não pode ter mudado nada. */
const bancoInteiro = (p) => p.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage).filter(([k]) => /^heild:banco:/.test(k) && !/:(?:evento|sessao_trabalho|pulso\w*)$/.test(k)).sort())))
async function provarPares() {
  const falhas = []
  const feitos = new Set()
  const b = await chromium.launch()
  for (const [ponto, ato, rota, editar, consumir, dito, sobra] of PARES) {
    const nome = `${ponto} → ${ato}`
    feitos.add(nome)
    if (!so.test(nome)) continue
    const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'pt-BR', reducedMotion: 'reduce' })
    const p = await ctx.newPage()
    p.setDefaultTimeout(6000)
    try {
      await entrar(p, base)
      await p.goto(base + rota)
      await p.waitForTimeout(1500)
      await editar(p)
      const desfazer = await p.getByRole('button', { name: 'Desfazer', exact: true }).last().elementHandle()
      await consumir(p)
      await p.waitForTimeout(400)
      const antes = await bancoInteiro(p)
      await desfazer.dispatchEvent('click')
      await p.waitForTimeout(500)
      const avisos = await p.locator('body').innerText()
      if (!new RegExp(`[Ii]sto já foi ${dito}`).test(avisos)) throw new Error(`o "Desfazer" não disse "já foi ${dito}"${/Já estava como antes/.test(avisos) ? ': disse "Já estava como antes."' : ''}`)
      if (sobra) await sobra(p)
      else if ((await bancoInteiro(p)) !== antes) throw new Error('recusou e mesmo assim mudou o banco')
      console.log(`ok    ${nome}`)
    } catch (e) {
      falhas.push(`${nome}: ${e.message.split('\n').slice(0, 2).join(' ').slice(0, 300)}`)
      console.log(`FALHA ${falhas.at(-1)}`)
      if (process.env.QA_PRINT) await p.screenshot({ path: path.join(process.env.QA_PRINT, `par-${nome.replace(/[^\p{L}]+/gu, '-')}.png`) })
    }
    await ctx.close()
  }
  for (const [nome, rota, editar, ato, voltou] of DE_OUTRA_COISA) {
    if (!so.test(`→ ${nome}`)) continue
    const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'pt-BR', reducedMotion: 'reduce' })
    const p = await ctx.newPage()
    p.setDefaultTimeout(6000)
    try {
      await entrar(p, base)
      await p.goto(base + rota)
      await p.waitForTimeout(1500)
      const antes = await p.getByRole('button', { name: 'Paga', exact: true }).count()
      await editar(p)
      const desfazer = await p.getByRole('button', { name: 'Desfazer', exact: true }).last().elementHandle()
      if (await voltou(p, antes)) throw new Error('a edição não mudou a tela')
      await ato(p)
      await desfazer.dispatchEvent('click')
      await p.waitForTimeout(500)
      const texto = await p.locator('body').innerText()
      if (/nada voltou|Nada voltou|ficou como está/.test(texto) || !(await voltou(p, antes))) throw new Error('o ato foi de outra coisa e o "Desfazer" recusou')
      console.log(`ok    ${nome}: volta`)
    } catch (e) {
      falhas.push(`${nome}: ${e.message.split('\n').slice(0, 2).join(' ').slice(0, 300)}`)
      console.log(`FALHA ${falhas.at(-1)}`)
    }
    await ctx.close()
  }
  await b.close()
  // O inventário e os fluxos dizem os mesmos pares.
  const nomeados = Object.entries(PONTOS).flatMap(([n, x]) => (x.depois ?? []).map((a) => `${n} → ${a}`))
  for (const n of nomeados) if (!feitos.has(n)) falhas.push(`${n}: está no inventário e não tem fluxo em PARES`)
  for (const n of feitos) if (!nomeados.includes(n)) falhas.push(`${n}: tem fluxo em PARES e não está em \`depois\`, no inventário`)
  return falhas
}

async function proprios() {
  const falhas = []
  const b = await chromium.launch()
  for (const [nome, [rota, fazer]] of Object.entries(FLUXOS).filter(([n]) => so.test(n))) {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'pt-BR', reducedMotion: 'reduce' })
    const p = await ctx.newPage()
    p.setDefaultTimeout(6000)
    const antes = provas().length
    try {
      await entrar(p, base)
      await p.goto(base + rota)
      await p.waitForTimeout(1500)
      await fazer(p)
      await p.waitForTimeout(300)
      if (provas().length === antes) throw new Error('o fluxo terminou sem nenhuma ação com "Desfazer"')
      console.log(`ok    ${nome}`)
    } catch (e) {
      falhas.push(nome)
      console.log(`FALHA ${nome}: ${e.message.split('\n').slice(0, 3).join(' ').slice(0, 300)}`)
      if (process.env.QA_PRINT) fs.writeFileSync(path.join(process.env.QA_PRINT, `${nome.replace(/[^\p{L}]+/gu, '-')}.txt`), await p.evaluate(() => [...document.querySelectorAll('button, [role=tab], [role=menuitem], [role=radio], [role=switch], [role=option]')].filter((x) => x.offsetHeight).map((x) => `${x.getAttribute('role') ?? 'button'}: ${(x.getAttribute('aria-label') || x.innerText || x.title).replace(/\s+/g, ' ').slice(0, 90)}`).join('\n')))
      if (process.env.QA_PRINT) await p.screenshot({ path: path.join(process.env.QA_PRINT, `${nome.replace(/[^\p{L}]+/gu, '-')}.png`) })
    }
    await ctx.close()
  }
  await b.close()
  return falhas
}

;(async () => {
  const falhas = [...(await provarPares()), ...(await proprios())]
  if (!soProprios) {
    const roteiros = [...new Set(Object.values(PONTOS).flatMap((x) => (x.roteiro && x.roteiro !== 'qa-desfazer' ? [x.roteiro] : [])))].sort()
    for (const r of roteiros) {
      const url = r === 's09c-equipe-contas' ? process.env.URL_DEV : base
      if (!url) {
        falhas.push(`${r}: precisa de URL_DEV (npx vite --port …)`)
        continue
      }
      const { status, stdout } = spawnSync(process.execPath, ['--require', vigia, path.join(__dirname, `${r}.cjs`), ...(r === 'qa-edicao' ? ['--so=telas', '--larguras=1440'] : [])], { env: { ...process.env, URL_APP: url }, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 1 << 28 })
      // O que o próprio roteiro reprovou vai junto: "saiu com 1" sozinho não diz nada.
      if (status) falhas.push(...[`${r}: saiu com ${status}`, ...stdout.split('\n').filter((l) => /^\s*(?:FALHA|- )/.test(l)).map((l) => `${r}: ${l.trim().slice(0, 400)}`)])
      console.log(`${status ? 'FALHA' : 'ok   '} ${r}`)
    }
  }
  const todas = provas()
  for (const r of todas) for (const f of r.falhas) falhas.push(`${r.oQue} (${r.roteiro}, ${r.rota}): ${f}`)
  const comProva = Object.keys(PONTOS).filter((n) => !PONTOS[n].motivo)
  const provados = comProva.filter((n) => todas.some((r) => r.ponto === n && r.roteiro === PONTOS[n].roteiro))
  if (!soProprios) {
    for (const n of comProva) if (!provados.includes(n)) falhas.push(`${n}: nenhuma prova em ${PONTOS[n].roteiro}`)
    // Cada tela tem pelo menos uma prova em que a outra mudança foi num campo de verdade da mesma linha.
    const telas = new Map()
    for (const r of todas) {
      if (r.rota.startsWith('#/lab/')) continue
      const tela = r.rota.replace(/[?].*/, '')
      telas.set(tela, telas.get(tela) || !!r.reais?.length || r.ponto.startsWith('botao/'))
    }
    for (const [tela, provou] of telas) if (!provou && !SEM_OUTRO_CAMPO[tela]) falhas.push(`${tela}: nenhuma prova mudou um campo de verdade da mesma linha`)
    for (const tela of Object.keys(SEM_OUTRO_CAMPO)) if (telas.get(tela)) falhas.push(`${tela}: já tem prova com campo de verdade: tire de SEM_OUTRO_CAMPO`)
  }
  console.log(`\n${todas.length} ações provadas em dois passos${soProprios ? '' : `; ${provados.length} de ${comProva.length} pontos com nome`}.`)
  if (falhas.length) {
    console.log(`${falhas.length} ${falhas.length === 1 ? 'falha' : 'falhas'}:`)
    for (const f of [...new Set(falhas)]) console.log(`  ${f}`)
    process.exit(1)
  }
  console.log('tudo certo')
})()

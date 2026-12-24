// Rotas das telas reais que os scripts de QA percorrem (qa-interface.cjs e ui-lab-qa.cjs): 68 rotas.
const abas = {
  inicio: ['assistente', 'time', 'visao'],
  painel: ['societario', 'obrigacoes', 'notas', 'fiscal', 'dp', 'contabil', 'consultoria', 'gestao'],
  crm: ['conversas', 'leads', 'comunicados', 'numeros'],
  interna: ['conversas', 'arquivos', 'diretorio'],
  timesheet: ['meu', 'confirmacoes', 'equipe', 'rentabilidade'],
  financeiro: ['visao', 'contratos', 'cobranca', 'pagar', 'conciliacao', 'caixa', 'resultado'],
  bpo: ['visao', 'carteira', 'fila', 'rotinas', 'aprovacoes', 'entregas', 'volume', 'rentabilidade', 'configuracao'],
  arquivos: ['pastas', 'recentes'],
  config: ['escritorio', 'usuarios', 'armazenamento', 'tema', 'integrantes', 'assinatura', 'conectores', 'permissoes'],
}
const rotas = []
for (const a of abas.inicio) rotas.push({ grupo: 'Início', rota: `#/inicio/${a}` })
for (const a of abas.painel) {
  rotas.push({ grupo: 'Painel', rota: `#/painel/${a}?cliente=todos` })
  rotas.push({ grupo: 'Painel', rota: `#/painel/${a}?cliente=c1` })
}
for (const a of abas.crm) rotas.push({ grupo: 'CRM e interna', rota: `#/crm/${a}` })
for (const a of abas.interna) rotas.push({ grupo: 'CRM e interna', rota: `#/interna/${a}` })
// Com o cliente no endereço: sem ele, a tela herda o da rota anterior e o que se mede depende da ordem.
for (const a of abas.timesheet) for (const c of ['todos', 'c1']) rotas.push({ grupo: 'Timesheet', rota: `#/timesheet/${a}?cliente=${c}` })
for (const a of abas.financeiro) rotas.push({ grupo: 'Financeiro', rota: `#/financeiro/${a}` })
for (const a of abas.bpo) {
  rotas.push({ grupo: 'BPO', rota: `#/bpo/${a}?cliente=todos` })
  if (!['visao', 'carteira', 'volume', 'rentabilidade', 'configuracao'].includes(a)) rotas.push({ grupo: 'BPO', rota: `#/bpo/${a}?cliente=c2` })
}
for (const a of abas.arquivos) rotas.push({ grupo: 'Arquivos e Config', rota: `#/arquivos/${a}` })
for (const a of abas.config) rotas.push({ grupo: 'Arquivos e Config', rota: `#/config/${a}` })
const rotasApp = ['inicio', 'pendencias', 'documentos', 'pedidos', 'assinaturas', 'financeiro', 'avisos', 'mais'].map((a) => ({ grupo: 'App do cliente', rota: `#/app/${a}`, app: true }))
// A frente entre escritórios do BPO: o mesmo endereço, com a frente "Contratantes" e o contexto (mãe ou um contratante). Só o ui-lab-qa.cjs percorre.
const rotasContratantes = ['', 'sb-alfa'].flatMap((contratante) => abas.bpo.map((a) => ({ grupo: 'BPO entre escritórios', rota: `#/bpo/${a}`, contratante })))
// O que não tem aba própria: gavetas abertas pelo endereço (ficha da tarefa, ficha do cliente, trilha) e estados a um
// clique da rota. `passo` entra no nome da foto e no filtro; `abrir` são os rótulos a clicar, em ordem. Só o ui-lab-qa.cjs percorre.
const detalhe = (grupo, rota, passo, abrir = []) => ({ grupo, rota, passo, abrir })
const rotasDetalhe = [
  detalhe('Tarefas e trilhas', '#/painel/fiscal?cliente=todos&tarefa=t1', 'ficha-tarefa'),
  detalhe('Tarefas e trilhas', '#/painel/fiscal?cliente=todos&tarefa=t1', 'ficha-tarefa-aguardar', ['Aguardar órgão']),
  detalhe('Tarefas e trilhas', '#/painel/societario?cliente=todos&ficha=c2', 'ficha-cliente'),
  ...['Responsáveis', 'App e serviços', 'Entrega', 'Relação', 'Histórico'].map((a) => detalhe('Tarefas e trilhas', '#/painel/societario?cliente=todos&ficha=c2', `ficha-cliente-${a.split(' ')[0].toLowerCase()}`, [a])),
  detalhe('Tarefas e trilhas', '#/painel/societario?cliente=todos&trilha=c2', 'trilha'),
  detalhe('Timesheet', '#/timesheet/meu?cliente=todos', 'semana', ['Semana']),
  detalhe('Timesheet', '#/timesheet/meu?cliente=todos', 'mes', ['Mês']),
  detalhe('Timesheet', '#/timesheet/meu?cliente=todos', 'lancar', ['Lançar tempo']),
  detalhe('Timesheet', '#/timesheet/meu?cliente=todos', 'portais', ['Ver portais']),
  detalhe('Timesheet', '#/timesheet/equipe?cliente=todos', 'ausencia', ['Ausência']),
  ...['Horário', 'Fluxo do chatbot', 'Modelos', 'Mensagens automáticas', 'Prazos de resposta', 'Etiquetas', 'Respostas rápidas', 'Nome de quem atende', 'Caixas de e-mail', 'Provedor e saúde', 'Bloqueados', 'Privacidade'].map((a) => detalhe('CRM e interna', '#/crm/numeros', a.toLowerCase().replace(/\s+/g, '-'), [a])),
  detalhe('CRM e interna', '#/interna/conversas?conversaInterna=ci-s05-grupo-fechamento', 'grupo'),
]
module.exports = { abas, rotas, rotasApp, rotasContratantes, rotasDetalhe }

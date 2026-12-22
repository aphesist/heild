// Suporte da plataforma: perguntas do mês, resposta que leva à tela, fora do escopo, limite, fila, atendente, histórico e fora do horário.
const { abrir } = require('./lib/teste.cjs')
;(async () => {
  const { p, ok, fim, shot } = await abrir('suporte', { pessoa: /Rafael ?Nunes/ })
  const dlg = () => p.getByRole('dialog');
  await p.getByRole('button', { name: 'Suporte', exact: true }).click(); await p.waitForTimeout(500); await shot('ajuda');
  ok(await dlg().getByText(/26 de 30 em novembro/).count() > 0, 'contador de perguntas do mês, fora do limite de IA');
  await dlg().getByRole('button', { name: 'Como conecto o Google Drive?' }).click(); await p.waitForTimeout(5500);
  ok(await dlg().getByRole('button', { name: /Abrir Armazenamento/ }).count() > 0, 'resposta leva à configuração');
  await dlg().getByLabel('Pergunta para a ajuda do sistema').fill('Qual a alíquota do Simples Nacional no anexo III?'); await p.keyboard.press('Enter'); await p.waitForTimeout(5000);
  ok(await dlg().getByText(/pergunta contábil/).count() > 0, 'fora do escopo vai ao Assistente');
  await dlg().getByLabel('Pergunta para a ajuda do sistema').fill('Como exporto um relatório em PDF de um gráfico antigo?'); await p.keyboard.press('Enter'); await p.waitForTimeout(4000);
  ok(await dlg().getByText(/Não achei isso/).count() > 0, 'sem resposta oferece a equipe');
  await dlg().getByLabel('Pergunta para a ajuda do sistema').fill('Onde mudo a régua de cobrança?'); await p.keyboard.press('Enter'); await p.waitForTimeout(4000); await shot('limite');
  ok(await dlg().getByText(/Você usou as 30 perguntas/).count() > 0, 'limite atingido encaminha para a equipe');
  await dlg().getByRole('button', { name: /Falar com a equipe/ }).last().click(); await p.waitForTimeout(300);
  await dlg().getByLabel('Mensagem para a equipe').fill('A ajuda não achou como exportar um gráfico em PDF.'); await p.keyboard.press('Enter'); await p.waitForTimeout(600);
  ok(await dlg().getByText(/Na fila/).count() > 0, 'estado de espera na fila'); await shot('fila');
  await p.waitForTimeout(6500); await shot('atendendo');
  ok(await dlg().getByText(/Mariana, do suporte da plataforma, entrou/).count() > 0, 'atendente entra');
  await dlg().getByRole('button', { name: /Sim, encerrar/ }).click(); await p.waitForTimeout(300);
  await dlg().getByRole('radio', { name: 'Histórico' }).click(); await p.waitForTimeout(200); await shot('historico');
  ok(await dlg().getByText(/A ajuda não achou como exportar/).count() > 0, 'conversa vai para o histórico');
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.getByRole('button', { name: /Demonstração/ }).click(); await dlg().getByRole('button', { name: /Suporte da plataforma: no horário/ }).click(); await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.getByRole('button', { name: 'Suporte', exact: true }).click(); await dlg().getByRole('radio', { name: 'Falar com a equipe' }).click(); await p.waitForTimeout(200);
  await dlg().getByLabel('Mensagem para a equipe').fill('Teste fora do horário'); await p.keyboard.press('Enter'); await p.waitForTimeout(400); await shot('fora');
  ok(await dlg().getByText(/fora do horário/).count() > 0, 'fora do horário deixa a mensagem');
  await fim()
})()

// Onde o tempo conta e onde há modo de espera: Painel com cliente e CRM sim;
// Início, Painel na carteira e Timesheet não.
const { abrir, base } = require('./lib/teste.cjs')
;(async () => {
  const { p, ok, fim, shot } = await abrir('espera', { pessoa: /Ana ?Souza/ })
  const ir = async (h) => {
    await p.goto(base + h)
    await p.waitForTimeout(800)
  }
  const simular = async () => {
    await p.evaluate(() => window.dispatchEvent(new Event('ui-lab:simular-espera')))
    await p.waitForTimeout(500)
  }
  const emEspera = () => p.getByRole('dialog', { name: 'Modo de espera' }).count()
  const selo = () => p.getByRole('img', { name: 'contando tempo' }).count()

  await ir('#/inicio/assistente')
  ok((await selo()) === 0, 'Início não conta tempo')
  await simular()
  ok((await emEspera()) === 0, 'Início não entra em espera')

  await ir('#/painel/dp?cliente=todos')
  ok((await selo()) === 0, 'Painel na carteira não conta')

  await ir('#/painel/dp?cliente=c2')
  ok((await selo()) > 0, 'Painel com cliente conta tempo')
  await simular()
  ok((await emEspera()) > 0, 'Painel com cliente entra em espera')
  await shot('espera')
  ok((await p.getByRole('button', { name: 'Painel', exact: true }).count()) > 0, 'continua logado (barra lateral visível)')
  await p.getByRole('dialog', { name: 'Modo de espera' }).getByRole('button', { name: 'Continuar', exact: true }).click()
  await p.waitForTimeout(300)
  ok((await emEspera()) === 0, 'Continuar sai da espera')

  await ir('#/crm/conversas')
  ok((await selo()) > 0, 'CRM conta tempo')

  await ir('#/timesheet/meu')
  ok((await selo()) === 0, 'Timesheet não conta')
  await simular()
  ok((await emEspera()) === 0, 'Timesheet não entra em espera')
  await fim()
})()

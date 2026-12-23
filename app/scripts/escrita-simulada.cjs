// Escrita simulada no chat: "pensando", texto aparecendo aos poucos e o cartão só depois do texto.
const { abrir } = require('./lib/teste.cjs')
;(async () => {
  const { p, ok, fim, out } = await abrir('escrita-simulada')
  { const ab = p.getByRole('button', { name: 'Abrir sugestões' }); if (await ab.count()) { await ab.click(); await p.waitForTimeout(350) } } await p.getByRole('button', { name: /Feche outubro da Metalúrgica/ }).click();
  await p.waitForTimeout(1200); ok(await p.getByText(/pensando/).count() > 0, 'pensando antes de escrever');
  const final = 'Dividi em duas partes: o Contábil concilia e gera o balancete; depois o Fiscal apura o ISS e o PIS/COFINS. Vou acompanhando aqui.';
  await p.waitForTimeout(1900);
  const parcial = await p.locator('p', { hasText: /^Dividi/ }).first().innerText().catch(() => '');
  console.log('parcial:', parcial.length, 'de', final.length); ok(parcial.length > 0 && parcial.length < final.length, 'texto aparece sendo escrito');
  ok(await p.getByText(/Passando para|passou para/).count() === 0, 'cartão só depois do texto');
  await p.waitForTimeout(3500); const cheio = await p.locator('p', { hasText: /^Dividi/ }).first().innerText(); ok(cheio.trim() === final, 'texto completo no fim'); ok(await p.getByText(/Passando para|passou para/).count() > 0, 'cartão aparece depois');
  await p.screenshot({ path: `${out}/e-fim.png` });
  await fim()
})()

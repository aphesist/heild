// Teste da WF-EQUIPE (contas da equipe): as duas formas de criar a conta, o código de
// acesso de 48 horas (mostrado uma vez, errado, vencido, substituído, já usado, tentativas
// demais), o primeiro acesso, a verificação em duas etapas (configurar, entrar, recuperar,
// trocar, desligar, redefinir pelo Administrador), o diretório da equipe, o celular e o escuro.
// Uso: app servido em http://localhost:6100/ (npx vite --port 6100) e
//      node scripts/s09c-equipe-contas.cjs <pasta-das-capturas>
const { chromium } = require('playwright')
const { entrar } = require('./lib/entrar.cjs')

;(async () => {
  const out = process.argv[2] || '.'
  const base = process.env.URL_APP || 'http://localhost:6100/'
  const b = await chromium.launch()
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
  const p = await ctx.newPage()
  const erros = []
  p.on('pageerror', (e) => erros.push(e.message))
  p.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()) && erros.push(m.text()))
  let falhas = 0
  const ok = (r, m) => {
    if (!r) falhas++
    console.log((r ? 'ok   ' : 'FALHA') + ' ' + m)
  }
  const shot = (n) => p.screenshot({ path: `${out}/s09c-${n}.png` })
  const espera = (ms = 400) => p.waitForTimeout(ms)
  const dlg = () => p.getByRole('dialog').last()
  const visivel = async (t, ms = 4000) => {
    try {
      await p.getByText(t).first().waitFor({ state: 'visible', timeout: ms })
      return true
    } catch {
      return false
    }
  }
  const existe = async (sel, ms = 4000) => {
    try {
      await p.locator(sel).first().waitFor({ state: 'visible', timeout: ms })
      return true
    } catch {
      return false
    }
  }
  const tabela = (nome) => p.evaluate((n) => JSON.parse(localStorage.getItem(`heild:banco:esc-andrade:${n}`) || localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('heild:banco:') && k.endsWith(`:${n}`))) || '[]'), nome)
  const tudoGuardado = () => p.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))
  const eventos = async () => (await tabela('evento')).map((e) => e.nome)
  const contaDe = async (email) => (await tabela('usuario')).find((u) => u.email_login === email)
  const ir = async (h) => {
    await p.goto(base + h)
    await espera(900)
  }
  const sair = async () => {
    await p.evaluate(() => sessionStorage.removeItem('heild:sessao'))
    await p.goto(base)
    await p.reload()
    await p.getByRole('button', { name: 'Entrar', exact: true }).waitFor()
    await espera(300)
  }
  const senhaDe = async (email, senha = 'demonstracao') => {
    await p.getByLabel('E-mail').fill(email)
    await p.getByLabel('Senha', { exact: true }).fill(senha)
    await p.getByRole('button', { name: 'Entrar', exact: true }).click()
    await espera(500)
  }
  const entrarAdmin = async () => {
    await senhaDe('fernanda@contabilandrade.com.br')
    await p.getByLabel('Código').fill('123456')
    await p.keyboard.press('Enter')
    await espera(900)
  }
  // As ações na borda direita das listas vão pelo teclado: uma pilha de avisos pode cobri-las.
  const confirmar = async (acao) => {
    await dlg().getByRole('button', { name: acao, exact: true }).click()
    await espera(500)
  }
  // Chama o núcleo direto (o servidor de desenvolvimento serve o mesmo módulo que o app usa).
  // O banco grava com um pequeno atraso: espera antes de quem lê.
  const nucleo = async (corpo, dados) => {
    const r = await p.evaluate(
      async ([corpo, dados]) => {
        const equipe = await import('/src/nucleo/repositorios/equipe.ts')
        const { repos } = await import('/src/nucleo/repositorios/index.ts')
        const { banco } = await import('/src/nucleo/banco/index.ts')
        try {
          return { ok: await new Function('equipe', 'repos', 'banco', 'dados', `return (async () => { ${corpo} })()`)(equipe, repos, banco, dados) }
        } catch (e) {
          return { erro: e.message }
        }
      },
      [corpo, dados ?? null],
    )
    await espera(300)
    return r
  }
  const FORMATO = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/
  const codigoNaTela = async () => (await p.locator('[data-codigo-texto]').textContent()).trim()
  const criarComCodigo = async (email, extra) => {
    await ir('#/config/usuarios')
    await p.getByRole('button', { name: 'Criar com código' }).click()
    await dlg().getByLabel('E-mail').fill(email)
    if (extra) await extra()
    await dlg().getByRole('button', { name: 'Criar e gerar código' }).click()
    await p.locator('[data-codigo-texto]').waitFor()
    return codigoNaTela()
  }
  const fecharCodigo = async () => {
    await dlg().getByRole('button', { name: 'Já entreguei' }).click()
    await espera(400)
  }
  const tentarCodigo = async (email, codigo) => {
    await p.getByLabel('E-mail').fill(email)
    await p.getByRole('textbox', { name: 'Código de acesso' }).fill(codigo)
    await p.getByRole('button', { name: 'Continuar' }).click()
    await espera(500)
    const r = p.locator('[data-recusa]')
    return (await r.count()) ? r.getAttribute('data-recusa') : null
  }
  const abrirPrimeiroAcesso = async () => {
    await p.getByRole('button', { name: 'Primeiro acesso com código' }).click()
    await espera(300)
  }
  const dadosESenha = async (nome, telefone) => {
    await p.getByLabel('Seu nome').fill(nome)
    if (telefone) await p.getByLabel('Telefone de trabalho (opcional)').fill(telefone)
    await p.getByRole('button', { name: 'Continuar' }).click()
    await p.getByLabel('Senha', { exact: true }).fill('senha-segura-9')
    await p.getByLabel('Repita a senha').fill('senha-segura-9')
    await p.getByRole('button', { name: 'Continuar' }).click()
  }
  const configurarApp = async (rotuloFinal) => {
    await p.getByLabel('Código do app').fill('123456')
    await p.getByRole('button', { name: 'Confirmar código' }).click()
    await p.locator('[data-codigos-recuperacao]').waitFor()
    const codigos = await p.locator('[data-codigos-recuperacao] li').allTextContents()
    await p.getByRole('switch', { name: 'Guardei os códigos' }).click()
    await p.getByRole('button', { name: rotuloFinal, exact: true }).click()
    await espera(600)
    return codigos
  }
  const termo = async () => {
    await p.getByRole('switch', { name: /Li e aceito/ }).click()
    await p.getByRole('button', { name: 'Aceitar e entrar' }).click()
    await espera(1500)
  }
  const dentro = async () => (await p.evaluate(() => location.hash)).startsWith('#/') && !(await p.getByRole('button', { name: 'Entrar', exact: true }).count())

  const OITO = Array.from({ length: 8 }, (_, i) => `AAAA-BBB${i + 2}`)
  const MEMBRO = 'novo.colega@contabilandrade.com.br'
  const GESTOR = 'nova.gestora@contabilandrade.com.br'
  // Contas de exemplo da semente, nos estados que o calendário não produz sozinho.
  const VENCIDA = 'julia.ramos@contabilandrade.com.br'
  const CONVITE_VENCIDO = 'tiago.moraes@contabilandrade.com.br'

  await p.goto(base)
  await espera(1500)
  const naLista = async (nome) => (await p.getByRole('button', { name: nome }).innerText()).replace(/\s+/g, ' ')
  const joaoNaLista = await naLista(/João Pereira/)
  const marinaNaLista = await naLista(/Marina Teixeira/)
  ok(joaoNaLista.endsWith('Gestor · Contábil, Fiscal') && marinaNaLista.endsWith('Gestor · BPO Financeiro'), `na lista da entrada o setor do Gestor aparece uma vez (${joaoNaLista} | ${marinaNaLista})`)

  /* ---------- 1. Criação manual, só com o e-mail ---------- */
  await entrarAdmin()
  await ir('#/config/usuarios')
  ok(await existe('h1:has-text("Equipe")'), 'Configurações › Equipe abre')
  ok((await p.getByRole('button', { name: 'Editar', exact: true }).count()) === 0, 'nenhum botão "Editar" na equipe')
  const codigo1 = await criarComCodigo(MEMBRO)
  ok(FORMATO.test(codigo1), `código gerado no formato XXXX-XXXX-XXXX (${codigo1.replace(/[A-Z0-9]/g, 'X')})`)
  ok(await visivel(/Vale até 20\/11\/2026 às \d{1,2}h/), 'o cartão mostra a validade em data absoluta, 48 horas à frente')
  ok(!/faltam/i.test(await dlg().innerText()), 'sem contagem regressiva')
  await dlg().getByRole('button', { name: 'Copiar código' }).click()
  ok((await p.evaluate(() => navigator.clipboard.readText())) === codigo1, 'Copiar código copia o código')
  await shot('codigo-gerado')
  await p.keyboard.press('Escape')
  ok(await visivel('Fechar o código?'), 'Esc pergunta antes de fechar o código')
  await p.getByRole('dialog').last().getByRole('button', { name: 'Voltar', exact: true }).click()
  await espera(300)
  ok(await p.locator('[data-codigo-texto]').count(), 'e o código continua na tela')
  await p.mouse.click(10, 10)
  await espera(300)
  ok(await p.locator('[data-codigo-texto]').count(), 'clicar fora não fecha o código')
  await dlg().getByRole('button', { name: 'Gerar outro' }).click()
  await espera(500)
  const codigo2 = await codigoNaTela()
  ok(FORMATO.test(codigo2) && codigo2 !== codigo1, 'gerar de novo troca o código')
  await fecharCodigo()
  const guardado = await tudoGuardado()
  ok(!guardado.includes(codigo2) && !guardado.includes(codigo2.replace(/-/g, '')), 'o código em texto não fica guardado em lugar nenhum')
  const linha = p.locator(`[data-codigo="${MEMBRO}"]`)
  ok((await linha.getAttribute('data-estado')) === 'aguardando', 'a conta aparece aguardando o primeiro acesso')
  await linha.getByRole('button', { name: MEMBRO }).click()
  await p.locator('[data-cartao-codigo="aguardando"]').waitFor()
  ok(!(await p.locator('body').innerText()).includes(codigo2), 'reaberto, o cartão não mostra o código de novo')
  await shot('ficha-aguardando')
  await p.keyboard.press('Escape')
  await espera(300)
  ok((await eventos()).filter((n) => n === 'conta.codigo_acesso.gerar').length === 2, 'cada geração vira evento conta.codigo_acesso.gerar')
  ok((await contaDe(MEMBRO)).situacao === 'convidado', 'conta nasce sem acesso (convidado)')

  /* ---------- 2. Primeiro acesso: estados do código ---------- */
  await sair()
  await senhaDe(MEMBRO)
  ok(await visivel(/E-mail ou senha não conferem\. No primeiro acesso/), 'entrar antes do primeiro acesso dá a mesma resposta de senha errada')
  await p.goto(`${base}#/?convite=${encodeURIComponent(MEMBRO)}`)
  await p.reload()
  await espera(1200)
  ok((await existe('[data-primeiro-acesso="0"]')) && (await p.getByLabel('E-mail').inputValue()) === MEMBRO && !(await p.getByLabel('Seu nome').count()), 'link de convite de conta por código cai no primeiro acesso, sem pular o código')
  const semCodigo = await nucleo(`await equipe.aceitarConvite(dados, { nome: 'Invasor', codigosRecuperacao: null })`, (await contaDe(MEMBRO)).id)
  ok(/convite não vale/.test(semCodigo.erro ?? '') && (await contaDe(MEMBRO)).situacao === 'convidado', 'o núcleo recusa aceitar convite em conta criada com código')
  await p.goto(base)
  await p.reload()
  await espera(1200)
  await abrirPrimeiroAcesso()
  ok((await tentarCodigo(MEMBRO, 'AAAA-AAAA-AAAA')) === 'CODIGO_INVALIDO', 'código errado')
  ok(await visivel(/Restam 4 tentativas/), 'diz quantas tentativas restam')
  await shot('codigo-errado')
  ok((await tentarCodigo(MEMBRO, codigo1)) === 'CODIGO_INVALIDO', 'código trocado por um mais novo não vale, sem dizer por quê')
  ok((await tentarCodigo('ninguem@contabilandrade.com.br', codigo2)) === 'CODIGO_INVALIDO', 'e-mail sem conta recebe a mesma resposta de código errado')
  // Membro: a verificação é opcional e ele segue sem ligar.
  ok((await tentarCodigo(MEMBRO, codigo2.toLowerCase().replace(/-/g, ''))) === null, 'código certo entra (maiúsculas e hífens sozinhos)')
  await dadosESenha('Novo Colega da Silva', '(11) 90000-1234')
  ok(await p.getByRole('switch', { name: 'Verificação em duas etapas' }).isEnabled(), 'para Membro a verificação é opcional')
  await p.getByRole('button', { name: 'Continuar' }).click()
  await termo()
  ok(await dentro(), 'primeiro acesso do Membro entra no sistema')
  const membro = await contaDe(MEMBRO)
  ok(membro.situacao === 'ativo' && membro.nome === 'Novo Colega da Silva' && !membro.segundo_fator, 'a conta fica ativa, com o nome da pessoa')
  ok((await eventos()).includes('conta.codigo_acesso.usar'), 'o uso do código vira evento conta.codigo_acesso.usar')
  await sair()
  await abrirPrimeiroAcesso()
  ok((await tentarCodigo(MEMBRO, codigo2)) === 'CODIGO_JA_USADO', 'código já usado')
  await shot('codigo-usado')

  /* ---------- 3. Vencido e tentativas demais ---------- */
  await sair()
  await entrarAdmin()
  const codigoG1 = await criarComCodigo(GESTOR, async () => {
    await dlg().getByRole('radio', { name: 'Gestor', exact: true }).click()
    await dlg().getByRole('radiogroup', { name: 'Vínculo com Fiscal' }).getByRole('radio', { name: 'Gestão' }).click()
  })
  ok(await visivel(/Vale até .*20\/11/), 'as 48 horas contam do dia da demonstração (18/11)')
  await fecharCodigo()
  ok((await p.locator(`[data-codigo="${MEMBRO}"]`).count()) === 0 && (await p.locator(`[data-pessoa="${MEMBRO}"]`).count()) === 1, 'quem fez o primeiro acesso passa para Pessoas (ativa)')
  await ir('#/config/usuarios')
  ok((await p.locator(`[data-codigo="${VENCIDA}"]`).getAttribute('data-estado')) === 'vencido', 'Equipe mostra o código vencido de exemplo')
  ok(await p.locator(`[data-convite="${CONVITE_VENCIDO}"]`).getByText('Convite vencido').count(), 'e o convite vencido de exemplo')
  await shot('equipe-vencido')
  await sair()
  await abrirPrimeiroAcesso()
  ok((await tentarCodigo(VENCIDA, 'VENC-2345-6789')) === 'CODIGO_VENCIDO', 'código vencido')
  await shot('codigo-vencido')
  ok((await tentarCodigo('lucas@contabilandrade.com.br', 'USAD-2345-6789')) === 'CODIGO_JA_USADO', 'código de quem já entrou: já usado')
  ok((await tentarCodigo(VENCIDA, 'AAAA-AAAA-AAAA')) === 'CODIGO_INVALIDO', 'sem o código certo, não se sabe que venceu')
  await p.goto(`${base}#/?convite=${encodeURIComponent(CONVITE_VENCIDO)}`)
  await p.reload()
  ok(await visivel(/Este convite venceu em 12\/11/), 'o link do convite vencido avisa e não deixa seguir')
  await shot('convite-vencido')
  await sair()
  await entrarAdmin()
  await ir('#/config/usuarios')
  await p.locator(`[data-codigo="${VENCIDA}"]`).getByRole('button', { name: 'Gerar outro' }).press('Enter')
  await p.locator('[data-codigo-texto]').waitFor()
  await fecharCodigo()
  ok((await p.locator(`[data-codigo="${VENCIDA}"]`).getAttribute('data-estado')) === 'aguardando', 'gerar de novo tira a conta do vencido')
  await sair()
  await abrirPrimeiroAcesso()
  const codigoG2 = codigoG1
  let ultimo = null
  for (let i = 0; i < 5; i++) ultimo = await tentarCodigo(GESTOR, 'BBBB-BBBB-BBBB')
  ok(ultimo === 'LIMITE_TAXA', 'cinco erros travam: tentativas demais')
  ok((await tentarCodigo(GESTOR, codigoG2)) === 'LIMITE_TAXA', 'travado, nem o código certo passa')
  await shot('tentativas')
  await sair()
  await entrarAdmin()
  await ir('#/config/usuarios')
  ok((await p.locator(`[data-codigo="${GESTOR}"]`).getAttribute('data-estado')) === 'bloqueado', 'Equipe mostra "muitas tentativas"')
  const semFator = await nucleo(
    `const c = equipe.codigoVigente(banco.ler('convite'), dados.email); await equipe.concluirPrimeiroAcesso({ usuarioId: dados.id, conviteId: c.id, nome: 'Sem Fator', codigosRecuperacao: null })`,
    { id: (await contaDe(GESTOR)).id, email: GESTOR },
  )
  ok(/duas etapas é obrigatória/.test(semFator.erro ?? '') && (await contaDe(GESTOR)).situacao === 'convidado', 'o núcleo recusa o primeiro acesso de Gestor sem a segunda etapa')
  await p.locator(`[data-codigo="${GESTOR}"]`).getByRole('button', { name: 'Gerar outro' }).press('Enter')
  await p.locator('[data-codigo-texto]').waitFor()
  const codigoG3 = await codigoNaTela()
  await fecharCodigo()

  /* ---------- 4. Gestor: verificação em duas etapas obrigatória ---------- */
  await sair()
  await p.getByRole('button', { name: new RegExp(GESTOR) }).click()
  ok((await p.getByLabel('E-mail').inputValue()) === GESTOR, 'na lista da demonstração, a conta por código abre o primeiro acesso com o e-mail')
  await p.getByRole('textbox', { name: 'Código de acesso' }).fill(codigoG3)
  await p.getByRole('button', { name: 'Continuar' }).click()
  await dadosESenha('Nova Gestora Prado')
  ok((await p.locator('[data-verificacao-obrigatoria]').count()) === 1 && (await p.getByRole('switch', { name: 'Verificação em duas etapas' }).count()) === 0, 'para Gestor a verificação é obrigatória, sem como desligar')
  ok(await p.getByRole('img', { name: /QR code/ }).count(), 'mostra o QR (simulado) e a chave')
  await shot('verificacao-qr')
  await p.getByLabel('Código do app').fill('000000')
  await p.getByRole('button', { name: 'Confirmar código' }).click()
  ok(await visivel(/Código errado/), '000000 mostra o código do app errado')
  await p.getByLabel('Código do app').fill('123456')
  await p.getByRole('button', { name: 'Confirmar código' }).click()
  await p.locator('[data-codigos-recuperacao]').waitFor()
  await shot('verificacao-codigos')
  const recuperacao = await p.locator('[data-codigos-recuperacao] li').allTextContents()
  ok(recuperacao.length === 8 && recuperacao.every((c) => /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(c)), 'oito códigos de recuperação')
  await p.getByRole('button', { name: 'Continuar', exact: true }).click()
  ok(await visivel('Confirme que guardou os códigos.'), 'não segue sem guardar os códigos')
  await p.getByRole('switch', { name: 'Guardei os códigos' }).click()
  await p.getByRole('button', { name: 'Continuar', exact: true }).click()
  await termo()
  ok(await dentro(), 'primeiro acesso da Gestora entra no sistema')
  const gestora = await contaDe(GESTOR)
  ok(gestora.segundo_fator && gestora.extras.verificacao.codigos.length === 8, 'verificação gravada na conta')
  ok(!(await tudoGuardado()).includes(recuperacao[0]), 'os códigos de recuperação não ficam em texto')

  /* ---------- 5. Entrada com a segunda etapa e código de recuperação ---------- */
  await sair()
  await senhaDe(GESTOR)
  ok(await existe('[data-segunda-etapa="app"]'), 'a entrada pede a segunda etapa')
  await p.getByLabel('Código').fill('000000')
  await p.getByRole('button', { name: 'Confirmar' }).click()
  ok(await visivel(/Restam 4 tentativas/), 'código do app errado na entrada')
  await p.getByRole('button', { name: 'Usar um código de recuperação' }).click()
  await p.getByLabel('Código de recuperação').fill(recuperacao[0])
  await shot('entrada-recuperacao')
  await p.getByRole('button', { name: 'Confirmar' }).click()
  await espera(1500)
  ok(await dentro(), 'código de recuperação entra')
  ok((await contaDe(GESTOR)).extras.verificacao.codigos.length === 7, 'o código usado sai da lista')
  await sair()
  await senhaDe(GESTOR)
  await p.getByRole('button', { name: 'Usar um código de recuperação' }).click()
  await p.getByLabel('Código de recuperação').fill(recuperacao[0])
  await p.getByRole('button', { name: 'Confirmar' }).click()
  ok(await visivel(/já foi usado/), 'o mesmo código de recuperação não entra duas vezes')
  await p.getByRole('button', { name: 'Usar o aplicativo autenticador' }).click()
  for (let i = 0; i < 5; i++) {
    if (!(await p.getByLabel('Código').count())) break
    await p.getByLabel('Código').fill('000000')
    await p.getByRole('button', { name: 'Confirmar' }).click()
    await espera(150)
  }
  ok(await existe('[data-segunda-etapa="bloqueado"]'), 'tentativas demais travam a segunda etapa')
  ok(await visivel(/Dá para tentar de novo às \d{2}:\d{2}/), 'a tela diz a hora em que libera')
  await shot('entrada-bloqueada')
  await p.goto(base)
  await p.reload()
  await espera(1200)
  await senhaDe(GESTOR)
  ok((await existe('[data-segunda-etapa="bloqueado"]')) && !(await p.getByLabel('Código').count()), 'recarregar a página não zera a espera')
  const espera15 = Date.parse((await contaDe(GESTOR)).extras.segunda_etapa.bloqueada_ate) - (await p.evaluate(() => Date.now()))
  ok(espera15 > 13 * 60_000 && espera15 <= 15 * 60_000, `a espera é de 15 minutos (${Math.round(espera15 / 60_000)} min)`)
  // Passado o prazo, a entrada volta sozinha: encurta a espera gravada em vez de esperar 15 minutos.
  await nucleo(`banco.transacao((tx) => { const u = tx.obter('usuario', dados); tx.gravar('usuario', { ...u, extras: { ...u.extras, segunda_etapa: { tentativas: 0, bloqueada_ate: new Date(Date.now() + 1500).toISOString() } } }) })`, (await contaDe(GESTOR)).id)
  ok(await existe('[data-segunda-etapa="app"]', 6000), 'no fim do prazo a tela sai do bloqueio sozinha')

  /* ---------- 6. Gestão no perfil ---------- */
  await sair()
  await senhaDe(GESTOR)
  await p.getByLabel('Código').fill('123456')
  await p.getByRole('button', { name: 'Confirmar' }).click()
  await espera(1500)
  const minhaConta = async () => {
    await p.getByRole('button', { name: 'Conta', exact: true }).click()
    await p.getByRole('menuitem', { name: /Minha conta/ }).or(p.getByRole('button', { name: /Minha conta/ })).first().click()
    await espera(600)
  }
  await minhaConta()
  ok(await existe('[data-verificacao-estado="ligada"]'), 'Minha conta mostra a verificação ligada')
  const textoConta = (await dlg().innerText()).replace(/\s+/g, ' ')
  ok(textoConta.includes('Gestor · Fiscal') && !textoConta.includes('Fiscal · Fiscal'), 'Minha conta mostra o setor do Gestor uma vez')
  ok((await dlg().getByRole('button', { name: 'Desligar' }).count()) === 0, 'Gestor não desliga a verificação')
  await dlg().getByRole('button', { name: 'Novos códigos' }).click()
  await confirmar('Gerar novos')
  const novos = await p.locator('[data-codigos-recuperacao] li').allTextContents()
  ok(novos.length === 8 && !novos.includes(recuperacao[1]), 'gerar novos códigos troca todos')
  await dlg().getByRole('button', { name: 'Já guardei' }).click()
  await espera(400)
  await dlg().getByRole('button', { name: 'Trocar aplicativo' }).click()
  await configurarApp('Concluir')
  ok((await eventos()).includes('conta.segundo_fator.trocar'), 'trocar o aplicativo vira evento')
  ok((await p.getByText('Minha conta').count()) > 0, 'o modal fecha e Minha conta continua aberta')
  await shot('minha-conta')
  await p.keyboard.press('Escape')

  /* ---------- 7. O Administrador redefine (e nunca vê) ---------- */
  await sair()
  await entrarAdmin()
  await ir('#/config/usuarios')
  await p.locator(`[data-pessoa="${GESTOR}"]`).getByRole('button', { name: 'Nova Gestora Prado' }).click()
  await p.locator(`[data-ficha-pessoa="${GESTOR}"]`).waitFor()
  const ficha = await dlg().innerText()
  ok(!novos.some((c) => ficha.includes(c)) && !/chave|recuperação sobrando/i.test(ficha), 'a ficha não mostra segredo nem códigos')
  await shot('ficha-ativa')
  await dlg().getByRole('button', { name: /Redefinir a verificação/ }).click()
  await confirmar('Redefinir')
  ok(await existe('[data-verificacao-estado="pendente"]'), 'redefinida: fica pendente')
  const redefinida = await contaDe(GESTOR)
  ok(!redefinida.segundo_fator && !redefinida.extras.verificacao, 'aplicativo e códigos apagados')
  await p.keyboard.press('Escape')
  await espera(300)
  ok((await p.locator(`[data-pessoa="${GESTOR}"]`).innerText()).includes('Verificação pendente'), 'a lista mostra a pendência')
  await sair()
  await senhaDe(GESTOR)
  ok(await visivel('Proteja a conta'), 'na próxima entrada ela configura de novo antes de entrar')
  await shot('entrada-configurar')
  await configurarApp('Ligar e entrar')
  await espera(900)
  ok(await dentro(), 'configurada, entra')

  /* ---------- 8. Membro liga e desliga ---------- */
  await sair()
  await senhaDe(MEMBRO)
  await espera(900)
  ok(await dentro(), 'Membro sem verificação entra só com a senha')
  await minhaConta()
  await dlg().getByRole('button', { name: 'Ligar', exact: true }).click()
  await configurarApp('Concluir')
  ok(await existe('[data-verificacao-estado="ligada"]'), 'Membro liga a verificação no perfil')
  await dlg().getByRole('button', { name: 'Desligar' }).click()
  await confirmar('Desligar')
  ok(await existe('[data-verificacao-estado="desligada"]'), 'e desliga')
  await p.keyboard.press('Escape')

  /* ---------- 8b. Cancelar, revogar, reativar e o último Administrador ---------- */
  const PENDENTE = 'pendente@contabilandrade.com.br'
  await sair()
  await entrarAdmin()
  const codigoP = await criarComCodigo(PENDENTE)
  await fecharCodigo()
  await p.locator(`[data-codigo="${PENDENTE}"]`).getByRole('button', { name: 'Revogar' }).press('Enter')
  await confirmar('Revogar código')
  ok((await p.locator(`[data-codigo="${PENDENTE}"]`).getAttribute('data-estado')) === 'sem_codigo' && (await contaDe(PENDENTE)).situacao === 'convidado', 'revogar o código mantém a conta aguardando, sem código válido')
  ok((await tabela('evento')).some((e) => e.nome === 'conta.codigo_acesso.revogar' && /revogou o código/.test(e.argumentos_resumo?.texto ?? JSON.stringify(e))), 'revogar vira evento conta.codigo_acesso.revogar')
  await p.locator(`[data-codigo="${PENDENTE}"]`).getByRole('button', { name: 'Cancelar' }).press('Enter')
  await confirmar('Cancelar conta')
  const cancelada = await contaDe(PENDENTE)
  ok(cancelada.situacao === 'desativado' && cancelada.extras.sem_primeiro_acesso === true, 'cancelar desativa e anota que a pessoa nunca entrou')
  const direto = await nucleo(`repos.usuarios.atualizar(dados, { situacao: 'ativo' })`, cancelada.id)
  ok(/primeiro acesso/.test(direto.erro ?? ''), 'o núcleo recusa ativar quem nunca entrou')
  await p.getByRole('button', { name: 'Mostrar desativados' }).click()
  await p.locator(`[data-pessoa="${PENDENTE}"]`).getByRole('button', { name: 'Reativar' }).press('Enter')
  await espera(500)
  ok((await contaDe(PENDENTE)).situacao === 'convidado' && (await p.locator(`[data-codigo="${PENDENTE}"]`).getAttribute('data-estado')) === 'sem_codigo', 'reativar devolve à espera do primeiro acesso, sem código')
  await p.locator(`[data-codigo="${PENDENTE}"]`).getByRole('button', { name: 'Gerar código' }).press('Enter')
  await p.locator('[data-codigo-texto]').waitFor()
  ok((await codigoNaTela()) !== codigoP, 'e o Administrador gera um código novo')
  await fecharCodigo()

  // O mesmo com o convite por e-mail: cancelado e reativado, segue sem ter entrado.
  const EXCONVIDADO = 'ex.convidado@contabilandrade.com.br'
  await p.getByRole('button', { name: 'Convidar' }).first().click()
  await dlg().getByLabel('Nome').fill('Ex Convidado')
  await dlg().getByLabel('E-mail').fill(EXCONVIDADO)
  await dlg().getByRole('radiogroup', { name: 'Vínculo com DP' }).getByRole('radio', { name: 'Execução' }).click()
  await dlg().getByRole('button', { name: 'Enviar convite' }).click()
  await espera(500)
  await p.locator(`[data-convite="${EXCONVIDADO}"]`).getByRole('button', { name: 'Cancelar' }).press('Enter')
  await confirmar('Cancelar convite')
  ok((await contaDe(EXCONVIDADO)).extras?.sem_primeiro_acesso === true, 'convite cancelado anota que a pessoa nunca entrou')
  await p.locator(`[data-pessoa="${EXCONVIDADO}"]`).getByRole('button', { name: 'Reativar' }).press('Enter')
  await espera(500)
  ok((await contaDe(EXCONVIDADO)).situacao === 'convidado' && (await p.locator(`[data-codigo="${EXCONVIDADO}"]`).getAttribute('data-estado')) === 'sem_codigo', 'e reativar não a deixa ativa')

  const admin = (await contaDe('fernanda@contabilandrade.com.br')).id
  const rebaixar = await nucleo(`repos.usuarios.atualizar(dados, { papel: 'colaborador' })`, admin)
  const bloquear = await nucleo(`repos.usuarios.atualizar(dados, { situacao: 'bloqueado' })`, admin)
  ok(/único Administrador/.test(rebaixar.erro ?? '') && /único Administrador/.test(bloquear.erro ?? ''), 'o núcleo não deixa o escritório sem Administrador ativo')
  await p.locator('[data-pessoa="fernanda@contabilandrade.com.br"]').getByRole('button', { name: 'Fernanda Lima' }).click()
  ok((await visivel(/É o único Administrador/)) && !(await dlg().getByRole('button', { name: 'Bloquear' }).count()), 'a ficha do único Administrador não oferece mudar o papel nem bloquear')
  await p.keyboard.press('Escape')
  await espera(300)
  // Com dois Administradores, um bloqueia o outro e consegue desbloquear.
  const joao = (await contaDe('joao@contabilandrade.com.br')).id
  await nucleo(`repos.usuarios.atualizar(dados, { papel: 'administrador' }); repos.usuarios.atualizar(dados, { situacao: 'bloqueado' })`, joao)
  await espera(500)
  await p.locator('[data-pessoa="joao@contabilandrade.com.br"]').getByRole('button', { name: /João/ }).click()
  ok(await dlg().getByRole('button', { name: 'Desbloquear' }).count(), 'Administrador bloqueado continua com "Desbloquear" na ficha')
  await dlg().getByRole('button', { name: 'Desbloquear' }).click()
  await espera(400)
  ok((await contaDe('joao@contabilandrade.com.br')).situacao === 'ativo', 'e desbloqueia')
  await p.keyboard.press('Escape')
  await espera(300)
  await nucleo(`repos.usuarios.atualizar(dados, { papel: 'gestor' })`, joao)

  // Desativar mostra o que está no nome da pessoa e repassa de verdade.
  const bruno = await contaDe('bruno@contabilandrade.com.br')
  const abertas = () => tabela('tarefa').then((l) => l.filter((t) => t.responsavel_id === bruno.id && !['concluida', 'cancelada'].includes(t.status)).length)
  const antes = await abertas()
  await p.locator('[data-pessoa="bruno@contabilandrade.com.br"]').getByRole('button', { name: /Bruno/ }).click()
  await dlg().getByRole('button', { name: 'Desativar' }).click()
  const aviso = await dlg().innerText()
  ok(antes ? aviso.includes(`${antes} tarefa`) : /Não há tarefa aberta|Está no nome de Bruno/.test(aviso), `a ficha conta o que está no nome da pessoa (${antes} tarefas)`)
  await dlg().getByRole('button', { name: 'Desativar', exact: true }).click()
  await espera(600)
  ok((await contaDe('bruno@contabilandrade.com.br')).situacao === 'desativado' && (await abertas()) === 0, 'desativar repassa as tarefas abertas')

  // Membro e Gestor não alcançam as ferramentas do Administrador pelo núcleo.
  for (const [email, papel] of [
    [MEMBRO, 'Membro'],
    ['joao@contabilandrade.com.br', 'Gestor'],
  ]) {
    await sair()
    await senhaDe(email)
    if (await p.locator('[data-segunda-etapa]').count()) {
      await p.getByLabel('Código').fill('123456')
      await p.getByRole('button', { name: 'Confirmar' }).click()
    } else if (await p.getByLabel('Código do app').count()) await configurarApp('Ligar e entrar')
    await espera(1200)
    const chamadas = [
      `await equipe.gerarCodigoAcesso(dados)`,
      `equipe.cancelarContaPendente(dados)`,
      `equipe.revogarCodigoAcesso(dados)`,
      `equipe.redefinirVerificacao(dados)`,
      `await equipe.criarContaComCodigo({ email: 'x@y.com', papel: 'administrador', vinculos: [] })`,
      `equipe.reativarConta(dados)`,
      `equipe.desativarConta(dados, null)`,
      `repos.usuarios.atualizar(dados, { papel: 'administrador' })`,
    ]
    const tentativas = []
    for (const chamada of chamadas) tentativas.push(await nucleo(chamada, (await contaDe(PENDENTE)).id))
    const recusadas = tentativas.filter((r) => /Só o Administrador/.test(r.erro ?? '')).length
    ok((await dentro()) && recusadas === chamadas.length, `${papel} é recusado pelo núcleo nas ferramentas de conta (${recusadas}/${chamadas.length}${recusadas === chamadas.length ? '' : ` · ${tentativas.map((r) => r.erro ?? 'passou').join(' | ')}`})`)
    // Nem a verificação de outra pessoa, pela porta de entrada ou por Minha conta.
    const alvo = await contaDe('fernanda@contabilandrade.com.br')
    const troca = [
      await nucleo(`await equipe.salvarVerificacao(dados.id, dados.codigos, { naEntrada: true })`, { id: alvo.id, codigos: OITO }),
      await nucleo(`await equipe.salvarVerificacao(dados.id, dados.codigos)`, { id: alvo.id, codigos: OITO }),
      await nucleo(`equipe.errouSegundaEtapa(dados)`, alvo.id),
      await nucleo(`equipe.acertouSegundaEtapa(dados)`, alvo.id),
    ]
    ok(troca.every((r) => /Só a própria pessoa/.test(r.erro ?? '')) && JSON.stringify((await contaDe('fernanda@contabilandrade.com.br')).extras) === JSON.stringify(alvo.extras), `${papel} não troca nem gasta a verificação da Administradora`)
  }

  /* ---------- 9. Diretório da equipe ---------- */
  await ir('#/interna/diretorio')
  ok(await existe('h1:has-text("Diretório")'), 'o Membro abre o diretório')
  const cartoes = p.locator('[data-pessoa-diretorio]')
  ok((await cartoes.count()) >= 8, `cartões de quem está ativo (${await cartoes.count()})`)
  ok((await p.locator('[data-pessoa-diretorio="rodrigo@contabilandrade.com.br"], [data-pessoa-diretorio="carla@contabilandrade.com.br"]').count()) === 0 && (await p.locator(`[data-pessoa-diretorio="${VENCIDA}"], [data-pessoa-diretorio="${CONVITE_VENCIDO}"]`).count()) === 0, 'desativados e convidados não aparecem')
  const textoDiretorio = await p.locator('main').innerText()
  ok(!/R\$|custo|salário|avalia|timesheet|exceç|carteira/i.test(textoDiretorio), 'nada de custo-hora, salário, horas ou avaliações')
  ok((await p.locator(`[data-pessoa-diretorio="${MEMBRO}"]`).innerText()).includes('90000-1234'), 'o contato de trabalho aparece')
  await shot('diretorio')
  await p.getByRole('searchbox', { name: 'Buscar no diretório' }).fill('joao')
  await espera(300)
  ok((await cartoes.count()) === 1 && (await visivel('João Pereira')), 'busca sem acento')
  await p.getByRole('searchbox', { name: 'Buscar no diretório' }).fill('zzzz')
  ok(await visivel('Ninguém com esse filtro'), 'busca vazia tem estado')
  await p.getByRole('button', { name: 'Limpar o filtro' }).click()
  await p.getByLabel('Filtrar por setor').selectOption('BPO Financeiro')
  await espera(300)
  ok((await p.locator('[data-pessoa-diretorio="ana@contabilandrade.com.br"]').count()) === 0 && (await p.locator('[data-pessoa-diretorio="marina@contabilandrade.com.br"]').count()) === 1, 'filtro por setor')
  await p.getByLabel('Filtrar por setor').selectOption('')
  await p.locator('[data-pessoa-diretorio="ana@contabilandrade.com.br"]').getByRole('button', { name: 'Mensagem' }).click()
  await espera(900)
  ok((await p.evaluate(() => location.hash)).startsWith('#/interna/conversas'), 'Mensagem abre a conversa com a pessoa')
  await ir('#/inicio/assistente')
  // Pelo teclado: um aviso pode estar por cima do botão flutuante.
  await p.getByRole('button', { name: /^Chat/ }).first().press('Enter')
  await espera(500)
  await p.getByRole('tab', { name: /Equipe/ }).or(p.getByRole('button', { name: 'Equipe', exact: true })).first().click()
  await espera(400)
  await p.screenshot({ path: `${out}/s09c-chat.png` })
  // Primeiro uso do chat: o aviso de que mensagens não se apagam.
  const entendi = p.getByRole('button', { name: 'Entendi' })
  if (await entendi.count()) await entendi.click()
  await p.getByRole('button', { name: 'Diretório', exact: true }).press('Enter')
  await espera(800)
  ok((await p.evaluate(() => location.hash)).startsWith('#/interna/diretorio'), 'o Chat tem a porta do diretório')

  /* ---------- 10. O convite por e-mail continua ---------- */
  await sair()
  await entrarAdmin()
  await ir('#/config/usuarios')
  await p.getByRole('button', { name: 'Convidar' }).first().click()
  await dlg().getByLabel('Nome').fill('Sofia Convite')
  await dlg().getByLabel('E-mail').fill('sofia@contabilandrade.com.br')
  await dlg().getByRole('radio', { name: 'Gestor', exact: true }).click()
  await dlg().getByRole('radiogroup', { name: 'Vínculo com DP' }).getByRole('radio', { name: 'Gestão' }).click()
  await dlg().getByRole('button', { name: 'Enviar convite' }).click()
  await espera(600)
  ok(await p.locator('[data-convite="sofia@contabilandrade.com.br"]').count(), 'convite por e-mail fica aguardando')
  ok((await p.locator('[data-codigo="sofia@contabilandrade.com.br"]').count()) === 0, 'sem linha repetida na lista')
  await shot('equipe')
  await sair()
  await p.getByRole('button', { name: /Sofia Convite/ }).click()
  await p.getByRole('button', { name: 'Continuar' }).click()
  await p.getByLabel('Senha', { exact: true }).fill('senha-segura-9')
  await p.getByLabel('Repita a senha').fill('senha-segura-9')
  await p.getByRole('button', { name: 'Continuar' }).click()
  ok((await p.locator('[data-verificacao-obrigatoria]').count()) === 1, 'no convite de Gestor a verificação também é obrigatória')
  await configurarApp('Continuar')
  await termo()
  ok(await dentro(), 'aceitar o convite entra')
  ok((await contaDe('sofia@contabilandrade.com.br')).segundo_fator && (await eventos()).includes('conta.convite.aceitar'), 'convite aceito com a verificação ligada')

  /* ---------- 10b. Defesas do núcleo ---------- */
  const id = async (email) => (await contaDe(email)).id
  const FERNANDA = 'fernanda@contabilandrade.com.br'
  const PARADA = 'parada@contabilandrade.com.br'
  const GIL = 'gil.convite@contabilandrade.com.br'

  // Sem sessão (a tela de entrada).
  await sair()
  const fern = await contaDe(FERNANDA)
  const naPorta = await nucleo(`await equipe.salvarVerificacao(dados.id, dados.codigos, { naEntrada: true })`, { id: fern.id, codigos: OITO })
  ok(/Minha conta/.test(naPorta.erro ?? '') && JSON.stringify((await contaDe(FERNANDA)).extras) === JSON.stringify(fern.extras), 'a porta de entrada não troca a verificação já ligada')
  const inativa = await nucleo(`await equipe.salvarVerificacao(dados.id, dados.codigos, { naEntrada: true })`, { id: await id(VENCIDA), codigos: OITO })
  ok(/Minha conta/.test(inativa.erro ?? ''), 'nem liga a verificação em conta que não está ativa')
  const vazios = await nucleo(`await equipe.salvarVerificacao(dados, [], { naEntrada: true })`, await id(MEMBRO))
  const vaziosConvite = await nucleo(`await equipe.aceitarConvite(dados, { nome: 'X', codigosRecuperacao: [] })`, await id(CONVITE_VENCIDO))
  ok(/Faltam os códigos/.test(vazios.erro ?? '') && /Faltam os códigos/.test(vaziosConvite.erro ?? '') && !(await contaDe(MEMBRO)).segundo_fator, 'lista de códigos vazia não liga a verificação')
  const vencido = await nucleo(`await equipe.aceitarConvite(dados.id, { nome: 'X', codigosRecuperacao: dados.codigos })`, { id: await id(CONVITE_VENCIDO), codigos: OITO })
  ok(/venceu/.test(vencido.erro ?? '') && (await contaDe(CONVITE_VENCIDO)).situacao === 'convidado', 'o núcleo recusa o convite vencido')
  await p.goto(`${base}#/?convite=${encodeURIComponent('ninguem@contabilandrade.com.br')}`)
  await p.reload()
  await espera(1200)
  ok((await existe('[data-primeiro-acesso="0"]')) && (await p.getByLabel('E-mail').inputValue()) === 'ninguem@contabilandrade.com.br', 'link de convite para e-mail sem conta mostra a mesma tela')

  // Como Administradora.
  await p.goto(base)
  await p.reload()
  await espera(1200)
  await entrarAdmin()
  await ir('#/config/usuarios')
  const desligar = await nucleo(`equipe.desligarVerificacao(dados)`, fern.id)
  ok(/obrigatória/.test(desligar.erro ?? '') && (await contaDe(FERNANDA)).segundo_fator, 'o núcleo não desliga a verificação obrigatória')
  const portas = []
  for (const chamada of [
    `equipe.desativarConta(dados, null)`,
    `repos.usuarios.reverter({ ...repos.usuarios.obter(dados), papel: 'colaborador' })`,
    `repos.usuarios.mover(dados, 'situacao', 'bloqueado')`,
    `repos.usuarios.arquivar(dados)`,
    `repos.usuarios.desfazerCriacao(dados)`,
  ])
    portas.push(await nucleo(chamada, fern.id))
  const intacta = await contaDe(FERNANDA)
  ok(portas.every((r) => /único Administrador/.test(r.erro ?? '')) && intacta.situacao === 'ativo' && intacta.papel === 'administrador' && !intacta.arquivado_em, `nenhuma porta tira o último Administrador (${portas.map((r) => (r.erro ? 'recusou' : 'passou')).join(', ')})`)

  await nucleo(`await equipe.criarContaComCodigo({ email: 'adm.pendente@contabilandrade.com.br', papel: 'administrador', vinculos: [] })`)
  await p.locator('[data-codigo="adm.pendente@contabilandrade.com.br"]').getByRole('button', { name: 'adm.pendente@contabilandrade.com.br' }).click()
  await p.locator('[data-cartao-codigo]').waitFor()
  ok(!/É o único Administrador/.test(await dlg().innerText()), 'Administrador que ainda não entrou não é tratado como o único')
  await p.keyboard.press('Escape')
  await espera(300)

  const codigoX = await criarComCodigo(PARADA)
  await dlg().getByRole('button', { name: 'Fechar', exact: true }).click()
  ok(await visivel('Fechar o código?'), 'o X da janela do código também pergunta')
  await dlg().getByRole('button', { name: 'Fechar o código' }).click()
  await espera(400)
  const parada = await id(PARADA)
  const gerado = () => tabela('convite').then((l) => l.filter((c) => c.destino === PARADA && c.extras?.forma === 'codigo'))
  ok((await gerado()).every((c) => c.extras.gerado_em.startsWith('2026-11-18')), 'a geração do código usa o dia da demonstração')
  // Desativada por fora do "Cancelar" e reativada: o código antigo não volta a valer.
  await nucleo(`repos.usuarios.atualizar(dados, { situacao: 'desativado' }); equipe.reativarConta(dados)`, parada)
  ok((await contaDe(PARADA)).situacao === 'convidado' && (await gerado()).every((c) => c.recusado_em), 'reativar recusa o código que estava aberto')

  // Espera por tentativas na lista: sai sozinha.
  await nucleo(`await equipe.gerarCodigoAcesso(dados)`, parada)
  await nucleo(`banco.transacao((tx) => { const c = equipe.codigoVigente(tx.ler('convite'), dados); tx.gravar('convite', { ...c, extras: { ...c.extras, bloqueado_ate: new Date(Date.now() + 3000).toISOString() } }) })`, PARADA)
  const situacaoNaLista = () => p.locator(`[data-codigo="${PARADA}"]`).getAttribute('data-estado')
  ok((await situacaoNaLista()) === 'bloqueado', 'a lista mostra a espera')
  await espera(3800)
  ok((await situacaoNaLista()) === 'aguardando', 'e ela sai sozinha no fim do prazo')

  // Segunda etapa parada: aparece na ficha, o acerto não encurta e redefinir libera.
  const sofia = await id('sofia@contabilandrade.com.br')
  const parar = (ms) => nucleo(`banco.transacao((tx) => { const u = tx.obter('usuario', dados.id); tx.gravar('usuario', { ...u, extras: { ...u.extras, segunda_etapa: { tentativas: 0, bloqueada_ate: new Date(Date.now() + dados.ms).toISOString() } } }) })`, { id: sofia, ms })
  await parar(3000)
  await ir('#/config/usuarios')
  await p.locator('[data-pessoa="sofia@contabilandrade.com.br"]').getByRole('button', { name: 'Sofia Convite' }).click()
  ok(await existe('[data-parada]', 2000), 'a ficha mostra quem está parado na segunda etapa')
  await p.locator('[data-parada]').waitFor({ state: 'detached', timeout: 6000 }).catch(() => {})
  ok((await p.locator('[data-parada]').count()) === 0, 'e o aviso sai no fim do prazo')
  await p.keyboard.press('Escape')
  await espera(300)
  await parar(10 * 60_000)
  ok(!!(await contaDe('sofia@contabilandrade.com.br')).extras.segunda_etapa?.bloqueada_ate, 'a espera está gravada antes de redefinir')
  await nucleo(`equipe.redefinirVerificacao(dados)`, sofia)
  ok(!(await contaDe('sofia@contabilandrade.com.br')).extras.segunda_etapa, 'redefinir a verificação libera a espera')

  // Desativar: só quem atende um dos setores, e o que não tem destino fica sem responsável.
  const rafael = await contaDe('rafael@contabilandrade.com.br')
  const joaoId = await id('joao@contabilandrade.com.br')
  await nucleo(`banco.transacao((tx) => { const ab = tx.ler('tarefa').filter((t) => !t.arquivado_em && !['concluida', 'cancelada'].includes(t.status)); const [f, n] = ab; for (const [t, setor] of [[f, 'fiscal'], [n, 'notas']]) tx.gravar('tarefa', { ...t, setor_id: setor, responsavel_tipo: 'usuario', responsavel_id: dados, extras: { ...t.extras, responsavel_tipo_tela: 'pessoa', responsavel_nome: 'Rafael Nunes' } }) })`, rafael.id)
  const doRafael = (await tabela('tarefa')).filter((t) => t.responsavel_id === rafael.id && !t.arquivado_em && !['concluida', 'cancelada'].includes(t.status))
  const atendeJoao = (await tabela('vinculo_setor')).filter((v) => v.usuario_id === joaoId && !v.vigente_ate).map((v) => v.setor_id)
  const semDestino = doRafael.filter((t) => !atendeJoao.includes(t.setor_id))
  await ir('#/config/usuarios')
  await p.locator('[data-pessoa="rafael@contabilandrade.com.br"]').getByRole('button', { name: /Rafael/ }).click()
  await dlg().getByRole('button', { name: 'Desativar' }).click()
  const opcoes = await dlg().getByLabel('Repassar para').locator('option').allTextContents()
  ok(opcoes.includes('João Pereira') && !opcoes.includes('Ana Souza'), `o repasse só oferece quem atende um dos setores (${opcoes.join(', ')})`)
  await dlg().getByLabel('Repassar para').selectOption({ label: 'João Pereira' })
  await espera(300)
  ok(semDestino.length > 0 && (await p.locator('[data-sem-destino]').innerText()).includes(`${semDestino.length} tarefa`), `a ficha diz quantas ficam sem responsável (${semDestino.length})`)
  await shot('desativar-sem-destino')
  await dlg().getByRole('button', { name: 'Desativar', exact: true }).click()
  await espera(600)
  const depois = await tabela('tarefa')
  ok(
    doRafael.length > semDestino.length &&
      doRafael.every((t) => {
        const n = depois.find((x) => x.id === t.id)
        return atendeJoao.includes(t.setor_id) ? n.responsavel_id === joaoId : !n.responsavel_id && !n.responsavel_tipo
      }),
    `as do setor do destino passaram para ele; as outras ficaram sem responsável (${doRafael.length - semDestino.length} e ${semDestino.length})`,
  )

  // Código revogado ou cancelado, digitado na entrada; a contagem é igual com e sem conta.
  const codigoR = (await nucleo(`return (await equipe.gerarCodigoAcesso(dados)).codigo`, parada)).ok
  await nucleo(`equipe.revogarCodigoAcesso(dados)`, parada)
  await sair()
  await abrirPrimeiroAcesso()
  ok((await tentarCodigo(PARADA, codigoR)) === 'CODIGO_INVALIDO' && (await tentarCodigo(PARADA, codigoX)) === 'CODIGO_INVALIDO', 'código revogado não vale na entrada')
  await p.goto(base)
  await p.reload()
  await espera(1200)
  await entrarAdmin()
  const codigoC = (await nucleo(`return (await equipe.gerarCodigoAcesso(dados)).codigo`, parada)).ok
  await sair()
  await abrirPrimeiroAcesso()
  const NINGUEM = 'sem.conta@contabilandrade.com.br'
  await tentarCodigo(PARADA, 'CCCC-CCCC-CCCC')
  await tentarCodigo(NINGUEM, 'CCCC-CCCC-CCCC')
  await p.goto(base)
  await p.reload()
  await espera(1200)
  await abrirPrimeiroAcesso()
  await tentarCodigo(PARADA, 'CCCC-CCCC-CCCC')
  const comConta = await p.locator('[data-recusa]').innerText()
  await tentarCodigo(NINGUEM, 'CCCC-CCCC-CCCC')
  const semContaTexto = await p.locator('[data-recusa]').innerText()
  ok(/Restam 3/.test(comConta) && comConta === semContaTexto, 'depois de recarregar, a contagem é igual com e sem conta')
  await p.goto(base)
  await p.reload()
  await espera(1200)
  await entrarAdmin()
  await nucleo(`equipe.cancelarContaPendente(dados)`, parada)
  await sair()
  await senhaDe(PARADA)
  ok(await visivel(/E-mail ou senha não conferem/), 'conta cancelada antes do primeiro acesso não diz que foi desativada')
  await abrirPrimeiroAcesso()
  ok((await tentarCodigo(PARADA, codigoC)) === 'CODIGO_INVALIDO', 'código de conta cancelada não vale na entrada')

  // Convite de Gestor sem a segunda etapa.
  await p.goto(base)
  await p.reload()
  await espera(1200)
  await entrarAdmin()
  await ir('#/config/usuarios')
  await p.getByRole('button', { name: 'Convidar' }).first().click()
  await dlg().getByLabel('Nome').fill('Gil Convite')
  await dlg().getByLabel('E-mail').fill(GIL)
  await dlg().getByRole('radio', { name: 'Gestor', exact: true }).click()
  await dlg().getByRole('radiogroup', { name: 'Vínculo com DP' }).getByRole('radio', { name: 'Gestão' }).click()
  await dlg().getByRole('button', { name: 'Enviar convite' }).click()
  await espera(600)
  await sair()
  // Sem sessão, o acerto não encurta a espera de quem está parado.
  await parar(10 * 60_000)
  await nucleo(`equipe.acertouSegundaEtapa(dados)`, sofia)
  ok(!!(await contaDe('sofia@contabilandrade.com.br')).extras.segunda_etapa?.bloqueada_ate, 'o acerto não encurta a espera')
  const gil = await nucleo(`await equipe.aceitarConvite(dados, { nome: 'Gil', codigosRecuperacao: null })`, await id(GIL))
  ok(/duas etapas é obrigatória/.test(gil.erro ?? '') && (await contaDe(GIL)).situacao === 'convidado', 'o núcleo recusa o convite de Gestor sem a segunda etapa')

  /* ---------- 11. Celular e escuro ---------- */
  const cel = await b.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', deviceScaleFactor: 2, hasTouch: true })
  const m = await cel.newPage()
  m.on('pageerror', (e) => erros.push(e.message))
  const semSobra = async (nome) => {
    const sobra = await m.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ok(sobra <= 0, `390 px sem rolagem lateral: ${nome} (${sobra})`)
    await m.screenshot({ path: `${out}/s09c-cel-${nome}.png` })
  }
  await m.goto(base)
  await m.waitForTimeout(1500)
  await m.getByRole('button', { name: 'Primeiro acesso com código' }).click()
  await m.getByLabel('E-mail').fill('ninguem@contabilandrade.com.br')
  await m.getByRole('textbox', { name: 'Código de acesso' }).fill('abcdefghjkmn')
  await m.getByRole('button', { name: 'Continuar' }).click()
  await m.waitForTimeout(600)
  await semSobra('primeiro-acesso')
  await m.goto(base)
  await m.reload()
  await m.waitForTimeout(1500)
  await m.getByRole('button', { name: /Fernanda Lima/ }).first().click()
  await m.getByRole('button', { name: 'Entrar', exact: true }).click()
  await m.getByLabel('Código').fill('123456')
  await m.keyboard.press('Enter')
  await m.waitForTimeout(900)
  await m.goto(base + '#/config/usuarios')
  await m.waitForTimeout(900)
  // No celular, Configurações é só para conferir (regra que já existia).
  ok(await m.getByText('Edite no computador.').count(), 'no celular a Equipe é só para conferir')
  await semSobra('equipe')
  // O que é só leitura continua respondendo ao toque.
  await m.getByRole('button', { name: 'Mostrar desativados' }).tap()
  ok(await m.getByRole('button', { name: 'Esconder desativados' }).count(), 'no celular, mostrar desativados responde')
  await m.getByRole('button', { name: 'O que vê' }).first().tap()
  await m.getByRole('dialog').waitFor({ timeout: 4000 }).catch(() => {})
  ok((await m.getByRole('dialog').count()) === 1, 'no celular, "O que vê" abre')
  await m.keyboard.press('Escape')
  // A lista com muita gente (cenários do Lab): 50 e 200 pessoas.
  for (const n of [50, 200]) {
    const grande = await b.newContext({ viewport: { width: 1440, height: 900 } })
    const g = await grande.newPage()
    g.on('pageerror', (e) => erros.push(e.message))
    await g.addInitScript(() => {
      const guardar = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) {
        if (!String(k).startsWith('heild:banco:esc-cenario:')) guardar.call(this, k, v)
      }
    })
    await entrar(g, base, { escritorio: `esc-cenario:i${n}`, pessoa: /Fernanda ?Lima/ })
    await g.goto(base + '#/config/usuarios')
    await g.locator('[data-bloco="pessoas"]').waitFor()
    await g.waitForTimeout(800)
    const cabecalho = await g.locator('main').innerText()
    const linhas = await g.locator('[data-pessoa]').count()
    ok(cabecalho.includes(`${n} ativos · o plano inclui 15`) && linhas === Math.min(n, 50), `Equipe com ${n} pessoas: cabeçalho certo e ${linhas} linhas por vez`)
    const sobra = await g.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ok(sobra <= 0, `com ${n} pessoas, sem rolagem lateral`)
    await g.screenshot({ path: `${out}/s09c-equipe-${n}.png` })
    await grande.close()
  }
  await m.goto(base + '#/interna/diretorio')
  await m.waitForTimeout(900)
  await semSobra('diretorio')

  // Tablet com toque: a área do bloco da pessoa (não só o nome) abre a ficha.
  const tab = await b.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true })
  const t = await tab.newPage()
  t.on('pageerror', (e) => erros.push(e.message))
  await t.goto(base)
  await t.waitForTimeout(1500)
  await t.getByRole('button', { name: /Fernanda Lima/ }).first().click()
  await t.getByRole('button', { name: 'Entrar', exact: true }).click()
  await t.getByLabel('Código').fill('123456')
  await t.keyboard.press('Enter')
  await t.waitForTimeout(900)
  await t.goto(base + '#/config/usuarios')
  await t.waitForTimeout(900)
  await t.getByText(/Contábil \(gestão\), Fiscal/).tap({ force: true })
  await t.waitForTimeout(600)
  ok((await t.locator('[data-ficha-pessoa="joao@contabilandrade.com.br"]').count()) === 1, 'no toque, tocar no bloco da pessoa abre a ficha')

  ok(erros.length === 0, `sem erros no console (${erros.slice(0, 3).join(' | ')})`)
  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo')
  await b.close()
  process.exit(falhas ? 1 : 0)
})()

// O que o cartão mostra é o que chega ao cliente. Para cada ação que manda
// (lib/acoes-cartao.cjs, a mesma lista da regra de build), põe um cartão no banco,
// abre a central, lê a prévia, aprova e compara com as mensagens que entraram nas
// conversas: destinatário, canal, texto, assunto, cobrança e anexos. Prova também que
// sem endereço não sai, que recusar não manda, e que o sino, os avisos do Início e o
// Painel levam ao cartão em vez de aprovar. E, para os envios diretos
// (lib/envios-diretos.cjs), que a confirmação mostra o que sai e que cancelar não manda.
// Uso: app servido em URL_APP (padrão http://localhost:6100/) e
//      node scripts/ao-cliente.cjs <pasta-das-capturas> [--so=dp.termo,lote,...]
const { chromium } = require('playwright')
const { entrar } = require('./lib/entrar.cjs')
const { esperasDe } = require('./lib/esperas.cjs')
const { MANDA } = require('./lib/acoes-cartao.cjs')
const { ENVIO_DIRETO } = require('./lib/envios-diretos.cjs')

const out = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '.'
const base = process.env.URL_APP || 'http://localhost:6100/'
const so = (process.argv.find((a) => a.startsWith('--so=')) || '').slice(5).split(',').filter(Boolean)
const T = 'heild:banco:esc-andrade:'
const METAL = { clienteId: 'c1', cliente: 'Metalúrgica Andrade Ltda' }
const PADARIA = { clienteId: 'c2', cliente: 'Padaria Pão Quente ME' }
let falhas = 0

/* ---------- Os cartões, como cada módulo os grava ---------- */

const s02 = (argumentos, telas) => ({ id: 's02-prova', linha: { argumentos, extras: { setor: argumentos.setor ?? 'fiscal' } }, telas })
const s03 = (acao, dados, setor = 'fiscal', de = METAL) => ({ id: 's03-prova', telas: { 's03:cartao:s03-prova': { acao, ...de, setor, dados, cartao: { tipo: 'aprovacao', id: 's03-prova', resumo: acao } } }, chat: setor })
const s04 = (acao, setor, dados, telas) => ({ id: 's04-prova', linha: { argumentos: {}, extras: { acao, setor, cliente_id: 'c1', dados } }, telas })
const s07 = (argumentos) => ({ id: 's07-prova', linha: { argumentos, extras: { s07: true, alcada: 'administrador', setor: 'financeiro_escritorio' } } })
const s10 = (p, setor = 'dp') => ({ id: 's10-prova', telas: { 's10:cartoes': { 's10-prova': { clienteId: 'c1', clienteNome: METAL.cliente, ...p } } }, chat: setor })
const pronto = (id, setor) => ({ id, chat: setor })
const guiasMetal = { nomes: ['ISS 10-2026.pdf', 'PIS-COFINS 10-2026.pdf'], competencia: '10/2026', lista: 'ISS R$ 4.812,40, PIS/COFINS R$ 7.215,90', guias: ['g1', 'g2'] }

const CARTOES = {
  'fiscal.guia.enviar': s03('fiscal.guia.enviar', guiasMetal),
  'fiscal.guia.cobrar': s03('fiscal.guia.cobrar', { tributo: 'DAS', valor: 1390, vencimento: '2026-11-20', vencida: false }, 'fiscal', PADARIA),
  'fiscal.resumo.enviar': s03('fiscal.resumo.enviar', { texto: 'Outubro fechou com R$ 12.028,30 de impostos.\n\nO maior foi o PIS/COFINS.' }),
  'contabil.perguntar': s03('contabil.perguntar', { texto: 'Oi, Marcos! O PIX de R$ 3.200,00 em 12/10 foi compra de quê?', itens: [] }, 'contabil'),
  'contabil.cobrar': s03('contabil.cobrar', { texto: 'Oi, Marcos! Faltam o extrato do Itaú e o contrato de leasing.', itens: [] }, 'contabil'),
  'contabil.relatorio.enviar': s03('contabil.relatorio.enviar', { nome: 'Balancete 10-2026' }, 'contabil'),
  'contabil.declaracao.enviar': s03('contabil.declaracao.enviar', { nome: 'Declaração de faturamento', assinado: true }, 'contabil'),
  'consultoria.parecer.enviar': s03('consultoria.parecer.enviar', { titulo: 'Posso distribuir lucros este mês?' }, 'consultor'),
  'consultoria.estudo.enviar': s03('consultoria.estudo.enviar', { titulo: 'Simples ou presumido em 2027' }, 'consultor'),
  'acao.aba › Enviar guias ao cliente': s02({ tipo: 'acao.aba', rotulo: 'Enviar guias ao cliente', clientes: [METAL.cliente, PADARIA.cliente], setor: 'fiscal' }),
  'acao.aba › Revisar e enviar parecer': s02({ tipo: 'acao.aba', rotulo: 'Revisar e enviar parecer', clientes: [METAL.cliente], setor: 'consultor' }, { 's03:consultoria:c1': { novas: [{ id: 'q-prova', pergunta: 'Preciso de nota para vender o caminhão?', status: 'revisada' }] } }),
  'contrato.enviar_assinatura': s02({ tipo: 'contrato.enviar_assinatura', contratoId: 'ct-c1', ...METAL, setor: 'societario' }),
  'societario.regua_certificados': s02({ tipo: 'societario.regua_certificados', ids: ['cr-c1-0', 'cr-c2-0', 'cr-c3-0', 'cr-c4-0', 'cr-c5-0'], setor: 'societario' }),
  'societario.pedir_acessos_lote': s02({ tipo: 'societario.pedir_acessos_lote', ids: ['ac-c1-0', 'ac-c2-0'], setor: 'societario' }),
  'obrigacoes.cobrar_lote': s02({ tipo: 'obrigacoes.cobrar_lote', itens: [{ id: 't1', cliente: METAL.cliente, setor: 'fiscal', falta: 'notas de serviço de outubro' }, { id: 't2', cliente: METAL.cliente, setor: 'fiscal', falta: 'extrato do cartão' }, { id: 't3', cliente: PADARIA.cliente, setor: 'fiscal', falta: 'receita do mês' }] }),
  'documento.enviar_cliente': s02({ tipo: 'documento.enviar_cliente', docId: 'doc8', nome: 'Balancete 09-2026.pdf', cliente: METAL.cliente, canal: 'whatsapp', setor: 'contabil' }),
  'dp.contrato': s04('dp.contrato', 'dp', { cliente: 'c1', admissao: 'ad1' }),
  'dp.pacote': s04('dp.pacote', 'dp', { cliente: 'c1' }),
  'dp.simulado': s04('dp.simulado', 'dp', { cliente: 'c1', simulado: 'sm2' }),
  'dp.termo': s04('dp.termo', 'dp', { cliente: 'c1', termo: 'tm1' }),
  'notas.orientar_autxml': s02({ tipo: 'notas.orientar_autxml', clienteId: 'c1', setor: 'notas' }),
  'notas.emitir_rascunho': s02({ tipo: 'notas.emitir_rascunho', clienteId: 'c1', emissaoId: 'x', tomador: 'Construtora Vale', valor: 'R$ 18.400,00', setor: 'notas' }),
  'trilha.dossie': s04('trilha.dossie', 'societario', { cliente: 'c1' }, { 's04:trilha:saida:c1': { saida: { motivo: 'troca', data: '2026-11-30', corte: '2026-11', aviso: '', sucessor: 'Contábil Paulista', sucessor_email: 'entrada@contabilpaulista.example' }, dossie: { manifesto: [{ arquivo: 'Fiscal 2021-2026.zip' }, { arquivo: 'Folha 2021-2026.zip' }] }, etapas: [], itens: [] } }),
  lote: { ...pronto('fik1', 'financeiro_escritorio') },
  emitir_avulsa: s07({ tipo: 'emitir_avulsa', cliente_id: 'c6', avulsos: ['sa-irpf'], despesas: [], vencimento: '2026-11-28' }),
  substituir_cobranca: s07({ tipo: 'substituir_cobranca', cobranca_id: 'cb-c1-11', motivo: 'valor', valor: 9000, vencimento: '2026-11-30' }),
  acordo: s07({ tipo: 'acordo', cobranca_id: 'cb-c3-11', parcelas: 3, desconto: 5, primeira: '2026-11-25' }),
  regua_firme: s07({ tipo: 'regua_firme', cobranca_id: 'cb-c3-11' }),
  aviso_formal: s07({ tipo: 'aviso_formal', cobranca_id: 'cb-c3-11' }),
  pausa_parcial: s07({ tipo: 'pausa_parcial', cobranca_id: 'cb-c3-11' }),
  aditivo_assinatura: s07({ tipo: 'aditivo_assinatura', contrato_id: 'ch-c1', resumo: 'Entra o BPO financeiro por R$ 1.800,00 por mês' }),
  reajuste: s07({ tipo: 'reajuste', competencia: '2027-01', indice: 'IPCA, 12 meses', percentual: 4.6, contratos: ['c1', 'c2', 'c3', 'c4', 'c5'].map((c) => ({ id: `ch-${c}`, percentual: 4.6 })), canal: 'e-mail' }),
  propor_avulso: s07({ tipo: 'propor_avulso', avulso_id: 'sa-certificado' }),
  's10.reenvio': s10({ tipo: 'reenvio', docId: 'doc8', docNome: 'Balancete 09-2026.pdf', canal: 'whatsapp', contato: 'Marcos Andrade' }, 'gestao_atendimento'),
  's10.simulado': s10({ tipo: 'simulado', tarefaId: 't1', empregado: 'Diego Rocha', tipoRescisao: 'sem justa causa', data: '2026-12-10', contato: 'Helena Andrade' }),
  's10.declaracao': s10({ tipo: 'declaracao', tarefaId: 't1', finalidade: 'banco', periodo: '11/2025 a 10/2026', receita: 1840000, contato: 'Marcos Andrade' }, 'contabil'),
  's10.termo': s10({ tipo: 'termo', titulo: 'Ciência do prazo do FGTS', texto: 'Declaro que recebi a orientação sobre o prazo do FGTS Digital.', contato: 'Helena Andrade' }),
  's10.resposta': s10({ tipo: 'resposta', conversa: 'cv8', setor: 'dp', texto: 'Oi, Helena! O 13º sai em duas parcelas: 30/11 e 20/12.', contato: 'Helena Andrade' }, 'gestao_atendimento'),
  's09-envio-…': { id: 's09-envio-doc8', telas: { 's09:envio:s09-envio-doc8': { para: 'Marcos Andrade', setor: 'contabil' } }, chat: 'contabil' },
  's09-campanha-…': { id: 's09-campanha-1', telas: { 's09:envio:s09-campanha-1': { clientes: ['c1', 'c2', 'c3', 'c4', 'c5'] } }, chat: 'societario' },
  's08a-convite-…': { id: 's08a-convite-1', telas: { 's08a:cartoes': { 's08a-convite-1': { perfilId: 'bp-c2', clienteId: 'c2' } } }, convites: [{ nome: 'João Batista', papel: 'Sócio', alcada: 15000, reforcada: true, situacao: 'preparado' }], chat: 'bpo_financeiro' },
  k3: pronto('k3', 'fiscal'),
  sk2: pronto('sk2', 'societario'),
  fik1: pronto('fik1', 'financeiro_escritorio'),
  'sim-fin1': pronto('sim-fin1', 'financeiro_escritorio'),
  'sim-fis1': pronto('sim-fis1', 'fiscal'),
  'sim-dp1': pronto('sim-dp1', 'dp'),
  'sim-pix': pronto('sim-pix', 'gestao_atendimento'),
  'sim-docs': pronto('sim-docs', 'gestao_atendimento'),
}
// Chegam como aviso no app, com o documento ao lado; não abrem conversa.
const NO_APP = ['s10.declaracao', 's10.termo']

/** Põe o cartão no banco do navegador, como o módulo dele faria. */
const plantar = async (p, c) => {
  // Numa página parada da mesma origem: ao sair, o app grava o que tem na memória e passaria por cima.
  await p.goto(base + 'favicon.svg')
  await p.evaluate(
    ({ T, c }) => {
      const ler = (t) => JSON.parse(localStorage.getItem(T + t) ?? '[]')
      const gravar = (t, v) => localStorage.setItem(T + t, JSON.stringify(v))
      const comum = { escritorio_id: 'esc-andrade', criado_em: '2026-11-18T12:00:00.000Z', atualizado_em: '2026-11-18T12:00:00.000Z' }
      if (c.linha) gravar('cartao_aprovacao', [...ler('cartao_aprovacao'), { id: c.id, ferramenta: 'aprovacao.decidir', resumo_humano: 'Cartão da prova', pedido_por_tipo: 'integrante', pedido_por_id: 'geral', pode_aprovar: [], status: 'pendente', expira_em: null, ...comum, ...c.linha }])
      const telas = ler('registro_tela')
      for (const [id, valor] of Object.entries(c.telas ?? {})) telas.push({ id, valor, ...comum })
      gravar('registro_tela', telas)
      if (c.convites) gravar('bpo_perfil', ler('bpo_perfil').map((b) => (b.id === 'bp-c2' ? { ...b, extras: { ...b.extras, s08a: { ...b.extras?.s08a, convites: c.convites } } } : b)))
      if (c.semEndereco) gravar('conversa', ler('conversa').filter((x) => x.cliente_id !== c.semEndereco))
      if (c.semEndereco) gravar('cliente', ler('cliente').map((x) => (x.id === c.semEndereco ? { ...x, extras: { ...x.extras, ficha: { id: c.semEndereco, contatos: [{ id: 'ct-rita', nome: 'Rita Campos', papel: 'financeiro', assuntos: ['guias'] }], responsaveis: {}, conversas: {} } } } : x)))
      if (c.chat) {
        const msgs = ler('mensagem_integrante')
        const m = { id: 'm-prova', autor: { tipo: 'integrante', setor: 'geral' }, hora: '09:00', texto: 'Cartão da prova.', cartoes: [{ tipo: 'aprovacao', id: c.id, resumo: 'Cartão da prova', argumentos: [] }] }
        gravar('mensagem_integrante', [...msgs, { id: m.id, ordem: 9999, sessao_chave: 'time:i-geral', autor_tipo: 'integrante', autor_id: 'geral', corpo: m.texto, extras: { mensagem: m }, ...comum }])
      }
    },
    { T, c },
  )
}

/* ---------- Os envios diretos, pela tela ---------- */

const clicar = (nome, em = (p) => p) => async (p) => em(p).getByRole('button', typeof nome === 'string' ? { name: nome, exact: true } : { name: nome }).first().click()
const noTopo = (p) => p.getByRole('dialog').last()
/** Abre o menu de ações e escolhe o item. */
const noMenu = (menu, item) => async (p) => {
  await clicar(menu)(p)
  await p.getByRole('menuitem', { name: item }).first().click()
}
const rotulo = (nome, valor) => async (p) => {
  const campo = noTopo(p).getByLabel(nome).first()
  if ((await campo.evaluate((x) => x.tagName)) === 'SELECT') await campo.selectOption(valor)
  else await campo.fill(valor)
}
/** Muda linhas de uma tabela com o app parado, para a ação existir na tela. */
const mudar = (tabela, id, patch) => async (p) => {
  const rota = p.url()
  await p.goto(base + 'favicon.svg')
  await p.evaluate(([chave, id, patch]) => {
    const junta = (a, b) => (b && typeof b === 'object' && !Array.isArray(b) && a && typeof a === 'object' ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, k in b ? junta(a[k], b[k]) : a[k]])) : b)
    const xs = JSON.parse(localStorage.getItem(chave) ?? '[]')
    if (!xs.some((x) => x.id === id)) throw new Error(`sem ${id} em ${chave}`)
    localStorage.setItem(chave, JSON.stringify(xs.map((x) => (x.id === id ? junta(x, patch) : x))))
  }, [T + tabela, id, patch])
  await p.goto(rota)
  await p.waitForTimeout(1500)
}
/** Abre o endereço de novo, do zero: o que estava aberto fecha e o parâmetro vale outra vez. */
const abrirEm = (rota) => async (p) => {
  await p.goto(base + 'favicon.svg')
  await p.goto(base + rota)
  await p.waitForTimeout(1500)
}
const naVisao = (nome) => async (p) => p.getByRole('radio', { name: nome }).first().click()
const naAba = (nome) => async (p) => p.getByRole('tab', { name: nome }).first().click()
/** Entra no contexto de um contratante e na aba dele. */
const contratante = (valor, aba) => async (p) => {
  await naVisao('Contratantes')(p)
  await p.waitForTimeout(500)
  await p.getByLabel('Contexto do BPO entre escritórios').selectOption(valor)
  await p.waitForTimeout(700)
  await naAba(new RegExp(`^${aba}`))(p)
}
/** Abre a ficha do lead e informa o WhatsApp dele, se faltar. */
const lead = (nome) => async (p) => {
  await clicar(new RegExp(`^${nome}`))(p)
  await p.waitForTimeout(600)
}
const ZAP = '+55 11 98888-0101'
const comZap = (nome) => async (p) => {
  await lead(nome)(p)
  await clicar(/^WhatsApp/, noTopo)(p)
  await p.waitForTimeout(300)
  await p.keyboard.type(ZAP)
  await p.keyboard.press('Enter')
  await p.waitForTimeout(500)
  await p.keyboard.press('Escape')
  await p.waitForTimeout(500)
}
/**
 * id: rota; `antes`, o que a tela precisa ter, uma vez só; `passos`, o caminho até a mensagem
 * aparecer; `botao`, o que manda; `raiz`, onde ela aparece quando não é numa janela.
 */
const FILA = 'bpo_item_fila'
const espera = (ms) => (p) => p.waitForTimeout(ms)
const tecla = (t) => (p) => p.keyboard.press(t)
const revogarRita = async (p) => {
  await noMenu(/^Ações de Rita/, 'Revogar acesso')(p)
  await p.waitForTimeout(400)
  await clicar('Revogar acesso', noTopo)(p)
  await p.waitForTimeout(700)
}
const cartaoDaPrevia = (p) => p.locator('div').filter({ has: p.getByLabel('Texto da mensagem') }).filter({ has: p.getByText(/^Rascunho para/) }).last()
const DIRETOS = {
  // A prévia que o integrante escreve no Assistente: o botão fica no próprio cartão.
  'chat.previa': {
    rota: '#/inicio?cliente=c2',
    passos: [
      async (p) => {
        if (await p.getByLabel('Texto da mensagem').count()) return
        await p.getByRole('textbox').last().fill('Escreva uma mensagem para a Padaria sobre os documentos')
        await p.keyboard.press('Enter')
        await p.getByLabel('Texto da mensagem').waitFor()
        await clicar('Enviar', cartaoDaPrevia)(p)
      },
    ],
    botao: 'Aprovar',
    raiz: cartaoDaPrevia,
  },
  'conversa.cobrar': { rota: '#/painel/contabil?cliente=c1', passos: [clicar(/^Cobrar Extrato Inter/)], botao: 'Enviar' },
  'tarefa.cobrar': { rota: '#/painel/fiscal', passos: [abrirEm('#/painel/fiscal?tarefa=t1'), clicar(/cobra o cliente$/, noTopo)], botao: 'Cobrar o cliente' },
  'aba.pedir': { rota: '#/painel/societario?cliente=c1', passos: [clicar(/^Pedir certificado A1 pelo app/)], botao: 'Enviar' },
  'aba.pedir#carteira': { rota: '#/painel/contabil?cliente=todos', passos: [clicar(/^Cobrar extratos/)], botao: 'Enviar' },
  'fiscal.das': { rota: '#/painel/fiscal?cliente=c2', passos: [clicar('Enviar')], botao: 'Enviar' },
  'fiscal.irpf_documentos': { rota: '#/painel/fiscal?cliente=c6', passos: [clicar(/^Coletar pelo app/)], botao: 'Pedir ao cliente' },
  'contabil.open_finance': { rota: '#/painel/contabil?cliente=c1', passos: [clicar('Pedir Open Finance')], botao: 'Pedir ao cliente' },
  'dp.variaveis': { rota: '#/painel/dp?cliente=c1', passos: [clicar('Pedir variáveis')], botao: 'Pedir ao cliente' },
  'dp.variaveis_lote': { rota: '#/painel/dp?cliente=todos', passos: [clicar(/^Pedir variáveis em lote/)], botao: 'Pedir aos clientes' },
  'dp.cobrar_simulado': { rota: '#/painel/dp?cliente=c1', passos: [naAba('Rescisão'), clicar('Cobrar resposta')], botao: 'Enviar' },
  'societario.pedir_a1': { rota: '#/painel/societario?cliente=c1', passos: [noMenu(/^Ações de e-CNPJ A1/, 'Pedir renovação pelo app')], botao: 'Pedir ao cliente' },
  'societario.pedir_acesso': { rota: '#/painel/societario?cliente=c1', passos: [clicar(/^Pedir ao cliente$|^Pedir procuração/)], botao: 'Pedir ao cliente' },
  'societario.convite': { rota: '#/painel/societario?cliente=c1', antes: [revogarRita], passos: [clicar('Convidar para o app')], botao: 'Convidar' },
  'societario.reenviar_convite': { rota: '#/painel/societario?cliente=c1', antes: [revogarRita, clicar('Convidar para o app'), clicar('Convidar', noTopo)], passos: [noMenu(/^Ações de Rita/, 'Reenviar convite')], botao: 'Reenviar' },
  'notas.enviar_xml': { rota: '#/painel/notas?cliente=c1', passos: [clicar(/^Atender|^Enviar arquivos/)], botao: 'Enviar' },
  'trilha.carta_anterior': { rota: '#/painel/societario?cliente=c4', antes: [abrirEm('#/painel/societario?cliente=c4&trilha=c4'), clicar('Gerar trilha', noTopo), espera(6000), async (p) => p.getByLabel('E-mail do contador anterior').fill('anterior@exemplo.com.br')], passos: [abrirEm('#/painel/societario?cliente=c4&trilha=c4'), clicar('Reenviar carta única', noTopo)], botao: 'Reenviar' },
  'ficha.propor_alcada': { rota: '#/painel/societario?cliente=c2', passos: [abrirEm('#/painel/societario?cliente=c2&ficha=c2'), naAba('App e serviços'), clicar('Propor ao cliente', noTopo)], botao: 'Propor ao cliente' },
  'crm.lead_proposta': { rota: '#/crm/leads', antes: [comZap('Cafeteria Grão Fino'), lead('Cafeteria Grão Fino'), clicar(/^Gerar proposta/, noTopo), espera(4000), tecla('Escape')], passos: [lead('Cafeteria Grão Fino'), clicar('Enviar', noTopo)], botao: 'Aprovar e enviar' },
  'crm.lead_contrato': { rota: '#/crm/leads', antes: [comZap('Clínica Mais'), lead('Clínica Mais'), clicar(/^Aceite recebido/, noTopo), espera(4000), tecla('Escape')], passos: [lead('Clínica Mais'), clicar('Enviar para assinatura', noTopo)], botao: 'Enviar' },
  'crm.lead_retomada': { rota: '#/crm/leads', antes: [comZap('Mercadinho Bom Preço')], passos: [lead('Mercadinho Bom Preço'), clicar('Ver o rascunho', noTopo)], botao: 'Enviar' },
  'crm.lead_convite': { rota: '#/crm/leads', antes: [comZap('Auto Peças Norte')], passos: [lead('Auto Peças Norte'), async (p) => (await noTopo(p).getByRole('button', { name: 'Fechar contrato', exact: true }).count()) || clicar(/^Contrato assinado: fechar/, noTopo)(p), clicar('Fechar contrato', noTopo)], botao: 'Fechar e enviar o convite' },
  'crm.agendar': { rota: '#/crm/conversas?conversa=cv8', passos: [noMenu(/^Mais ações/, /^Agendar/)], botao: 'Oferecer os horários' },
  'crm.comunicado_reenvio': { rota: '#/crm/comunicados', passos: [clicar(/^Reenviar por e-mail aos 3/)], botao: 'Reenviar' },
  'cobranca.recibo': { rota: '#/financeiro/cobranca', passos: [abrirEm('#/financeiro/cobranca?fatura=cb-c9-11'), clicar('Confirmar pelo extrato')], botao: 'Confirmar e enviar' },
  'cobranca.nao_localizado': { rota: '#/financeiro/cobranca', passos: [abrirEm('#/financeiro/cobranca?fatura=cb-c9-11'), clicar('Não localizado')], botao: 'Avisar o cliente' },
  'cobranca.contestacao': { rota: '#/financeiro/cobranca', passos: [abrirEm('#/financeiro/cobranca?fatura=cb-c3-11'), noMenu('Ações da fatura', /Pausar a régua/), async (p) => noTopo(p).getByRole('textbox').last().fill('Faixa de notas não combinada'), clicar('Pausar', noTopo)], botao: 'Pausar e avisar' },
  'cobranca.convite_pix': { rota: '#/financeiro/cobranca', passos: [clicar(/^Convidar \d+ clientes de boleto/)], botao: 'Enviar os convites' },
  'bpo.termo': { rota: '#/bpo/carteira', antes: [mudar('bpo_perfil', 'bp-c10', { onboarding: { termo: false } })], passos: [clicar(/^Ver a ficha BPO de AutoPeças/), clicar('Enviar o termo pelo app', noTopo)], botao: 'Enviar o termo' },
  'bpo.relatorio': { rota: '#/bpo/entregas', passos: [clicar('Fechar e enviar')], botao: 'Fechar e enviar' },
  'bpo.fechamento': { rota: '#/bpo/entregas?cliente=c9', antes: [mudar('bpo_entrega', 'be-rel-c9', { situacao: 'enviado' }), mudar('bpo_entrega', 'be-fch-c9', { situacao: 'pendente' })], passos: [clicar('Entregar')], botao: 'Entregar' },
  'bpo.fechar_mes': { rota: '#/bpo/rotinas?cliente=c9', antes: [mudar('bpo_entrega', 'be-rel-c9', { situacao: 'enviado' }), mudar('bpo_entrega', 'be-fch-c9', { situacao: 'pendente' }), naVisao(/^Fechamento/), clicar('Pedir o rascunho ao Gerencial'), espera(12000)], passos: [clicar('Fechar o mês')], botao: 'Fechar o mês' },
  'bpo.extrato': { rota: '#/bpo/volume?cliente=c2', passos: [clicar(/Enviar o extrato ao cliente/)], botao: 'Enviar' },
  'bpo.lote': { rota: '#/bpo/aprovacoes?cliente=c3', antes: [clicar('Pôr no próximo lote')], passos: [clicar(/Montar lote e enviar ao cliente/)], botao: 'Mandar ao cliente' },
  'bpo.lembrar_lote': { rota: '#/bpo/aprovacoes', passos: [clicar('Lembrar')], botao: 'Enviar o lembrete' },
  'bpo.escalonar': { rota: '#/bpo/aprovacoes', antes: [(p) => p.getByText('Se ninguém responder (escalonamento)').first().click()], passos: [clicar(/^Avançar o relógio: lembrete/)], botao: 'Avançar' },
  'bpo.propor_modo': { rota: '#/bpo/configuracao?cliente=c2', passos: [naVisao(/^M2/), clicar('Propor ao sócio', noTopo)], botao: 'Mandar para o aceite' },
  'bpo.propor_alcada': { rota: '#/bpo/configuracao?cliente=c2', passos: [clicar('Propor'), rotulo('Limite por dia (R$)', '1000')], botao: 'Mandar para o aceite' },
  'bpo.consentimento': { rota: '#/bpo/configuracao?cliente=c9', passos: [clicar('Renovar consentimento')], botao: /^Pedir/ },
  'bpo.reautorizar_erp': { rota: '#/bpo/configuracao?cliente=c10', antes: [mudar(FILA, 'fq5', { texto: 'Conferir o Conta Azul' })], passos: [clicar('Pedir nova autorização')], botao: 'Pedir ao cliente' },
  'bpo.lembrar': { rota: '#/bpo/fila', passos: [noMenu(/^Ações de .*Paguem o conserto/, /^Lembrar quem está/)], botao: 'Enviar o lembrete' },
  'bpo.cobrar_bola': { rota: '#/bpo/fila', passos: [clicar(/Paguem o conserto/), clicar(/Cobrar pelo integrante/, noTopo)], botao: 'Cobrar' },
  'bpo.pedir_falta': { rota: '#/bpo/fila', passos: [clicar(/Paguem o conserto/), clicar('Pedir ao cliente pelo integrante', noTopo)], botao: 'Pedir ao cliente' },
  'bpo.novo_pedido': { rota: '#/bpo/fila?cliente=c2', passos: [clicar('Pedido'), rotulo('Pedido', 'Pagar a gráfica amanhã')], botao: 'Abrir o pedido' },
  'bpo.lembrar_atrasados': { rota: '#/bpo/rotinas?cliente=c4', passos: [async (p) => p.getByRole('radio', { name: /^A receber/ }).first().click(), clicar(/lembrete aos atrasados/)], botao: 'Enviar' },
  'bpo.cobrar_contratante': { rota: '#/bpo/visao', antes: [contratante('sb-alfa', 'Visão geral')], passos: [clicar(/^Cobrar a bola parada/)], botao: 'Cobrar' },
  'bpo.revisao_rt': { rota: '#/bpo/visao', antes: [mudar(FILA, 'fe5', { extras: { revisao: 'ajuste' } }), contratante('sb-alfa', 'Aprovações')], passos: [clicar(/reenviar ao RT/), rotulo('Resumo do que mudou', 'Receita de outubro conferida')], botao: 'Mandar ao responsável técnico' },
  'bpo.lembrar_rt': { rota: '#/bpo/visao', antes: [contratante('sb-beta', 'Aprovações')], passos: [clicar('Lembrar o RT')], botao: 'Enviar o lembrete' },
  'bpo.relatorio_contratante': { rota: '#/bpo/visao', antes: [mudar('bpo_entrega', 'be-beta-10', { extras: { rascunho: true } }), contratante('sb-beta', 'Entregas')], passos: [clicar('Fechar e enviar')], botao: 'Fechar e enviar' },
  'bpo.convidar': { rota: '#/bpo/visao', antes: [contratante('sb-alfa', 'Configuração')], passos: [clicar('Convidar'), rotulo('Nome', 'Rita Gama'), rotulo('E-mail', 'rita@exemplo.com.br')], botao: 'Convidar' },
  'bpo.reenviar_convite': { rota: '#/bpo/visao', antes: [contratante('sb-alfa', 'Configuração')], passos: [clicar('Reenviar')], botao: 'Reenviar' },
  'bpo.reativar_convite': { rota: '#/bpo/visao', antes: [mudar('bpo_convidado', 'bg3', { situacao: 'desativado' }), contratante('sb-alfa', 'Configuração')], passos: [clicar('Reativar')], botao: 'Reenviar o convite' },
}

const limpo = (s) => s.replace(/[*\s ]+/g, '')
/** As mensagens do escritório e as conversas, do banco. */
const doBanco = (p) =>
  p.evaluate((T) => {
    const ler = (t) => JSON.parse(localStorage.getItem(T + t) ?? '[]')
    return {
      mensagens: [
        ...ler('mensagem').filter((m) => ['integrante', 'atendente'].includes(m.extras?.item?.de)).map((m) => ({ id: m.id, conversa: m.conversa_id, ...m.extras.item })),
        // Contratante, contador de fora e lead novo não têm conversa: a mensagem fica no registro.
        ...ler('evento').filter((e) => e.nome === 'mensagem.enviar' && typeof e.argumentos_resumo?.texto === 'string').map((e) => ({ id: e.id, ...e.argumentos_resumo, anexos: e.argumentos_resumo.anexos?.map((nome) => ({ nome })) })),
      ],
      pessoas: Object.fromEntries(ler('conversa').map((c) => [c.id, c.extras?.tela?.pessoa?.nome ?? ''])),
      avisos: ler('registro_tela').filter((r) => /^s10:(?:avisos|assin):/.test(r.id)).map((r) => JSON.stringify(r.valor)).join('\n'),
    }
  }, T)

/** A prévia do cartão: cada balão com o destinatário; no lote, o modelo e os dados de cada um. */
const lerPrevia = (cartao) =>
  cartao.locator('[data-ao-cliente]').evaluate((raiz) => {
    const t = (n) => n?.innerText ?? ''
    const saida = []
    for (const grupo of raiz.children) {
      const balao = grupo.querySelector?.('[data-previa-envio]')
      if (!balao) continue
      if (grupo.matches('[data-envio-lote]')) {
        const corpo = [...balao.children].find((x) => !/^Assunto:/.test(t(x)))
        const partes = [...corpo.childNodes].map((n) => ({ campo: n.nodeType === 1 && /underline/.test(n.className) ? n.textContent : null, texto: n.textContent }))
        for (const l of grupo.querySelectorAll('[data-envio-do-lote]')) saida.push({ para: t(l.children[0]), partes, dados: t(l.children[1]), tudo: t(balao) + t(l), cobranca: t(l.querySelector('[data-cobranca-envio]')) })
      } else saida.push({ para: t(grupo.children[0]), texto: t(balao), tudo: t(balao), cobranca: t(grupo.querySelector('[data-cobranca-envio]')) })
    }
    return saida
  })

const rotuloCanal = { whatsapp: 'WhatsApp', email: 'e-mail', app: 'app do cliente' }
/** O que da mensagem não estava na prévia (vazio: tudo estava). */
function diferenca(m, pessoa, x) {
  const falta = []
  if (!x.para.includes(pessoa)) falta.push(`destinatário ${pessoa}`)
  if (!x.para.includes(rotuloCanal[m.canal])) falta.push(`canal ${m.canal}`)
  if (x.partes) {
    // Troca cada campo do modelo pelo valor da linha e compara com o que saiu.
    const campos = [...new Set(x.partes.filter((q) => q.campo).map((q) => q.campo))]
    const valor = (c) => {
      const i = x.dados.indexOf(`${c}: `) + c.length + 2
      const fim = campos.map((d) => x.dados.indexOf(` · ${d}: `, i)).filter((n) => n >= 0)
      return x.dados.slice(i, fim.length ? Math.min(...fim) : undefined)
    }
    if (limpo(x.partes.map((q) => (q.campo ? valor(q.campo) : q.texto)).join('')) !== limpo(m.texto)) falta.push('texto')
  } else if (!limpo(x.texto).includes(limpo(m.texto))) falta.push('texto')
  if (m.assunto && !limpo(x.tudo).includes(limpo(m.assunto))) falta.push('assunto')
  for (const a of m.anexos ?? []) if (!limpo(x.tudo).includes(limpo(a.nome))) falta.push(`anexo ${a.nome}`)
  // O boleto ou o Pix do cartão vai na mensagem, com o mesmo valor, vencimento e pagador.
  if (!!x.cobranca !== !!m.cobranca || (m.cobranca && !Object.values(m.cobranca).every((v) => limpo(x.cobranca).includes(limpo(v))))) falta.push(`cobrança ${m.cobranca?.valor ?? 'que o cartão mostrava'}`)
  return falta
}

;(async () => {
  const b = await chromium.launch()
  const saidas = {}
  const nova = async (nome, prova) => {
    const linhas = (saidas[nome] = [])
    const ok = (r, m) => {
      if (!r) falhas++
      linhas.push(`${r ? 'ok   ' : 'FALHA'} ${m}`)
    }
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' })
    const p = await ctx.newPage()
    p.setDefaultTimeout(15000)
    const erros = []
    p.on('pageerror', (e) => erros.push(e.message))
    p.on('console', (m) => m.type() === 'error' && erros.push(m.text().slice(0, 300)))
    const { espera } = await esperasDe(p)
    const shot = (n) => p.screenshot({ path: `${out}/ao-cliente-${n.replace(/[^\w-]+/g, '-')}.png` })
    /** Entra, planta o cartão e abre a central nele. */
    const abrir = async (c) => {
      await entrar(p, base)
      await plantar(p, c)
      await p.goto(`${base}#/inicio?aprovacoes=${encodeURIComponent(c.id)}`)
      const cartao = p.locator(`[id="aprovacao-${c.id}"]`)
      await cartao.waitFor()
      await espera(500)
      return cartao
    }
    try {
      await prova({ p, ok, espera, shot, abrir })
    } catch (e) {
      ok(false, `parou: ${String(e.message).split('\n').slice(0, 3).join(' ')}`)
      await shot(`erro-${nome}`).catch(() => {})
    }
    ok(!erros.length, `sem erros no console${erros.length ? `: ${[...new Set(erros)].slice(0, 3).join(' | ')}` : ''}`)
    await ctx.close()
  }

  const provas = []
  for (const chave of Object.keys(MANDA))
    provas.push([chave, async ({ p, ok, espera, shot, abrir }) => {
      const c = CARTOES[chave]
      ok(!!c, 'a ação tem um cartão nesta prova')
      if (!c) return
      const cartao = await abrir(c)
      const temPrevia = (await cartao.locator('[data-ao-cliente]').count()) === 1
      ok(temPrevia, 'o cartão mostra o que o cliente recebe')
      if (!temPrevia) return void (await shot(chave))
      const previa = await lerPrevia(cartao)
      const antes = await doBanco(p)
      await cartao.scrollIntoViewIfNeeded()
      await shot(chave)
      await cartao.getByRole('button', { name: /^Aprovar/ }).click()
      await espera(1500)
      const depois = await doBanco(p)
      if (NO_APP.includes(chave)) {
        const [x] = previa
        const novos = depois.avisos.slice(0)
        ok(previa.length === 1 && x.texto.split('\n').filter((l) => l && !/·\s*pdf|^Assunto:$/.test(l)).every((l) => limpo(novos).includes(limpo(l.replace(/^Assunto: (?:Documento para assinar: )?/, '')))), 'o aviso no app traz o que o cartão mostrou')
        return
      }
      const eram = new Set(antes.mensagens.map((m) => m.id))
      const novas = depois.mensagens.filter((m) => !eram.has(m.id))
      ok(novas.length > 0 && novas.length === previa.length, `saíram ${novas.length} e o cartão mostrava ${previa.length}`)
      const sobram = [...previa]
      for (const m of novas) {
        const i = sobram.findIndex((x) => !diferenca(m, depois.pessoas[m.conversa], x).length)
        if (i >= 0) sobram.splice(i, 1)
        else ok(false, `o que saiu não é o que o cartão mostrava: ${JSON.stringify(m.texto).slice(0, 160)} (${diferenca(m, depois.pessoas[m.conversa], previa[0] ?? { para: '', texto: '', tudo: '' }).join(', ')})`)
      }
      if (!sobram.length && novas.length) ok(true, 'cada mensagem saiu igual à do cartão: pessoa, canal, texto, assunto, anexos e cobrança')
    }])

  for (const [id, { rota, antes: preparo = [], passos, botao, raiz }] of Object.entries(DIRETOS))
    provas.push([`direto:${id}`, async ({ p, ok, espera, shot }) => {
      ok(id.split('#')[0] in ENVIO_DIRETO, 'está na lista dos envios diretos')
      await entrar(p, base)
      await p.goto(base + rota)
      await espera(1500)
      for (const passo of preparo) {
        await passo(p)
        await espera(700)
      }
      const antes = await doBanco(p)
      const novas = async () => (await doBanco(p)).mensagens.filter((m) => !antes.mensagens.some((x) => x.id === m.id))
      const caixa = raiz ? raiz(p) : p.getByRole('dialog').or(p.getByRole('alertdialog')).filter({ has: p.locator('[data-ao-cliente]') }).last()
      const abrirEnvio = async () => {
        for (const passo of passos) {
          await passo(p)
          await espera(700)
        }
        await caixa.waitFor()
      }
      const fechar = async () => {
        for (let i = 0; i < 4 && (await p.getByRole('dialog').or(p.getByRole('alertdialog')).count()); i++) {
          await p.keyboard.press('Escape')
          await espera(500)
          const sair = p.getByRole('button', { name: /^(?:Descartar|Sair sem salvar)/ })
          if (await sair.count()) await sair.first().click()
        }
      }
      await abrirEnvio()
      await shot(id)
      // No campo editável a mensagem inteira está nele; o bloco traz o destinatário e os anexos.
      let previa = await lerPrevia(caixa)
      const bloco = await caixa.locator('[data-ao-cliente]').innerText()
      if (!previa.length) {
        const texto = await caixa.locator('textarea').first().inputValue()
        previa = [{ para: bloco, texto, tudo: `${texto}${bloco}` }]
      }
      ok(previa.length > 0 && previa.every((x) => x.para && (x.partes || limpo(x.texto))), `a mensagem aparece antes do botão (${previa.length})`)
      await fechar()
      ok(!(await novas()).length, 'desistir não manda nada')
      await abrirEnvio()
      await caixa.getByRole('button', { name: botao, exact: typeof botao === 'string' }).last().click()
      await espera(1500)
      const saiu = await novas()
      const pessoas = (await doBanco(p)).pessoas
      ok(saiu.length > 0 && saiu.length === previa.length, `saíram ${saiu.length} e a confirmação mostrava ${previa.length}`)
      const sobram = [...previa]
      for (const m of saiu) {
        const quem = m.conversa ? pessoas[m.conversa] : m.para
        const i = sobram.findIndex((x) => !diferenca(m, quem, x).length)
        ok(i >= 0, `saiu igual ao mostrado, a ${quem}: ${m.texto.slice(0, 70)}${i < 0 ? ` (${diferenca(m, quem, previa[0]).join(', ')})` : ''}`)
        if (i >= 0) sobram.splice(i, 1)
      }
    }])

  // A lista e a prova andam juntas: envio novo sem o caminho até a mensagem reprova aqui.
  provas.push(['diretos-todos', async ({ ok }) => {
    const semProva = Object.keys(ENVIO_DIRETO).filter((id) => !(id in DIRETOS))
    ok(!semProva.length, `todo envio direto tem o caminho nesta prova${semProva.length ? `: falta ${semProva.join(', ')}` : ` (${Object.keys(ENVIO_DIRETO).length})`}`)
  }])

  provas.push(['direto-sem-endereco', async ({ p, ok, espera, shot }) => {
    await entrar(p, base)
    await plantar(p, { id: 's02-prova', semEndereco: 'c1' })
    await p.goto(base + '#/painel/contabil?cliente=c1')
    await espera(1500)
    const antes = (await doBanco(p)).mensagens.length
    await p.getByRole('button', { name: 'Pedir Open Finance' }).first().click()
    const caixa = p.getByRole('dialog').or(p.getByRole('alertdialog')).filter({ has: p.locator('[data-ao-cliente]') }).last()
    await caixa.waitFor()
    await shot('direto-sem-endereco')
    ok(/Não dá para enviar: falta completar .* de Rita Campos/.test(await caixa.innerText()), 'sem endereço: a confirmação diz o que falta')
    ok(!(await caixa.getByRole('button', { name: 'Pedir ao cliente' }).count()), 'e não tem o botão de enviar')
    await caixa.getByRole('button', { name: 'Abrir a ficha' }).click()
    await espera(900)
    ok((await p.getByRole('dialog').filter({ hasText: 'Metalúrgica Andrade' }).count()) > 0, '“Abrir a ficha” abre a ficha do cliente')
    ok((await doBanco(p)).mensagens.length === antes, 'nada saiu')
  }])

  const guia = CARTOES['fiscal.guia.enviar']
  // Os trabalhos que o integrante faz sem ninguém pedir na hora: param no cartão e só mandam depois de aprovado.
  provas.push(['certificado-30-dias', async ({ p, ok, espera, shot }) => {
    await entrar(p, base)
    const antes = await doBanco(p)
    await p.goto(`${base}#/painel/societario?cliente=c2`)
    await espera(6000)
    const novas = async () => (await doBanco(p)).mensagens.filter((m) => !antes.mensagens.some((x) => x.id === m.id) && /certificado/i.test(m.texto))
    ok(!(await novas()).length, 'o gatilho dos 30 dias não manda nada sozinho')
    const id = await p.evaluate((T) => JSON.parse(localStorage.getItem(T + 'cartao_aprovacao') ?? '[]').find((c) => c.ferramenta === 'societario.regua_certificados')?.id, T)
    ok(!!id, 'deixa o pedido de renovação num cartão')
    if (!id) return
    await p.goto(`${base}#/inicio?aprovacoes=${encodeURIComponent(id)}`)
    const cartao = p.locator(`[id="aprovacao-${id}"]`)
    await cartao.waitFor()
    await espera(500)
    const previa = await lerPrevia(cartao)
    await shot('certificado-30-dias')
    ok(previa.length > 0 && !/Pedido por/.test(await cartao.innerText()), 'o cartão mostra as mensagens e não diz que alguém pediu')
    await cartao.getByRole('button', { name: /^Aprovar/ }).click()
    await espera(1500)
    ok((await novas()).length > 0, `aprovado, o pedido entra na conversa (${(await novas()).length})`)
  }])
  provas.push(['cliente-responde', async ({ p, ok, espera, abrir }) => {
    const cartao = await abrir(CARTOES['sim-docs'])
    await cartao.getByRole('button', { name: /^Aprovar/ }).click()
    await espera(17000)
    const respondeu = await p.evaluate((T) => JSON.parse(localStorage.getItem(T + 'mensagem') ?? '[]').some((m) => m.extras?.item?.de === 'cliente' && /Mando tudo junto de manhã/.test(m.extras.item.texto ?? '')), T)
    ok(respondeu, 'depois que a cobrança sai, o João responde na conversa')
  }])
  provas.push(['historico', async ({ p, ok, espera, shot, abrir }) => {
    // O que saiu antes de a demonstração abrir está na lista, com o Financeiro, e o que sai hoje não fica sob a data antiga.
    const itens = (id) => p.evaluate(([T, id]) => JSON.parse(localStorage.getItem(T + 'mensagem') ?? '[]').filter((m) => m.conversa_id === id).sort((a, b) => a.ordem - b.ordem).map((m) => m.extras.item).map((i) => (i.tipo === 'dia' ? `— ${i.texto}` : i.texto)), [T, id])
    const cartao = await abrir(CARTOES.aditivo_assinatura)
    await cartao.getByRole('button', { name: /^Aprovar/ }).click()
    await espera(1500)
    const daRita = await itens('cv12')
    ok(daRita[0] === '— 15/11 · WhatsApp' && daRita[2] === '— Hoje' && /aditivo/.test(daRita[3] ?? ''), `o que o cartão manda hoje entra sob "Hoje", na conversa que já existia (${daRita.length} itens)`)
    await p.goto(`${base}#/crm/conversas?conversa=cv13`)
    await p.reload() // fecha a central de aprovações
    await espera(900)
    await shot('historico')
    const lista = p.locator('main')
    ok(/Sérgio Prates · titular\s*·\s*Financeiro/.test((await lista.innerText()).replace(/\n+/g, ' ')), 'a conversa do Financeiro aparece na lista do CRM')
    ok(!/financeiro_escritorio/.test(await lista.innerText()), 'com o nome do setor, não o código')
    await p.goto(`${base}#/crm/conversas?conversa=cv17`)
    await espera(900)
    const campo = p.getByPlaceholder(/^Responder Dra\. Lívia por App/)
    for (const t of ['Ficou alguma dúvida no relatório?', 'Se preferir, ligo amanhã.']) {
      await campo.fill(t)
      await p.getByRole('button', { name: 'Enviar', exact: true }).click()
      await espera(900)
    }
    const fio = await itens('cv17')
    const hoje = fio.indexOf('— Hoje')
    ok(hoje > 0 && fio.filter((x) => x === '— Hoje').length === 1 && /Ficou alguma dúvida/.test(fio[hoje + 1]) && fio.slice(hoje).some((x) => /ligo amanhã/.test(x)), `a resposta de hoje entra sob "Hoje", uma vez só (${fio.length} itens)`)
  }])
  provas.push(['recusar', async ({ p, ok, espera, abrir }) => {
    const cartao = await abrir(guia)
    const antes = (await doBanco(p)).mensagens.length
    await cartao.getByRole('button', { name: /^Recusar/ }).click()
    await espera(400)
    const confirmar = p.getByRole('button', { name: /^Recusar/ }).last()
    if (await confirmar.isVisible().catch(() => false)) await confirmar.click()
    await espera(1200)
    ok((await doBanco(p)).mensagens.length === antes, 'recusado: nada vai ao cliente')
  }])
  provas.push(['sem-endereco', async ({ p, ok, espera, shot, abrir }) => {
    const cartao = await abrir({ ...guia, semEndereco: 'c1' })
    await shot('sem-endereco')
    ok(/completar o WhatsApp de Rita Campos/.test(await cartao.innerText()), 'sem endereço: o cartão diz o que falta')
    ok(!(await cartao.getByRole('button', { name: /^Aprovar/ }).count()) || (await cartao.getByRole('button', { name: /^Aprovar/ }).isDisabled()), 'e não deixa aprovar')
    ok((await cartao.getByRole('button', { name: /^Recusar/ }).count()) > 0, 'recusar continua à mão')
    // Completar na ficha destrava o cartão, sem sair da central.
    await cartao.getByRole('button', { name: 'Abrir a ficha' }).click()
    await espera(900)
    await shot('sem-endereco-ficha')
    ok((await p.getByRole('dialog').filter({ hasText: 'Metalúrgica Andrade' }).count()) > 0, '“Abrir a ficha” abre a ficha do cliente')
    await p.getByRole('button', { name: /^WhatsApp/ }).last().click()
    await espera(300)
    await p.getByRole('textbox', { name: 'WhatsApp de Rita Campos' }).fill('+55 11 97777-0001')
    await p.getByRole('button', { name: 'Aplicar' }).click()
    await espera(600)
    await p.goto(`${base}#/inicio?aprovacoes=${guia.id}&de=ficha`)
    await cartao.waitFor()
    await espera(600)
    await shot('sem-endereco-completo')
    ok(/97777-0001/.test(await cartao.innerText()) && (await cartao.getByRole('button', { name: /^Aprovar/ }).count()) === 1, 'com o WhatsApp na ficha, o cartão mostra o número e deixa aprovar')
  }])
  provas.push(['quatro-lugares', async ({ p, ok, espera, shot }) => {
    await entrar(p, base)
    const central = p.getByRole('dialog', { name: /[Aa]provaç/ })
    const mensagens = async () => (await doBanco(p)).mensagens.length
    const antes = await mensagens()
    // Avisos do time, no Início: um por um e todos.
    await p.goto(base + '#/inicio/visao')
    await espera(1200)
    const avisos = p.locator('article[data-cartao-pendente]')
    // Com o widget largo, cada aviso aparece inteiro, com o botão dele.
    await p.locator('[data-item-grade="avisos"]').getByRole('slider', { name: /^Mudar o tamanho/ }).focus()
    await p.keyboard.press('ArrowRight')
    await espera(800)
    {
      ok((await avisos.count()) > 0 && !(await avisos.getByRole('button', { name: /^Aprovar/ }).count()), 'avisos do Início: nenhum botão aprova direto')
      await avisos.first().getByRole('button', { name: 'Ver e aprovar' }).click()
      await espera(700)
      ok((await central.count()) > 0, 'avisos do Início: “Ver e aprovar” abre a central no cartão')
      await shot('inicio')
      await p.keyboard.press('Escape')
      await espera(400)
    }
    const todos = p.getByRole('button', { name: /^Ver e aprovar \(\d+\)/ })
    ok((await todos.count()) > 0, 'avisos do Início: o botão do lote é “Ver e aprovar (N)”')
    await todos.first().click()
    await espera(700)
    ok((await central.count()) > 0, 'o lote do Início abre a central')
    await p.keyboard.press('Escape')
    await espera(400)
    // Sino
    await p.getByRole('button', { name: /[Nn]otificaç/ }).first().click()
    await espera(600)
    const noSino = p.getByRole('dialog').last()
    ok(!(await noSino.getByRole('button', { name: /^Aprovar/ }).count()) && (await noSino.getByRole('button', { name: 'Ver e aprovar' }).count()) > 0, 'sino: só “Ver e aprovar”')
    await shot('sino')
    await noSino.getByRole('button', { name: 'Ver e aprovar' }).first().click()
    await espera(700)
    ok((await central.count()) > 0, 'sino: abre a central no cartão')
    await p.keyboard.press('Escape')
    // Painel: cartões pendentes no topo das ações.
    await plantar(p, { id: 's02-prova', linha: { argumentos: { tipo: 'notas.orientar_autxml', clienteId: 'c1' }, extras: { setor: 'notas', cliente_id: 'c1' } } })
    await p.goto(base + '#/painel/notas')
    await espera(1500)
    const linha = p.locator('li').filter({ hasText: 'Cartão da prova' }).filter({ hasText: 'aguardando aprovação' })
    ok((await linha.count()) > 0 && !(await linha.getByRole('button', { name: 'Aprovar', exact: true }).count()), 'Painel: o cartão pendente não aprova na linha')
    await linha.getByRole('button', { name: 'Ver e aprovar' }).first().click()
    await espera(800)
    ok(await p.locator('[id="aprovacao-s02-prova"] [data-ao-cliente]').isVisible(), 'Painel: “Ver e aprovar” abre a central com a mensagem à vista')
    await shot('painel')
    ok((await mensagens()) === antes, 'em nenhum dos quatro lugares algo saiu antes de aprovar')
  }])

  const fila = provas.filter(([n]) => !so.length || so.includes(n))
  const nomes = fila.map(([n]) => n)
  const rodar = async () => {
    for (let x = fila.shift(); x; x = fila.shift()) await nova(...x)
  }
  await Promise.all(Array.from({ length: 4 }, rodar))
  await b.close()
  for (const n of nomes) console.log(`\n[${n}]\n${saidas[n].join('\n')}`)
  console.log(`\n${falhas ? `${falhas} falha(s)` : 'Tudo certo.'}`)
  process.exit(falhas ? 1 : 0)
})()

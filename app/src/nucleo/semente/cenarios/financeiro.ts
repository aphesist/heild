import { gruposDeNota, linhasDoContrato, servicos } from '@/telas/financeiro/dominio'
import type { Fotografia } from '../../modelo/entidades'
import type { Cobranca, ContaPagarFin, ItemContrato, Lancamento, MeioPagamento, ServicoContrato } from '../../modelo/financeiro'
import type { Cenario } from '../cenario'
import { data, empresa, HOJE, maisDias, opcional, recomecar, texto, valor } from './fin-bpo'

/**
 * Financeiro do escritório nos cenários do Lab: `itens` contratos, faturas,
 * devedores, contas a pagar, lançamentos e notas, com todas as situações
 * misturadas e as ligações certas (contrato › itens › fatura › nota), o que a
 * transformação genérica do cenario.ts não consegue manter.
 */

const FORNECEDORES = ['Imobiliária Central', 'Enel', 'Contmatic Software', 'Papelaria Bandeirantes', 'Receita Federal', 'Certisign Certificados', 'Vivo Empresas', 'Limpeza Brilho Bom']
const MEIOS: MeioPagamento[] = ['boleto', 'pix', 'pix_automatico', 'debito']
const SERVICOS: ServicoContrato[] = ['contabil', 'fiscal', 'dp', 'bpo_financeiro', 'societario', 'consultoria', 'atendimento', 'emissao_nfse']

export function cenarioFinanceiro(foto: Fotografia, base: Fotografia, c: Cenario, escritorioId: string) {
  if (c.itens === undefined && !c.texto && !c.valores && !c.datas && !c.opcionais) return
  const n = c.itens ?? 10
  const add = recomecar(
    foto,
    base,
    escritorioId,
    ['politica_financeira', 'centro_custo', 'categoria_gerencial', 'fechamento_financeiro', 'conta_bancaria', 'item_tabela_avulsos'],
    ['contrato_honorarios', 'item_contrato', 'aditivo', 'cobranca', 'parcela', 'nota_servico_escritorio', 'recebimento', 'despesa_adiantada', 'servico_avulso', 'lote_faturamento', 'conta_pagar', 'lancamento', 'regra_categorizacao', 'cenario_caixa'],
  )
  foto.conta_bancaria.forEach((b, i) => {
    if (c.valores === 'extremos') b.saldo = [1_234_567_890.12, -98_765.43, 0][i % 3]
    if (c.texto) b.nome = texto(c, b.nome, i)
  })
  // Clientes: os nomes seguem o cenário; os dois primeiros já existem com 0.
  foto.cliente = foto.cliente.map((x, i) => (i < 10 && !c.texto ? x : { ...x, nome: empresa(c, i) }))
  const clientes = foto.cliente.slice(0, n)

  clientes.forEach((cli, i) => {
    const id = `cn-ct${i}`
    const meio = MEIOS[i % 4]
    add('contrato_honorarios', {
      id,
      cliente_id: cli.id,
      numero: `CT-${1000 + i}`,
      versao: 1 + (i % 4),
      vigente_de: '2026-01',
      situacao: (['ativo', 'ativo', 'ativo', 'aguardando_assinatura', 'ativo', 'suspenso', 'ativo', 'encerrado'] as const)[i % 8],
      dia_vencimento: 5 + (i % 20),
      meio_pagamento: meio,
      indice: (['IPCA', 'INPC', 'IGP-M', 'salário mínimo', 'sem reajuste'] as const)[i % 5],
      data_base: 1 + (i % 12),
      politica_13o: i % 2 ? 'dezembro' : 'nenhum',
      retencoes: i % 3 ? [] : ['IRRF 1,5%', 'CSRF 4,65%', 'ISS 2% (tomador)'],
      centro_custo_id: opcional(c, 'cc-contabil'),
      indicado_por: opcional(c, i % 5 ? null : 'Sindicato da Indústria'),
      faixa_estourada: opcional(c, i % 4 === 2 ? texto(c, '168 notas por mês nos últimos 3 meses (contrato: até 120)', i) : null),
    })
    // Um cliente em cada dez contrata tudo (oito itens).
    const itens: ItemContrato[] = SERVICOS.slice(0, i % 10 === 0 ? 8 : 1 + (i % 4)).map((s, k) =>
      add('item_contrato', { id: `${id}-i${k}`, contrato_id: id, servico: s, descricao: texto(c, `${servicos[s].rotulo} mensal`, k), setor_id: servicos[s].setor, valor: valor(c, i + k, 850), tipo_cobranca: k % 2 ? 'por_faixa' : 'fixo', faixa: opcional(c, k % 2 ? 'até 150 notas por mês' : null), vigente_de: '2026-01', vigente_ate: null, ordem: k + 1 }),
    )
    if (i % 6 === 1) add('aditivo', { id: `cn-ad${i}`, contrato_id: id, tipo: 'reajuste', situacao: 'comunicado', vigente_de: '2027-01', resumo: 'Reajuste anual pelo IPCA (4,62%)', diff: [{ campo: 'Honorário', antes: 'R$ 2.900', depois: 'R$ 3.034' }], versao_para: 5, comunicado_em: `${HOJE}T09:00:00-03:00` })

    for (const comp of ['2026-11', '2026-10'] as const) {
      // A ordem mistura todas as situações; outubro é quase todo pago, como num escritório de verdade.
      const situacao = (comp === '2026-10' ? (['paga', 'paga', 'emitida', 'paga', 'em_acordo'] as const)[i % 5] : (['emitida', 'emitida', 'paga', 'emitida', 'em_acordo', 'paga_parcial', 'emitida', 'cancelada', 'aguardando_aprovacao', 'substituida', 'baixada_perda'] as const)[i % 11])
      const cb = `cn-cb${i}-${comp.slice(5)}`
      const linhas = linhasDoContrato(itens, `${cb}-l`)
      const venc = comp === '2026-10' ? maisDias(-30 - (i % 50)) : data(c, i)
      const fatura: Cobranca = add('cobranca', {
        id: cb,
        cliente_id: cli.id,
        numero: `FAT-${comp.replace('-', '')}-${1000 + i}`,
        competencia: comp,
        origem: (['lote', 'lote', 'avulsa', 'acordo'] as const)[i % 4],
        linhas,
        valor: +linhas.reduce((s, l) => s + l.valor, 0).toFixed(2),
        vencimento: venc,
        meio,
        situacao,
        paga_em: situacao === 'paga' ? venc : null,
        lote_id: `cn-lf-${comp}`,
        regua_etapa: opcional(c, venc < HOJE ? (['D+3', 'D+10', 'D+20', 'D+30'] as const)[i % 4] : 'D-5'),
        contestacao: opcional(c, i % 9 === 3 ? { em: maisDias(-(i % 20)), motivo: texto(c, 'A faixa de notas não foi combinada', i), ...(situacao === 'paga' && i % 2 ? { aceita_em: HOJE } : {}) } : null),
        pausa_parcial_em: opcional(c, i % 13 === 5 ? HOJE : null),
        historico: [{ quando: `${comp}-01T06:10:00.000Z`, texto: 'Cobrança gerada pelo lote' }],
      })
      gruposDeNota(linhas, true).forEach((g, k) =>
        add('nota_servico_escritorio', { id: `cn-ne-${cb}-${k}`, cobranca_id: cb, cliente_id: cli.id, numero: `2026/${2000 + i * 2 + k}`, competencia: comp, servico: g.servico, codigo: g.codigo, iss: g.iss, valor: g.valor, retencoes: i % 3 ? [] : ['IRRF 1,5%'], situacao: (['emitida', 'emitida', 'rejeitada', 'emitida', 'cancelada'] as const)[i % 5], motivo: i % 5 === 2 ? texto(c, 'Prefeitura recusou: ISS retido sem o código do serviço do tomador', i) : null }),
      )
      if (situacao === 'paga') add('recebimento', { id: `cn-rc-${cb}`, cobranca_id: cb, valor: fatura.valor, pago_em: venc, meio: 'Pix', tarifa: 0, pagador: cli.nome, origem: 'webhook', situacao: 'confirmado' })
      if (situacao === 'emitida' && i % 5 === 3) add('recebimento', { id: `cn-ri-${cb}`, cobranca_id: cb, valor: fatura.valor, pago_em: HOJE, meio: 'Pix', tarifa: 0, pagador: cli.nome, origem: 'informado_pelo_cliente', situacao: 'informado' })
      if (situacao === 'em_acordo') for (const p of [1, 2, 3]) add('parcela', { id: `cn-pc-${cb}-${p}`, cobranca_id: cb, numero: p, vencimento: maisDias(p * 30 - 40), valor: +(fatura.valor / 3).toFixed(2), situacao: p === 1 ? 'paga' : 'aberta' })
    }
  })
  // As autorizações de Pix Automático saem dos contratos do cenário (0 itens, 0 autorizações), não do número da demonstração.
  const autorizacoes_pix = foto.contrato_honorarios.filter((x) => x.meio_pagamento === 'pix_automatico').length
  foto.politica_financeira = foto.politica_financeira.map((x) => ({ ...x, provedor: { ...x.provedor, autorizacoes_pix } }))
  if (n) {
    const ativos = foto.contrato_honorarios.filter((x) => x.situacao === 'ativo')
    const total = ativos.reduce((s, x) => s + foto.item_contrato.filter((i) => i.contrato_id === x.id).reduce((t, i) => t + i.valor, 0), 0)
    add('lote_faturamento', {
      id: 'cn-lf-2026-12',
      competencia: '2026-12',
      situacao: 'preparado',
      quantidade: ativos.length,
      total: +total.toFixed(2),
      decimos: Math.ceil(n / 3),
      avulsos: n,
      excecoes: foto.cliente.slice(0, Math.floor(n / 2)).map((x, i) => ({ cliente_id: x.id, motivo: texto(c, ['sem contrato estruturado', 'contrato aguardando assinatura', 'cadastro sem CNPJ do tomador'][i % 3], i) })),
      mudancas: Array.from({ length: Math.min(n, 60) }, (_, i) => `${empresa(c, i)}: ${texto(c, ['13º honorário', 'reajuste de 4,62%', '48 notas acima da faixa'][i % 3], i)}`),
      cartao_id: 'cn-ca-lote',
    })
    // Cenário de caixa salvo, comparado no Resultado.
    for (let i = 0; i < Math.min(n, 12); i++) add('cenario_caixa', { id: `cn-cc${i}`, nome: texto(c, ['Perco dois clientes', 'Contrato mais uma pessoa', 'Reajuste de 8%'][i % 3], i), ajuste_entradas: c.valores === 'extremos' ? -1_234_567 : -12 + i, ajuste_saidas: i * 3, premissas: texto(c, 'sem mexer no pró-labore', i), autor: 'Fernanda Lima' })
  }
  const CATEGORIAS = ['Ocupação', 'Software', 'Tarifas bancárias', 'Material de escritório', 'DAS']
  for (let i = 0; i < n; i++) {
    const conta: ContaPagarFin['situacao'] = (['aguardando_aprovacao', 'capturada', 'agendada', 'aguardando_aprovacao', 'paga', 'classificada', 'aprovada', 'contestada'] as const)[i % 8]
    add('conta_pagar', { id: `cn-cp${i}`, titular_tipo: 'escritorio', fornecedor: texto(c, FORNECEDORES[i % FORNECEDORES.length], i), fornecedor_documento: opcional(c, '12.345.678/0001-90'), valor: valor(c, i, 420), vencimento: data(c, i), competencia: '2026-11', origem: (['dda', 'email', 'manual', 'recorrente', 'codigo_barras', 'arquivo', 'whatsapp'] as const)[i % 7], categoria: CATEGORIAS[i % 5], centro_custo_id: opcional(c, 'cc-estrutura'), situacao: conta, alerta: opcional(c, i % 5 === 3 ? texto(c, 'possível duplicidade com a conta de 04/11', i) : null), motivo: conta === 'contestada' ? 'cobrança de serviço já cancelado' : null })
    const situacao: Lancamento['situacao'] = (['sugerido', 'nao_conciliado', 'conciliado', 'sugerido', 'transferencia', 'nao_conciliado', 'conciliado', 'ignorado'] as const)[i % 8]
    add('lancamento', { id: `cn-lc${i}`, titular_tipo: 'escritorio', conta_id: foto.conta_bancaria[i % Math.max(1, foto.conta_bancaria.length)]?.id ?? 'cb-1', data: maisDias(-(i % 30)), valor: valor(c, i, 380) * (i % 3 ? -1 : 1), descricao_extrato: texto(c, ['PIX RECEBIDO PADARIA PAO QUENTE ME', 'BOLETO IMOBILIARIA CENTRAL', 'TARIFA PACOTE PJ', 'TED ENVIADA CONTMATIC'][i % 4], i), origem: 'open_finance', situacao, categoria: opcional(c, CATEGORIAS[i % 5]), sugestao: opcional(c, situacao === 'sugerido' ? texto(c, 'Fatura de nov/26 da Padaria', i) : null), confianca: i % 2 ? 'alta' : 'baixa', divergencia: opcional(c, situacao === 'nao_conciliado' ? texto(c, 'pagador desconhecido', i) : null) })
    const cliente_id = foto.cliente[i % Math.max(1, clientes.length)]?.id ?? 'c1'
    add('servico_avulso', { id: `cn-sa${i}`, cliente_id, descricao: texto(c, ['Alteração contratual', 'IRPF retificadora', 'Certidão negativa avulsa'][i % 3], i), valor: valor(c, i, 180), origem: (['tarefa', 'comanda', 'pedido_app', 'conversa', 'manual', 'faixa', 'certificado'] as const)[i % 7], situacao: (['proposto', 'aceito', 'a_faturar', 'faturado', 'cancelado'] as const)[i % 5], aceite_ref: opcional(c, 'aceite no app em 27/10') })
    add('despesa_adiantada', { id: `cn-da${i}`, cliente_id, tipo: 'Taxa da Junta', descricao: texto(c, 'Taxa da Junta: alteração contratual', i), valor: valor(c, i, 90), pago_em: maisDias(-i % 40), adiantado_por: 'Bruno Costa', comprovante: opcional(c, 'darf-junta.pdf'), situacao: (['registrada', 'conferida', 'na_fatura', 'reembolsada', 'perdoada'] as const)[i % 5] })
    add('regra_categorizacao', { id: `cn-rg${i}`, padrao: texto(c, FORNECEDORES[i % FORNECEDORES.length].toUpperCase(), i), categoria: CATEGORIAS[i % 5], centro_custo_id: 'cc-estrutura', situacao: (['proposta', 'ativa', 'pausada'] as const)[i % 3], vezes: 1 + i, exemplo: opcional(c, 'BOLETO IMOBILIARIA CENTRAL 11/2026') })
    // Dinheiro que entrou sem cobrança: metade das linhas, com e sem sugestão de vínculo.
    if (i % 2 === 0) add('recebimento', { id: `cn-rs${i}`, valor: valor(c, i, 700), pago_em: maisDias(-(i % 20)), meio: 'Pix', tarifa: 0, pagador: texto(c, 'R. SILVEIRA', i), pagador_documento: opcional(c, '***.456.789-**'), origem: 'conciliacao', situacao: 'nao_localizado', sugestao_cobranca_id: opcional(c, i % 4 ? null : `cn-cb${i}-11`) })
  }
}

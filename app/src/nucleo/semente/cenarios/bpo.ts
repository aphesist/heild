import { fichas } from '@/ambiente/clientes'
import type { BpoConta, BpoPerfil, Fotografia, SituacaoErp } from '../../modelo/entidades'
import type { Cenario } from '../cenario'
import { data, empresa, HOJE, maisDias, opcional, recomecar, texto, valor, type Add } from './fin-bpo'

/**
 * BPO nos cenários do Lab: `itens` empresas na carteira e, na primeira (a
 * Padaria, a das rotas com empresa), `itens` contas, pagamentos no lote,
 * lançamentos, fornecedores, pedidos e documentos; as outras ficam com poucos,
 * para o banco caber na memória. Na frente entre escritórios, `itens`
 * contratantes, e o primeiro com `itens` clientes finais, pedidos e convidados.
 */

const FORNECEDORES = ['Moinho Sul Ltda', 'Imobiliária Vila', 'Enel', 'Hortifruti Vale', 'Gráfica Nova', 'Distribuidora Freios BR', 'Sabesp', 'Autodesk (licenças)']
const CATEGORIAS = ['Matéria-prima', 'Ocupação', 'Energia', 'Mercadoria para revenda', 'Embalagens']
const ERPS: [string, 'E1' | 'E2' | 'E3', SituacaoErp][] = [['Conta Azul', 'E1', 'ok'], ['Omie', 'E1', 'credencial_vencida'], ['Nibo', 'E2', 'arquivo'], ['Bling', 'E1', 'atrasada'], ['sem ERP', 'E3', 'livro_proprio'], ['Granatum', 'E1', 'desconectada']]
const PRINCIPAL = 'c2'
const em = (dia: string, hora = '09:00') => `${dia}T${hora}:00-03:00`

export function cenarioBpo(foto: Fotografia, base: Fotografia, c: Cenario, escritorioId: string) {
  if (c.itens === undefined && !c.texto && !c.valores && !c.datas && !c.opcionais) return
  const n = c.itens ?? 8
  const add = recomecar(
    foto,
    base,
    escritorioId,
    ['bpo_configuracao'],
    ['bpo_perfil', 'bpo_conexao_erp', 'bpo_conta_bancaria', 'bpo_fornecedor', 'bpo_conta', 'bpo_lote', 'bpo_alcada', 'bpo_item_fila', 'bpo_rotina', 'bpo_transacao', 'bpo_entrega', 'bpo_volume', 'bpo_convidado', 'bpo_documento', 'subinquilino'],
  )
  // A Padaria primeiro: é a empresa das rotas com `cliente=c2`.
  const ordem = [...foto.cliente].sort((a, b) => Number(b.id === PRINCIPAL) - Number(a.id === PRINCIPAL)).slice(0, n)
  ordem.forEach((cli, i) => {
    const origem = cli.id.split('~')[0]
    if (!fichas[cli.id] && c.opcionais !== 'ausentes') cli.extras = { ...cli.extras, ficha: { ...(fichas[origem] ?? fichas.c2), id: cli.id } }
    empresaBpo(add, c, cli.id, i, i === 0 ? n : 1 + (i % 4), base)
  })
  frenteContratantes(add, c, n)
}

function empresaBpo(add: Add, c: Cenario, id: string, i: number, m: number, base: Fotografia) {
  const situacao: BpoPerfil['situacao'] = (['ativo', 'ativo', 'paralelo', 'ativo', 'onboarding', 'encerrando', 'ativo'] as const)[i % 7]
  const analista = texto(c, ['Lucas Prado', 'Marina Teixeira', 'Ana Souza'][i % 3])
  const lanc = valor(c, i, 180)
  add('bpo_perfil', {
    id: `cn-bp-${id}`,
    cliente_id: id,
    ordem: i,
    situacao,
    escopo: i % 2 ? ['pagar', 'conciliacao', 'gerencial'] : ['pagar', 'receber', 'conciliacao', 'gerencial'],
    modo_pagamento: (['M1', 'M2', 'M3'] as const)[i % 3],
    teto_m2: opcional(c, i % 3 === 1 ? 10_000 : null),
    responsavel_nome: 'Marina Teixeira',
    analista_nome: analista,
    caixa_minimo: valor(c, i, 9_000),
    paralelo_ate: situacao === 'paralelo' ? maisDias(20) : null,
    termo_aceito_em: opcional(c, '2026-03-02'),
    onboarding: { contrato: true, termo: i % 2 === 0, convite_app: true, bancos: i % 3 > 0, erp: true, fornecedores: false, paralelo: false, ativar: situacao === 'ativo' },
    janela: { abertura: '09:00', dias: 'seg a sex, 9h às 17h' },
    escalonamento: { aprovador: texto(c, 'João Batista'), substituto: opcional(c, 'Helena Batista'), socio: 'João Batista', lembrete_h: 4, substituto_h: 8 },
    sla: { meta: 95, mes: [97, 88, 100, 0, 95][i % 5], desvios: Array.from({ length: i ? i % 4 : Math.min(m, 40) }, (_, k) => ({ texto: texto(c, 'lote de 04/11 enviado 1 h depois da janela', k), de: k % 2 ? ('cliente' as const) : ('bpo' as const) })) },
    volume: { lancamentos: Math.round(lanc), conciliacoes: Math.round(lanc * 0.9), pagamentos: 12 + i, contas: 1 + (i % 4), faixa: 'até 500 lançamentos', limite: 500 },
    honorario: valor(c, i, 890),
    horas_mes: c.valores === 'extremos' ? 1_234.5 : 2 + (i % 12),
    fluxo: { entradas: [62, 58, 71, 66, 60, 64].map((v) => (c.valores === 'extremos' ? v * 12_000 : v)), saidas: [55, 61, 63, 60, 59, 58].map((v) => (c.valores === 'extremos' ? v * 9_000 : v)) },
    encerramento: situacao === 'encerrando' ? { motivo: texto(c, 'o cliente vai internalizar o financeiro'), pedido_em: em('2026-11-10'), passos: { aviso: true } } : null,
  })
  const [provedor, modo, sit] = ERPS[i % ERPS.length]
  add('bpo_conexao_erp', { id: `cn-bx-${id}`, cliente_id: id, provedor, modo, escopo: texto(c, 'contas a pagar e a receber, lançamentos'), situacao: sit, ultima_sincronizacao: opcional(c, em(HOJE, '07:48')), conector_id: null })
  const contasBanco = i ? 1 + (i % 3) : Math.max(1, Math.min(m, 15))
  for (let k = 0; k < contasBanco; k++) add('bpo_conta_bancaria', { id: `cn-bb-${id}-${k}`, cliente_id: id, nome: texto(c, ['Sicoob (movimento)', 'Caixa da loja', 'Itaú', 'Banco do Brasil'][k % 4], k), saldo: valor(c, i + k, 6_000) * (k % 5 === 4 ? -1 : 1), saldo_em: em(HOJE, '06:00'), via: (['open_finance', 'manual', 'api_banco', 'ofx'] as const)[k % 4], consentimento_ate: opcional(c, k % 4 ? null : maisDias(12)) })
  add('bpo_alcada', { id: `cn-ba-${id}`, cliente_id: id, situacao: 'vigente', faixa1: 2_000, faixa2: 20_000, janela: 'seg a sex, 9h às 17h', pessoas: { [texto(c, 'João Batista')]: 20_000, 'Helena Batista': 5_000 }, proposta_por_nome: 'contrato de implantação', aceito_por: opcional(c, 'João Batista (sócio)'), aceito_em: opcional(c, em('2026-03-02')), vigencia_ate: opcional(c, '2027-10-01') })
  if (i % 5 === 0) add('bpo_alcada', { id: `cn-bap-${id}`, cliente_id: id, situacao: 'proposta', faixa1: 5_000, faixa2: valor(c, i, 30_000), janela: 'seg a sex, 9h às 17h', pessoas: { 'João Batista': 30_000 }, proposta_por_nome: 'Marina Teixeira' })

  // Contas: um lote aberto com quase todas (o de `itens` pagamentos) e o resto pelas etapas.
  const conta = (k: number, etapa: BpoConta['etapa'], lote: string | null, prefixo = 'c'): BpoConta =>
    add('bpo_conta', { id: `cn-bc-${id}-${prefixo}${k}`, cliente_id: id, tipo: 'pagar', contraparte: texto(c, FORNECEDORES[k % 8], k), fornecedor_id: `cn-bf-${id}-${k % Math.max(1, m)}`, categoria: CATEGORIAS[k % 5], valor: valor(c, k, 640), vencimento: data(c, k), origem: ['DDA', 'e-mail', 'recorrente', 'WhatsApp'][k % 4], etapa, digitado_por_id: null, digitado_por_nome: k % 2 ? 'Contas a Pagar (integrante)' : 'Lucas Prado', conferencias: etapa === 'capturada' ? [] : [{ id: null, nome: 'Marina Teixeira', gestor: true, em: em('2026-11-17', '15:00') }], lote_id: lote, alerta: opcional(c, k % 6 === 4 ? texto(c, 'fornecedor novo: confirme os dados bancários', k) : null), lancar_no_erp: modo === 'E2', motivo: etapa === 'recusada' ? texto(c, 'não reconheço esta conta', k) : null })
  const lote = (k: number, quantos: number, sitLote: 'aguardando' | 'parcial' | 'recusado' | 'liberado' | 'aprovado') => {
    const lid = `cn-bl-${id}-${k}`
    const contas = Array.from({ length: quantos }, (_, j) => conta(j, sitLote === 'liberado' ? 'liberada' : sitLote === 'recusado' ? 'recusada' : 'aguardando_cliente', lid, `l${k}-`))
    const total = +contas.reduce((s, x) => s + x.valor, 0).toFixed(2)
    const titulo = texto(c, `Pagamentos de ${['hoje', 'amanhã', 'sexta', 'fim do mês'][k % 4]}`, k)
    add('bpo_lote', { id: lid, cliente_id: id, titulo, conta_ids: contas.map((x) => x.id), total, saldo: valor(c, k + 1, 20_000), expira_em: em(maisDias(k % 3), '17:00'), situacao: sitLote, aprovacoes: sitLote === 'aprovado' || sitLote === 'liberado' ? [{ nome: 'João Batista', quando: em(HOJE, '10:00'), canal: 'app' }] : [], removidos: sitLote === 'parcial' ? contas.slice(0, 1).map((x) => x.id) : [], motivo: sitLote === 'recusado' ? texto(c, 'o aluguel já foi pago por fora') : null, preparado_por: 'Contas a Pagar (integrante)', conferido_por: 'Marina Teixeira', aprovadores_necessarios: total > 20_000 ? 2 : 1, modo_pagamento: 'M1', cartao_id: null })
  }
  lote(0, m, 'aguardando')
  if (i === 0) {
    const sits = ['parcial', 'recusado', 'liberado', 'aguardando', 'aprovado'] as const
    for (let k = 1; k < Math.min(m, 25); k++) lote(k, 1 + (k % 5), sits[(k - 1) % 5])
  }
  const etapas: BpoConta['etapa'][] = ['capturada', 'conferida', 'em_lote', 'aprovada', 'liberada', 'paga', 'recusada']
  for (let k = 0; k < m; k++) {
    conta(k, etapas[k % etapas.length], null)
    add('bpo_conta', { id: `cn-br-${id}-${k}`, cliente_id: id, tipo: 'receber', contraparte: texto(c, ['Odontoprev (convênio)', 'iFood repasse', 'Cliente balcão'][k % 3], k), categoria: 'Vendas', valor: valor(c, k, 510), vencimento: data(c, k + 3), origem: 'Omie', etapa: (['aberta', 'recebida', 'atrasada'] as const)[k % 3], digitado_por_nome: 'Contas a Receber (integrante)', conferencias: [], lote_id: null })
    add('bpo_fornecedor', { id: `cn-bf-${id}-${k}`, cliente_id: id, nome: texto(c, k < 8 ? FORNECEDORES[k] : `${FORNECEDORES[k % 8]} ${k}`, k), documento: opcional(c, '18.442.907/0001-31') ?? undefined, banco: opcional(c, 'Itaú · ag. 0412 · c/c 33.120-4') ?? undefined, risco: (['recorrente', 'novo', 'recorrente', 'alterado'] as const)[k % 4], dados_bancarios_confirmados_em: opcional(c, k % 4 === 1 ? null : '2026-03-02'), confirmado_por: opcional(c, 'Lucas Prado'), canal_confirmacao: opcional(c, 'ligação ao telefone do cadastro') })
    add('bpo_transacao', { id: `cn-bt-${id}-${k}`, cliente_id: id, conta: 'Sicoob', data: maisDias(-(k % 12)), descricao: texto(c, ['PIX REC IFOOD REPASSE', 'BOLETO MOINHO SUL', 'TARIFA PACOTE PJ'][k % 3], k), valor: valor(c, k, 290) * (k % 3 ? -1 : 1), sugestao: ['Vendas no cartão', 'Matéria-prima', 'Tarifas bancárias'][k % 3], confianca: k % 4 ? 'alta' : 'baixa', situacao: k % 6 === 5 ? 'conciliada' : 'pendente', categoria: null })
    add('bpo_item_fila', { id: `cn-fq-${id}-${k}`, cliente_id: id, tipo: (['pedido', 'pagamento', 'pendencia'] as const)[k % 3], texto: texto(c, ['“Paguem o conserto do forno da Assistec”', 'Conferir o boleto do Moinho Sul', 'Diferença no saldo do Itaú com o Omie'][k % 3], k), codigo: ['BPO-009', 'FIN-201', 'FIN-004'][k % 3], canal: (['whatsapp', 'app', 'interno', 'email'] as const)[k % 4], prazo: data(c, k), prazo_legal: opcional(c, k % 7 ? null : maisDias(3)), bola: (['bpo', 'cliente', 'bpo', 'terceiro'] as const)[k % 4], responsavel_nome: opcional(c, analista), situacao: 'aberto', faltando: k % 5 === 3 ? ['boleto ou nota', 'valor'] : [], sla_inicio: opcional(c, em('2026-11-17', '10:00')), sla_meta_h: 24, detalhe: opcional(c, texto(c, 'João mandou áudio; falta o boleto para conferir', k)) ?? undefined, valor: opcional(c, k % 3 === 1 ? valor(c, k, 700) : null), visibilidade: 'compartilhada' })
    if (i === 0 || k < 1) {
      const lido = k % 3 > 0
      add('bpo_documento', { id: `cn-bd-${id}-${k}`, cliente_id: id, nome_arquivo: `${c.texto === 'sem-espaco' || c.texto === 'longo' ? 'NFe35261112345678000190550010000088121000088120-' : ''}boleto-${k}.pdf`, tipo_documento: (['boleto', 'nota', 'comprovante', 'outro'] as const)[k % 4], canal: (['whatsapp', 'email', 'app', 'dda'] as const)[k % 4], remetente: texto(c, 'João Batista', k), recebido_em: em(HOJE, '08:42'), situacao: (['recebido', 'lido', 'lancado', 'recebido', 'lido', 'descartado'] as const)[k % 6], leitura: lido ? { fornecedor: texto(c, FORNECEDORES[k % 8], k), valor: valor(c, k, 480), vencimento: data(c, k), categoria: CATEGORIAS[k % 5], confianca: k % 2 ? 'alta' : 'baixa' } : null, checagens: k % 6 === 4 ? [{ tipo: 'duplicidade', texto: texto(c, 'Parece duplicada: já existe Hortifruti Vale de R$ 3.960,00', k) }] : [], lido_por: lido ? 'Contas a Pagar (integrante)' : null })
    }
  }
  const rotinas = base.bpo_rotina.filter((r) => r.cliente_id === PRINCIPAL)
  const quantas = i ? rotinas.length : m
  for (let k = 0; k < quantas; k++) {
    const r = rotinas[k % rotinas.length]
    add('bpo_rotina', { id: `cn-br-${id}-r${k}`, cliente_id: id, ordem: k, cadencia: r.cadencia, nome: texto(c, r.nome, k), quando: r.quando, codigo: r.codigo, ativa: true, feita_em: k % 3 === 0 ? em(HOJE, '08:20') : null, feita_por: k % 3 === 0 ? 'Lucas Prado' : null })
  }
  for (const [k, tipo] of (['relatorio', 'fechamento'] as const).entries()) add('bpo_entrega', { id: `cn-be-${id}-${k}`, cliente_id: id, competencia: '2026-10', tipo, situacao: (i + k) % 3 ? 'pendente' : 'enviado', enviado_em: (i + k) % 3 ? null : em('2026-11-04'), enviado_por: (i + k) % 3 ? null : 'Marina Teixeira' })
  add('bpo_volume', { id: `cn-bv-${id}`, cliente_id: id, competencia: '2026-11', itens: [{ unidade: 'lançamentos', quantidade: Math.round(lanc), preco: 2.5 }, { unidade: 'conciliações', quantidade: 388, preco: 0 }, { unidade: 'pagamentos preparados', quantidade: 46, preco: 0 }], contestacoes: i % 6 === 1 ? [{ id: 'ct', unidade: 'lançamentos', quantidade: 12, motivo: texto(c, 'doze lançamentos vieram duplicados'), por: 'João Batista', situacao: 'aberta' }] : [], situacao: i % 6 === 1 ? 'contestado' : i % 6 === 3 ? 'faturado' : 'aberto', extra_valor: i % 6 === 3 ? valor(c, i, 120) : 0 })
}

function frenteContratantes(add: Add, c: Cenario, n: number) {
  for (let i = 0; i < n; i++) {
    const id = i === 0 ? 'sb-alfa' : `cn-sb${i}`
    const m = i === 0 ? n : 1 + (i % 3)
    const finais = Array.from({ length: m }, (_, k) => ({ id: `cn-cf${i}-${k}`, nome: empresa(c, i + k * 3), cnpj: '12.884.330/0001-12', regime: ['Simples Nacional', 'Lucro Presumido', 'Lucro Real'][k % 3], departamentos: [['dp', 'fiscal'], ['dp'], ['fiscal', 'contabil']][k % 3] }))
    add('subinquilino', {
      id,
      nome: texto(c, `Escritório ${['Alfa', 'Beta', 'Gama', 'Delta', 'Ômega'][i % 5]}${i > 4 ? ` ${i}` : ''} Contabilidade`, i),
      cnpj: '31.402.118/0001-07',
      tema_id: ['horizonte', 'verde-campo', 'condesp', 'requinte'][i % 4],
      escopo_mae: [['dp', 'fiscal'], ['dp', 'fiscal', 'contabil'], ['dp']][i % 3],
      modo_contato: (['marca', 'invisivel', 'direto'] as const)[i % 3],
      convidados_max: 10,
      transferencia: i % 2 ? 'total' : 'parcial',
      contrato: { sla_h: 48, inicio: '2026-02-01', preco_empresa: valor(c, i, 180), aviso_previo_dias: 60 },
      suboperadores: ['Heild (plataforma)', 'Nuvem da plataforma'],
      procuracoes: finais.map((f, k) => ({ empresa: f.nome, situacao: (['outorgada', 'certificado_no_cofre', 'contratante_transmite'] as const)[k % 3] })),
      clientes_finais: finais,
      situacao: (['ativo', 'entrada', 'ativo', 'saida'] as const)[i % 4],
      sla_mes: [97, 88, 100, 0][i % 4],
      margem: c.valores === 'extremos' ? [-1_234.5, 0, 137.5][i % 3] : [38, 12, -4][i % 3],
      horas_mes: c.valores === 'extremos' ? 12_345.5 : 22 + i,
      honorario_mes: valor(c, i, 4_000),
    })
    for (let k = 0; k < m; k++) {
      add('bpo_item_fila', { id: `cn-fe${i}-${k}`, subinquilino_id: id, cliente_final: finais[k].nome, departamento: finais[k].departamentos[0], tipo: k % 3 === 2 ? 'revisao' : 'pedido', texto: texto(c, ['Rescisão de João Silva', 'Folha de novembro', 'Transmitir PGDAS-D de outubro'][k % 3], k), codigo: ['DP-027', 'DP-014', 'FIS-009'][k % 3], canal: 'portal', prazo: data(c, k), prazo_legal: opcional(c, maisDias(6)), bola: (['bpo', 'contratante', 'cliente_final'] as const)[k % 3], responsavel_nome: opcional(c, 'Lucas Prado'), situacao: 'aberto', faltando: k % 3 === 2 ? ['CTPS digital'] : [], sla_inicio: em('2026-11-17'), sla_meta_h: 48, detalhe: opcional(c, 'aviso prévio trabalhado') ?? undefined, visibilidade: 'compartilhada' })
      if (k < 40) add('bpo_convidado', { id: `cn-bg${i}-${k}`, subinquilino_id: id, nome: texto(c, ['Renata Alves', 'Diego Moura', 'Paulo Alves'][k % 3], k), email: `renata.alves.${k}@escritorioalfacontabilidade.com.br`, papel: (['responsavel_tecnico', 'equipe', 'socio'] as const)[k % 3], situacao: (['ativo', 'convidado', 'desativado'] as const)[k % 3] })
    }
    add('bpo_entrega', { id: `cn-bes${i}`, subinquilino_id: id, competencia: '2026-10', tipo: 'relatorio_contratante', situacao: i % 2 ? 'pendente' : 'enviado', enviado_em: i % 2 ? null : em('2026-11-05'), enviado_por: i % 2 ? null : 'Marina Teixeira' })
    add('bpo_volume', { id: `cn-bvs${i}`, subinquilino_id: id, competencia: '2026-11', itens: [{ unidade: 'empresas ativas', quantidade: m, preco: valor(c, i, 180) }, { unidade: 'holerites', quantidade: 214, preco: 0 }, { unidade: 'rescisões', quantidade: 3, preco: 120 }], contestacoes: i % 3 === 1 ? [{ id: 'ct', unidade: 'holerites', quantidade: 2, motivo: texto(c, 'dois holerites refeitos'), por: 'Carolina Beta', situacao: 'aberta' }] : [], situacao: i % 3 === 1 ? 'contestado' : 'aberto', extra_valor: 0 })
  }
}

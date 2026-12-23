import { agora, somar, somarMeses, deReais, diasEntre, emReais, hoje, paraReais, percentual } from '../dinheiro.ts'
import { autorizado, banco, politica, exigirCartao, exigirLinha, gravar, novoId, pessoaAtual, quem, recusar, type Reg } from '../banco-pedido.ts'
import type { E } from '../entradas.ts'
import { descontosJaDados } from './cobranca.ts'
import { descontoDoAditivo, mensalComDecimo, passaDoLimite, pctTexto, MESES_DO_ACUMULADO, setorDe, valeNa } from '../regras.ts'

/** Contrato, aditivo, reajuste, avulso e despesa. Mudança de contrato é aditivo, daqui para a frente (09, 4). */
const mesDeHoje = () => hoje().slice(0, 7)
const itensDe = (id: string) => banco().lerPor('item_contrato', 'contrato_id', id)
const novoItem = (contrato_id: string, i: { servico: string; descricao: string; valor_centavos: number; tipo_cobranca: string; faixa?: string }, de: string): Reg => ({
  id: novoId('ic'), contrato_id, servico: i.servico, descricao: i.descricao, setor_id: setorDe(i.servico), valor: paraReais(i.valor_centavos), tipo_cobranca: i.tipo_cobranca, faixa: i.faixa ?? null, vigente_de: de, vigente_ate: null,
})
const contratoAtivo = (id: string) => {
  const c = exigirLinha('contrato_honorarios', id, 'o contrato')
  if (c.situacao !== 'ativo') recusar('Só contrato ativo recebe aditivo.')
  return c
}
/** Encerrado para o futuro ainda cobra até lá: o contrato novo começa quando ele termina. */
const exigirSemSobreposicao = (cliente_id: string, de: string, exceto?: string) => {
  const x = banco().lerPor('contrato_honorarios', 'cliente_id', cliente_id).find((c) => c.id !== exceto && c.situacao === 'encerrado' && c.vigente_ate && c.vigente_ate > de)
  if (x) recusar(`O contrato ${x.numero} ainda vale até ${x.vigente_ate}: o novo começa em ${x.vigente_ate} ou depois.`)
}
/** Integrante em ação que pede pessoa: sem cartão próprio aqui, é proposta que uma pessoa registra. */
const soPessoa = (oque: string) => pessoaAtual() ?? recusar(`${oque} é de uma pessoa: o integrante propõe, quem registra é a equipe.`, 'SO_PESSOA_DECIDE')

/** Quanto o cliente deixa de pagar por mês com o contrato novo, contra o último dele que valeu nos doze meses antes. O 13º conta: tirá-lo é desconto. */
function reducaoDoContratoNovo(cliente_id: string, de: string, novo: number) {
  const anterior = banco().lerPor('contrato_honorarios', 'cliente_id', cliente_id).filter((c) => c.situacao === 'encerrado' && c.vigente_ate && c.vigente_ate > c.vigente_de && c.vigente_ate >= somarMeses(de, -MESES_DO_ACUMULADO)).sort((a, b) => (a.vigente_ate < b.vigente_ate ? 1 : -1))[0]
  if (!anterior) return null
  const base = mensalComDecimo(itensDe(anterior.id).filter((i) => valeNa(i as never, somarMeses(anterior.vigente_ate, -1))) as never, anterior.politica_13o)
  const semDecimo = somar(itensDe(anterior.id).filter((i) => valeNa(i as never, somarMeses(anterior.vigente_ate, -1))).map((i) => deReais(i.valor)))
  return base > novo ? { anterior, base, semDecimo, desconto: base - novo } : null
}

/** O que muda no contrato quando o aditivo passa a valer. Guardado no próprio aditivo. */
interface Mudanca {
  incluir: { servico: string; descricao: string; valor_centavos: number; tipo_cobranca: string; faixa?: string }[]
  alterar: { item_id: string; valor_centavos: number }[]
  encerrar: string[]
  dia_vencimento?: number
}
function vigorar(a: Reg, c: Reg): [string, Reg][] {
  const m = a.extras?.mudanca as Mudanca
  // Competência que já tem fatura não é recalculada: aditivo nunca volta no tempo. O acordo é saldo de fatura antiga, não a do mês.
  const faturada = banco().lerPor('cobranca', 'cliente_id', c.cliente_id).find((x) => x.contrato_id === c.id && x.origem !== 'acordo' && x.competencia >= a.vigente_de && x.situacao !== 'cancelada' && x.situacao !== 'substituida')
  if (faturada) recusar(`A competência ${faturada.competencia} já foi faturada: o aditivo vale a partir da próxima.`)
  const itens = itensDe(c.id)
  const item = (id: string) => itens.find((i) => i.id === id) ?? recusar(`O item ${id} não é deste contrato.`)
  return [
    ...m.encerrar.map((id) => ['item_contrato', { ...item(id), vigente_ate: a.vigente_de }] as [string, Reg]),
    ...m.alterar.flatMap((x) => {
      const i = item(x.item_id)
      return [['item_contrato', { ...i, vigente_ate: a.vigente_de }], ['item_contrato', { ...i, id: novoId('ic'), valor: paraReais(x.valor_centavos), vigente_de: a.vigente_de, vigente_ate: null, versao_linha: undefined, criado_em: agora().toISOString() }]] as [string, Reg][]
    }),
    ...m.incluir.map((i) => ['item_contrato', novoItem(c.id, i, a.vigente_de)] as [string, Reg]),
    ['contrato_honorarios', { ...c, versao: a.versao_para, ...(m.dia_vencimento ? { dia_vencimento: m.dia_vencimento } : {}) }],
  ]
}

export const contratos = {
  criar(e: E<'contrato.criar'>) {
    autorizado('contrato.criar', e.cliente_id)
    const cliente = exigirLinha('cliente', e.cliente_id, 'o cliente')
    if (banco().lerPor('contrato_honorarios', 'cliente_id', e.cliente_id).some((c) => ['ativo', 'aguardando_assinatura', 'suspenso'].includes(c.situacao))) recusar(`${cliente.nome} já tem contrato: mude por aditivo.`)
    exigirSemSobreposicao(e.cliente_id, e.vigente_de)
    // Encerrar e refazer por menos é um desconto como o do aditivo: a mesma conta, e a mesma alçada.
    const mensal = somar(e.itens.map((i) => i.valor_centavos))
    const comDecimo = mensalComDecimo(e.itens.map((i) => ({ servico: i.servico, valor: paraReais(i.valor_centavos), vigente_de: e.vigente_de, vigente_ate: null })) as never, e.politica_13o)
    const r = reducaoDoContratoNovo(e.cliente_id, e.vigente_de, comDecimo)
    const jaDado = r ? descontosJaDados(e.cliente_id) : 0
    const x = r ? exigirCartao({ ferramenta: 'contrato.criar', papel: passaDoLimite({ desconto: r.desconto, base: r.base, antes: jaDado, maximo: Number(politica().acordo_desconto_max) }) ? 'administrador' : 'financeiro', outraPessoa: true, cliente_id: e.cliente_id, registro: { tabela: 'contrato_honorarios', id: r.anterior.id }, resumo: `Contrato novo de ${cliente.nome} por ${emReais(mensal)} por mês${comDecimo !== mensal || r.base !== r.semDecimo ? ` (com o 13º, ${emReais(comDecimo)})` : ''}, ${emReais(r.desconto)} a menos que o anterior (${r.anterior.numero}, ${emReais(r.base)}${r.base !== r.semDecimo ? ' com o 13º' : ''})${jaDado ? `, e o cliente já teve ${pctTexto(jaDado)} em doze meses` : ''}` }) : {}
    const n = banco().obter('numerador', 'contrato')
    const ultimo = (n?.ultimo ?? 0) + 1
    const c: Reg = {
      id: novoId('ch'), cliente_id: e.cliente_id, numero: `CH-${hoje().slice(0, 4)}-${String(ultimo).padStart(4, '0')}`, versao: 1, vigente_de: e.vigente_de, vigente_ate: null, situacao: 'aguardando_assinatura', dia_vencimento: e.dia_vencimento,
      meio_pagamento: e.meio_pagamento, indice: e.indice, data_base: e.data_base, politica_13o: e.politica_13o, decimo_na_entrada: e.decimo_na_entrada, retencoes: e.retencoes,
      ...(r ? { extras: { concessao: { em: hoje(), base_centavos: r.base, desconto_centavos: r.desconto, de: r.anterior.id } } } : {}),
    }
    gravar([['numerador', { ...(n ?? {}), id: 'contrato', ultimo }], ['contrato_honorarios', c], ...e.itens.map((i) => ['item_contrato', novoItem(c.id, i, e.vigente_de)] as [string, Reg])], { nome: 'contrato.criar', ferramenta: 'contrato.criar', cliente_id: e.cliente_id, ref: c.id, texto: `${quem()} montou o contrato ${c.numero} de ${cliente.nome}: ${emReais(e.itens.reduce((s, i) => s + i.valor_centavos, 0))} por mês, esperando a assinatura`, dados: { ...(r ? { desconto_centavos: r.desconto } : {}), ...x } })
    return { id: c.id, numero: c.numero }
  },

  registrarAssinatura(e: E<'contrato.registrar_assinatura'>) {
    const c = exigirLinha('contrato_honorarios', e.contrato_id, 'o contrato')
    autorizado('contrato.aditar', c.cliente_id)
    soPessoa('Registrar a assinatura')
    if (c.situacao !== 'aguardando_assinatura') recusar('Este contrato não está esperando assinatura.')
    if (banco().lerPor('contrato_honorarios', 'cliente_id', c.cliente_id).some((x) => x.id !== c.id && x.situacao === 'ativo')) recusar('O cliente já tem um contrato ativo.')
    exigirSemSobreposicao(c.cliente_id, c.vigente_de, c.id)
    gravar([['contrato_honorarios', { ...c, situacao: 'ativo', extras: { ...(c.extras ?? {}), assinatura_ref: e.assinatura_ref } }]], { nome: 'contrato.ativar', ferramenta: 'contrato.aditar', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} registrou a assinatura do contrato ${c.numero}: ativo` })
    return { id: c.id }
  },

  aditar(e: E<'contrato.aditar'>) {
    const c = contratoAtivo(e.contrato_id)
    autorizado('contrato.aditar', c.cliente_id)
    if (e.vigente_de < mesDeHoje()) recusar('Aditivo não é retroativo: escolha a competência atual ou uma futura.')
    if (!e.incluir.length && !e.alterar.length && !e.encerrar_itens.length && !e.dia_vencimento) recusar('O aditivo não muda nada.')
    const itens = itensDe(c.id)
    const item = (id: string) => itens.find((i) => i.id === id && !i.vigente_ate) ?? recusar(`O item ${id} não está vigente neste contrato.`)
    const diff = [
      ...e.encerrar_itens.map((id) => ({ campo: item(id).descricao, de: item(id).valor, para: null })),
      ...e.alterar.map((x) => ({ campo: item(x.item_id).descricao, de: item(x.item_id).valor, para: paraReais(x.valor_centavos) })),
      ...e.incluir.map((i) => ({ campo: i.descricao, de: null, para: paraReais(i.valor_centavos) })),
      ...(e.dia_vencimento ? [{ campo: 'dia de vencimento', de: c.dia_vencimento, para: e.dia_vencimento }] : []),
    ]
    const mudanca: Mudanca = { incluir: e.incluir, alterar: e.alterar, encerrar: e.encerrar_itens, ...(e.dia_vencimento ? { dia_vencimento: e.dia_vencimento } : {}) }
    const a: Reg = { id: novoId('ad'), contrato_id: c.id, tipo: e.tipo, situacao: 'proposto', vigente_de: e.vigente_de, resumo: e.resumo, diff, versao_para: c.versao + 1, extras: { mudanca } }
    gravar([['aditivo', a]], { nome: 'contrato.aditar', ferramenta: 'contrato.aditar', cliente_id: c.cliente_id, ref: a.id, texto: `${quem()} preparou um aditivo de ${c.numero}: ${e.resumo}` })
    return { id: a.id }
  },

  enviarAditivo(e: E<'contrato.enviar_aditivo'>) {
    const a = exigirLinha('aditivo', e.aditivo_id, 'o aditivo')
    const c = contratoAtivo(a.contrato_id)
    if (a.situacao !== 'proposto' || a.tipo === 'reajuste') recusar('Este aditivo não está para enviar.')
    // Desconto acima do percentual da política é do Administrador, e quem pede não aprova (09, 4.2).
    const d = descontoDoAditivo(itensDe(c.id).filter((i) => valeNa(i as never, a.vigente_de)) as never, a.extras.mudanca as Mudanca, a.tipo)
    // Os doze meses do cliente somam, em aditivos e acordos: três descontos pequenos são um grande.
    const jaDado = descontosJaDados(c.cliente_id, a.id)
    const acima = passaDoLimite({ desconto: d.desconto, base: d.base, antes: jaDado, maximo: Number(politica().acordo_desconto_max) })
    const x = exigirCartao({ ferramenta: 'contrato.enviar_aditivo', papel: acima ? 'administrador' : 'financeiro', outraPessoa: d.desconto > 0, cliente_id: c.cliente_id, registro: { tabela: 'aditivo', id: a.id }, resumo: `Enviar para assinatura o aditivo de ${c.numero}: ${a.resumo}, a partir de ${a.vigente_de}${d.desconto ? `. ${d.reducao === d.desconto ? 'Redução' : 'Desconto'} de ${emReais(d.desconto)} por mês sobre ${emReais(d.base)}${jaDado ? `, e o cliente já teve ${pctTexto(jaDado)} em doze meses` : ''}` : ''}` })
    gravar([['aditivo', { ...a, situacao: 'aguardando_assinatura', comunicado_em: agora().toISOString(), extras: { ...a.extras, ...(d.desconto ? { concessao: { em: hoje(), base_centavos: d.base, desconto_centavos: d.desconto } } : {}) } }]], { nome: 'contrato.enviar_aditivo', ferramenta: 'contrato.enviar_aditivo', cliente_id: c.cliente_id, ref: a.id, texto: `${quem()} aprovou o envio do aditivo de ${c.numero}`, dados: { ...(d.desconto ? { desconto_centavos: d.desconto } : {}), ...x } })
    return { id: a.id }
  },

  registrarAceite(e: E<'contrato.registrar_aceite'>) {
    const a = exigirLinha('aditivo', e.aditivo_id, 'o aditivo')
    const c = contratoAtivo(a.contrato_id)
    autorizado('contrato.aditar', c.cliente_id)
    soPessoa('Registrar o aceite')
    if (a.situacao !== 'aguardando_assinatura') recusar('Este aditivo não está esperando aceite.')
    if (e.aceito && a.versao_para !== c.versao + 1) recusar('Outro aditivo passou na frente: prepare este de novo sobre a versão atual.')
    gravar([['aditivo', { ...a, situacao: e.aceito ? 'vigente' : 'recusado', assinatura: { ref: e.aceite_ref, em: agora().toISOString() } }], ...(e.aceito ? vigorar(a, c) : [])], { nome: 'contrato.registrar_aceite', ferramenta: 'contrato.aditar', cliente_id: c.cliente_id, ref: a.id, texto: `Aditivo de ${c.numero} ${e.aceito ? `aceito: vale a partir de ${a.vigente_de}` : 'recusado pelo cliente'} (registrado por ${quem()})` })
    return { id: a.id }
  },

  encerrar(e: E<'contrato.encerrar'>) {
    const c = exigirLinha('contrato_honorarios', e.contrato_id, 'o contrato')
    if (c.situacao !== 'ativo' && c.situacao !== 'suspenso') recusar('Este contrato não está ativo.')
    if (e.vigente_ate < mesDeHoje()) recusar('O encerramento não é retroativo.')
    const x = exigirCartao({ ferramenta: 'contrato.encerrar', papel: 'financeiro', outraPessoa: true, cliente_id: c.cliente_id, registro: { tabela: 'contrato_honorarios', id: c.id }, resumo: `Encerrar o contrato ${c.numero} em ${e.vigente_ate}. Motivo: ${e.motivo}` })
    gravar([['contrato_honorarios', { ...c, situacao: 'encerrado', vigente_ate: e.vigente_ate, encerrado_motivo: e.motivo }]], { nome: 'contrato.encerrar', ferramenta: 'contrato.encerrar', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} encerrou o contrato ${c.numero} em ${e.vigente_ate}: ${e.motivo}`, dados: x })
    return { id: c.id }
  },

  /** Reajuste em dois passos (09, 4.4): comunica com cartão, e só depois aplica, com outro. */
  comunicarReajuste(e: E<'reajuste.comunicar'>) {
    const c = contratoAtivo(e.contrato_id)
    if (e.vigente_de <= mesDeHoje()) recusar('O reajuste vale de uma competência futura: o cliente é avisado antes.')
    if (c.indice === 'sem reajuste') recusar('Este contrato é sem reajuste: mude por aditivo.')
    const itens = itensDe(c.id).filter((i) => valeNa(i as never, e.vigente_de))
    const reajustes = banco().lerPor('aditivo', 'contrato_id', c.id).filter((a) => a.tipo === 'reajuste')
    if (reajustes.some((a) => a.situacao === 'comunicado')) recusar('Já há um reajuste comunicado para este contrato.')
    // O reajuste é anual, no aniversário (09, 4.3). Fora disso é exceção: tem motivo, e quem pede não aprova.
    const ultimo = reajustes.filter((a) => a.situacao === 'vigente').map((a) => a.vigente_de as string).sort().at(-1) ?? (c.vigente_de as string)
    const fora = [
      ...(Number(c.data_base) && Number(e.vigente_de.slice(5, 7)) !== Number(c.data_base) ? [`fora da data-base (mês ${c.data_base})`] : []),
      ...(e.vigente_de < somarMeses(ultimo, 12) ? [`antes de doze meses ${reajustes.some((a) => a.situacao === 'vigente') ? 'do último reajuste' : 'do começo do contrato'} (${ultimo})`] : []),
    ].join(' e ')
    if (fora && !e.motivo) recusar(`O reajuste em ${e.vigente_de} está ${fora}: diga o motivo, e outra pessoa aprova.`)
    const alterar = itens.map((i) => ({ item_id: i.id, valor_centavos: deReais(i.valor) + percentual(deReais(i.valor), e.percentual) }))
    const de = itens.reduce((s, i) => s + deReais(i.valor), 0)
    const para = alterar.reduce((s, i) => s + i.valor_centavos, 0)
    const x = exigirCartao({ ferramenta: 'reajuste.aplicar', papel: 'administrador', outraPessoa: !!fora, cliente_id: c.cliente_id, registro: { tabela: 'contrato_honorarios', id: c.id }, resumo: `Comunicar reajuste de ${e.percentual}% (${c.indice}) no contrato ${c.numero}: de ${emReais(de)} para ${emReais(para)}, a partir de ${e.vigente_de}${fora ? `. Atenção: ${fora}. Motivo: ${e.motivo}` : ''}` })
    const a: Reg = {
      id: novoId('ad'), contrato_id: c.id, tipo: 'reajuste', situacao: 'comunicado', vigente_de: e.vigente_de, resumo: `Reajuste de ${e.percentual}% (${c.indice})`, versao_para: c.versao + 1, comunicado_em: agora().toISOString(),
      diff: itens.map((i, k) => ({ campo: i.descricao, de: i.valor, para: paraReais(alterar[k]!.valor_centavos) })), extras: { mudanca: { incluir: [], alterar, encerrar: [] }, percentual: e.percentual, ...(fora ? { fora_da_regra: fora, motivo: e.motivo } : {}) },
    }
    gravar([['aditivo', a]], { nome: 'reajuste.comunicar', ferramenta: 'reajuste.aplicar', cliente_id: c.cliente_id, ref: a.id, texto: `${quem()} aprovou comunicar o reajuste de ${e.percentual}% em ${c.numero}`, dados: { de_centavos: de, para_centavos: para, ...(fora ? { fora_da_regra: fora, motivo: e.motivo } : {}), ...x } })
    return { id: a.id }
  },

  aplicarReajuste(e: E<'reajuste.aplicar'>) {
    const a = exigirLinha('aditivo', e.aditivo_id, 'o reajuste')
    const c = contratoAtivo(a.contrato_id)
    if (a.tipo !== 'reajuste' || a.situacao !== 'comunicado') recusar('Só se aplica reajuste já comunicado ao cliente.')
    if (a.versao_para !== c.versao + 1) recusar('O contrato mudou depois do comunicado: comunique o reajuste de novo.')
    const linhas = vigorar(a, c)
    const fora = a.extras?.fora_da_regra as string | undefined
    const x = exigirCartao({ ferramenta: 'reajuste.aplicar', papel: 'administrador', outraPessoa: !!fora, cliente_id: c.cliente_id, registro: { tabela: 'aditivo', id: a.id }, resumo: `Aplicar em ${c.numero}: ${a.resumo}, a partir de ${a.vigente_de}${fora ? `. Atenção: ${fora}. Motivo: ${a.extras.motivo}` : ''}` })
    gravar([...linhas, ['aditivo', { ...a, situacao: 'vigente' }]], { nome: 'reajuste.aplicar', ferramenta: 'reajuste.aplicar', cliente_id: c.cliente_id, ref: a.id, texto: `${quem()} aplicou ${a.resumo} em ${c.numero}, a partir de ${a.vigente_de}`, dados: x })
    return { id: a.id }
  },

  registrarAvulso(e: E<'avulso.registrar'>) {
    const cliente = exigirLinha('cliente', e.cliente_id, 'o cliente')
    autorizado('avulso.registrar', e.cliente_id)
    // O aceite do cliente é registrado por uma pessoa; sem ele, fica como proposta e não entra na fatura.
    const aceito = !!e.aceite_ref && !!pessoaAtual()
    const a: Reg = { id: novoId('sa'), cliente_id: e.cliente_id, atividade_id: e.atividade_id ?? null, descricao: e.descricao, valor: paraReais(e.valor_centavos), origem: e.tarefa_id ? 'tarefa' : 'manual', tarefa_id: e.tarefa_id ?? null, situacao: aceito ? 'a_faturar' : 'proposto', aceite_ref: aceito ? e.aceite_ref : null }
    gravar([['servico_avulso', a]], { nome: 'avulso.registrar', ferramenta: 'avulso.registrar', cliente_id: e.cliente_id, ref: a.id, texto: `${quem()} registrou o serviço avulso "${e.descricao}" de ${cliente.nome}: ${emReais(e.valor_centavos)}${aceito ? ', com aceite' : ', esperando o aceite do cliente'}` })
    return { id: a.id, situacao: a.situacao }
  },

  decidirAvulso(e: E<'avulso.decidir'>) {
    const a = exigirLinha('servico_avulso', e.avulso_id, 'o serviço avulso')
    autorizado('avulso.decidir', a.cliente_id)
    soPessoa('Decidir o serviço avulso')
    if (a.situacao === 'faturado') recusar('Já está numa fatura: cancele ou substitua a cobrança.')
    if (a.situacao === 'cancelado') recusar('Este serviço já foi cancelado.', 'JA_DECIDIDO')
    if (e.decisao === 'aceito' && !e.aceite_ref) recusar('Diga onde está o aceite do cliente (mensagem, assinatura ou documento).')
    if (e.decisao === 'cancelado' && !e.motivo) recusar('Cancelar pede motivo.')
    const x = e.decisao === 'cancelado' ? exigirCartao({ ferramenta: 'avulso.decidir', papel: 'financeiro', outraPessoa: true, cliente_id: a.cliente_id, registro: { tabela: 'servico_avulso', id: a.id }, resumo: `Cancelar o serviço avulso "${a.descricao}" (${emReais(deReais(a.valor))}), que não será cobrado. Motivo: ${e.motivo}` }) : {}
    gravar([['servico_avulso', { ...a, situacao: e.decisao === 'aceito' ? 'a_faturar' : 'cancelado', aceite_ref: e.aceite_ref ?? a.aceite_ref, motivo: e.motivo ?? null }]], { nome: 'avulso.decidir', ferramenta: 'avulso.decidir', cliente_id: a.cliente_id, ref: a.id, texto: `${quem()} ${e.decisao === 'aceito' ? 'registrou o aceite de' : 'cancelou'} "${a.descricao}"${e.motivo ? `: ${e.motivo}` : ''}`, dados: { valor_centavos: deReais(a.valor), ...x } })
    return { id: a.id }
  },

  registrarDespesa(e: E<'despesa.registrar'>) {
    const cliente = exigirLinha('cliente', e.cliente_id, 'o cliente')
    autorizado('despesa.registrar', e.cliente_id)
    if (diasEntre(hoje(), e.pago_em) > 0) recusar('A despesa ainda não foi paga: a data está no futuro.')
    const d: Reg = { id: novoId('da'), cliente_id: e.cliente_id, tipo: e.tipo, descricao: e.descricao, valor: paraReais(e.valor_centavos), pago_em: e.pago_em, adiantado_por: quem(), comprovante: e.comprovante ?? null, situacao: 'registrada' }
    gravar([['despesa_adiantada', d]], { nome: 'despesa.registrar', ferramenta: 'despesa.registrar', cliente_id: e.cliente_id, ref: d.id, texto: `${quem()} registrou ${emReais(e.valor_centavos)} adiantados para ${cliente.nome}: ${e.descricao}` })
    return { id: d.id }
  },

  conferirDespesa(e: E<'despesa.conferir'>) {
    const d = exigirLinha('despesa_adiantada', e.despesa_id, 'a despesa')
    autorizado('despesa.registrar', d.cliente_id)
    soPessoa('Conferir o comprovante')
    if (d.situacao !== 'registrada') recusar('Esta despesa já foi tratada.', 'JA_DECIDIDO')
    const comprovante = e.comprovante ?? d.comprovante ?? recusar('Sem comprovante a despesa não vai para a fatura do cliente.')
    gravar([['despesa_adiantada', { ...d, situacao: 'conferida', comprovante }]], { nome: 'despesa.conferir', ferramenta: 'despesa.registrar', cliente_id: d.cliente_id, ref: d.id, texto: `${quem()} conferiu o comprovante de "${d.descricao}": entra na próxima fatura` })
    return { id: d.id }
  },

  perdoarDespesa(e: E<'despesa.perdoar'>) {
    const d = exigirLinha('despesa_adiantada', e.despesa_id, 'a despesa')
    if (autorizado('despesa.perdoar', d.cliente_id).aprovacao || !pessoaAtual()) recusar('Perdoar despesa é de uma pessoa.', 'SO_PESSOA_DECIDE')
    if (d.situacao !== 'registrada' && d.situacao !== 'conferida') recusar('Só se perdoa despesa que ainda não foi para a fatura.')
    const x = exigirCartao({ ferramenta: 'despesa.perdoar', papel: 'financeiro', outraPessoa: true, cliente_id: d.cliente_id, registro: { tabela: 'despesa_adiantada', id: d.id }, resumo: `Perdoar ${emReais(deReais(d.valor))} de "${d.descricao}", adiantados pelo escritório. Motivo: ${e.motivo}` })
    gravar([['despesa_adiantada', { ...d, situacao: 'perdoada', motivo: e.motivo }]], { nome: 'despesa.perdoar', ferramenta: 'despesa.perdoar', cliente_id: d.cliente_id, ref: d.id, texto: `${quem()} perdoou ${emReais(deReais(d.valor))} de "${d.descricao}": ${e.motivo}`, dados: { valor_centavos: deReais(d.valor), ...x } })
    return { id: d.id }
  },
}

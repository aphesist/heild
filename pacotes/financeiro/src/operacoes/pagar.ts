import { ErroAlcada } from '@heild/dominio'
import { dataCurta, deReais, dia, emReais, hoje, paraReais, agora, somar, somarDias } from '../dinheiro.ts'
import { aprovadores, autorizado, avisoDaGestao, banco, exigirCartao, exigirLinha, exigirMesAberto, gravar, mesFechado, novoId, pessoaAtual, primeiroMesAberto, pessoaResponsavel, politica, quem, recusar, type Reg } from '../banco-pedido.ts'
import type { E } from '../entradas.ts'
import { alcadaDaConta, grupoDeAlcada, somaNaAlcada, JANELA_ALCADA, hashDeDuplicidade, creditoDoCliente as creditoEmNomeDoCliente, contaDoProvedor, creditoDoProvedor, DIAS_PARECIDOS, diaNoProvedor, esperaAviso, mesmoDinheiro, talvezLiquido, normalizar, normalizarDocumento, raizDoDocumento, SETOR } from '../regras.ts'
import { baixa, creditoDoCliente, exigirDoCliente, partesDe, pessoaOuDecisao, recebimentosDe, semEsteRecebimento, temAberta } from './cobranca.ts'

/** Contas a pagar do escritório e conciliação (09, 6). O dinheiro sai no banco: aqui se aprova e se registra. */
function contaDoEscritorio(id: string): Reg {
  const c = exigirLinha('conta_pagar', id, 'a conta')
  // A mesma tabela serve ao BPO (contas das empresas clientes): essas têm as operações delas.
  if (c.titular_tipo !== 'escritorio') recusar(`Não encontrei a conta ${id}.`, 'NAO_ENCONTRADO')
  return c
}
function lancamentoDoEscritorio(id: string): Reg {
  const l = exigirLinha('lancamento', id, 'o lançamento')
  if (l.titular_tipo !== 'escritorio') recusar(`Não encontrei o lançamento ${id}.`, 'NAO_ENCONTRADO')
  return l
}
function exigirCategoria(nome: string) {
  if (!banco().ler('categoria_gerencial').some((k) => k.nome === nome && k.ativa)) recusar(`A categoria "${nome}" não existe no plano gerencial.`)
}
const exigirCentro = (id?: string | null) => {
  if (id && !exigirLinha('centro_custo', id, 'o centro de custo').ativo) recusar('O centro de custo está inativo.')
}
const A_CLASSIFICAR = 'A classificar'

/** A conta paga no banco: baixa com a prova. Usada pela baixa manual e pela conciliação. */
function pagar(c: Reg, o: { pago_em: string; comprovante?: string | null; lancamento_id?: string | null }): Reg {
  if (c.situacao !== 'aprovada' && c.situacao !== 'agendada') recusar(c.situacao === 'paga' ? 'Esta conta já está paga.' : 'Pagamento sem aprovação registrada: a conta precisa ser aprovada antes da baixa.')
  return { ...c, situacao: 'paga', pago_em: o.pago_em, comprovante: o.comprovante ?? c.comprovante ?? null, lancamento_id: o.lancamento_id ?? null }
}

/** O que mais tem este valor e o banco ainda não mostrou: baixas de qualquer cliente em data próxima e cobranças em aberto. */
function doMesmoValor(l: Reg, valor: number, exceto: string[]): { baixas: string; abertas: string } {
  const igual = { valor: String(paraReais(valor)) }
  const baixas = banco().espiar('recebimento', banco().achar('recebimento', { igual, em: { coluna: 'situacao', valores: ['confirmado', 'nao_localizado'] }, entre: { coluna: 'pago_em', de: somarDias(dia(l.data), -DIAS_PARECIDOS), ate: somarDias(dia(l.data), 3) }, nulas: ['lancamento_id', 'parte_de', 'arquivado_em'] }, 20)).filter((r) => !exceto.includes(r.id) && !r.lancamento_id)
  const abertas = banco().espiar('cobranca', banco().achar('cobranca', { igual, em: { coluna: 'situacao', valores: ['emitida', 'paga_parcial', 'em_acordo'] }, nulas: ['sucessora_id', 'arquivado_em'] }, 20)).filter((c) => !exceto.includes(c.id))
  const nomes = new Map(banco().espiar('cliente', [...baixas, ...abertas].flatMap((x) => (x.cliente_id as string | null) ?? [])).map((k) => [k.id, String(k.nome)]))
  const nome = (id: string | null) => (id && nomes.get(id)) || 'sem cliente'
  const lista = (xs: string[]) => `${xs.slice(0, 5).join('; ')}${xs.length > 5 ? '; e outras' : ''}`
  return {
    baixas: baixas.length ? `Outras baixas deste valor sem extrato: ${lista(baixas.map((r) => `${nome(r.cliente_id)}, ${dataCurta(dia(r.pago_em))} (${r.id})`))}` : '',
    abertas: abertas.length ? `Cobranças em aberto deste valor: ${lista(abertas.map((c) => `${nome(c.cliente_id)}, ${c.numero}`))}` : '',
  }
}
const juntar = (x: { baixas: string; abertas: string }) => [x.baixas, x.abertas].filter(Boolean).join('. ')
/** Enquanto a conciliação errada dizia que a baixa entrou por fora, o provedor pode ter devolvido o pagamento dela: agora que ela volta a poder ser dele, uma pessoa diz. */
function devolvidoEnquantoErrada(c: Reg, r: Reg): [string, Reg][] {
  if (r.situacao !== 'confirmado' || r.id_externo || r.entrou_por === 'fora') return []
  const d = banco().lerPor('recebimento', 'sugestao_cobranca_id', c.id).find((x) => x.situacao === 'estornado' && x.origem === 'webhook' && x.id_externo && !x.talvez_igual_a && !x.arquivado_em && (deReais(x.valor) === deReais(r.valor) || talvezLiquido({ bruto: deReais(x.valor), pago_em: dia(x.pago_em) }, { valor: deReais(r.valor), data: dia(r.pago_em) })))
  if (!d) return []
  const fechado = mesFechado(d.competencia_caixa) || mesFechado(dia(d.estornado_em).slice(0, 7))
  const fato = `${c.numero}: o provedor devolveu ${emReais(deReais(d.valor))} em ${dataCurta(dia(d.estornado_em))}, e, sem esta conciliação, a baixa de ${emReais(deReais(r.valor))} de ${dataCurta(dia(r.pago_em))} pode ser esse dinheiro.`
  return [
    ...(fechado ? [] : [['recebimento', { ...d, talvez_igual_a: r.id, extras: { ...(d.extras ?? {}), duvida_desde: hoje() } }] as [string, Reg]]),
    avisoDaGestao({ id: `fin-duvida-${d.id}-${r.id}`, cliente_id: c.cliente_id, titulo: 'A baixa é o pagamento que o provedor devolveu?', corpo: fechado ? `${fato} Se for, estorne a baixa.` : `${fato} Responda se é o mesmo dinheiro: até lá, o mês não fecha.`, acao: { modulo: 'financeiro', recebimento_id: fechado ? r.id : d.id } }),
  ]
}
/**
 * Ligado o boleto à linha errada, o repasse dele, sem nome no extrato, pode ter entrado como outro pagamento do cliente. Solto o
 * boleto, os dois juntos contam o mesmo dinheiro duas vezes: a pessoa diz se é outro, ou desfaz também a conciliação do crédito.
 */
function creditoQueEraOBoleto(r: Reg) {
  if (!r.id_externo || !r.cliente_id || !['confirmado', 'nao_localizado'].includes(r.situacao)) return
  const liquido = deReais(r.valor) - deReais(r.tarifa)
  const dele = banco().lerPor('recebimento', 'cliente_id', r.cliente_id).find((x) => x.id !== r.id && !x.arquivado_em && !x.parte_de && !x.id_externo && x.origem === 'conciliacao' && !x.entrou_por && x.lancamento_id && x.situacao !== 'estornado' && deReais(x.valor) === liquido && mesmoDinheiro({ bruto: deReais(r.valor), liquido, pago_em: diaNoProvedor(r) }, { valor: liquido, data: dia(x.pago_em) }))
  if (dele) recusar(`Sem esta conciliação, o boleto de ${emReais(deReais(r.valor))} fica sem o extrato, e há um crédito de ${emReais(liquido)} em ${dataCurta(dia(dele.pago_em))} que não diz de quem é e tem o líquido exato dele. Se é o repasse do boleto, desfaça antes a conciliação dele (${dele.lancamento_id}) e concilie de novo depois desta. Se é outro dinheiro, confirme com \`mesmo_dinheiro\` falso.`)
}
/** O mesmo crédito, já devolvido ao cliente antes de a conciliação errada ser desfeita: o dinheiro saiu, e só a gestão acerta. */
function devolvidoQueEraOBoleto(r: Reg): [string, Reg][] {
  if (!r.id_externo || !r.cliente_id || !['confirmado', 'nao_localizado'].includes(r.situacao)) return []
  const liquido = deReais(r.valor) - deReais(r.tarifa)
  const rs = banco().lerPor('recebimento', 'cliente_id', r.cliente_id).filter((x) => x.id !== r.id && !x.arquivado_em)
  const voltou = (x: Reg) => somar(rs.filter((y) => y.situacao === 'estornado' && (y.id === x.id || y.parte_de === x.id)).map((y) => deReais(y.valor_estornado ?? y.valor)))
  const dele = rs.find((x) => !x.parte_de && !x.id_externo && x.origem === 'conciliacao' && !x.entrou_por && x.lancamento_id && deReais(x.valor) === liquido && voltou(x) > 0 && mesmoDinheiro({ bruto: deReais(r.valor), liquido, pago_em: diaNoProvedor(r) }, { valor: liquido, data: dia(x.pago_em) }))
  if (!dele) return []
  return [avisoDaGestao({ id: `fin-devolvido-boleto-${dele.id}`, cliente_id: r.cliente_id, titulo: 'Pode ter voltado ao cliente dinheiro que não era crédito', corpo: `Sem esta conciliação, o boleto de ${emReais(deReais(r.valor))} fica sem o extrato, e o crédito de ${emReais(liquido)} de ${dataCurta(dia(dele.pago_em))} tem o líquido exato dele. ${emReais(voltou(dele))} desse crédito já voltaram ao cliente: se era o repasse do boleto, ele recebeu de volta o que não pagou a mais. Confira no extrato, e decida como cobrar.`, acao: { modulo: 'financeiro', recebimento_id: dele.id } })]
}
/** Dinheiro vivo nunca tem linha própria no extrato, e o cheque só quando compensa: o crédito do banco pode ser outro. */
const emEspecie = (r: Reg) => /\b(DINHEIRO|ESPECIE|CHEQUE)\b/.test(normalizar(String(r.meio ?? '')))

/** O dinheiro deste crédito já foi registrado (pelo aviso do provedor ou à mão), em qualquer cobrança do cliente? `entrou_por`: por onde o extrato diz que este crédito entrou, ou nulo quando ele não diz. */
function jaRecebido(c: Reg, l: Reg, valor: number, resposta?: boolean): { ja?: Reg; entrou_por: 'provedor' | 'fora' | null } {
  const k = exigirLinha('cliente', c.cliente_id, 'o cliente')
  const cliente = { documento: normalizarDocumento(k.documento), cliente_nome: String(k.nome) }
  const credito = { descricao: String(l.descricao_extrato), conta_id: String(l.conta_id) }
  const doProvedor = creditoDoProvedor(credito, { nome: null }, cliente)
  const emNomeDele = creditoEmNomeDoCliente(credito, cliente)
  const entrou_por = doProvedor ? 'provedor' : emNomeDele ? 'fora' : null
  const indicado = (l.extras as { recebimento_id?: string } | null)?.recebimento_id
  const candidatos = new Map([...recebimentosDe(c), ...(indicado ? [exigirLinha('recebimento', indicado, 'o recebimento')] : [])].map((r) => [r.id, r]))
  const servem = [...candidatos.values()].filter((r) => !r.lancamento_id && !r.parte_de && !r.arquivado_em && (r.situacao === 'confirmado' || r.situacao === 'nao_localizado' || (r.situacao === 'estornado' && !!r.talvez_igual_a)) && (mesmoDinheiro({ bruto: deReais(r.valor), liquido: deReais(r.valor) - deReais(r.tarifa), pago_em: diaNoProvedor(r) }, { valor, data: dia(l.data) }) || (!entrou_por && esperaAviso(r) && talvezLiquido({ bruto: deReais(r.valor), pago_em: dia(r.pago_em) }, { valor, data: dia(l.data) }))))
  if (servem.some((r) => r.talvez_igual_a)) recusar('O provedor avisou um pagamento deste valor que pode ser uma baixa manual já feita: responda isso antes de conciliar.')
  if (resposta === false) return { entrou_por }
  const conexoes = servem.some((r) => r.conexao_id) ? banco().ler('conexao_cobranca') : []
  // Pagamento pelo boleto chega ao banco como repasse do provedor. Crédito em nome do cliente é outro dinheiro.
  // O extrato não diz de quem é: o mesmo valor em outra baixa ou cobrança já basta para a pessoa ter de escolher.
  const outros = !entrou_por && servem.some((r) => !r.conexao_id && r.entrou_por !== 'provedor') ? juntar(doMesmoValor(l, valor, [c.id, ...servem.map((r) => r.id)])) : ''
  const e = (r: Reg): 'mesmo' | 'outro' | 'duvida' => {
    if (r.id === indicado && !emEspecie(r)) return 'mesmo'
    if (emEspecie(r)) return doProvedor ? 'outro' : 'duvida'
    if (outros && !r.conexao_id && r.entrou_por !== 'provedor') return 'duvida'
    // Sem o aviso, dizer que foi pelo provedor é só a palavra de quem deu a baixa: se o extrato não confirma, pergunta-se.
    if (!r.conexao_id) return r.entrou_por === 'provedor' ? (doProvedor ? 'mesmo' : 'duvida') : r.entrou_por === 'fora' && doProvedor ? 'outro' : 'mesmo'
    const cx = conexoes.find((x) => x.id === r.conexao_id)
    if (creditoDoProvedor(credito, { nome: cx?.provedor ?? null, conta_id: contaDoProvedor(cx as never) }, cliente)) return 'mesmo'
    return emNomeDele || doProvedor ? 'outro' : 'duvida'
  }
  const quais = (x: string) => servem.filter((r) => e(r) === x)
  // A pessoa disse que é o mesmo: vale para o que estava em dúvida, antes do que o extrato já mostra ser outro.
  const mesmos = [quais('mesmo'), ...(resposta ? [quais('duvida'), quais('outro')] : [])].find((x) => x.length) ?? []
  const [duvida] = quais('duvida')
  const mais = outros || (!mesmos.length && duvida && !entrou_por ? juntar(doMesmoValor(l, valor, [c.id, duvida.id])) : '')
  if (!mesmos.length && duvida && (duvida.entrou_por === 'fora' || (!duvida.conexao_id && duvida.entrou_por !== 'provedor'))) {
    recusar(`Já há ${emReais(deReais(duvida.valor))} de ${k.nome} recebidos em ${dataCurta(dia(duvida.pago_em))} (${duvida.meio ?? 'meio não informado'}), por fora do provedor, e o extrato ${emNomeDele ? 'mostra o crédito em nome do cliente' : 'não diz de quem é este crédito'}. Diga em \`mesmo_dinheiro\` se é este dinheiro ou se é outro pagamento.${mais ? ` ${mais}.` : ''}`)
  }
  if (!mesmos.length && duvida) recusar(`Já há ${emReais(deReais(duvida.valor))} recebidos pelo provedor em ${dia(duvida.pago_em)}${duvida.conexao_id ? '' : ', segundo a baixa manual'}, e o extrato ${emNomeDele ? 'mostra o crédito em nome do cliente' : 'não diz de quem é este crédito'}. Diga em \`mesmo_dinheiro\` se é o repasse dele ou se é outro pagamento.${mais ? ` ${mais}.` : ''}`)
  // A cobrança escolhida primeiro; depois o que a importação indicou.
  const ja = mesmos.find((r) => r.cobranca_id === c.id) ?? mesmos.find((r) => r.id === indicado) ?? mesmos[0]
  // Nada daqui é este dinheiro, e o extrato não diz de quem ele é: se outro cliente tem uma baixa deste valor que o banco ainda não mostrou, é ela que a linha pode ser.
  const deOutros = !ja && !entrou_por ? doMesmoValor(l, valor, [c.id, ...servem.map((r) => r.id)]).baixas : ''
  if (deOutros) recusar(`O extrato não diz de quem é este crédito. ${deOutros}. Se for uma delas, concilie com a cobrança dela. Se for outro dinheiro, de ${k.nome}, confirme com \`mesmo_dinheiro\` falso.`)
  return { ja, entrou_por }
}

/** O repasse sem par nunca vira crédito do cliente: ele pode somar o dinheiro de outros. */
const repasseSemPar = (porque: string): never => recusar(`${porque}, e este crédito é um repasse do provedor: ele não é crédito do cliente. Se soma vários pagamentos, diga quais (vínculo \`repasse\`); se o aviso ainda não chegou, espere por ele.`)
/** A conciliação corrige a origem que a pessoa declarou. O que o provedor já avisou não muda; e a origem de antes fica guardada, para desfazer. */
const comOrigem = (r: Reg, entrou_por: 'provedor' | 'fora' | null): Reg => (r.id_externo ? r : { ...r, entrou_por, extras: { ...(r.extras ?? {}), entrou_por_antes: r.entrou_por ?? null } })

/** Um crédito do provedor que soma vários pagamentos: o líquido deles tem de fechar com o banco, ao centavo. */
function repasse(l: Reg, ids: string[], valor: number): Reg[] {
  if (valor <= 0) recusar('Repasse é crédito, não saída.')
  const rs = [...new Set(ids)].map((id) => exigirLinha('recebimento', id, 'o recebimento'))
  for (const r of rs) {
    if (r.arquivado_em || r.parte_de || r.talvez_igual_a || r.lancamento_id || (r.situacao !== 'confirmado' && r.situacao !== 'nao_localizado')) recusar(`O recebimento ${r.id} não está livre para conciliar.`)
    if (!r.conexao_id || r.entrou_por === 'fora') recusar(`O provedor não avisou o recebimento ${r.id}: o repasse só soma o que ele avisou.`)
    if (r.conexao_id !== rs[0]!.conexao_id) recusar('Um repasse é de uma conexão só.')
    if (diaNoProvedor(r) > dia(l.data)) recusar(`O recebimento ${r.id} é de depois deste crédito.`)
  }
  const soma = somar(rs.map((r) => deReais(r.valor) - deReais(r.tarifa)))
  if (soma !== valor) recusar(`O líquido desses recebimentos soma ${emReais(soma)}, e o banco creditou ${emReais(valor)}: confira quais entraram neste repasse.`)
  return rs.map((r) => ({ ...r, lancamento_id: l.id }))
}

export const pagarContas = {
  capturar(e: E<'conta_pagar.capturar'>) {
    autorizado('conta_pagar.capturar')
    // Mês fechado não muda, mas a conta que uma busca trouxe existe e vai ter de ser paga: entra como pendência no primeiro mês aberto, e uma pessoa diz em que mês fica.
    const deMesFechado = mesFechado(e.competencia)
    if (deMesFechado && e.origem === 'manual' && pessoaAtual()) recusar(`A competência ${e.competencia} está fechada. Lance a conta em ${primeiroMesAberto()}, o mês aberto, ou reabra ${e.competencia} com motivo.`, 'COMPETENCIA_FECHADA')
    const competencia = deMesFechado ? primeiroMesAberto() : e.competencia
    const classificada = e.categoria !== A_CLASSIFICAR
    if (classificada) exigirCategoria(e.categoria)
    exigirCentro(e.centro_custo_id)
    const hash = hashDeDuplicidade({ codigo_barras: e.codigo_barras, fornecedor: e.fornecedor, fornecedor_documento: e.fornecedor_documento, valor: e.valor_centavos, vencimento: e.vencimento })
    const achada = banco().lerPor('conta_pagar', 'hash_duplicidade', hash).filter((x) => x.titular_tipo === 'escritorio').sort((a, b) => Number(a.situacao === 'cancelada') - Number(b.situacao === 'cancelada'))[0]
    // Descartada por uma pessoa, a busca seguinte não a traz de volta. À mão, uma pessoa pode lançar de novo.
    const deBusca = e.origem !== 'manual' || !pessoaAtual()
    if (achada?.situacao === 'cancelada' && deBusca && !(e.confirmar_duplicada && pessoaAtual())) recusar(`Esta conta de ${achada.fornecedor} (${emReais(deReais(achada.valor))}, vence ${dia(achada.vencimento)}) já chegou e foi descartada: ${achada.motivo ?? 'sem motivo'}. Se é para pagar, uma pessoa a lança de novo.`, 'JA_DECIDIDO')
    const igual = achada?.situacao === 'cancelada' ? undefined : achada
    if (igual && !(e.confirmar_duplicada && pessoaAtual())) recusar(`Parece a mesma conta de ${igual.fornecedor} (${emReais(deReais(igual.valor))}, vence ${dia(igual.vencimento)}). Se for outra, confirme com o motivo.`, 'REGRA_DE_NEGOCIO')
    const c: Reg = {
      id: novoId('cp'), titular_tipo: 'escritorio', fornecedor: e.fornecedor, fornecedor_documento: e.fornecedor_documento ?? null, valor: paraReais(e.valor_centavos), moeda: 'BRL', vencimento: e.vencimento, competencia, competencia_fechada: deMesFechado ? e.competencia : null, origem: e.origem, categoria: e.categoria,
      centro_custo_id: e.centro_custo_id ?? null, codigo_barras: e.codigo_barras ?? null, situacao: classificada && !deMesFechado ? 'aguardando_aprovacao' : 'capturada', hash_duplicidade: hash, grupo_alcada: grupoDeAlcada(e), criado_por_id: pessoaResponsavel(), alerta: [deMesFechado ? `Chegou conta de ${e.competencia}, que está fechado: reabra o mês ou lance no mês aberto` : '', igual ? `Duplicidade confirmada: ${e.confirmar_duplicada}` : ''].filter(Boolean).join('. ') || null,
    }
    const aviso = deMesFechado ? [avisoDaGestao({ id: `fin-conta-mes-fechado-${c.id}`, cliente_id: null, titulo: 'Chegou conta de mês fechado', corpo: `${e.fornecedor}: ${emReais(e.valor_centavos)}, vence em ${dataCurta(e.vencimento)}, competência ${e.competencia}. Nada mudou no mês fechado. Reabra-o, ou classifique a conta em ${competencia}, o mês aberto. Até lá ela não pode ser aprovada.`, acao: { modulo: 'financeiro', aba: 'pagar', conta_id: c.id } })] : []
    gravar([['conta_pagar', c], ...aviso], { nome: 'conta_pagar.capturar', ferramenta: 'conta_pagar.capturar', ref: c.id, texto: `${quem()} lançou a conta de ${e.fornecedor}: ${emReais(e.valor_centavos)}, vence ${e.vencimento}${deMesFechado ? `. É de ${e.competencia}, mês fechado: espera a decisão de uma pessoa` : ''}`, dados: { valor_centavos: e.valor_centavos, ...(deMesFechado ? { competencia_fechada: e.competencia } : {}), ...(igual ? { parecida_com: igual.id } : {}) } })
    return { id: c.id, situacao: c.situacao }
  },

  classificar(e: E<'conta_pagar.classificar'>) {
    autorizado('conta_pagar.classificar')
    const c = contaDoEscritorio(e.conta_id)
    if (!['capturada', 'classificada', 'aguardando_aprovacao', 'contestada'].includes(c.situacao)) recusar('Conta aprovada ou paga não muda de classificação.')
    exigirMesAberto(c.competencia)
    if (c.competencia_fechada) {
      if (!pessoaAtual()) recusar(`A conta é de ${c.competencia_fechada}, mês fechado: em que mês ela fica é decisão de uma pessoa.`, 'SO_PESSOA_DECIDE')
      if (!e.competencia) recusar(`A conta é de ${c.competencia_fechada}, mês fechado. Diga em \`competencia\` em que mês ela fica: ${c.competencia}, o mês aberto, ou ${c.competencia_fechada}, depois de reaberto.`)
    }
    if (e.competencia) exigirMesAberto(e.competencia)
    exigirCategoria(e.categoria)
    exigirCentro(e.centro_custo_id)
    // A primeira assinatura vale para o que a pessoa viu: mudou a classificação, começa de novo.
    gravar([['conta_pagar', { ...c, categoria: e.categoria, centro_custo_id: e.centro_custo_id ?? c.centro_custo_id, competencia: e.competencia ?? c.competencia, competencia_fechada: null, alerta: c.competencia_fechada ? (/Duplicidade confirmada: .*/s.exec(String(c.alerta ?? ''))?.[0] ?? null) : c.alerta, situacao: 'aguardando_aprovacao', primeiro_aprovador_id: null }]], { nome: 'conta_pagar.classificar', ferramenta: 'conta_pagar.classificar', ref: c.id, texto: `${quem()} classificou ${c.fornecedor} em ${e.categoria}: esperando aprovação` })
    return { id: c.id }
  },

  /** Alçada e segregação (09, 6.1). A pessoa com alçada aprova direto; sem ela, vira cartão de quem tem. */
  aprovar(e: E<'conta_pagar.aprovar'>) {
    const { aprovacao } = autorizado('conta_pagar.aprovar')
    const c = contaDoEscritorio(e.conta_id)
    if (c.situacao === 'aprovada' || c.situacao === 'agendada' || c.situacao === 'paga') recusar('Esta conta já foi aprovada.', 'JA_DECIDIDO')
    if (c.situacao !== 'classificada' && c.situacao !== 'aguardando_aprovacao') recusar(c.situacao === 'capturada' ? 'Classifique a conta antes de aprovar.' : 'Esta conta não está para aprovar.')
    const pol = politica()
    const valor = deReais(c.valor)
    // Contas do mesmo fornecedor em datas próximas somam: dividir por nome ou por vencimento não reduz a alçada.
    const comoConta = (x: Reg) => ({ fornecedor: x.fornecedor as string, fornecedor_documento: x.fornecedor_documento as string | null, vencimento: dia(x.vencimento) })
    const candidatas = new Map([...banco().lerPor('conta_pagar', 'grupo_alcada', grupoDeAlcada({ fornecedor: c.fornecedor })), ...(raizDoDocumento(c.fornecedor_documento) ? banco().lerPor('conta_pagar', 'fornecedor_raiz', raizDoDocumento(c.fornecedor_documento)!) : [])].map((x) => [x.id, x]))
    const irmas = [...candidatas.values()].filter((x) => x.id !== c.id && somaNaAlcada(comoConta(c), comoConta(x)) && x.titular_tipo === 'escritorio' && x.situacao !== 'cancelada' && x.situacao !== 'contestada')
    const soma = valor + somar(irmas.map((x) => deReais(x.valor)))
    const eu = pessoaAtual()
    const a = alcadaDaConta({ valor: soma, limite_gestor: deReais(pol.limite_gestor), limite_dois: deReais(pol.limite_dois_aprovadores), segregacao: pol.segregacao_contas_pagar !== false, criado_por: c.criado_por_id ?? null, primeiro: c.primeiro_aprovador_id ?? null, quem: aprovacao ? null : eu, aprovadores: aprovadores() })
    if (!a.pode) {
      if (!a.quem.length) recusar(a.motivo)
      throw new ErroAlcada('conta_pagar.aprovar', a.motivo, { setor_id: SETOR }, { alcada: a.alcada, registro: { tabela: 'conta_pagar', id: c.id }, resumo: `Pagar ${c.fornecedor}: ${emReais(valor)}, vence ${dia(c.vencimento)}, ${c.categoria}${irmas.length ? `. Com outras ${irmas.length} do mesmo fornecedor em até ${JANELA_ALCADA} dias, são ${emReais(soma)}` : ''}${c.primeiro_aprovador_id ? ' (segunda aprovação)' : ''}${c.alerta ? `. Atenção: ${c.alerta}` : ''}` })
    }
    if (a.segundo === false) {
      gravar([['conta_pagar', { ...c, situacao: 'aguardando_aprovacao', primeiro_aprovador_id: eu }]], { nome: 'conta_pagar.primeira_aprovacao', ferramenta: 'conta_pagar.aprovar', ref: c.id, texto: `${quem()} deu a primeira aprovação para ${c.fornecedor} (${emReais(valor)}): falta a segunda, de outra pessoa` })
      return { id: c.id, falta_segunda: true }
    }
    gravar([['conta_pagar', { ...c, situacao: 'aprovada', aprovador_id: eu, aprovador_nome: quem(), aprovado_em: agora().toISOString() }]], { nome: 'conta_pagar.aprovar', ferramenta: 'conta_pagar.aprovar', ref: c.id, texto: `${quem()} aprovou o pagamento de ${c.fornecedor}: ${emReais(valor)}. A liberação final é no banco`, dados: { valor_centavos: valor, ...(irmas.length ? { soma_do_grupo_centavos: soma } : {}), ...(a.excecao ? { excecao_segregacao: a.excecao } : {}) } })
    return { id: c.id, falta_segunda: false }
  },

  baixar(e: E<'conta_pagar.baixar'>) {
    autorizado('conta_pagar.baixar')
    if (!pessoaAtual()) recusar('Integrante não paga nem baixa conta: quem registra é uma pessoa ou a conciliação.', 'SO_PESSOA_DECIDE')
    const c = contaDoEscritorio(e.conta_id)
    if (e.pago_em > hoje()) recusar('A data do pagamento está no futuro.')
    gravar([['conta_pagar', pagar(c, e)]], { nome: 'conta_pagar.baixar', ferramenta: 'conta_pagar.baixar', ref: c.id, texto: `${quem()} registrou o pagamento de ${c.fornecedor}: ${emReais(deReais(c.valor))}, com comprovante` })
    return { id: c.id }
  },

  cancelar(e: E<'conta_pagar.cancelar'>) {
    autorizado('conta_pagar.cancelar')
    const c = contaDoEscritorio(e.conta_id)
    if (!pessoaAtual()) recusar('Descartar conta é de uma pessoa.', 'SO_PESSOA_DECIDE')
    if (c.situacao === 'paga') recusar('Conta paga não se cancela.')
    if (c.situacao === 'cancelada') recusar('Esta conta já foi cancelada.', 'JA_DECIDIDO')
    exigirMesAberto(c.competencia)
    gravar([['conta_pagar', { ...c, situacao: 'cancelada', motivo: e.motivo }]], { nome: 'conta_pagar.cancelar', ferramenta: 'conta_pagar.cancelar', ref: c.id, texto: `${quem()} cancelou a conta de ${c.fornecedor}: ${e.motivo}` })
    return { id: c.id }
  },

  contestar(e: E<'conta_pagar.contestar'>) {
    autorizado('conta_pagar.cancelar')
    const c = contaDoEscritorio(e.conta_id)
    if (c.situacao === 'paga' || c.situacao === 'cancelada') recusar('Só se contesta conta em aberto.')
    gravar([['conta_pagar', { ...c, situacao: 'contestada', motivo: e.motivo, primeiro_aprovador_id: null, aprovador_id: null, aprovador_nome: null, aprovado_em: null }]], { nome: 'conta_pagar.contestar', ferramenta: 'conta_pagar.cancelar', ref: c.id, texto: `${quem()} contestou a conta de ${c.fornecedor}: ${e.motivo}` })
    return { id: c.id }
  },

  /** Confirma o par do lançamento do extrato. O vínculo com cobrança baixa; com conta, paga. */
  conciliar(e: E<'conciliacao.confirmar'>) {
    const { aprovacao } = autorizado('conciliacao.confirmar')
    if (aprovacao || !pessoaAtual()) recusar('Confirmar a conciliação é de uma pessoa: o integrante só sugere.', 'SO_PESSOA_DECIDE')
    const l = lancamentoDoEscritorio(e.lancamento_id)
    if (l.situacao === 'conciliado' || l.situacao === 'transferencia') recusar('Este lançamento já foi conciliado.', 'JA_DECIDIDO')
    exigirMesAberto(dia(l.data).slice(0, 7))
    const valor = deReais(l.valor)
    exigirCentro(e.centro_custo_id)
    if (e.categoria) exigirCategoria(e.categoria)
    const { tipo, id } = e.vinculo
    if (tipo === 'repasse' ? !e.vinculo.recebimento_ids : tipo !== 'nenhum' && !id) recusar('Diga a que registro o lançamento pertence.')
    const linhas: [string, Reg][] = []
    let fim: Reg = { ...l, situacao: 'conciliado', vinculo: { tipo, id }, categoria: e.categoria ?? l.categoria ?? l.sugestao ?? null, centro_custo_id: e.centro_custo_id ?? l.centro_custo_id ?? null, divergencia: null }
    let texto = ''
    if (tipo === 'cobranca') {
      if (valor <= 0) recusar('Saída do banco não paga cobrança.')
      const c = exigirLinha('cobranca', id!, 'a cobrança')
      const { ja, entrou_por } = jaRecebido(c, l, valor, e.mesmo_dinheiro)
      // O provedor já tinha avisado: o extrato confirma o mesmo dinheiro, não entra outro.
      if (ja?.cobranca_id && ja.cobranca_id !== c.id) {
        const outra = banco().obter('cobranca', ja.cobranca_id)
        recusar(`Este dinheiro já entrou: ${emReais(deReais(ja.valor))} em ${dia(ja.pago_em)}, na cobrança ${outra?.numero ?? ja.cobranca_id}. Concilie com ela; ${c.numero} continua em aberto.`)
      }
      if (ja?.cobranca_id) linhas.push(['recebimento', { ...comOrigem(ja, entrou_por), lancamento_id: l.id }])
      // Crédito do cliente que o banco confirma: segue crédito.
      else if (ja && !temAberta(c)) linhas.push(['recebimento', { ...comOrigem(ja, entrou_por), lancamento_id: l.id }])
      else if (ja) {
        exigirDoCliente(ja, c)
        linhas.push(...baixa(c, { parcela_id: null, valor: deReais(ja.valor), pago_em: dia(ja.pago_em), meio: ja.meio, pagador: ja.pagador, origem: ja.origem, lancamento_id: l.id }, comOrigem(ja, entrou_por)).linhas)
      } else if (temAberta(c)) {
        const b = baixa(c, { parcela_id: null, valor, pago_em: dia(l.data), meio: 'Extrato', pagador: l.descricao_extrato, origem: 'conciliacao', lancamento_id: l.id, entrou_por })
        if (entrou_por === 'provedor' && deReais(b.recebimento.excedente)) repasseSemPar(`Falta menos que ${emReais(valor)} em ${c.numero}`)
        linhas.push(...b.linhas)
      } else if (entrou_por === 'provedor') repasseSemPar(`${c.numero} não tem nada em aberto`)
      else {
        // A cobrança já não tem o que receber: este é outro pagamento, e o dinheiro é crédito do cliente.
        const r: Reg = { id: novoId('rc'), cobranca_id: null, sugestao_cobranca_id: c.id, cliente_id: c.cliente_id, valor: paraReais(valor), moeda: 'BRL', pago_em: dia(l.data), meio: 'Extrato', tarifa: 0, pagador: l.descricao_extrato, origem: 'conciliacao', situacao: 'nao_localizado', lancamento_id: l.id, entrou_por }
        linhas.push(['recebimento', r], creditoDoCliente(c, r))
      }
      fim.categoria ??= 'Honorários mensais'
      texto = `a cobrança ${c.numero}`
    } else if (tipo === 'repasse') {
      const rs = repasse(l, e.vinculo.recebimento_ids!, valor)
      linhas.push(...rs.map((r) => ['recebimento', r] as [string, Reg]))
      fim.vinculo = { tipo, id: null, recebimento_ids: rs.map((r) => r.id) }
      fim.categoria ??= 'Honorários mensais'
      texto = `o repasse de ${rs.length} ${rs.length === 1 ? 'pagamento' : 'pagamentos'}`
    } else if (tipo === 'conta_pagar') {
      const c = contaDoEscritorio(id!)
      if (-valor !== deReais(c.valor)) recusar(`O banco debitou ${emReais(-valor)} e a conta é de ${emReais(deReais(c.valor))}: confira, e use um ajuste para a diferença.`)
      if (c.situacao === 'paga' && !c.lancamento_id) linhas.push(['conta_pagar', { ...c, lancamento_id: l.id }])
      else linhas.push(['conta_pagar', pagar(c, { pago_em: dia(l.data), lancamento_id: l.id })])
      fim = { ...fim, categoria: c.categoria, centro_custo_id: c.centro_custo_id, extras: { ...(l.extras ?? {}), conta_antes: c.situacao } }
      texto = `a conta de ${c.fornecedor}`
    } else if (tipo === 'transferencia') {
      const par = lancamentoDoEscritorio(id!)
      if (par.conta_id === l.conta_id || deReais(par.valor) !== -valor) recusar('Transferência é o mesmo valor saindo de uma conta e entrando em outra.')
      if (par.situacao === 'conciliado' || par.situacao === 'transferencia') recusar('O outro lado já foi conciliado.')
      exigirMesAberto(dia(par.data).slice(0, 7))
      fim = { ...fim, situacao: 'transferencia', categoria: null }
      linhas.push(['lancamento', { ...par, situacao: 'transferencia', vinculo: { tipo, id: l.id }, divergencia: null }])
      texto = 'a transferência entre contas'
    } else {
      if (!e.categoria) recusar('Sem par, o lançamento precisa de categoria.')
      fim.vinculo = null
      texto = e.categoria!
    }
    gravar([['lancamento', fim], ...linhas], { nome: 'conciliacao.confirmar', ferramenta: 'conciliacao.confirmar', ref: l.id, texto: `${quem()} conciliou "${l.descricao_extrato}" (${emReais(valor)}) com ${texto}`, dados: { vinculo: e.vinculo } })
    return { id: l.id }
  },

  /**
   * Uma conciliação errada se desfaz, com motivo e outra pessoa: o lançamento volta a ficar solto. O que
   * ela criou (baixa ou crédito) sai, e a cobrança reabre; o que já existia só perde a ligação com o banco.
   */
  desfazer(e: E<'conciliacao.desfazer'>) {
    const l = lancamentoDoEscritorio(e.lancamento_id)
    if ((l.situacao !== 'conciliado' && l.situacao !== 'transferencia') || l.ajuste_de) recusar('Este lançamento não tem conciliação para desfazer.')
    exigirMesAberto(dia(l.data).slice(0, 7))
    const linhas: [string, Reg][] = []
    const vinculo = l.vinculo as { tipo: string; id?: string } | null
    if (vinculo?.tipo === 'ajuste') recusar('Ajuste não se desfaz: faça outro, com o sinal contrário.')
    const soltar = (x: Reg): Reg => {
      const { recebimento_id: _r, conta_antes: _c, ...extras } = (x.extras ?? {}) as Record<string, unknown>
      return { ...x, situacao: 'nao_conciliado', vinculo: null, categoria: null, divergencia: null, sugestao: null, confianca: null, regra_id: null, extras }
    }
    for (const r of banco().lerPor('recebimento', 'lancamento_id', l.id).filter((x) => !x.arquivado_em)) {
      if (banco().lerPor('recebimento', 'talvez_igual_a', r.id).some((x) => !x.arquivado_em)) recusar('Há um pagamento do provedor que pode ser o mesmo deste recebimento: responda isso antes.')
      const c = r.cobranca_id ? exigirLinha('cobranca', r.cobranca_id, 'a cobrança') : null
      const { entrou_por_antes, ...extras } = (r.extras ?? {}) as Record<string, unknown>
      // Nasceu desta conciliação, e nenhum aviso o confirmou depois: sem ela, não há prova deste dinheiro.
      if (r.origem === 'conciliacao' && !r.id_externo) {
        if (r.situacao === 'estornado') recusar(`O dinheiro deste lançamento já foi devolvido (${r.id}): não dá para desfazer.`)
        exigirMesAberto(r.competencia_caixa)
        const partes = partesDe(r.id)
        const usada = partes.find((p) => p.situacao !== 'nao_localizado')
        if (usada) recusar(`O que sobrou deste pagamento já foi usado ou devolvido (${usada.id}): estorne isso antes.`)
        const fora = { arquivado_em: agora().toISOString(), motivo: `Conciliação desfeita: ${e.motivo}` }
        linhas.push(['recebimento', { ...r, ...fora }], ...partes.map((p) => ['recebimento', { ...p, ...fora }] as [string, Reg]), ...semEsteRecebimento(c, r, e.motivo, 'desfeito'))
      } else {
        if (e.mesmo_dinheiro !== false) {
          creditoQueEraOBoleto(r)
          linhas.push(...devolvidoQueEraOBoleto(r))
        }
        const solta: Reg = { ...r, lancamento_id: null, extras, ...(entrou_por_antes !== undefined && !r.id_externo ? { entrou_por: entrou_por_antes } : {}) }
        linhas.push(['recebimento', solta], ...(c ? devolvidoEnquantoErrada(c, solta) : []))
      }
    }
    if (vinculo?.tipo === 'conta_pagar') {
      const c = contaDoEscritorio(vinculo.id!)
      const antes = (l.extras as { conta_antes?: string } | null)?.conta_antes ?? 'paga'
      linhas.push(['conta_pagar', { ...c, lancamento_id: null, ...(antes === 'paga' ? {} : { situacao: antes, pago_em: null }) }])
    }
    if (vinculo?.tipo === 'transferencia') {
      const par = lancamentoDoEscritorio(vinculo.id!)
      exigirMesAberto(dia(par.data).slice(0, 7))
      linhas.push(['lancamento', soltar(par)])
    }
    const x = exigirCartao({ ferramenta: 'conciliacao.ajustar', papel: 'financeiro', outraPessoa: true, registro: { tabela: 'lancamento', id: l.id }, resumo: `Desfazer a conciliação de "${l.descricao_extrato}" (${emReais(deReais(l.valor))}). Motivo: ${e.motivo}` })
    gravar([['lancamento', soltar(l)], ...linhas], { nome: 'conciliacao.desfazer', ferramenta: 'conciliacao.ajustar', ref: l.id, texto: `${quem()} desfez a conciliação de "${l.descricao_extrato}": ${e.motivo}`, dados: { vinculo, motivo: e.motivo, ...x } })
    return { id: l.id }
  },

  /** O extrato não muda: a diferença vira um lançamento de ajuste, com cartão. */
  ajustar(e: E<'conciliacao.ajustar'>) {
    const l = lancamentoDoEscritorio(e.lancamento_id)
    exigirCategoria(e.categoria)
    exigirMesAberto(e.data.slice(0, 7))
    const x = exigirCartao({ ferramenta: 'conciliacao.ajustar', papel: 'financeiro', outraPessoa: true, registro: { tabela: 'lancamento', id: l.id }, resumo: `Ajuste de ${emReais(e.valor_centavos)} sobre "${l.descricao_extrato}", em ${e.categoria}. Motivo: ${e.motivo}` })
    const a: Reg = { id: novoId('lc'), titular_tipo: 'escritorio', conta_id: l.conta_id, data: e.data, valor: paraReais(e.valor_centavos), descricao_extrato: `Ajuste: ${e.motivo}`, origem: 'manual', situacao: 'conciliado', categoria: e.categoria, centro_custo_id: l.centro_custo_id, vinculo: { tipo: 'ajuste', id: l.id }, ajuste_de: l.id }
    gravar([['lancamento', a]], { nome: 'conciliacao.ajustar', ferramenta: 'conciliacao.ajustar', ref: a.id, texto: `${quem()} aprovou o ajuste de ${emReais(e.valor_centavos)}: ${e.motivo}`, dados: { valor_centavos: e.valor_centavos, motivo: e.motivo, ...x } })
    return { id: a.id }
  },

  proporRegra(e: E<'regra_categorizacao.propor'>) {
    autorizado('conciliacao.confirmar')
    exigirCategoria(e.categoria)
    exigirCentro(e.centro_custo_id)
    if (banco().ler('regra_categorizacao').some((r) => normalizar(r.padrao) === normalizar(e.padrao))) recusar('Já existe regra para este padrão.')
    const r: Reg = { id: novoId('rg'), padrao: e.padrao, categoria: e.categoria, centro_custo_id: e.centro_custo_id ?? null, situacao: 'proposta', vezes: 0, exemplo: e.exemplo ?? null }
    gravar([['regra_categorizacao', r]], { nome: 'regra_categorizacao.propor', ferramenta: 'conciliacao.confirmar', ref: r.id, texto: `${quem()} propôs: "${e.padrao}" vai para ${e.categoria}` })
    return { id: r.id }
  },

  decidirRegra(e: E<'regra_categorizacao.aprovar'>) {
    const { aprovacao } = autorizado('regra_categorizacao.aprovar')
    if (aprovacao || !pessoaOuDecisao('regra_categorizacao.aprovar')) recusar('Quem aprova a regra é uma pessoa.', 'SO_PESSOA_DECIDE')
    const r = exigirLinha('regra_categorizacao', e.regra_id, 'a regra')
    gravar([['regra_categorizacao', { ...r, situacao: e.decisao, aprovada_por: e.decisao === 'ativa' ? quem() : r.aprovada_por }]], { nome: 'regra_categorizacao.decidir', ferramenta: 'regra_categorizacao.aprovar', ref: r.id, texto: `${quem()} ${e.decisao === 'ativa' ? 'aprovou' : 'pausou'} a regra "${r.padrao}"` })
    return { id: r.id }
  },
}

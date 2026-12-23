import { ErroAlcada } from '@heild/dominio'
import { deReais, dia, emReais, hoje, paraReais, agora, somar } from '../dinheiro.ts'
import { aprovadores, autorizado, banco, exigirCartao, exigirLinha, exigirMesAberto, gravar, novoId, pessoaAtual, politica, quem, recusar, type Reg } from '../banco-pedido.ts'
import type { E } from '../entradas.ts'
import { alcadaDaConta, grupoDeAlcada, somaNaAlcada, JANELA_ALCADA, hashDeDuplicidade, creditoDoCliente as creditoEmNomeDoCliente, creditoDoProvedor, mesmoDinheiro, normalizar, normalizarDocumento, raizDoDocumento, SETOR } from '../regras.ts'
import { baixa, creditoDoCliente, pessoaOuDecisao, recebimentosDe, temAberta } from './cobranca.ts'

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

/** O dinheiro deste crédito já foi registrado (pelo aviso do provedor ou à mão), em qualquer cobrança do cliente? `doProvedor`: por onde este crédito entrou. */
function jaRecebido(c: Reg, l: Reg, valor: number, resposta?: boolean): { ja?: Reg; doProvedor: boolean } {
  const k = exigirLinha('cliente', c.cliente_id, 'o cliente')
  const cliente = { documento: normalizarDocumento(k.documento), cliente_nome: String(k.nome) }
  const credito = { descricao: String(l.descricao_extrato), conta_id: String(l.conta_id) }
  const doProvedor = creditoDoProvedor(credito, { nome: null }, cliente)
  const indicado = (l.extras as { recebimento_id?: string } | null)?.recebimento_id
  const candidatos = new Map([...recebimentosDe(c), ...(indicado ? [exigirLinha('recebimento', indicado, 'o recebimento')] : [])].map((r) => [r.id, r]))
  const servem = [...candidatos.values()].filter((r) => !r.lancamento_id && (r.situacao === 'confirmado' || r.situacao === 'nao_localizado') && mesmoDinheiro({ bruto: deReais(r.valor), liquido: deReais(r.valor) - deReais(r.tarifa), pago_em: dia(r.pago_em) }, { valor, data: dia(l.data) }))
  if (servem.some((r) => r.talvez_igual_a)) recusar('O provedor avisou um pagamento deste valor que pode ser uma baixa manual já feita: responda isso antes de conciliar.')
  if (resposta === false) return { doProvedor }
  const conexoes = servem.some((r) => r.conexao_id) ? banco().ler('conexao_cobranca') : []
  // Pagamento pelo boleto chega ao banco como repasse do provedor. Crédito em nome do cliente é outro dinheiro.
  const e = (r: Reg): 'mesmo' | 'outro' | 'duvida' => {
    if (resposta || r.id === indicado) return 'mesmo'
    if (r.entrou_por !== 'provedor' && !r.conexao_id) return r.entrou_por === 'fora' && doProvedor ? 'outro' : 'mesmo'
    const cx = conexoes.find((x) => x.id === r.conexao_id)
    if (creditoDoProvedor(credito, { nome: cx?.provedor ?? null, conta_id: cx?.conta_bancaria_id ?? null }, cliente)) return 'mesmo'
    return creditoEmNomeDoCliente(credito, cliente) || doProvedor ? 'outro' : 'duvida'
  }
  const mesmos = servem.filter((r) => e(r) === 'mesmo')
  const duvida = servem.find((r) => e(r) === 'duvida')
  if (!mesmos.length && duvida) recusar(`Já há ${emReais(deReais(duvida.valor))} recebidos pelo provedor em ${dia(duvida.pago_em)}, e o extrato não diz de quem é este crédito. Diga em \`mesmo_dinheiro\` se é o repasse dele ou se é outro pagamento.`)
  // A cobrança escolhida primeiro; depois o que a importação indicou.
  return { ja: mesmos.find((r) => r.cobranca_id === c.id) ?? mesmos.find((r) => r.id === indicado) ?? mesmos[0], doProvedor }
}

export const pagarContas = {
  capturar(e: E<'conta_pagar.capturar'>) {
    autorizado('conta_pagar.capturar')
    exigirMesAberto(e.competencia)
    const classificada = e.categoria !== A_CLASSIFICAR
    if (classificada) exigirCategoria(e.categoria)
    exigirCentro(e.centro_custo_id)
    const hash = hashDeDuplicidade({ codigo_barras: e.codigo_barras, fornecedor: e.fornecedor, fornecedor_documento: e.fornecedor_documento, valor: e.valor_centavos, vencimento: e.vencimento })
    const igual = banco().lerPor('conta_pagar', 'hash_duplicidade', hash).find((x) => x.situacao !== 'cancelada' && x.titular_tipo === 'escritorio')
    if (igual && !(e.confirmar_duplicada && pessoaAtual())) recusar(`Parece a mesma conta de ${igual.fornecedor} (${emReais(deReais(igual.valor))}, vence ${dia(igual.vencimento)}). Se for outra, confirme com o motivo.`, 'REGRA_DE_NEGOCIO')
    const c: Reg = {
      id: novoId('cp'), titular_tipo: 'escritorio', fornecedor: e.fornecedor, fornecedor_documento: e.fornecedor_documento ?? null, valor: paraReais(e.valor_centavos), moeda: 'BRL', vencimento: e.vencimento, competencia: e.competencia, origem: e.origem, categoria: e.categoria,
      centro_custo_id: e.centro_custo_id ?? null, codigo_barras: e.codigo_barras ?? null, situacao: classificada ? 'aguardando_aprovacao' : 'capturada', hash_duplicidade: hash, grupo_alcada: grupoDeAlcada(e), criado_por_id: pessoaAtual(), alerta: igual ? `Duplicidade confirmada: ${e.confirmar_duplicada}` : null,
    }
    gravar([['conta_pagar', c]], { nome: 'conta_pagar.capturar', ferramenta: 'conta_pagar.capturar', ref: c.id, texto: `${quem()} lançou a conta de ${e.fornecedor}: ${emReais(e.valor_centavos)}, vence ${e.vencimento}`, dados: { valor_centavos: e.valor_centavos, ...(igual ? { parecida_com: igual.id } : {}) } })
    return { id: c.id, situacao: c.situacao }
  },

  classificar(e: E<'conta_pagar.classificar'>) {
    autorizado('conta_pagar.classificar')
    const c = contaDoEscritorio(e.conta_id)
    if (!['capturada', 'classificada', 'aguardando_aprovacao', 'contestada'].includes(c.situacao)) recusar('Conta aprovada ou paga não muda de classificação.')
    exigirMesAberto(c.competencia)
    if (e.competencia) exigirMesAberto(e.competencia)
    exigirCategoria(e.categoria)
    exigirCentro(e.centro_custo_id)
    // A primeira assinatura vale para o que a pessoa viu: mudou a classificação, começa de novo.
    gravar([['conta_pagar', { ...c, categoria: e.categoria, centro_custo_id: e.centro_custo_id ?? c.centro_custo_id, competencia: e.competencia ?? c.competencia, situacao: 'aguardando_aprovacao', primeiro_aprovador_id: null }]], { nome: 'conta_pagar.classificar', ferramenta: 'conta_pagar.classificar', ref: c.id, texto: `${quem()} classificou ${c.fornecedor} em ${e.categoria}: esperando aprovação` })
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
    if (tipo !== 'nenhum' && !id) recusar('Diga a que registro o lançamento pertence.')
    const linhas: [string, Reg][] = []
    let fim: Reg = { ...l, situacao: 'conciliado', vinculo: { tipo, id }, categoria: e.categoria ?? l.categoria ?? l.sugestao ?? null, centro_custo_id: e.centro_custo_id ?? l.centro_custo_id ?? null, divergencia: null }
    let texto = ''
    if (tipo === 'cobranca') {
      if (valor <= 0) recusar('Saída do banco não paga cobrança.')
      const c = exigirLinha('cobranca', id!, 'a cobrança')
      const { ja, doProvedor } = jaRecebido(c, l, valor, e.mesmo_dinheiro)
      const entrou_por = doProvedor ? 'provedor' : 'fora'
      // O provedor já tinha avisado: o extrato confirma o mesmo dinheiro, não entra outro.
      if (ja?.cobranca_id && ja.cobranca_id !== c.id) {
        const outra = banco().obter('cobranca', ja.cobranca_id)
        recusar(`Este dinheiro já entrou: ${emReais(deReais(ja.valor))} em ${dia(ja.pago_em)}, na cobrança ${outra?.numero ?? ja.cobranca_id}. Concilie com ela; ${c.numero} continua em aberto.`)
      }
      if (ja?.cobranca_id) linhas.push(['recebimento', { ...ja, lancamento_id: l.id, entrou_por: ja.entrou_por ?? entrou_por }])
      // Crédito do cliente que o banco confirma: segue crédito.
      else if (ja && !temAberta(c)) linhas.push(['recebimento', { ...ja, lancamento_id: l.id }])
      else if (ja) linhas.push(...baixa(c, { parcela_id: null, valor: deReais(ja.valor), pago_em: dia(ja.pago_em), meio: ja.meio, pagador: ja.pagador, origem: ja.origem, lancamento_id: l.id }, ja).linhas)
      else if (temAberta(c)) linhas.push(...baixa(c, { parcela_id: null, valor, pago_em: dia(l.data), meio: 'Extrato', pagador: l.descricao_extrato, origem: 'conciliacao', lancamento_id: l.id, entrou_por }).linhas)
      else {
        // A cobrança já não tem o que receber: este é outro pagamento, e o dinheiro é crédito do cliente.
        const r: Reg = { id: novoId('rc'), cobranca_id: null, sugestao_cobranca_id: c.id, cliente_id: c.cliente_id, valor: paraReais(valor), moeda: 'BRL', pago_em: dia(l.data), meio: 'Extrato', tarifa: 0, pagador: l.descricao_extrato, origem: 'conciliacao', situacao: 'nao_localizado', lancamento_id: l.id, entrou_por }
        linhas.push(['recebimento', r], creditoDoCliente(c, r))
      }
      fim.categoria ??= 'Honorários mensais'
      texto = `a cobrança ${c.numero}`
    } else if (tipo === 'conta_pagar') {
      const c = contaDoEscritorio(id!)
      if (-valor !== deReais(c.valor)) recusar(`O banco debitou ${emReais(-valor)} e a conta é de ${emReais(deReais(c.valor))}: confira, e use um ajuste para a diferença.`)
      if (c.situacao === 'paga' && !c.lancamento_id) linhas.push(['conta_pagar', { ...c, lancamento_id: l.id }])
      else linhas.push(['conta_pagar', pagar(c, { pago_em: dia(l.data), lancamento_id: l.id })])
      fim = { ...fim, categoria: c.categoria, centro_custo_id: c.centro_custo_id }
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

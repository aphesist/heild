import { contextoAtual, ErroPermissao, ErroRegra } from '@heild/dominio'
import { agora, dataCurta, deReais, dia, diasEntre, emReais, hoje, paraReais, percentual, ratear, somar, somarDias, somarDiasUteis, somarMeses, atrasadoAntesDe, type Centavos, vencimentoNoCartao, PRAZO_MINIMO } from '../dinheiro.ts'
import { aprovadores, autorizado, avisoDaGestao, banco, congelado, primeiroMesAberto, exigirCartao, exigirLinha, exigirMesAberto, mesFechado, FILAS_FIN, encerrarPausa, gravar, historico, novoId, pausasDe, pedir, pessoaAtual, politica, quem, recusar, type Reg } from '../banco-pedido.ts'
import { cobrirLacunas, separarAsDela, restoDaDevolvida, parteLivre, parteQueOProvedorDevolveu, devolvidaAqui, repartirRetido, textoDaFalta, avisoDoQueFaltou, aceitaPagamento, ajustarPartes, comDadosParaPagar, concessaoAntiga, creditoLivre, esperaAviso, ehAcordo, esperaDaGestao, pausasQueValem, retidoDe, mesmasLinhas, partesDaResposta, lembreteNaoSai, textoDoPasso, primeiroNome, semDinheiro, repeteHonorario, avisoFormal, canalDe, comoEra, guardarBaixa, CATEGORIA_COBRANCA, chaveDeEmissao, deQuemEOAviso, descontosDaDivida, descontosDoCliente, DIAS_PARECIDOS, encargos, estornarComOutros, gruposDeNota, MESES_DO_ACUMULADO, NOTA, grupoDe, outrosPagamentos, passaDoLimite, pctTexto, perguntaDaBaixa, perguntaDeDevolvido, planejarBaixa, planejarDevolvido, planejarMesmo, recebimentoUsado, refazBaixa, totalDasLinhas, type EntrouPor, type Lacuna, type Linha, type PlanoBaixa, type ParcelaBaixa, type Resposta } from '../regras.ts'
import type { E } from '../entradas.ts'

/* ---------- Peças ---------- */

export const parcelasDe = (cobranca_id: string) => banco().lerPor('parcela', 'cobranca_id', cobranca_id).sort((a, b) => a.numero - b.numero)
export const emissoesDe = (cobranca_id: string) => banco().lerPor('emissao_cobranca', 'cobranca_id', cobranca_id)
const VIVAS = new Set(['pendente', 'emitindo', 'em_duvida', 'emitida', 'cancelar'])

/** Cobrança antiga (S07) sem parcela gravada conta como uma parcela só, sem id. */
export function paraBaixa(c: Reg, ps: Reg[]): ParcelaBaixa[] {
  if (!ps.length) return [{ id: null, numero: 1, vencimento: dia(c.vencimento), valor: deReais(c.valor), pago: deReais(c.valor_pago), situacao: c.situacao === 'paga' ? 'paga' : 'aberta' }]
  return ps.map((p) => ({ id: p.id, numero: p.numero, vencimento: dia(p.vencimento), valor: deReais(p.valor), pago: deReais(p.valor_pago), situacao: p.situacao }))
}
export const emAcordo = (c: Reg) => ehAcordo(c as never)

export function novaEmissao(c: Reg, p: Reg, via: number, valor: Centavos, vencimento: string, extras?: Reg['extras']): Reg {
  return {
    id: novoId('em'), cobranca_id: c.id, parcela_id: p.id, cliente_id: c.cliente_id, chave: chaveDeEmissao(banco().escritorioId ?? '', p.id, via), via, meio: c.meio,
    valor_centavos: valor, moeda: 'BRL', vencimento, situacao: 'pendente', tentativas: 0, extras: extras ?? null,
  }
}
const pedirEmissao = (e: Reg) => pedir(FILAS_FIN.emitir, { emissao_id: e.id })

/** Emissões que não valem mais: a que saiu é cancelada no provedor; a que nem saiu, aqui mesmo. */
export function encerrarEmissoes(cobranca_id: string, exceto?: string | null, so: (e: Reg) => boolean = () => true): [string, Reg][] {
  return emissoesDe(cobranca_id).filter((e) => VIVAS.has(e.situacao) && e.id !== exceto && so(e)).map((e) => {
    // `pendente` que já foi tentada (o provedor pediu espera, ou a pessoa disse que não saiu) ainda é procurada lá.
    if (e.situacao === 'pendente' && !e.tentativas && !e.conexao_id) return ['emissao_cobranca', { ...e, situacao: 'cancelada' }]
    pedirEmissao(e)
    return ['emissao_cobranca', { ...e, situacao: 'cancelar' }]
  })
}

/** Notas do escritório para uma cobrança (uma por código de serviço), na fila para emitir. */
export function notasDaCobranca(c: Reg, retencoes: string[], tentativa = 1): Reg[] {
  return gruposDeNota(c.linhas as Linha[]).map((g) => {
    const n = {
      id: novoId('ne'), cobranca_id: c.id, cliente_id: c.cliente_id, numero: 'a emitir', competencia: c.competencia, servico: g.servico, codigo: g.codigo, iss: g.iss, valor: paraReais(g.valor), moeda: 'BRL', retencoes,
      situacao: 'rascunho', emissao: 'pendente', chave_emissao: `${c.id}:${g.codigo}:${tentativa}`, tentativas: 0,
    }
    pedir(FILAS_FIN.nota, { nota_id: n.id })
    return n
  })
}

export function proximoNumero(comp: string): { numero: string; linha: [string, Reg] } {
  const id = `fatura:${comp}`
  const n = banco().obter('numerador', id)
  const ultimo = (n?.ultimo ?? 0) + 1
  return { numero: `FAT-${comp.replace('-', '')}-A${String(ultimo).padStart(4, '0')}`, linha: ['numerador', { ...(n ?? {}), id, ultimo }] }
}

/** `expirado`: o passo volta depois, se ainda houver o que cobrar; `cancelado`: não volta. */
export function cancelarCartoesDaRegua(cobranca_id: string, motivo: string, passo: 'cancelado' | 'expirado' = 'cancelado'): [string, Reg][] {
  const r: [string, Reg][] = []
  const atual = banco().decisao?.cartao_id
  for (const p of banco().lerPor('passo_regua', 'cobranca_id', cobranca_id)) {
    if (p.situacao !== 'cartao') continue
    if (p.cartao_id && p.cartao_id !== atual) banco().cancelamentos.push({ cartao_ids: [p.cartao_id], motivo })
    r.push(['passo_regua', { ...p, situacao: passo }])
  }
  return r
}

/** Monta cobrança, parcela única e emissão. Chamada só depois do cartão. */
export function montarCobranca(o: { cliente_id: string; competencia: string; origem: string; linhas: Linha[]; vencimento: string; meio: string; contrato_id?: string | null; substitui_id?: string | null; texto: string; retencoes: string[]; semNota?: boolean; extras?: Reg['extras'] }) {
  const total = totalDasLinhas(o.linhas)
  if (total <= 0) recusar('A cobrança precisa de valor maior que zero.')
  exigirMesAberto(o.competencia)
  const n = proximoNumero(o.competencia)
  const c: Reg = {
    id: novoId('cb'), cliente_id: o.cliente_id, numero: n.numero, competencia: o.competencia, origem: o.origem, linhas: o.linhas, valor: paraReais(total), moeda: 'BRL', valor_pago: 0, vencimento: o.vencimento, meio: o.meio,
    situacao: 'emitida', contrato_id: o.contrato_id ?? null, substitui_id: o.substitui_id ?? null, solicitada_por: quem(), historico: [{ quando: agora().toISOString(), texto: o.texto }], ...(o.extras ? { extras: o.extras } : {}),
  }
  const p: Reg = { id: novoId('pc'), cobranca_id: c.id, numero: 1, vencimento: o.vencimento, valor: c.valor, valor_pago: 0, situacao: 'aberta' }
  const e = novaEmissao(c, p, 1, total, o.vencimento)
  pedirEmissao(e)
  const notas = !o.semNota && politica().nfse?.envio === 'com_a_cobranca' ? notasDaCobranca(c, o.retencoes) : []
  return { cobranca: c, linhas: [n.linha, ['cobranca', c], ['parcela', p], ['emissao_cobranca', e], ...notas.map((x) => ['nota_servico_escritorio', x] as [string, Reg])] as [string, Reg][] }
}

const retencoesDe = (cliente_id: string) => (banco().lerPor('contrato_honorarios', 'cliente_id', cliente_id).find((c) => c.situacao === 'ativo')?.retencoes as string[]) ?? []
const exigirAberta = (c: Reg) => {
  if (!aceitaPagamento(c as never)) recusar(c.situacao === 'paga' ? 'Cobrança paga não muda: estorne o recebimento antes.' : 'Esta cobrança já saiu do contas a receber.')
}
/** Mês fechado não muda por trás: o que resta é renegociar o saldo, que entra no mês aberto. */
const exigirMesDaCobranca = (c: Reg) => {
  try {
    exigirMesAberto(c.competencia)
  } catch (x) {
    throw x instanceof ErroRegra && x.codigo === 'COMPETENCIA_FECHADA' ? new ErroRegra(`A competência ${c.competencia} está fechada, e a cobrança não muda. Renegocie o saldo por acordo, baixe como perda ou reabra o mês com motivo.`, 'COMPETENCIA_FECHADA') : x
  }
}
/** Um pagamento desta cobrança espera resposta: até lá não se sabe quanto falta, e nada se cobra, renegocia ou perdoa. */
const exigirSemDuvida = (c: Reg) => {
  const r = recebimentosDe(c).find((x) => x.talvez_igual_a && x.sugestao_cobranca_id === c.id)
  if (r) recusar(`Há um pagamento de ${emReais(deReais(r.valor))} de ${c.numero}, de ${dataCurta(dia(r.pago_em))}, esperando resposta (${r.id}): diga se é a baixa manual já feita ou outro pagamento, e só então siga.`)
}
/** O que se manda ao cliente espera também o aviso do provedor de uma baixa dita por ele (o que falta pode ser só a tarifa), e que uma pessoa decida o que fazer com o crédito dele. */
const exigirSaldoCerto = (c: Reg) => {
  exigirSemDuvida(c)
  const r = recebimentosDe(c).find((x) => x.cobranca_id === c.id && esperaAviso(x))
  if (r) recusar(`A baixa de ${emReais(deReais(r.valor))} em ${c.numero} foi dita pelo provedor, e ele ainda não avisou: o que falta pode ser só a tarifa. Confira antes de cobrar o cliente.`)
  const livre = creditoLivre(recebimentosDe(c))
  if (livre) recusar(`${temCredito(c, livre)}, e só então cobre.`)
}
/** Régua parada: o que ela já tinha pedido também não sai. A pausa combinada por uma pessoa só para a régua; as outras dizem que ele pode já ter pagado, ou que contestou. */
const exigirSemPausa = (c: Reg, so?: 'pode_ter_pagado') => {
  const p = pausasQueValem(pausasDe(c), c.id, hoje()).find((x) => !so || x.dono !== 'pessoa')
  if (p?.dono === 'contestada') recusar(p.extras?.contestacao?.resposta ? `O cliente tinha razão na contestação de ${c.numero}: cancele a cobrança, ou substitua, em vez de cobrar.` : `O cliente contestou ${c.numero}, e a régua está parada até o escritório responder: responda à contestação antes de cobrar.`)
  if (p) recusar(`A régua de ${c.numero} está parada até ${dataCurta(dia(p.ate))} (${p.motivo}): nada sai para o cliente até lá. Se já pode sair, retome a régua antes.`)
}
/** As pausas da cobrança que saiu seguem na que ficou no lugar. No acordo, só a dúvida sobre um pagamento e a contestação sem resposta. */
const passarPausas = (c: Reg, nova: string, acordo = false): [string, Reg][] => pausasDe(c).filter((p) => p.cobranca_id === c.id && (!acordo || p.dono === 'marca' || p.dono === 'contestada')).map((p) => ['pausa_regua', { ...p, cobranca_id: nova, ...(p.dono === 'contestada' && !acordo ? { extras: { ...p.extras, veio_de: c.id } } : {}) }])
/** A contestação de pé desta cobrança: sem resposta, ou aceita e com a cobrança ainda aqui. */
const contestacaoAberta = (c: Reg) => pausasDe(c).find((p) => p.dono === 'contestada' && p.cobranca_id === c.id)
type Contestada = NonNullable<ReturnType<typeof contestacaoAberta>>
const comContestacao = (p: Contestada, novo: object): Contestada => ({ ...p, extras: { ...p.extras, contestacao: { ...p.extras!.contestacao!, ...novo } } })
/** A resposta fica na contestação, para o cliente ler. */
const responder = (p: Contestada, decisao: 'aceita' | 'recusada', texto: string) => comContestacao(p, { resposta: { em: agora().toISOString(), decisao, texto } })
/** O que pagava a cobrança quando a contestação foi aceita, se o provedor confirmou a devolução de tudo. Marca desfeita, estorno à mão ou só uma parte: quem diz é uma pessoa. */
const devolucaoDoProvedor = (c: Reg, p: Contestada) => {
  const pagos = (p.extras?.pagos ?? []).map((id) => recebimentosDe(c).find((r) => r.id === id))
  if (!pagos.length || !pagos.every((r) => r?.situacao === 'estornado' && !r.parte_de && String(r.motivo ?? '').startsWith('Estorno no provedor'))) return null
  const dias = [...new Set(pagos.map((r) => dataCurta(dia(r!.estornado_em))))]
  return `O provedor confirmou a devolução de ${emReais(somar(pagos.map((r) => deReais(r!.valor_estornado ?? r!.valor))))} em ${dias.join(' e ')}.`
}
/** A cobrança de uma contestação já aceita sai. O valor não se fecha calado: ou o provedor confirmou que voltou tudo, ou a pendência continua. */
const sairAceita = (c: Reg, p: Contestada): [string, Reg][] => {
  if (p.extras!.contestacao!.valor) return [encerrarPausa(p, quem())]
  const texto = devolucaoDoProvedor(c, p)
  return texto ? [encerrarPausa(comContestacao(p, { valor: { em: agora().toISOString(), desfecho: 'devolvido', texto, automatico: true } }), quem())] : []
}
/** Contestação, resposta e desfecho são de uma pessoa da gestão. */
const exigirGestao = (c: Reg, o_que: string) => {
  autorizado('cobranca.pausar_regua', c.cliente_id)
  if (!pessoaOuDecisao('cobranca.pausar_regua') || !aprovadores().some((a) => a.id === pessoaAtual())) throw new ErroPermissao('cobranca.pausar_regua', `${o_que} é do Administrador ou do Gestor do Financeiro.`)
}
/** Crédito que só existia por uma marca em dinheiro desfeita: não abate nem volta antes de a gestão dizer se entrou. */
const exigirDecidido = (r: Reg) => {
  const retido = retidoDe(r)
  if (retido) recusar(`${emReais(retido)} deste crédito (${r.id}) só existiam por uma marca em dinheiro que o provedor desfez: a gestão diz antes se o dinheiro entrou (\`recebimento.decidir_retido\`).`)
}
const temCredito = (c: Reg, livre: Centavos) => `${nomeDoCliente(c)} tem ${emReais(livre)} de crédito no escritório: abata na cobrança (\`recebimento.vincular\`) ou devolva (\`recebimento.estornar\`)`
export const partesDe = (id: string) => banco().lerPor('recebimento', 'parte_de', id).filter((r) => !r.arquivado_em)
const recusarAcordo = (c: Reg) => {
  if (c.origem === 'acordo') recusar('Acordo não se cancela nem se substitui: renegocie o saldo em outro acordo, ou baixe como perda.')
}
/** A nota é dos serviços: num acordo quitado, é a da cobrança que deu origem a ele. */
const cobrancaDaNota = (c: Reg): Reg => {
  const de = (c.extras as { acordo?: { de?: string } } | null)?.acordo?.de
  return de ? cobrancaDaNota(exigirLinha('cobranca', de, 'a cobrança de origem')) : c
}
const nomeDe = (cliente_id: string) => exigirLinha('cliente', cliente_id, 'o cliente').nome as string

/* ---------- Operações ---------- */

export const cobrancas = {
  criar(e: E<'cobranca.criar'>) {
    const cliente = nomeDe(e.cliente_id)
    if (e.vencimento < hoje()) recusar('O vencimento já passou: escolha uma data de hoje em diante.')
    exigirMesAberto(e.competencia)
    const linhas: Linha[] = e.linhas.map((l, i) => ({ id: `l${i + 1}`, tipo: l.tipo, descricao: l.descricao, valor: paraReais(l.valor_centavos), servico: l.servico ?? 'contabil', codigo: NOTA[grupoDe(l.servico)].codigo }))
    for (const id of e.avulso_ids ?? []) {
      const a = exigirLinha('servico_avulso', id, 'o serviço avulso')
      if (a.cliente_id !== e.cliente_id) recusar('O serviço avulso é de outro cliente.')
      if (a.situacao !== 'a_faturar' && a.situacao !== 'aceito') recusar(`O serviço "${a.descricao}" não está aceito: só se cobra com o aceite do cliente.`)
      linhas.push({ id: a.id, tipo: 'avulso', descricao: a.descricao, valor: Number(a.valor), servico: 'contabil', codigo: NOTA.contabil.codigo, ref_id: a.id })
    }
    for (const id of e.despesa_ids ?? []) {
      const d = exigirLinha('despesa_adiantada', id, 'a despesa')
      if (d.cliente_id !== e.cliente_id) recusar('A despesa é de outro cliente.')
      if (d.situacao !== 'conferida' || !d.comprovante) recusar(`A despesa "${d.descricao}" precisa estar conferida, com comprovante.`)
      linhas.push({ id: d.id, tipo: 'reembolso', descricao: d.descricao, valor: Number(d.valor), ref_id: d.id })
    }
    if (!linhas.length) recusar('A cobrança precisa de ao menos uma linha.')
    // Dois pedidos iguais, com chaves diferentes, são o mesmo pedido até alguém dizer que não.
    const igual = banco().lerPor('cobranca', 'cliente_id', e.cliente_id).find((x) => x.competencia === e.competencia && x.origem !== 'acordo' && x.situacao !== 'cancelada' && x.situacao !== 'substituida' && (mesmasLinhas(x.linhas as Linha[], linhas) || (x.origem === 'lote' && repeteHonorario(linhas, x.linhas as Linha[]))))
    if (igual && !e.confirmar_duplicada) recusar(`${cliente} já tem a cobrança ${igual.numero} em ${e.competencia} com ${igual.origem === 'lote' ? 'o mesmo honorário, no faturamento do mês' : 'as mesmas linhas'} (${emReais(deReais(igual.valor))}). Se for outra, confirme com o motivo.`)
    exigirCartao({ ferramenta: 'cobranca.criar', papel: 'financeiro', cliente_id: e.cliente_id, resumo: `Emitir cobrança de ${emReais(totalDasLinhas(linhas))} para ${cliente}, ${vencimentoNoCartao(e.vencimento, 'avulsa')}, com a NFS-e dos serviços${igual ? `. Atenção: parece a ${igual.numero}, confirmada como outra (${e.confirmar_duplicada})` : ''}` })
    const m = montarCobranca({ cliente_id: e.cliente_id, competencia: e.competencia, origem: linhas.every((l) => l.tipo === 'reembolso') ? 'reembolso' : 'avulsa', linhas, vencimento: e.vencimento, meio: e.meio, retencoes: retencoesDe(e.cliente_id), texto: `Cobrança avulsa aprovada por ${quem()}` })
    const marcados: [string, Reg][] = [
      ...(e.avulso_ids ?? []).map((id) => ['servico_avulso', { ...exigirLinha('servico_avulso', id, ''), situacao: 'faturado', cobranca_id: m.cobranca.id }] as [string, Reg]),
      ...(e.despesa_ids ?? []).map((id) => ['despesa_adiantada', { ...exigirLinha('despesa_adiantada', id, ''), situacao: 'na_fatura', cobranca_id: m.cobranca.id }] as [string, Reg]),
    ]
    gravar([...m.linhas, ...marcados], { nome: 'cobranca.criar', ferramenta: 'cobranca.criar', cliente_id: e.cliente_id, ref: m.cobranca.id, texto: `${quem()} aprovou a cobrança ${m.cobranca.numero} de ${cliente}: ${emReais(deReais(m.cobranca.valor))}`, dados: { valor_centavos: deReais(m.cobranca.valor), ...(igual ? { igual_a: igual.id } : {}) } })
    return m.cobranca
  },

  cancelar(e: E<'cobranca.cancelar'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    exigirAberta(c)
    if (deReais(c.valor_pago) > 0) recusar('Há pagamento nesta cobrança: estorne o recebimento antes de cancelar.')
    exigirSemDuvida(c)
    recusarAcordo(c)
    const ps = parcelasDe(c.id)
    exigirMesDaCobranca(c)
    const x = exigirCartao({ ferramenta: 'cobranca.cancelar', papel: 'financeiro', outraPessoa: true, cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, resumo: `Cancelar a cobrança ${c.numero} (${emReais(deReais(c.valor))}). Motivo: ${e.motivo}` })
    gravar(retirar(c, ps, 'cancelada', e.motivo), { nome: 'cobranca.cancelar', ferramenta: 'cobranca.cancelar', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} cancelou a cobrança ${c.numero}: ${e.motivo}`, dados: { motivo: e.motivo, ...x } })
    return { id: c.id }
  },

  substituir(e: E<'cobranca.substituir'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    exigirAberta(c)
    if (deReais(c.valor_pago) > 0) recusar('Há pagamento nesta cobrança: estorne ou faça um acordo do saldo.')
    exigirSemDuvida(c)
    if (e.vencimento < hoje()) recusar('O vencimento novo já passou.')
    recusarAcordo(c)
    const ps = parcelasDe(c.id)
    exigirMesDaCobranca(c)
    const linhas: Linha[] = e.linhas?.map((l, i) => ({ id: `l${i + 1}`, tipo: l.tipo, descricao: l.descricao, valor: paraReais(l.valor_centavos), servico: l.servico ?? 'contabil', codigo: NOTA[grupoDe(l.servico)].codigo })) ?? (c.linhas as Linha[])
    const x = exigirCartao({ ferramenta: 'cobranca.substituir', papel: 'financeiro', outraPessoa: true, cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, resumo: `Substituir a cobrança ${c.numero} (${emReais(deReais(c.valor))}) por outra de ${emReais(totalDasLinhas(linhas))}, ${vencimentoNoCartao(e.vencimento, c.origem)}. Motivo: ${e.motivo}` })
    const m = montarCobranca({ cliente_id: c.cliente_id, competencia: c.competencia, origem: c.origem, linhas, vencimento: e.vencimento, meio: e.meio ?? c.meio, contrato_id: c.contrato_id, substitui_id: c.id, retencoes: retencoesDe(c.cliente_id), texto: `Substitui ${c.numero}: ${e.motivo}` })
    // A antiga sai primeiro: só cabe uma cobrança do lote viva por cliente e mês.
    gravar([...retirar(c, ps, 'substituida', e.motivo, m.cobranca.id), ...m.linhas], { nome: 'cobranca.substituir', ferramenta: 'cobranca.substituir', cliente_id: c.cliente_id, ref: m.cobranca.id, texto: `${quem()} substituiu ${c.numero} por ${m.cobranca.numero}: ${e.motivo}`, dados: { substitui: c.id, motivo: e.motivo, ...x } })
    return m.cobranca
  },

  /** 2ª via: multa e juros da política até a data escolhida, já somados. O provedor não os cobra de novo. A via anterior é cancelada lá. */
  segundaVia(e: E<'cobranca.segunda_via'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    const { aprovacao } = autorizado('cobranca.segunda_via', c.cliente_id)
    if (aprovacao) recusar('A 2ª via precisa de uma pessoa.', 'EXIGE_APROVACAO')
    exigirAberta(c)
    exigirSemDuvida(c)
    // Quem pede a 2ª via vê o crédito antes, e decide: abate, devolve ou emite assim mesmo, com o motivo na trilha.
    const livre = creditoLivre(recebimentosDe(c))
    if (livre && !e.apesar_do_credito) recusar(`${temCredito(c, livre)}. Para emitir a 2ª via assim mesmo, diga por quê em \`apesar_do_credito\`.`, 'REGRA_DE_NEGOCIO', { credito_centavos: livre, moeda: 'BRL' })
    if (e.pagar_em < hoje()) recusar('A data de pagamento já passou.')
    let ps = parcelasDe(c.id).filter((p) => p.situacao !== 'cancelada')
    const novas: [string, Reg][] = []
    if (!ps.length) {
      ps = [{ id: novoId('pc'), cobranca_id: c.id, numero: 1, vencimento: dia(c.vencimento), valor: c.valor, valor_pago: c.valor_pago ?? 0, situacao: 'aberta' }]
      novas.push(['parcela', ps[0]!])
    }
    const p = (e.parcela_id ? ps.find((x) => x.id === e.parcela_id) : ps.find((x) => x.situacao !== 'paga')) ?? recusar('Não há parcela em aberto.')
    if (p.situacao === 'paga') recusar('Esta parcela já foi paga.')
    const falta = deReais(p.valor) - deReais(p.valor_pago)
    const enc = encargos(falta, dia(p.vencimento), e.pagar_em, politica() as never)
    const antigas = emissoesDe(c.id).filter((x) => x.parcela_id === p.id)
    // O boleto e o Pix da via anterior deixam de valer já: ninguém os vê nem os recebe enquanto a nova não sai.
    if (!novas.length && (p.linha_digitavel || p.pix_copia_cola)) novas.push(['parcela', { ...p, linha_digitavel: null, pix_copia_cola: null }])
    // Só uma via viva por parcela: enquanto a anterior não termina de sair ou de cancelar, espera.
    const andando = antigas.find((x) => ['emitindo', 'em_duvida', 'cancelar'].includes(x.situacao))
    if (andando) recusar('A via anterior ainda está sendo processada no provedor: tente em instantes.')
    const nova = novaEmissao(c, p, Math.max(0, ...antigas.map((x) => x.via)) + 1, falta + enc.total, e.pagar_em, { sem_encargos: true, encargos_centavos: enc.total })
    const viva = antigas.find((x) => x.situacao === 'emitida' || x.situacao === 'pendente')
    if (viva) {
      // A nova só sai depois que a anterior cair: o cliente nunca tem dois boletos valendo.
      novas.push(['emissao_cobranca', viva.situacao === 'pendente' ? { ...viva, situacao: 'cancelada' } : { ...viva, situacao: 'cancelar', extras: { ...(viva.extras ?? {}), sucessora: nova } }])
      if (viva.situacao === 'emitida') pedirEmissao(viva)
      else {
        novas.push(['emissao_cobranca', nova])
        pedirEmissao(nova)
      }
    } else {
      novas.push(['emissao_cobranca', nova])
      pedirEmissao(nova)
    }
    gravar([...novas, ['cobranca', { ...c, historico: historico(c, `2ª via para ${dataCurta(e.pagar_em)}: ${emReais(falta + enc.total)}`) }]], { nome: 'cobranca.segunda_via', ferramenta: 'cobranca.segunda_via', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} pediu a 2ª via de ${c.numero} para ${dataCurta(e.pagar_em)}: ${emReais(falta + enc.total)}${livre ? `, com ${emReais(livre)} de crédito do cliente em aberto: ${e.apesar_do_credito}` : ''}`, dados: { principal_centavos: falta, multa_centavos: enc.multa, juros_centavos: enc.juros } })
    return { emissao_id: nova.id, principal_centavos: falta, multa_centavos: enc.multa, juros_centavos: enc.juros, total_centavos: falta + enc.total, moeda: 'BRL' }
  },

  /**
   * Acordo do saldo: uma cobrança nova (origem `acordo`), no mês aberto, com as parcelas dela. A
   * antiga sai da cobrança com `sucessora_id` e fica como estava (linhas, valor e competência): por
   * isso vale também para cobrança de mês fechado. Acima da política, é do Administrador; se reduz o
   * que o cliente deve, é de outra pessoa.
   */
  acordo(e: E<'cobranca.propor_acordo'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    exigirAberta(c)
    exigirSemDuvida(c)
    if (e.primeiro_vencimento < hoje()) recusar('O primeiro vencimento já passou.')
    if (Number(e.primeiro_vencimento.slice(8, 10)) > 28) recusar('O vencimento das parcelas é do dia 1 ao 28.')
    const pol = politica()
    const ps = parcelasDe(c.id)
    const visto = congelado<{ calculado_em: string; juros_mes: number; multa: number; total_centavos: number }>('cobranca.ajustar')
    const em = visto?.calculado_em ?? hoje()
    const taxas = { juros_mes: visto?.juros_mes ?? Number(pol.juros_mes), multa: visto?.multa ?? Number(pol.multa) }
    const abertas = paraBaixa(c, ps).filter((p) => p.situacao !== 'paga' && p.situacao !== 'cancelada' && p.pago < p.valor)
    const saldo = somar(abertas.map((p) => p.valor - p.pago))
    const devidos = somar(abertas.map((p) => encargos(p.valor - p.pago, p.vencimento, em, taxas).total))
    const enc = e.cobrar_encargos ? devidos : 0
    const desconto = percentual(saldo + enc, e.desconto_pct)
    const total = saldo + enc - desconto
    if (total <= 0) recusar('O acordo ficou sem valor.')
    // Renegociar de novo não zera a conta: o que conta para a alçada é tudo o que já se descontou da dívida de origem.
    const antes = descontosDaDivida(c, (id) => banco().obter('cobranca', id))
    const base = antes?.divida ?? saldo + enc
    const acumulado = (antes?.desconto ?? 0) + desconto
    // Encargo dispensado também é desconto, e os doze meses do cliente somam: acordos e aditivos.
    const jaDado = descontosJaDados(c.cliente_id)
    const maximo = Number(pol.acordo_desconto_max)
    const acima = passaDoLimite({ desconto: desconto + devidos - enc, base: saldo + devidos, antes: jaDado, maximo }) || acumulado > percentual(base, maximo) || e.parcelas > Number(pol.acordo_parcelas_max)
    const x = exigirCartao({ ferramenta: 'cobranca.ajustar', papel: acima ? 'administrador' : 'financeiro', cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, outraPessoa: desconto > 0 || devidos > enc, congelado: { calculado_em: em, ...taxas, total_centavos: total }, resumo: `Acordo da cobrança ${c.numero}: saldo de ${emReais(saldo)}${enc ? ` mais ${emReais(enc)} de multa e juros até ${dataCurta(em)}` : devidos ? `, sem os ${emReais(devidos)} de multa e juros` : ''}${desconto ? `, desconto de ${emReais(desconto)}` : ''}${antes?.desconto ? ` (com os acordos anteriores, ${emReais(acumulado)} de desconto sobre a dívida de ${emReais(base)})` : ''}${jaDado && desconto + devidos > enc ? `. O cliente já teve ${pctTexto(jaDado)} de desconto em doze meses` : ''}, em ${e.parcelas}x a partir de ${dataCurta(e.primeiro_vencimento)} (boleto que sair depois do vencimento dele vence ${PRAZO_MINIMO} dias depois de sair). Total ${emReais(total)}` })
    if (visto && visto.total_centavos !== total) recusar('O total do acordo mudou depois do pedido: recuse o cartão e peça de novo.')
    const competencia = primeiroMesAberto()
    const n = proximoNumero(competencia)
    const linhasDaNova: Linha[] = [
      { id: novoId('l'), tipo: 'acordo', descricao: `Saldo de ${c.numero}`, valor: paraReais(saldo), ref_id: c.id },
      ...(enc ? [{ id: novoId('l'), tipo: 'juros' as const, descricao: 'Multa e juros do acordo', valor: paraReais(enc), servico: 'contabil' }] : []),
      ...(desconto ? [{ id: novoId('l'), tipo: 'desconto' as const, descricao: `Desconto do acordo (${e.desconto_pct}%)`, valor: -paraReais(desconto), servico: 'contabil' }] : []),
    ]
    const nova: Reg = {
      id: novoId('cb'), cliente_id: c.cliente_id, numero: n.numero, competencia, origem: 'acordo', linhas: linhasDaNova, valor: paraReais(total), moeda: 'BRL', valor_pago: 0, vencimento: e.primeiro_vencimento, meio: c.meio, situacao: 'em_acordo', contrato_id: c.contrato_id ?? null, substitui_id: c.id, solicitada_por: quem(), regua_pausa_motivo: 'acordo',
      extras: { acordo: { de: c.id, em, parcelas: e.parcelas, desconto_pct: e.desconto_pct, dispensado_centavos: devidos - enc } }, historico: [{ quando: agora().toISOString(), texto: `Acordo do saldo de ${c.numero} em ${e.parcelas}x: ${emReais(total)} (aprovado por ${quem()})` }],
    }
    const linhas: [string, Reg][] = [
      n.linha,
      ...passarSaldo(c, ps, nova, `O saldo de ${emReais(saldo)} virou o acordo ${nova.numero}, aprovado por ${quem()}`),
    ]
    ratear(total, e.parcelas).forEach((v, i) => {
      const venc = somaMes(e.primeiro_vencimento, i)
      const p: Reg = { id: novoId('pc'), cobranca_id: nova.id, numero: i + 1, vencimento: venc, valor: paraReais(v), valor_pago: 0, situacao: 'aberta' }
      const m = novaEmissao(nova, p, 1, v, venc)
      pedirEmissao(m)
      linhas.push(['parcela', p], ['emissao_cobranca', m])
    })
    gravar(linhas, { nome: 'cobranca.acordo', ferramenta: 'cobranca.ajustar', cliente_id: c.cliente_id, ref: nova.id, texto: `${quem()} aprovou o acordo de ${c.numero} em ${e.parcelas}x: ${emReais(total)}, na cobrança ${nova.numero}`, dados: { de: c.id, saldo_centavos: saldo, encargos_centavos: enc, desconto_centavos: desconto, parcelas: e.parcelas, ...x } })
    return { id: nova.id, numero: nova.numero, de: c.id, total_centavos: total, moeda: 'BRL' }
  },

  /**
   * Quebra do acordo (proposta ao dono): o desconto deixa de valer, e o que falta da dívida (saldo, com a multa e os
   * juros que o acordo tinha somado, menos o que foi pago) vira uma cobrança comum, que volta para a régua.
   * Só uma pessoa pede, outra aprova, e nada se quebra sozinho.
   */
  quebrarAcordo(e: E<'acordo.quebrar'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'o acordo')
    autorizado('cobranca.ajustar', c.cliente_id)
    if (!pessoaAtual()) recusar('Quebrar acordo é de uma pessoa.', 'SO_PESSOA_DECIDE')
    if (c.origem !== 'acordo' || !emAcordo(c)) recusar('Só se quebra um acordo.')
    exigirAberta(c)
    exigirSemDuvida(c)
    if (e.vencimento < hoje()) recusar('O vencimento já passou: escolha uma data de hoje em diante.')
    const ps = parcelasDe(c.id)
    const vencidas = ps.filter((p) => p.situacao === 'aberta' && dia(p.vencimento) < atrasadoAntesDe(hoje())).length
    if (!vencidas) recusar('O acordo está em dia: nenhuma parcela venceu.')
    const ls = c.linhas as Linha[]
    const divida = somar(ls.filter((l) => l.tipo !== 'desconto').map((l) => deReais(l.valor)))
    const desconto = -somar(ls.filter((l) => l.tipo === 'desconto').map((l) => deReais(l.valor)))
    const pago = deReais(c.valor_pago)
    const saldo = divida - pago
    const x = exigirCartao({ ferramenta: 'cobranca.ajustar', papel: 'financeiro', outraPessoa: true, cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, resumo: `Quebrar o acordo ${c.numero} de ${nomeDe(c.cliente_id)}, com ${vencidas} ${vencidas === 1 ? 'parcela vencida' : 'parcelas vencidas'}: dívida de ${emReais(divida)} menos ${emReais(pago)} pagos${desconto ? `, sem o desconto de ${emReais(desconto)}` : ''}. Cobrança nova de ${emReais(saldo)}, ${vencimentoNoCartao(e.vencimento, 'acordo')}. Motivo: ${e.motivo}` })
    const linhas: Linha[] = [
      { id: novoId('l'), tipo: 'acordo', descricao: `Saldo do acordo ${c.numero}`, valor: paraReais(saldo - desconto), ref_id: c.id },
      ...(desconto ? [{ id: novoId('l'), tipo: 'desconto' as const, descricao: 'Desconto do acordo que deixou de valer', valor: paraReais(desconto), servico: 'contabil' }] : []),
    ]
    const m = montarCobranca({ cliente_id: c.cliente_id, competencia: primeiroMesAberto(), origem: 'acordo', linhas, vencimento: e.vencimento, meio: c.meio, contrato_id: c.contrato_id, substitui_id: c.id, retencoes: [], semNota: true, extras: { acordo: { de: c.id, quebrado: true } }, texto: `Saldo do acordo ${c.numero}, quebrado por ${quem()}: ${e.motivo}` })
    gravar([...m.linhas, ...passarSaldo(c, ps, m.cobranca, `Acordo quebrado por ${quem()}: ${e.motivo}. O saldo de ${emReais(saldo)} é da ${m.cobranca.numero}`)], { nome: 'acordo.quebrar', ferramenta: 'cobranca.ajustar', cliente_id: c.cliente_id, ref: m.cobranca.id, texto: `${quem()} aprovou quebrar o acordo ${c.numero}: ${emReais(saldo)} na cobrança ${m.cobranca.numero}`, dados: { acordo: c.id, divida_centavos: divida, pago_centavos: pago, desconto_desfeito_centavos: desconto, saldo_centavos: saldo, motivo: e.motivo, ...x } })
    return { id: m.cobranca.id, numero: m.cobranca.numero, de: c.id, saldo_centavos: saldo, moeda: 'BRL' }
  },

  pausarRegua(e: E<'cobranca.pausar_regua'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    autorizado('cobranca.pausar_regua', c.cliente_id)
    exigirAberta(c)
    if (e.ate && diasEntre(hoje(), e.ate) > 90) recusar('A pausa é de no máximo 90 dias.')
    const ps = pausasDe(c)
    const ev = (texto: string) => ({ nome: 'cobranca.pausar_regua', ferramenta: 'cobranca.pausar_regua', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} ${texto}: ${e.motivo}` })
    if (e.ate) {
      // Uma pausa por pessoa e cobrança: a nova data vale no lugar da de antes. As de outro dono ficam como estão.
      const minha = ps.find((p) => p.dono === 'pessoa')
      const p: Reg = { ...(minha ?? { id: novoId('pu'), cliente_id: c.cliente_id, cobranca_id: c.id, dono: 'pessoa', ref: null, encerrada_em: null }), ate: e.ate, motivo: e.motivo }
      gravar([['cobranca', { ...c, historico: historico(c, `Régua pausada até ${dataCurta(e.ate)}: ${e.motivo}`) }], ['pausa_regua', p], ...cancelarCartoesDaRegua(c.id, 'A régua desta cobrança foi pausada.', 'expirado')], ev(`pausou a régua de ${c.numero} até ${dataCurta(e.ate)}`))
      return { id: c.id }
    }
    // Sai uma de cada vez: a que se disse, ou a que a tela mostra (a mais longa).
    const valem = pausasQueValem(ps, c.id, hoje())
    const sai = e.pausa_id ? ps.find((p) => p.id === e.pausa_id) : valem.find((p) => p.dono !== 'contestada') ?? valem[0]
    if (sai?.dono === 'contestada') recusar(sai.extras?.contestacao?.resposta ? `O cliente tinha razão na contestação de ${c.numero}: a régua dela não volta. Cancele a cobrança, ou substitua.` : `O cliente contestou ${c.numero}: só a resposta a ele encerra esta pausa. Responda em \`cobranca.responder_contestacao\`, ou cancele a cobrança.`)
    if (!sai) return e.pausa_id ? recusar('Não encontrei esta pausa, ou ela já saiu.', 'JA_DECIDIDO') : { id: c.id }
    const restam = valem.filter((p) => p.id !== sai.id)
    const fica = restam[0] ? `. Continua parada ${restam[0].dono === 'contestada' ? 'até o escritório responder' : `até ${dataCurta(dia(restam[0].ate))}`}: ${restam[0].motivo}` : ''
    gravar([['cobranca', { ...c, historico: historico(c, `${restam.length ? 'Saiu uma pausa da régua' : 'Régua retomada'} (${sai.motivo}): ${e.motivo}${fica}`) }], encerrarPausa(sai, quem())], ev(`${restam.length ? 'tirou uma pausa da régua' : 'retomou a régua'} de ${sai.dono === 'marca' ? `${nomeDe(c.cliente_id)}, em todas as cobranças` : c.numero} (${sai.motivo})`))
    return { id: c.id }
  },

  baixarPerda(e: E<'cobranca.baixar_perda'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    exigirAberta(c)
    exigirSemDuvida(c)
    const falta = deReais(c.valor) - deReais(c.valor_pago)
    const x = exigirCartao({ ferramenta: 'cobranca.ajustar', papel: 'administrador', outraPessoa: true, cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, resumo: `Baixar como perda ${emReais(falta)} da cobrança ${c.numero}. Motivo: ${e.motivo}` })
    gravar([['cobranca', { ...c, situacao: 'baixada_perda', motivo: e.motivo, historico: historico(c, `Baixada como perda (${emReais(falta)}): ${e.motivo}`) }], ...encerrarEmissoes(c.id), ...cancelarCartoesDaRegua(c.id, 'Cobrança baixada como perda.')], { nome: 'cobranca.baixar_perda', ferramenta: 'cobranca.ajustar', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} baixou ${c.numero} como perda (${emReais(falta)}): ${e.motivo}`, dados: { perda_centavos: falta, ...x } })
    return { id: c.id }
  },

  /** O cliente contesta pelo app, ou a equipe registra a que chegou por outro canal. O valor não muda: a régua para, e uma pessoa confere. */
  contestar(e: E<'cobranca.contestar'>) {
    const a = contextoAtual().ator
    const vista = banco().obter('cobranca', e.cobranca_id)
    // Para o cliente, a cobrança de outra empresa e a que ainda está em preparo não existem: a resposta é a mesma de um id inventado.
    if (a.tipo === 'pessoa_cliente' && (!a.cliente_id || vista?.cliente_id !== a.cliente_id || vista.situacao === 'rascunho' || vista.situacao === 'aguardando_aprovacao')) recusar(`Não encontrei a cobrança ${e.cobranca_id}.`, 'NAO_ENCONTRADO')
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    autorizado('cobranca.contestar', c.cliente_id)
    const de_pe = contestacaoAberta(c)
    if (de_pe) recusar(de_pe.extras?.contestacao?.resposta ? 'O escritório já aceitou a contestação desta cobrança, e vai acertá-la.' : 'Esta cobrança já foi contestada, e o escritório está conferindo.', 'JA_DECIDIDO')
    exigirAberta(c)
    const ate = somarDias(hoje(), 90)
    gravar(
      [
        ['cobranca', { ...c, historico: historico(c, `Contestada pelo cliente: ${e.motivo}`) }],
        ['pausa_regua', { id: novoId('pu'), cliente_id: c.cliente_id, cobranca_id: c.id, dono: 'contestada', ref: null, encerrada_em: null, motivo: 'contestada pelo cliente', ate, extras: { contestacao: { em: agora().toISOString(), motivo: e.motivo } } }],
        ...cancelarCartoesDaRegua(c.id, 'O cliente contestou a cobrança.', 'expirado'),
        avisoDaGestao({ id: `fin-contestada-${c.id}`, cliente_id: c.cliente_id, titulo: 'Cobrança contestada', corpo: `${nomeDoCliente(c)} contestou ${c.numero}: ${e.motivo}. A régua dela está parada até alguém responder, mesmo que ele pague. Confira e responda: se ele tiver razão, cancele a cobrança, ou substitua e responda na nova.`, acao: { modulo: 'financeiro', cobranca_id: c.id } }),
      ],
      { nome: 'cobranca.contestar', ferramenta: 'cobranca.contestar', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} contestou ${c.numero}: ${e.motivo}` },
    )
    return { id: c.id }
  },

  /** Só a resposta da gestão encerra a contestação. A cobrança pode estar paga, em acordo ou perdida: o cliente espera a resposta do mesmo jeito. */
  responderContestacao(e: E<'cobranca.responder_contestacao'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    exigirGestao(c, 'Responder à contestação do cliente')
    const p = contestacaoAberta(c)
    if (!p || p.extras!.contestacao!.resposta) return recusar('Não há contestação esperando resposta nesta cobrança.', 'JA_DECIDIDO')
    const aberta = c.situacao === 'emitida' || c.situacao === 'paga_parcial'
    // A que nasceu para corrigir a contestada já é a correção. Acordo não se cancela, e a régua não o cobra.
    if (e.resposta === 'aceita' && aberta && !emAcordo(c) && !p.extras?.veio_de) recusar(`Se o cliente tem razão, ${c.numero} não pode continuar sendo cobrada como está: cancele a cobrança, e a contestação sai como aceita, ou substitua e responda na nova.`)
    // Com razão, e o escritório já tem o dinheiro, ou o combinou num acordo: a pendência só fecha com o desfecho.
    const pendente = e.resposta === 'aceita' && (emAcordo(c) || (!aberta && deReais(c.valor_pago) > 0))
    const respondida = responder(p, e.resposta, e.texto)
    gravar(
      [
        ['cobranca', { ...c, historico: historico(c, `Contestação ${e.resposta} por ${quem()}: ${e.texto}`) }],
        pendente ? ['pausa_regua', { ...respondida, extras: { ...respondida.extras, pagos: recebimentosDe(c).filter((r) => r.cobranca_id === c.id && r.situacao === 'confirmado').map((r) => r.id) } }] : encerrarPausa(respondida, quem()),
        ...(pendente ? [avisoDaGestao({ id: `fin-contestacao-aceita-${p.id}`, cliente_id: c.cliente_id, titulo: `Contestação aceita em ${emAcordo(c) ? 'acordo' : 'cobrança paga'}: decidir o que fazer com o valor`, corpo: `${nomeDoCliente(c)} tinha razão sobre ${c.numero}${deReais(c.valor_pago) > 0 ? `, e ${emReais(deReais(c.valor_pago))} já entraram` : ''}. Nada mudou no dinheiro. Decida e registre o desfecho: devolvido, abatido na próxima cobrança, ou nada a devolver, com o motivo.`, acao: { modulo: 'financeiro', cobranca_id: c.id } })] : []),
      ],
      { nome: 'cobranca.responder_contestacao', ferramenta: 'cobranca.pausar_regua', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} respondeu à contestação de ${c.numero}: ${e.resposta}. ${e.texto}`, dados: { resposta: e.resposta } },
    )
    return { id: c.id }
  },

  /** O que foi feito com o valor de uma contestação aceita. É registro: nenhum dinheiro se move aqui. */
  registrarDesfecho(e: E<'cobranca.registrar_desfecho'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    exigirGestao(c, 'Registrar o desfecho da contestação')
    const p = contestacaoAberta(c)
    const espera = esperaDaGestao(p?.extras?.contestacao, c as never)
    if (!p || !espera) return recusar('Não há desfecho a registrar nesta cobrança.', 'JA_DECIDIDO')
    if (espera.de === 'resposta') recusar(`${nomeDoCliente(c)} ainda espera a resposta da contestação de ${c.numero}: responda antes.`)
    if (espera.de === 'cancelamento') recusar(`${c.numero} está em aberto de novo, e o cliente tinha razão: cancele a cobrança, ou substitua.`)
    const comValor = comContestacao(p, { valor: { em: agora().toISOString(), desfecho: e.desfecho, texto: e.texto } })
    // A que já saiu não tem mais régua a segurar.
    const saiu = c.situacao === 'cancelada' || c.situacao === 'substituida'
    const nome = { devolvido: 'devolvido ao cliente', abatido_na_proxima: 'abatido na próxima cobrança', nada_a_devolver: 'nada a devolver' }[e.desfecho]
    gravar(
      [
        ['cobranca', { ...c, historico: historico(c, `Desfecho da contestação por ${quem()}: ${nome}. ${e.texto}`) }],
        saiu ? encerrarPausa(comValor, quem()) : ['pausa_regua', comValor],
      ],
      { nome: 'cobranca.registrar_desfecho', ferramenta: 'cobranca.pausar_regua', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} registrou o desfecho da contestação de ${c.numero}: ${nome}. ${e.texto}`, dados: { desfecho: e.desfecho, pago_centavos: deReais(c.valor_pago) } },
    )
    return { id: c.id }
  },

  /** O botão "pago" do cliente ou da equipe: informa, pausa a régua e não baixa nada. */
  informarPagamento(e: E<'recebimento.informar'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    autorizado('recebimento.baixar', c.cliente_id)
    exigirAberta(c)
    const ate = somarDiasUteis(hoje(), Number(politica().prazo_pago_dias))
    if (banco().lerPor('recebimento', 'cobranca_id', c.id).some((r) => r.situacao === 'informado')) recusar('O pagamento desta cobrança já foi informado e espera a confirmação do banco.', 'JA_DECIDIDO')
    const r: Reg = { id: novoId('rc'), cobranca_id: c.id, valor: paraReais(e.valor_centavos ?? deReais(c.valor) - deReais(c.valor_pago)), moeda: 'BRL', pago_em: e.pago_em, meio: e.meio, tarifa: 0, pagador: e.pagador, origem: 'informado_pelo_cliente', situacao: 'informado', comprovante: e.comprovante ?? null }
    gravar([['recebimento', r], ['cobranca', { ...c, historico: historico(c, `Pagamento informado: esperando o banco confirmar até ${dataCurta(ate)}`) }], ['pausa_regua', { id: novoId('pu'), cliente_id: c.cliente_id, cobranca_id: c.id, dono: 'informado', motivo: 'pagamento informado', ref: r.id, ate, encerrada_em: null }], ...cancelarCartoesDaRegua(c.id, 'O pagamento foi informado: a régua espera o banco confirmar.', 'expirado')], { nome: 'recebimento.informar', ferramenta: 'recebimento.baixar', cliente_id: c.cliente_id, ref: r.id, texto: `Pagamento de ${c.numero} informado: a régua espera até ${dataCurta(ate)} e nada foi baixado` })
    return { id: r.id }
  },

  /** Baixa manual, com comprovante. O integrante não baixa: pede a uma pessoa. */
  baixar(e: E<'recebimento.baixar'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    autorizado('recebimento.baixar', c.cliente_id)
    if (!pessoaOuDecisao('recebimento.baixar')) exigirCartao({ ferramenta: 'recebimento.baixar', papel: 'financeiro', cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, resumo: `Baixar ${emReais(e.valor_centavos)} na cobrança ${c.numero}, ${e.entrou_por === 'provedor' ? 'pago pelo boleto ou Pix do provedor' : 'pago por fora do provedor'}, com o comprovante anexado` })
    exigirAberta(c)
    if (e.pago_em > hoje()) recusar('A data do pagamento está no futuro.')
    if (emAcordo(c) && !e.parcela_id) recusar('Diga qual parcela do acordo foi paga.')
    const doCliente = recebimentosDe(c)
    if (doCliente.some((r) => r.talvez_igual_a && r.sugestao_cobranca_id === c.id)) recusar('O provedor já avisou um pagamento desta cobrança, e ele espera resposta: responda se é o mesmo da baixa anterior ou se são dois.')
    const parecido = doCliente.find((r) => !r.parte_de && (r.situacao === 'confirmado' || r.situacao === 'nao_localizado') && [deReais(r.valor), deReais(r.valor) - deReais(r.tarifa)].includes(e.valor_centavos) && Math.abs(diasEntre(dia(r.pago_em), e.pago_em)) <= DIAS_PARECIDOS)
    if (parecido && !e.confirmar_outro) recusar(`Já há um recebimento de ${emReais(deReais(parecido.valor))} deste cliente em ${dataCurta(dia(parecido.pago_em))}. Se este é outro pagamento, confirme com o motivo.`)
    const r = baixa(c, { parcela_id: e.parcela_id ?? null, valor: e.valor_centavos, pago_em: e.pago_em, meio: e.meio, pagador: e.pagador, origem: 'manual', comprovante: e.comprovante, entrou_por: e.entrou_por })
    gravar(r.linhas, { nome: 'recebimento.baixar', ferramenta: 'recebimento.baixar', cliente_id: c.cliente_id, ref: r.recebimento.id, texto: `${quem()} baixou ${emReais(e.valor_centavos)} em ${c.numero}, ${e.entrou_por === 'provedor' ? 'pelo provedor' : 'por fora do provedor'}: ${r.resumo}`, dados: { ...r.dados, entrou_por: e.entrou_por, ...(parecido ? { parecido_com: parecido.id, motivo: e.confirmar_outro } : {}) } })
    return { id: r.recebimento.id, ...r.dados }
  },

  /** O provedor avisou um pagamento que pode ser o da baixa manual: só uma pessoa sabe. */
  resolverDuvida(e: E<'recebimento.resolver_duvida'>) {
    const r = exigirLinha('recebimento', e.recebimento_id, 'o recebimento')
    if (!r.talvez_igual_a) recusar('Este recebimento não espera resposta.', 'JA_DECIDIDO')
    const m = banco().obter('recebimento', r.talvez_igual_a)
    const c = exigirLinha('cobranca', r.sugestao_cobranca_id, 'a cobrança')
    autorizado('recebimento.vincular', c.cliente_id)
    if (!pessoaOuDecisao('recebimento.vincular')) exigirCartao({ ferramenta: 'recebimento.vincular', papel: 'financeiro', cliente_id: c.cliente_id, registro: { tabela: 'recebimento', id: r.id }, resumo: `Dizer que os ${emReais(deReais(r.valor))} que o provedor avisou em ${dataCurta(dia(r.pago_em))}, da cobrança ${c.numero}, ${e.resposta === 'mesmo' ? (m?.situacao === 'estornado' ? 'são o recebimento que já foi devolvido ao cliente' : 'são a baixa manual já feita') : 'são outro pagamento'}` })
    const via = r.emissao_id ? banco().obter('emissao_cobranca', r.emissao_id) : undefined
    // Com uma ponta em mês fechado, a resposta mudaria o retrato dele.
    for (const x of [r, m]) if (x?.estornado_em && mesFechado(dia(x.estornado_em).slice(0, 7)) && (x === r || e.resposta === 'mesmo')) recusar(`Este dinheiro voltou ao cliente em ${dataCurta(dia(x.estornado_em))}, num mês já fechado, e a resposta mudaria o caixa dele: reabra o mês antes de responder.`, 'COMPETENCIA_FECHADA')
    const ev = (texto: string, ref: string, dados: Record<string, unknown>) => ({ nome: 'recebimento.resolver_duvida', ferramenta: 'recebimento.vincular', cliente_id: c.cliente_id, ref, texto: `${quem()} respondeu: ${texto}${e.motivo ? ` (${e.motivo})` : ''}`, dados: { resposta: e.resposta, baixa_manual: r.talvez_igual_a, aviso: r.id, ...dados } })
    // O provedor devolveu este pagamento enquanto ele esperava resposta: a devolução vai junto com ele.
    const devolvidoLa = r.situacao === 'estornado'
    // O que cobranças já fora do contas a receber têm como pago por este pagamento se cobre primeiro, com qualquer resposta.
    const antigas = cobrirLacunas(deReais(r.valor), devolvidoLa ? [] : lacunasDe(r))
    const cobre = somar(antigas.cobre.map((x) => x.centavos))
    if (cobre && e.resposta === 'mesmo' && mesFechado(m?.competencia_caixa)) recusar(`Deste pagamento, ${emReais(cobre)} são de cobrança que já saiu do contas a receber, e a baixa é de um mês fechado: reabra o mês antes de responder.`, 'COMPETENCIA_FECHADA')
    if (e.resposta === 'mesmo' && m?.situacao === 'estornado') return eODevolvido(r, m, antigas, ev)
    if (e.resposta === 'mesmo') {
      const credito = m?.situacao === 'nao_localizado'
      if (!m || (m.situacao !== 'confirmado' && !credito) || m.id_externo || m.arquivado_em) return recusar('A baixa manual não está mais valendo, ou já foi ligada a outro pagamento: este é outro.')
      const dela = exigirLinha('cobranca', m.cobranca_id ?? m.sugestao_cobranca_id, 'a cobrança da baixa')
      if (devolvidoLa) return cairComOEstorno(r, m, dela, via, quem(), ev)
      const ps = parcelasDe(dela.id)
      const { dela: dentro, outras: partes, ...soma } = separarAsDela(m, partesDe(m.id), refazBaixa(dela as never) && !mesFechado(m.competencia_caixa))
      const x = planejarMesmo({
        manual: { credito, valor: deReais(m.valor), excedente: credito ? 0 : deReais(m.excedente) + somar(partes.map((p) => deReais(p.valor))), usado: somar(partes.filter((p) => p.situacao !== 'nao_localizado').map((p) => deReais(p.valor))), encargos: Number(m.extras?.encargos_centavos ?? 0) + soma.encargos, alocacao: credito ? [] : [...alocacaoDe(m, ps), ...soma.alocacao] }, aviso: { valor: antigas.resto, tarifa: deReais(r.tarifa), pago_em: dia(r.pago_em), parcela_id: via?.parcela_id ?? null },
        parcelas: paraBaixa(dela, ps), acordo: emAcordo(dela), aberta: refazBaixa(dela as never), mes_fechado: mesFechado(m.competencia_caixa), politica: politica() as never, encargos_da_via: Number(via?.extras?.encargos_centavos ?? 0),
      })
      if ('impede' in x) return recusar(x.impede)
      const ids = { entrou_por: r.entrou_por ?? 'provedor', id_externo: r.id_externo, id_fonte: r.id_fonte, e2e_id: r.e2e_id, conexao_id: r.conexao_id, emissao_id: r.emissao_id }
      if (credito) {
        const confirmado: Reg = { ...m, valor: paraReais(x.valor + cobre), tarifa: paraReais(x.tarifa), ...ids, credito_retido: 0, extras: { ...(m.extras ?? {}), ...marcaDe(r), ...guardarBaixa(m, r.id, partesDe(m.id)), pago_no_provedor: dia(r.pago_em) } }
        const b = temAberta(dela) ? baixa(dela, { parcela_id: null, valor: x.valor, pago_em: dia(m.pago_em), meio: m.meio, pagador: m.pagador, origem: m.origem }, confirmado).linhas : [['recebimento', cobre ? sobrando(confirmado, dela, x.valor) : confirmado] as [string, Reg]]
        gravar([['recebimento', { ...r, talvez_igual_a: null, arquivado_em: agora().toISOString(), motivo: `É o mesmo dinheiro de ${m.id}` }], ...b, ...cobrirNaResposta(antigas, confirmado)], ev(`os ${emReais(deReais(r.valor))} que o provedor avisou são o crédito já conciliado de ${dela.numero}`, m.id, { valor_centavos: x.valor }))
        return { id: m.id, valor_centavos: x.valor, moeda: 'BRL' }
      }
      const { excedente, mudar, falta } = ajustarPartes(x.excedente, partes.map((p) => ({ id: p.id, valor: deReais(p.valor), livre: p.situacao === 'nao_localizado' })))
      const baixada: Reg = { ...m, valor: paraReais(x.valor + cobre), tarifa: paraReais(x.tarifa), excedente: paraReais(excedente), ...ids, extras: { ...(m.extras ?? {}), ...marcaDe(r), ...guardarBaixa(m, r.id, partesDe(m.id)), pago_no_provedor: dia(r.pago_em), ...(x.plano ? { alocacao: x.plano.alocacao, encargos_centavos: x.plano.encargos, valor_da_baixa_centavos: deReais(m.valor) } : {}) }, ...(x.plano ? { parcela_id: x.plano.alocacao[0]?.parcela_id ?? null } : {}) }
      const ficam = partes.map((p) => ({ ...p, ...(mudar.some((y) => y.id === p.id) ? { valor: paraReais(mudar.find((y) => y.id === p.id)!.valor) } : {}) }) as Reg)
      // O boleto ou o Pix provam o dinheiro. A marca não: do que outra deixou retido, continua o que passa do que a pessoa escreveu.
      const escrito = deReais((baixada.extras.respondido as Resposta).antes!.valor)
      const { retido } = repartirRetido(r.extras?.em_dinheiro ? Math.min(somar([m, ...partes].map(retidoDe)), x.valor - escrito) : 0, [baixada, ...ficam])
      const comRetido = (p: Reg): Reg => ({ ...p, credito_retido: paraReais(retido.find((y) => y.id === p.id)!.centavos) })
      gravar([
        // O registro do aviso sai antes: o id do provedor é um só, e passa para a baixa.
        ['recebimento', { ...r, talvez_igual_a: null, arquivado_em: agora().toISOString(), motivo: `É o mesmo dinheiro de ${m.id}` }],
        ...dentro.map((p) => arquivar(p, `Voltou para dentro de ${m.id}`)),
        ...ficam.filter((p, i) => deReais(p.valor) !== deReais(partes[i]!.valor) || deReais(p.credito_retido) !== deReais(comRetido(p).credito_retido)).map((p) => ['recebimento', { ...comRetido(p), ...(deReais(p.valor) ? {} : { valor: partes.find((y) => y.id === p.id)!.valor, arquivado_em: agora().toISOString(), motivo: 'O provedor confirmou um valor sem sobra' }) }] as [string, Reg]),
        ...(falta ? [avisoDaGestao({ id: `fin-credito-a-mais-${dela.id}`, cliente_id: dela.cliente_id, titulo: 'O crédito usado passou do que sobrou', corpo: `${dela.numero}: do que tinha sobrado da baixa manual, ${emReais(falta)} já foram usados ou devolvidos, e o provedor avisou menos: decida como cobrar.`, acao: { modulo: 'financeiro', recebimento_id: m.id } })] : []),
        ...(x.faltou ? [avisoDaGestao(avisoDoQueFaltou({ id: m.id, numero: dela.numero, valor: x.valor, cobriu: cobre, faltou: x.faltou, cliente_id: dela.cliente_id, recebimento_id: m.id }))] : []),
        ['recebimento', comRetido(baixada)],
        ...cobrirNaResposta(antigas, baixada),
        ...(x.plano ? comoFica(dela, ps, x.plano, dia(r.pago_em), `O aviso do provedor (${emReais(deReais(r.valor))}) é a baixa manual de ${dataCurta(dia(m.pago_em))}, disse ${quem()}`) : []),
      ], ev(`os ${emReais(deReais(r.valor))} que o provedor avisou são a baixa manual de ${dela.numero}`, m.id, { valor_centavos: x.valor, excedente_centavos: x.excedente }))
      return { id: m.id, valor_centavos: x.valor, excedente_centavos: x.excedente, moeda: 'BRL' }
    }
    // São dois: a baixa manual entrou por fora, e este conta no caixa. Paga o que estiver em aberto da via dele, ou é crédito do cliente.
    const antes: [string, Reg][] = m && !m.entrou_por ? [['recebimento', { ...m, entrou_por: 'fora' }]] : []
    const parcela_id = via?.cobranca_id === c.id ? via.parcela_id : null
    // Não é esta. Se há outro recebimento que pode ser ele, de pé ou já devolvido, a pergunta passa para esse.
    const nao_e = [...((r.extras?.nao_e as string[]) ?? []), r.talvez_igual_a as string]
    const origens = [...((r.extras?.origens as string[]) ?? []), ...antes.map(([, x]) => x.id)]
    const outra = outraQuePodeSer(r, c, via?.cobranca_id ?? null, nao_e, via?.parcela_id ?? null)
    if (outra) {
      const devolvida = outra.situacao === 'estornado'
      const pergunta = !devolvida ? perguntaDaBaixa({ numero: c.numero, valor: deReais(r.valor), pago_em: dia(r.pago_em), baixa: deReais(outra.valor), baixada_em: dia(outra.pago_em), conciliada: !!outra.lancamento_id }) : perguntaDeDevolvido({ numero: c.numero, valor: deReais(r.valor), pago_em: dia(r.pago_em), devolvido: deReais(outra.valor_estornado ?? outra.valor), entrou_em: dia(outra.pago_em), saiu_em: dia(outra.estornado_em) })
      gravar([...antes, ['recebimento', { ...r, talvez_igual_a: outra.id, extras: { ...(r.extras ?? {}), nao_e, origens } }], avisoDaGestao({ id: `fin-duvida-${r.id}-${outra.id}`, cliente_id: c.cliente_id, titulo: devolvida ? 'É o pagamento que já foi devolvido?' : 'É o mesmo pagamento ou são dois?', corpo: pergunta, acao: { modulo: 'financeiro', recebimento_id: r.id } })], ev(`não é esta baixa; falta dizer se é ${devolvida ? 'o recebimento já devolvido' : `o recebimento de ${dataCurta(dia(outra.pago_em))}`}`, r.id, { pergunta_agora: outra.id }))
      return { id: r.id }
    }
    const solto = { ...r, talvez_igual_a: null, extras: { ...(r.extras ?? {}), nao_e, origens, respondido: { resposta: 'outro', baixa: r.talvez_igual_a, sugestao: r.sugestao_cobranca_id } satisfies Resposta } }
    // Outro pagamento, que entrou e voltou: as duas pontas contam, e não há o que abater.
    if (devolvidoLa) {
      const fica = m && m.situacao !== 'estornado' ? [avisoDaGestao({ id: `fin-estorno-outro-${r.id}`, cliente_id: c.cliente_id, titulo: 'Voltou um pagamento, e a baixa ficou', corpo: `${c.numero}: ${quem()} respondeu que são dois pagamentos. O provedor devolveu ${emReais(deReais(r.valor))}, e a baixa de ${emReais(deReais(m.valor))} de ${dataCurta(dia(m.pago_em))} continua valendo. Se era o mesmo dinheiro, estorne a baixa.`, acao: { modulo: 'financeiro', recebimento_id: m.id } })] : []
      gravar([...antes, ['recebimento', solto], ...fica], ev(`são dois pagamentos; ${emReais(deReais(r.valor))} entraram e já voltaram pelo provedor`, r.id, { estornado_centavos: deReais(r.valor) }))
      return { id: r.id }
    }
    if (antigas.resto && temAberta(c, parcela_id)) {
      const b = baixa(c, { parcela_id, valor: antigas.resto, pago_em: dia(r.pago_em), meio: r.meio, pagador: r.pagador, origem: r.origem }, solto)
      gravar([...antes, ...b.linhas, ...cobrirNaResposta(antigas, solto)], ev(`são dois pagamentos; ${emReais(antigas.resto)} foram para ${c.numero}: ${b.resumo}`, r.id, b.dados))
      return { id: r.id, ...b.dados }
    }
    // Sem resto, tudo cobriu o que cobranças já fora do contas a receber tinham como pago: não há crédito a anunciar.
    const credito = antigas.resto ? [creditoDoCliente(c, { ...solto, valor: paraReais(antigas.resto) })] : []
    gravar([...antes, ['recebimento', cobre ? sobrando(solto, c, antigas.resto) : solto], ...credito, ...cobrirNaResposta(antigas, solto)], ev(`são dois pagamentos; ${antigas.resto ? `${emReais(antigas.resto)} são crédito do cliente` : 'este cobre o que cobrança já fora do contas a receber tinha como pago'}`, r.id, { credito_centavos: antigas.resto }))
    return { id: r.id, credito_centavos: antigas.resto, moeda: 'BRL' }
  },

  /**
   * A resposta estava errada: tudo volta ao que era antes dela, e o efeito se refaz com a outra. Só com o mês aberto,
   * por quem tem alçada, e enquanto nada foi feito por cima (conciliação, crédito usado, devolução).
   */
  trocarResposta(e: E<'recebimento.trocar_resposta'>) {
    let x = exigirLinha('recebimento', e.recebimento_id, 'o recebimento')
    const dada = x.extras?.respondido as Resposta | undefined
    autorizado('recebimento.vincular', x.cliente_id)
    if (!pessoaOuDecisao('recebimento.vincular') || !aprovadores().some((a) => a.id === pessoaAtual())) throw new ErroPermissao('recebimento.vincular', 'Trocar a resposta é do Administrador ou do Gestor do Financeiro.')
    if (x.talvez_igual_a) recusar('Este pagamento ainda espera a resposta: responda.')
    if (!dada) return recusar('Ninguém respondeu se este recebimento era outro: não há resposta para trocar.')
    if (!x.id_externo) recusar('O provedor já desfez a marca em dinheiro desta resposta: não há o que trocar. Se o valor da baixa está errado, estorne e lance de novo.')
    // A resposta é sobre um aviso. Se o que está ligado à baixa agora é outro, ela não responde por ele.
    const deQual = dada.resposta === 'mesmo' ? banco().obter('recebimento', dada.aviso!) : undefined
    if (deQual && (!!deQual.extras?.em_dinheiro !== !!x.extras?.em_dinheiro || deQual.id_externo !== x.id_externo)) recusar('A resposta era sobre outro aviso do provedor, e o que está ligado a esta baixa agora chegou depois: não há resposta para trocar. Se ele não é esta baixa, estorne e lance de novo.')
    if (dada.resposta === e.resposta) recusar(`A resposta já é "${e.resposta}".`, 'JA_DECIDIDO')
    const antes = dada.resposta
    const pode = (r: Reg) => {
      exigirMesAberto(String(r.competencia_caixa))
      if (r.estornado_em) exigirMesAberto(dia(r.estornado_em).slice(0, 7))
    }
    pode(x)
    if (antes === 'mesmo') {
      const r = banco().obter('recebimento', dada.aviso!) ?? recusar('Não encontrei o aviso desta resposta.')
      pode(r)
      x = separarDoAviso(x, r, e.motivo)
    } else {
      const m = banco().obter('recebimento', dada.baixa!)
      if (!m || m.arquivado_em) return recusar('A baixa de que se perguntou não existe mais: não há com o que juntar este pagamento.')
      pode(m)
      x = voltarAPergunta(x, m, dada, e.motivo)
    }
    const { id } = cobrancas.resolverDuvida({ recebimento_id: x.id, resposta: e.resposta, motivo: e.motivo })
    return { id, resposta: e.resposta }
  },

  /** Liga um recebimento que chegou sem cobrança a uma cobrança em aberto. */
  vincular(e: E<'recebimento.vincular'>) {
    const r0 = exigirLinha('recebimento', e.recebimento_id, 'o recebimento')
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    autorizado('recebimento.vincular', c.cliente_id)
    if (!pessoaOuDecisao('recebimento.vincular')) exigirCartao({ ferramenta: 'recebimento.vincular', papel: 'financeiro', cliente_id: c.cliente_id, registro: { tabela: 'recebimento', id: r0.id }, resumo: `Ligar o recebimento de ${emReais(deReais(r0.valor))} (${r0.pagador}) à cobrança ${c.numero}` })
    if (r0.talvez_igual_a) recusar('Este pagamento pode ser uma baixa manual já feita: responda isso antes.')
    if (r0.situacao !== 'nao_localizado') recusar(deReais(r0.excedente) > 0 ? 'Este pagamento já tem cobrança. Separe o que sobrou dele, e ligue o crédito.' : 'Só se liga recebimento que ainda não tem cobrança.')
    exigirDecidido(r0)
    exigirDoCliente(r0, c)
    exigirAberta(c)
    const r = baixa(c, { parcela_id: e.parcela_id ?? null, valor: deReais(r0.valor), pago_em: dia(r0.pago_em), meio: r0.meio, pagador: r0.pagador, origem: r0.origem }, r0)
    gravar(r.linhas, { nome: 'recebimento.vincular', ferramenta: 'recebimento.vincular', cliente_id: c.cliente_id, ref: r0.id, texto: `${quem()} ligou o recebimento de ${r0.pagador} a ${c.numero}: ${r.resumo}`, dados: r.dados })
    return { id: r0.id, ...r.dados }
  },

  /**
   * O que sobrou de um pagamento vira um crédito próprio do cliente, com id: abate-se em outra cobrança
   * (`vincular`) ou devolve-se (`estornar`) sem mexer no que o resto dele pagou. Não é dinheiro novo no caixa.
   */
  separarExcedente(e: E<'recebimento.separar_excedente'>) {
    const r = exigirLinha('recebimento', e.recebimento_id, 'o recebimento')
    const c = exigirLinha('cobranca', r.cobranca_id ?? '', 'a cobrança deste recebimento')
    autorizado('recebimento.vincular', c.cliente_id)
    const sobra = deReais(r.excedente) - retidoDe(r)
    if (r.situacao === 'confirmado' && !sobra) exigirDecidido(r)
    if (!pessoaOuDecisao('recebimento.vincular')) exigirCartao({ ferramenta: 'recebimento.vincular', papel: 'financeiro', cliente_id: c.cliente_id, registro: { tabela: 'recebimento', id: r.id }, resumo: `Separar ${emReais(sobra)} que sobraram do pagamento de ${c.numero} como crédito do cliente` })
    if (r.situacao !== 'confirmado' || sobra <= 0) recusar('Não sobrou nada deste pagamento.')
    if (banco().lerPor('recebimento', 'talvez_igual_a', r.id).some((x) => !x.arquivado_em)) recusar('Há um pagamento do provedor que pode ser o mesmo desta baixa: responda isso antes.')
    const { resto, parte } = separar({ ...r, extras: { ...(r.extras ?? {}), alocacao: alocacaoDe(r, parcelasDe(c.id)) } }, sobra, c)
    gravar([['recebimento', resto], ['recebimento', parte]], { nome: 'recebimento.separar_excedente', ferramenta: 'recebimento.vincular', cliente_id: c.cliente_id, ref: parte.id, texto: `${quem()} separou ${emReais(sobra)} que sobraram do pagamento de ${c.numero}: é crédito do cliente, para abater ou devolver`, dados: { de: r.id, credito_centavos: sobra } })
    return { id: parte.id }
  },

  /** Estorno registrado aqui (o dinheiro volta pelo provedor ou pelo banco). Sempre com cartão. */
  estornar(e: E<'recebimento.estornar'>) {
    const r = exigirLinha('recebimento', e.recebimento_id, 'o recebimento')
    if (r.situacao === 'estornado') recusar('Este recebimento já foi estornado.', 'JA_DECIDIDO')
    if (r.situacao === 'informado') recusar('Este pagamento só foi informado, não entrou: não há o que estornar.')
    if (r.talvez_igual_a || banco().lerPor('recebimento', 'talvez_igual_a', r.id).some((x) => !x.arquivado_em)) recusar('Há um pagamento do provedor que pode ser o mesmo desta baixa: responda isso antes de estornar.')
    const c = r.cobranca_id ? exigirLinha('cobranca', r.cobranca_id, 'a cobrança') : null
    const partes = r.parte_de ? [] : partesDe(r.id)
    for (const x of [r, ...partes]) exigirDecidido(x)
    const usada = partes.find((p) => p.situacao === 'confirmado')
    if (usada) recusar(`Parte do que sobrou deste pagamento já pagou outra cobrança (${banco().obter('cobranca', usada.cobranca_id)?.numero ?? usada.cobranca_id}): estorne antes o crédito ${usada.id}.`)
    const volta = deReais(r.valor) - somar(partes.filter((p) => p.situacao === 'estornado').map((p) => deReais(p.valor)))
    // O provedor avisou menos do que a baixa, e a sobra dela já tinha voltado: não resta nada para devolver.
    if (volta <= 0) recusar(`Deste pagamento de ${emReais(deReais(r.valor))} já voltaram ${emReais(deReais(r.valor) - volta)} ao cliente: não há mais o que estornar.${c ? ` Se ${c.numero} não está paga, lance o que falta em outra cobrança.` : ''}`)
    const x = exigirCartao({ ferramenta: 'cobranca.ajustar', papel: 'financeiro', outraPessoa: true, cliente_id: c?.cliente_id ?? r.cliente_id ?? null, registro: { tabela: 'recebimento', id: r.id }, resumo: `Estornar o recebimento de ${emReais(volta)}${volta !== deReais(r.valor) ? ` (eram ${emReais(deReais(r.valor))}, e o resto já voltou)` : ''}${c ? ` da cobrança ${c.numero}` : ''}. Motivo: ${e.motivo}` })
    const linhas: [string, Reg][] = [
      ['recebimento', { ...r, situacao: 'estornado', estornado_em: hoje(), motivo: e.motivo, ...(volta === deReais(r.valor) ? {} : { valor_estornado: paraReais(volta) }) }],
      // O crédito que tinha sobrado dele volta junto.
      ...partes.filter((p) => p.situacao === 'nao_localizado').map((p) => ['recebimento', { ...p, arquivado_em: agora().toISOString(), motivo: `O pagamento de origem (${r.id}) foi estornado` }] as [string, Reg]),
      ...semEsteRecebimento(c, r, e.motivo),
    ]
    gravar(linhas, { nome: 'recebimento.estornar', ferramenta: 'cobranca.ajustar', cliente_id: c?.cliente_id ?? null, ref: r.id, texto: `${quem()} estornou ${emReais(volta)}${c ? ` de ${c.numero}` : ''}: ${e.motivo}`, dados: { valor_centavos: volta, motivo: e.motivo, ...x } })
    return { id: r.id, ...(c?.sucessora_id ? { aviso: 'A cobrança já tem outra no lugar: o valor estornado não voltou a ser cobrado. Decida como cobrar.' } : {}) }
  },

  /** O crédito que só existia pela marca em dinheiro desfeita: a gestão diz se o dinheiro entrou mesmo. Se não entrou, ele sai do caixa hoje, porque o mês dele pode estar fechado. */
  decidirRetido(e: E<'recebimento.decidir_retido'>) {
    const visto = banco().obter('recebimento', e.recebimento_id)
    // A parte inteira que nunca entrou saiu da lista ao ser decidida: repetir a resposta diz isso, e não que ela não existe.
    const r = visto?.arquivado_em && String(visto.motivo ?? '').startsWith('Nunca entrou') ? visto : exigirLinha('recebimento', e.recebimento_id, 'o recebimento')
    autorizado('recebimento.vincular', r.cliente_id)
    if (!pessoaOuDecisao('recebimento.vincular') || !aprovadores().some((a) => a.id === pessoaAtual())) throw new ErroPermissao('recebimento.vincular', 'Decidir o crédito retido é do Administrador ou do Gestor do Financeiro.')
    const retido = retidoDe(r)
    if (!retido) recusar('Não há crédito retido neste recebimento.', 'JA_DECIDIDO')
    const ev = (texto: string) => ({ nome: 'recebimento.decidir_retido', ferramenta: 'recebimento.vincular', cliente_id: r.cliente_id, ref: r.id, texto: `${quem()} respondeu sobre ${emReais(retido)} de crédito retido: ${texto} (${e.motivo})`, dados: { retido_centavos: retido, entrou: e.entrou, motivo: e.motivo } })
    const raiz = r.parte_de ? exigirLinha('recebimento', r.parte_de, 'o recebimento de origem') : r
    if (e.entrou) {
      // Entrou: passa a ser da baixa, e desfazer outra marca não o tira.
      const respondido = raiz.extras?.respondido as Resposta | undefined
      const provado = respondido?.antes ? { extras: { ...raiz.extras, respondido: { ...respondido, antes: { ...respondido.antes, valor: paraReais(deReais(respondido.antes.valor) + retido) } } } } : {}
      gravar(raiz === r ? [['recebimento', { ...r, credito_retido: 0, ...provado }]] : [['recebimento', { ...r, credito_retido: 0 }], ['recebimento', { ...raiz, ...provado }]], ev('o dinheiro entrou, e é crédito do cliente'))
      return { id: r.id, credito_centavos: retido, moeda: 'BRL' }
    }
    if (raiz.id_externo && raiz.extras?.em_dinheiro) recusar(`O provedor diz agora, por outra marca em dinheiro, que entraram ${emReais(deReais(raiz.valor))}: se não entraram, desfaça a marca no painel dele, e então responda aqui.`)
    if (deReais(raiz.valor) <= retido) recusar('Se nada deste recebimento entrou, ele não vale zero: estorne a baixa.')
    // Não é devolução: o recebimento passa a valer o que entrou, e o que saiu do caixa hoje tem registro próprio, fora de toda conta do que foi estornado ou devolvido.
    const valor = paraReais(deReais(r.valor) - retido)
    const motivo = `Nunca entrou: ${e.motivo}`
    const saiu = (x: Reg) => ({ valor: paraReais(deReais(x.valor) - retido), nao_entrou: paraReais(deReais(x.nao_entrou) + retido) })
    gravar(
      [
        ['recebimento', { ...r, credito_retido: 0, ...(r.situacao === 'confirmado' ? { excedente: paraReais(deReais(r.excedente) - retido) } : {}), ...(r === raiz ? saiu(r) : valor ? { valor } : { arquivado_em: agora().toISOString(), motivo }) }],
        ...(r === raiz ? [] : [['recebimento', { ...raiz, ...saiu(raiz) }] as [string, Reg]]),
        ['recebimento', { id: novoId('rc'), parte_de: raiz.id, cobranca_id: null, cliente_id: r.cliente_id, valor: paraReais(retido), moeda: 'BRL', pago_em: dia(r.pago_em), meio: r.meio, tarifa: 0, pagador: r.pagador, origem: r.origem, entrou_por: r.entrou_por ?? null, situacao: 'nao_localizado', nao_entrou_em: hoje(), motivo, arquivado_em: agora().toISOString() }],
      ],
      ev('nunca entrou, e saiu do caixa'),
    )
    return { id: r.id, saiu_do_caixa_centavos: retido, moeda: 'BRL' }
  },

  /** A emissão que caiu no meio e o provedor não confirma: uma pessoa olha o painel dele e diz. */
  resolverEmissao(e: E<'cobranca.resolver_emissao'>) {
    const m = exigirLinha('emissao_cobranca', e.emissao_id, 'a emissão')
    autorizado('cobranca.segunda_via', m.cliente_id)
    if (!pessoaOuDecisao('cobranca.segunda_via')) recusar('Só uma pessoa confere o painel do provedor.', 'SO_PESSOA_DECIDE')
    const cancelando = m.situacao === 'cancelar' && !!m.erro_codigo
    if (m.situacao !== 'em_duvida' && m.situacao !== 'falhou' && !cancelando) recusar('Esta emissão não está parada.')
    if (m.erro_codigo === 'ESTORNADA') recusar('Esta via foi paga e estornada: emita a 2ª via para cobrar de novo.')
    if (e.saiu && !e.id_externo) recusar('Informe o número da cobrança no provedor.')
    // "Não saiu" só vale com a resposta do provedor: ele recusou, ou não tem consulta e a pessoa olhou o painel.
    const semResposta = m.erro_codigo === 'CONSULTA_FALHOU' || (cancelando ? m.erro_codigo === 'CREDENCIAL' || m.erro_codigo === 'SEM_CONEXAO' : m.situacao === 'em_duvida' && m.erro_codigo !== 'SEM_CONSULTA')
    if (!e.saiu && semResposta) recusar('O provedor ainda não respondeu se esta cobrança existe: ela fica pendente de conferência, e a consulta é repetida sozinha. Se o aviso falar em credencial, religue a conexão.')
    const viva = emissoesDe(m.cobranca_id).find((x) => x.parcela_id === m.parcela_id && x.id !== m.id && VIVAS.has(x.situacao))
    if (viva) recusar('Já existe outra via valendo para esta parcela.')
    // Cancelamento parado: se vale lá, tenta cancelar de novo pelo número; se não vale, encerra (e solta a via que esperava).
    const nova = cancelando ? { ...m, id_externo: e.saiu ? e.id_externo : m.id_externo, erro: null, erro_codigo: e.saiu ? null : 'NAO_VALE_NO_PROVEDOR' } : e.saiu ? { ...m, situacao: 'emitida', id_externo: e.id_externo, linha_digitavel: e.linha_digitavel ?? null, erro: null, erro_codigo: null, emitida_em: agora().toISOString() } : m
    const linhas: [string, Reg][] = cancelando || e.saiu ? [['emissao_cobranca', nova]] : []
    if (cancelando) pedirEmissao(m)
    else if (!e.saiu) {
      // A palavra de uma pessoa não prova que não saiu: nunca ficam duas vias valendo. O vencimento que passou é refeito na emissão.
      const c = exigirLinha('cobranca', m.cobranca_id, 'a cobrança')
      const p = exigirLinha('parcela', m.parcela_id, 'a parcela')
      exigirAberta(c)
      pedirEmissao(m)
      if (m.conexao_id && banco().obter('conexao_cobranca', m.conexao_id)?.provedor === 'efi' && m.meio !== 'boleto') {
        // Pix da Efí: a chave é o próprio `txid`. A mesma via é procurada e, se não existir, emitida com a mesma chave.
        linhas.push(['emissao_cobranca', { ...m, situacao: 'em_duvida', erro: null, erro_codigo: null }])
      } else {
        // Como na 2ª via: a anterior é procurada e cancelada no provedor, e só então a outra sai.
        const outra = novaEmissao(c, p, Math.max(...emissoesDe(c.id).filter((x) => x.parcela_id === p.id).map((x) => x.via)) + 1, Number(m.valor_centavos), dia(m.vencimento), m.extras?.sem_encargos ? { sem_encargos: true, encargos_centavos: m.extras.encargos_centavos } : null)
        linhas.push(['emissao_cobranca', { ...m, situacao: 'cancelar', erro: null, erro_codigo: null, extras: { ...(m.extras ?? {}), sucessora: outra } }])
      }
    }
    gravar(linhas, { nome: 'cobranca.resolver_emissao', ferramenta: 'cobranca.segunda_via', cliente_id: m.cliente_id, ref: m.id, texto: `${quem()} conferiu no provedor: a cobrança ${e.saiu ? `saiu (${e.id_externo})` : 'não saiu, e vai de novo'}` })
    return { id: m.id }
  },

  /** O lembrete da régua que esperou o cartão: aprovado, sai na conversa do cliente. */
  enviarLembrete(e: E<'cobranca.enviar_lembrete'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    const passo = exigirLinha('passo_regua', e.passo_id, 'o passo da régua')
    if (passo.cobranca_id !== c.id) recusar('O passo é de outra cobrança.')
    if (!aceitaPagamento(c as never)) recusar('A cobrança não está mais em aberto: a mensagem não sai.')
    if (passo.situacao !== 'cartao') recusar('Este lembrete já foi tratado.', 'JA_DECIDIDO')
    exigirSemPausa(c)
    exigirSaldoCerto(c)
    const cv = conversaDe(c.cliente_id)
    // O nome da saudação é de quem recebe agora, e só se escreve ao preparar o cartão, a partir do texto da política. O que a pessoa aprovou, editado ou não, sai letra por letra.
    const preparando = contextoAtual().ator.tipo === 'sistema'
    const texto = preparando && passo.extras?.modelo ? textoDoPasso({ texto: String(passo.extras.modelo), contato: primeiroNome((cv?.pessoa_id && banco().obter('pessoa', cv.pessoa_id)?.nome) || nomeDoCliente(c)), competencia: c.competencia, vencimento: dia(passo.vencimento) }) : e.texto
    const naoSai = lembreteNaoSai(cv)
    if (naoSai || !cv) {
      const { situacao, porque } = naoSai!
      if (!preparando || !passo.cartao_id) return recusar(`O lembrete a ${nomeDoCliente(c)} não sai: ${porque}.`)
      // A conversa ganhou canal depois do pedido: este cartão nunca mais poderia ser aprovado. Ele cai, e o lembrete fica com uma pessoa, como o de quem já tinha canal.
      banco().cancelamentos.push({ cartao_ids: [passo.cartao_id], motivo: `O lembrete não sai mais por aqui: ${porque}.` })
      gravar(
        [
          ['passo_regua', { ...passo, situacao, extras: { ...passo.extras, ...(situacao === 'a_escrever' ? { tipo: 'lembrete', texto, porque } : {}) } }],
          avisoDaGestao({ id: `fin-regua-${passo.id}`, cliente_id: c.cliente_id, titulo: `Lembrete de cobrança não enviado a ${nomeDoCliente(c)}`, corpo: `${c.numero}: ${porque}.`, acao: { modulo: 'financeiro', cobranca_id: c.id } }),
        ],
        { nome: 'cobranca.regua', ferramenta: 'cobranca.pausar_regua', cliente_id: c.cliente_id, ref: c.id, texto: `Régua de ${c.numero}: o lembrete que esperava aprovação não sai (${porque})`, dados: { passo_id: passo.id } },
      )
      return { id: passo.id, nao_sai: porque }
    }
    const via = viaQueVale(c.id)
    // Um pagamento em parte tirou o boleto que o cartão mostrava: sem outro a caminho, o lembrete vai com o valor de agora, e quem aprova lê que ele sai sem boleto.
    if (!via && viaACaminho(c.id)) recusar('O boleto ou o Pix desta cobrança está sendo trocado agora: aprove de novo em instantes.')
    const pagar = via ?? {}
    // O cartão mostra a mensagem inteira, com o boleto e o Pix, e para quem vai: é isso que sai.
    const envio = envioLido(cv, comDadosParaPagar('', pagar))
    exigirCartao({ ferramenta: 'cobranca.pausar_regua', papel: 'financeiro', cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, congelado: envio, ...(texto === e.texto ? {} : { entrada: { ...e, texto } }), resumo: `Enviar a ${nomeDoCliente(c)}, ${destinoDe(cv)} (${c.numero}, ${emReais(deReais(c.valor) - deReais(c.valor_pago))} em aberto${via ? '' : '; sem boleto nem Pix valendo: para mandar com eles, emita a 2ª via antes'}): ${comDadosParaPagar(texto, pagar)}` })
    exigirOLido('cobranca.pausar_regua', envio)
    const m = mensagemAoCliente(cv, c, comDadosParaPagar(texto, pagar))
    gravar([['mensagem', m], ['passo_regua', { ...passo, situacao: 'enviado', mensagem_id: m.id }], ['cobranca', { ...c, regua_etapa: passo.passo, historico: historico(c, `Régua ${passo.passo}: mensagem enviada`) }]], { nome: 'cobranca.enviar_lembrete', ferramenta: 'cobranca.pausar_regua', cliente_id: c.cliente_id, ref: c.id, texto: `Régua ${passo.passo} de ${c.numero}: mensagem aprovada por ${quem()} e enviada` })
    return { id: m.id }
  },

  /** O que a régua não pôde enviar (`a_escrever`): uma pessoa escreveu, ou dispensou. É registro: nada sai daqui. */
  resolverLembrete(e: E<'cobranca.resolver_lembrete'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    exigirGestao(c, 'Registrar o lembrete escrito por uma pessoa')
    const passo = exigirLinha('passo_regua', e.passo_id, 'o passo da régua')
    if (passo.cobranca_id !== c.id) recusar('O passo é de outra cobrança.')
    if (passo.situacao !== 'a_escrever') recusar('Este lembrete já foi tratado.', 'JA_DECIDIDO')
    const escrito = e.desfecho === 'escrito'
    if (!escrito && !e.motivo) recusar('Diga por que o lembrete foi dispensado.')
    const formal = passo.extras?.tipo === 'aviso_formal'
    const nome = formal ? 'Aviso formal' : `Lembrete da régua (${passo.passo})`
    const feito = (p: Reg, situacao: string, motivo?: string): [string, Reg] => ['passo_regua', { ...p, situacao, extras: { ...p.extras, resolvido: { em: agora().toISOString(), por: pessoaAtual(), ...(motivo ? { motivo } : {}) } } }]
    // Quem escreveu o lembrete de hoje não deve mais os anteriores: ficam dispensados, e não contados como escritos. O aviso formal é outro ato.
    const antes = escrito && !formal ? banco().lerPor('passo_regua', 'cobranca_id', c.id).filter((p) => p.id !== passo.id && p.situacao === 'a_escrever' && p.extras?.tipo !== 'aviso_formal' && p.dias < passo.dias) : []
    gravar(
      [
        feito(passo, e.desfecho, e.motivo),
        ...antes.map((p) => feito(p, 'dispensado', 'Coberto pelo lembrete escrito depois')),
        ['cobranca', { ...c, ...(escrito && formal ? { aviso_formal_em: hoje() } : {}), historico: historico(c, `${nome} ${escrito ? 'escrito ao cliente' : 'dispensado'} por ${quem()}${e.motivo ? `: ${e.motivo}` : ''}`) }],
      ],
      { nome: 'cobranca.resolver_lembrete', ferramenta: 'cobranca.pausar_regua', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} registrou em ${c.numero}: ${nome.toLowerCase()} ${escrito ? 'escrito ao cliente' : 'dispensado'}`, dados: { passo_id: passo.id, desfecho: e.desfecho, cobertos: antes.length } },
    )
    return { id: c.id }
  },

  /** Aviso formal (D+30) e pausa parcial (D+45): só o Administrador, sempre com cartão. */
  suspender(e: E<'suspensao.aplicar'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    if (!aceitaPagamento(c as never)) recusar('A cobrança não está mais em aberto.')
    exigirSemPausa(c, 'pode_ter_pagado')
    exigirSaldoCerto(c)
    if (e.medida === 'pausa_parcial' && !c.aviso_formal_em) recusar('A pausa parcial vem depois do aviso formal.')
    if (dia(c.vencimento) >= atrasadoAntesDe(hoje())) recusar('A cobrança não está vencida.')
    const pausa = e.medida === 'pausa_parcial'
    if (!pausa && banco().lerPor('passo_regua', 'cobranca_id', c.id).some((p) => p.situacao === 'a_escrever' && p.extras?.tipo === 'aviso_formal')) recusar('O aviso formal já foi aprovado e espera ser entregue ao cliente: registre a entrega, ou dispense.', 'JA_DECIDIDO')
    // O aviso formal vai na conversa do cliente; sem conversa, ou com ela num canal do CRM, quem aprovou entrega por outro meio.
    const achada = pausa ? undefined : conversaDe(c.cliente_id)
    const cv = achada?.canal_id ? undefined : achada
    // O prazo conta do dia em que o cartão foi escrito: o que a pessoa leu é o que sai.
    const aviso = congelado<{ aviso?: string }>('suspensao.aplicar')?.aviso ?? avisoFormal({ numero: c.numero, competencia: c.competencia, falta: deReais(c.valor) - deReais(c.valor_pago), vencimento: dia(c.vencimento), ate: somarDias(hoje(), 10) })
    const envio = envioLido(cv, aviso)
    const x = exigirCartao({ ferramenta: 'suspensao.aplicar', papel: 'administrador', outraPessoa: pausa, congelado: pausa ? undefined : { ...envio, aviso }, cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, resumo: `${pausa ? `Pausa parcial de ${nomeDoCliente(c)} por ${c.numero} (${emReais(deReais(c.valor) - deReais(c.valor_pago))} em aberto): pedidos novos e serviços extras em espera. Obrigações, prazos legais, guias e documentos devidos continuam` : `Aviso formal de débito a ${nomeDoCliente(c)}: ${c.numero}, ${emReais(deReais(c.valor) - deReais(c.valor_pago))} em aberto desde ${dataCurta(dia(c.vencimento))}, ${cv ? destinoDe(cv) : achada ? 'conversa por WhatsApp ou e-mail, de onde ele ainda não sai sozinho (quem aprova entrega pela conversa)' : 'sem conversa no CRM (quem aprova entrega por outro meio)'}: ${aviso}`}` })
    if (!pausa) exigirOLido('suspensao.aplicar', envio)
    const passos = banco().lerPor('passo_regua', 'cobranca_id', c.id).filter((p) => p.situacao === 'cartao' && p.cartao_id === banco().decisao?.cartao_id)
    const m = cv ? mensagemAoCliente(cv, c, aviso) : null
    // Aprovado não é entregue: sem a mensagem, o aviso espera uma pessoa, e a data dele (que libera a pausa parcial) só entra na entrega.
    const porEntregar = { tipo: 'aviso_formal', texto: aviso, porque: achada ? 'a conversa dele é por WhatsApp ou e-mail' : 'o cliente não tem conversa no CRM' }
    const alvo = passos.length || pausa || m ? passos : [((id) => ({ id, cobranca_id: c.id, cliente_id: c.cliente_id, passo: `aviso_formal:${id}`, dias: diasEntre(dia(c.vencimento), hoje()), vencimento: dia(c.vencimento) }))(novoId('pr'))]
    const dados = alvo.map((p: Reg) => ['passo_regua', pausa || m ? { ...p, situacao: 'enviado' } : { ...p, situacao: 'a_escrever', extras: porEntregar }] as [string, Reg])
    gravar([...(m ? [['mensagem', m] as [string, Reg]] : []), ['cobranca', { ...c, ...(pausa ? { pausa_parcial_em: hoje() } : m ? { aviso_formal_em: hoje() } : {}), historico: historico(c, pausa ? 'Pausa parcial aplicada: obrigações, prazos, guias e documentos devidos continuam' : m ? 'Aviso formal aprovado e enviado' : 'Aviso formal aprovado: falta uma pessoa entregar ao cliente') }], ...dados], { nome: `suspensao.${e.medida}`, ferramenta: 'suspensao.aplicar', cliente_id: c.cliente_id, ref: c.id, texto: `${quem()} aprovou ${pausa ? 'a pausa parcial' : 'o aviso formal'} por ${c.numero}`, dados: { nunca_pausa: ['obrigação', 'prazo legal', 'guia', 'documento devido'], ...(pausa ? {} : { enviado_na_conversa: !!m }), ...x } })
    return { id: c.id }
  },
}

const nomeDoCliente = (c: Reg) => String(exigirLinha('cliente', c.cliente_id, 'o cliente').nome)
/** A mais recente que não foi arquivada nem transferida (a transferida é só leitura: o assunto continua na outra). A fila lê a hora como data, e a API, como texto: as duas têm de escolher a mesma, também com milissegundos de diferença ou nenhum. */
const conversaDe = (cliente_id: string) => {
  const hora = (c: Reg) => new Date(c.ultima_mensagem_em ?? 0).getTime()
  return banco().lerPor('conversa', 'cliente_id', cliente_id).filter((x) => !x.arquivado_em && x.motivo_resolucao !== 'transferida').sort((a, b) => hora(b) - hora(a) || (a.id < b.id ? -1 : 1))[0]
}
const mensagemAoCliente = (cv: Reg, c: Reg, corpo: string): Reg => ({
  id: novoId('ms'), conversa_id: cv.id, direcao: 'saida', canal: canalDe(cv.canal_resposta_atual), autor_tipo: 'usuario', autor_id: pessoaAtual(), corpo, extras: { tipo: 'mensagem_padronizada', categoria: CATEGORIA_COBRANCA, modo: 'cartao', cobranca_id: c.id },
})
/** Para quem a mensagem vai: a conversa, a pessoa e o canal. */
const destinoDe = (cv: Reg) => `na conversa com ${(cv.pessoa_id && banco().obter('pessoa', cv.pessoa_id)?.nome) || 'o contato do cliente'} (${{ whatsapp: 'WhatsApp', email: 'e-mail', chat_app: 'chat do app' }[canalDe(cv.canal_resposta_atual)]})`
/** O que o cartão guarda do envio, além do texto que a pessoa pode corrigir. */
const envioLido = (cv: Reg | undefined, dados: string) => ({ conversa_id: cv?.id ?? null, pessoa_id: cv?.pessoa_id ?? null, canal: cv ? canalDe(cv.canal_resposta_atual) : null, dados })
/** Na hora de executar, o destinatário e o que se paga têm de ser os que o cartão mostrou. */
function exigirOLido(ferramenta: string, envio: ReturnType<typeof envioLido>) {
  const visto = congelado<ReturnType<typeof envioLido>>(ferramenta)
  if (visto && (Object.keys(envio) as (keyof typeof envio)[]).some((k) => (visto[k] ?? null) !== envio[k])) recusar('O destinatário, o boleto ou o Pix mudou desde o pedido: recuse este cartão e peça de novo.')
}
/** O boleto e o Pix da primeira parcela em aberto, da via que vale agora. Cobrança antiga (S07), sem emissão, guarda os dela na parcela. */
function viaQueVale(cobranca_id: string): { linha_digitavel?: string | null; pix_copia_cola?: string | null; url?: string | null } | null {
  const p = parcelasDe(cobranca_id).find((x) => x.situacao === 'aberta')
  if (!p) return null
  const es = emissoesDe(cobranca_id).filter((x) => x.parcela_id === p.id)
  const v: Record<string, string | null> | undefined = es.length ? es.find((x) => x.situacao === 'emitida') : p
  return v && (v.linha_digitavel || v.pix_copia_cola || v.url) ? v : null
}
/** Um boleto novo está saindo para o que falta (ou espera o antigo ser cancelado no provedor). */
const viaACaminho = (cobranca_id: string) => {
  const p = parcelasDe(cobranca_id).find((x) => x.situacao === 'aberta')
  return !!p && emissoesDe(cobranca_id).some((x) => x.parcela_id === p.id && (['pendente', 'emitindo', 'em_duvida'].includes(x.situacao) || (x.situacao === 'cancelar' && !!x.extras?.sucessora)))
}
/** Pessoa agindo direto, ou cartão já decidido para esta ferramenta. */
export const pessoaOuDecisao = (f: string) => !!pessoaAtual() && (!banco().decisao || banco().decisao!.ferramentas.has(f))

const somaMes = (d: string, n: number) => {
  const m = Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1 + n
  return `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}-${d.slice(8, 10)}`
}

/** O saldo de uma cobrança passa para outra (acordo, ou acordo quebrado): a antiga fica como estava, fora do que se cobra. */
function passarSaldo(c: Reg, ps: Reg[], nova: Reg, texto: string): [string, Reg][] {
  return [
    ['cobranca', { ...c, situacao: 'em_acordo', sucessora_id: nova.id, historico: historico(c, texto) }],
    ...(nova.situacao === 'em_acordo' ? [['cobranca', nova] as [string, Reg]] : []),
    // Parcela paga em parte guarda o que foi pago; o saldo dela vai para a nova.
    ...ps.filter((p) => p.situacao !== 'paga' && p.situacao !== 'cancelada').map((p) => ['parcela', deReais(p.valor_pago) > 0 ? { ...p, valor: p.valor_pago, situacao: 'paga' } : { ...p, situacao: 'cancelada' }] as [string, Reg]),
    ...encerrarEmissoes(c.id),
    // O que se combinou sobre a dívida antiga acaba com o acordo; a dúvida sobre um pagamento e a contestação, não.
    ...passarPausas(c, nova.id, true),
    ...cancelarCartoesDaRegua(c.id, 'O saldo foi para outra cobrança.'),
    ...banco().lerPor('despesa_adiantada', 'cobranca_id', c.id).filter((d) => d.situacao === 'na_fatura').map((d) => ['despesa_adiantada', { ...d, cobranca_id: nova.id }] as [string, Reg]),
  ]
}
/** Tira a cobrança do contas a receber: parcelas, vias no provedor, régua, notas e o que ela tinha faturado. */
function retirar(c: Reg, ps: Reg[], situacao: 'cancelada' | 'substituida', motivo: string, nova?: string): [string, Reg][] {
  const notas = banco().lerPor('nota_servico_escritorio', 'cobranca_id', c.id).filter((n) => n.situacao === 'rascunho' || n.situacao === 'emitida' || n.situacao === 'rejeitada')
  return [
    ['cobranca', { ...c, situacao, motivo, sucessora_id: nova ?? null, historico: historico(c, `${situacao === 'cancelada' ? 'Cancelada' : 'Substituída'} por ${quem()}: ${motivo}`) }],
    ...ps.filter((p) => p.situacao !== 'cancelada').map((p) => ['parcela', { ...p, situacao: 'cancelada' }] as [string, Reg]),
    ...encerrarEmissoes(c.id),
    // Cancelar dá razão a quem contestou; substituir pode ser por outro motivo, e a contestação sem resposta espera na nova. Já aceita, sair daqui encerra a pausa, e o valor tem regra própria. O motivo é da equipe: o cliente lê só o fato.
    ...(nova ? passarPausas(c, nova).filter(([, p]) => !p.extras?.contestacao?.resposta) : []),
    ...[contestacaoAberta(c)].flatMap((p) => (!p ? [] : p.extras!.contestacao!.resposta ? sairAceita(c, p) : nova ? [] : [encerrarPausa(responder(p, 'aceita', 'O escritório cancelou esta cobrança.'), quem())])),
    ...cancelarCartoesDaRegua(c.id, 'A cobrança saiu do contas a receber.'),
    ...notas.map((n) => ['nota_servico_escritorio', encerrarNota(n, motivo)] as [string, Reg]),
    // Substituída: o avulso e o reembolso seguem na nova. Cancelada: voltam para a próxima fatura.
    ...banco().lerPor('servico_avulso', 'cobranca_id', c.id).map((a) => ['servico_avulso', nova ? { ...a, cobranca_id: nova } : { ...a, situacao: 'a_faturar', cobranca_id: null }] as [string, Reg]),
    ...banco().lerPor('despesa_adiantada', 'cobranca_id', c.id).filter((d) => d.situacao === 'na_fatura').map((d) => ['despesa_adiantada', nova ? { ...d, cobranca_id: nova } : { ...d, situacao: 'conferida', cobranca_id: null }] as [string, Reg]),
  ]
}

/** A nota que saiu é cancelada no emissor (fila); a que nem saiu, aqui. */
export function encerrarNota(n: Reg, motivo: string): Reg {
  if (n.situacao === 'emitida' && n.id_externo) {
    pedir(FILAS_FIN.nota, { nota_id: n.id })
    return { ...n, emissao: 'cancelando', motivo }
  }
  if (n.emissao === 'emitindo' || n.emissao === 'em_duvida') {
    pedir(FILAS_FIN.nota, { nota_id: n.id })
    return { ...n, emissao: 'cancelando', motivo }
  }
  return { ...n, situacao: 'cancelada', emissao: 'cancelada', motivo }
}

/** A baixa de verdade: usada pela baixa manual, pelo vínculo e pela conciliação. */
export function baixa(c: Reg, o: { parcela_id: string | null; valor: Centavos; pago_em: string; meio: string; pagador: string; origem: string; comprovante?: string | null; id_externo?: string | null; lancamento_id?: string | null; entrou_por?: EntrouPor | null }, existente?: Reg) {
  const ps = parcelasDe(c.id)
  const plano = planejarBaixa({ parcelas: paraBaixa(c, ps), parcela_id: o.parcela_id, acordo: emAcordo(c), valor: o.valor, pago_em: o.pago_em, politica: politica() as never, encargos_da_via: Math.max(0, ...emissoesDe(c.id).filter((e) => e.situacao === 'emitida').map((e) => Number(e.extras?.encargos_centavos ?? 0))) }) ?? recusar('Não há parcela em aberto para este pagamento.')
  const pago: Reg = {
    ...(existente ?? { id: novoId('rc'), valor: paraReais(o.valor), moeda: 'BRL', pago_em: o.pago_em, meio: o.meio, tarifa: 0, pagador: o.pagador, origem: o.origem, comprovante: o.comprovante ?? null, id_externo: o.id_externo ?? null, entrou_por: o.entrou_por ?? null }),
    cobranca_id: c.id, parcela_id: plano.alocacao[0]?.parcela_id ?? null, situacao: 'confirmado', excedente: paraReais(plano.excedente), sugestao_cobranca_id: null, lancamento_id: o.lancamento_id ?? existente?.lancamento_id ?? null,
    // De que cobrança veio o crédito: o aviso do provedor que chegar depois ainda precisa achá-lo.
    extras: { ...(existente?.extras ?? {}), ...(existente?.sugestao_cobranca_id && existente.sugestao_cobranca_id !== c.id ? { veio_de: existente.sugestao_cobranca_id } : {}), alocacao: plano.alocacao, encargos_centavos: plano.encargos, ...(plano.encargos_faltando ? { encargos_faltando_centavos: plano.encargos_faltando } : {}) },
  }
  // O crédito que sobra depois de abater continua crédito, e continua sendo da cobrança de onde veio.
  const partido = plano.excedente && existente?.situacao === 'nao_localizado' ? separar(pago, plano.excedente, c, existente.sugestao_cobranca_id) : null
  const recebimento = partido?.resto ?? pago
  const resumo = `${plano.situacao === 'paga' ? 'cobrança paga' : plano.situacao === 'em_acordo' ? 'parcela do acordo' : 'paga em parte'}${plano.excedente ? `, ${emReais(plano.excedente)} a mais` : ''}`
  const linhas: [string, Reg][] = [...comoFica(c, ps, plano, o.pago_em, `Recebido ${emReais(o.valor)} (${o.meio}): ${resumo}`, recebimento.id), ['recebimento', recebimento], ...(partido ? [['recebimento', partido.parte] as [string, Reg]] : []), ...(plano.excedente ? [avisoDoExcedente(c, partido?.parte.id ?? recebimento.id, plano.excedente, !!partido)] : [])]
  return { linhas, recebimento, resumo, dados: { situacao: plano.situacao, principal_centavos: plano.principal, encargos_centavos: plano.encargos, encargos_faltando_centavos: plano.encargos_faltando, excedente_centavos: plano.excedente, moeda: 'BRL' } }
}

/** O que sobra de um recebimento vira um crédito com id. Se ele já é uma parte, a nova sai dela: as duas continuam ligadas ao dinheiro de origem. */
function separar(r: Reg, sobra: Centavos, c: Reg, origem?: string | null): { resto: Reg; parte: Reg } {
  return {
    resto: { ...r, excedente: paraReais(r.situacao === 'confirmado' ? deReais(r.excedente) - sobra : 0), ...(r.parte_de ? { valor: paraReais(deReais(r.valor) - sobra) } : {}) },
    parte: { id: novoId('rc'), parte_de: r.parte_de ?? r.id, cobranca_id: null, sugestao_cobranca_id: origem ?? c.id, cliente_id: c.cliente_id, valor: paraReais(sobra), moeda: 'BRL', pago_em: dia(r.pago_em), meio: r.meio, tarifa: 0, pagador: r.pagador, origem: r.origem, situacao: 'nao_localizado', entrou_por: r.entrou_por ?? null },
  }
}
const avisoDoExcedente = (c: Reg, recebimento_id: string, sobra: Centavos, separado = false) => avisoDaGestao({ id: `fin-excedente-${recebimento_id}`, cliente_id: c.cliente_id, titulo: 'Pagamento a mais', corpo: `${c.numero} recebeu ${emReais(sobra)} além do devido: ${separado ? 'é crédito do cliente' : 'separe como crédito do cliente'}, para devolver ou abater na próxima.`, acao: { modulo: 'financeiro', recebimento_id } })
/** O dinheiro de um cliente não paga a cobrança de outro. */
export const exigirDoCliente = (r: Reg, c: Reg) => {
  if (r.cliente_id && r.cliente_id !== c.cliente_id) recusar(`Este dinheiro é de ${nomeDe(r.cliente_id)}, e a cobrança ${c.numero} é de ${nomeDe(c.cliente_id)}: não se paga a cobrança de um com o crédito de outro.`)
}
/** Há parcela em aberto para receber (a da via, quando se sabe qual é)? */
export const temAberta = (c: Reg, parcela_id: string | null = null) => aceitaPagamento(c as never) && paraBaixa(c, parcelasDe(c.id)).some((p) => p.situacao === 'aberta' && p.pago < p.valor && (!parcela_id || p.id === parcela_id))
/** Todo o dinheiro registrado deste cliente (o antigo, sem o cliente gravado, vem pela cobrança). */
export const recebimentosDe = (c: Reg): Reg[] => [...new Map([...banco().lerPor('recebimento', 'cobranca_id', c.id), ...banco().lerPor('recebimento', 'cliente_id', c.cliente_id)].map((r) => [r.id, r])).values()].filter((r) => !r.arquivado_em)
/** O segundo pagamento de uma cobrança já paga: fica em nome do cliente, e a gestão decide. */
export const creditoDoCliente = (c: Reg, r: Reg): [string, Reg] => avisoDaGestao({ id: `fin-credito-${r.id}`, cliente_id: c.cliente_id, titulo: 'Outro pagamento da mesma cobrança', corpo: `${c.numero} já estava paga, e entraram mais ${emReais(deReais(r.valor))}. É crédito do cliente: devolva ou abata em outra cobrança.`, acao: { modulo: 'financeiro', recebimento_id: r.id } })
/** Quantos por cento já se descontou deste cliente nos últimos doze meses, em acordos e aditivos. */
export function descontosJaDados(cliente_id: string, exceto?: string): number {
  const contratos = banco().lerPor('contrato_honorarios', 'cliente_id', cliente_id)
  // O aditivo anterior a esta regra não tem o desconto anotado: ele se calcula do que mudou nele.
  const aditivos = contratos.flatMap((k) => banco().lerPor('aditivo', 'contrato_id', k.id).filter((a) => a.id !== exceto).map((a) => (a.extras?.concessao ? a : { ...a, extras: { ...(a.extras ?? {}), concessao: concessaoAntiga(a, banco().lerPor('item_contrato', 'contrato_id', k.id)) } })))
  return descontosDoCliente({ aditivos, contratos: contratos.filter((k) => k.id !== exceto), cobrancas: banco().lerPor('cobranca', 'cliente_id', cliente_id), desde: `${somarMeses(hoje().slice(0, 7), -MESES_DO_ACUMULADO)}${hoje().slice(7)}` })
}
const alocacaoDe = (r: Reg, ps: Reg[]) => (r.extras as { alocacao?: PlanoBaixa['alocacao'] } | null)?.alocacao ?? [{ parcela_id: r.parcela_id ?? ps[0]?.id ?? null, centavos: deReais(r.valor) - deReais(r.excedente) }]

/** Como a cobrança fica depois de um pagamento: parcelas, vias que sobraram, régua, reembolso, nota e o que o cliente só tinha informado. */
function comoFica(c: Reg, ps: Reg[], plano: PlanoBaixa, pago_em: string, texto: string, recebimento_id?: string): [string, Reg][] {
  const paga = plano.situacao === 'paga'
  const linhas: [string, Reg][] = [
    ['cobranca', { ...c, situacao: plano.situacao, valor_pago: paraReais(plano.pago_total), paga_em: paga ? pago_em : c.situacao === 'paga' ? null : (c.paga_em ?? null), historico: historico(c, texto) }],
    ...plano.parcelas.filter((p) => p.id).map((p) => ['parcela', { ...ps.find((x) => x.id === p.id)!, valor_pago: paraReais(p.pago), situacao: p.situacao }] as [string, Reg]),
    // O pagamento informado pelo cliente se confirma aqui: não sobra um segundo registro do mesmo dinheiro.
    ...banco().lerPor('recebimento', 'cobranca_id', c.id).filter((r) => r.situacao === 'informado' && r.id !== recebimento_id).map((r) => ['recebimento', { ...r, situacao: 'nao_localizado', cobranca_id: null, motivo: recebimento_id ? `Confirmado por ${recebimento_id}` : 'Confirmado por outro recebimento', arquivado_em: agora().toISOString() }] as [string, Reg]),
  ]
  // A via da parcela quitada (ou paga em parte, com valor diferente) sai do provedor.
  const mexidas = new Set(plano.alocacao.map((a) => a.parcela_id))
  linhas.push(...encerrarEmissoes(c.id, null, (e) => mexidas.has(e.parcela_id)))
  if (paga) {
    // Paga inteira, não se espera mais o banco nem o painel do provedor por ela. Em parte, a espera continua; a pausa combinada é de quem a pôs, e a contestação espera a gestão.
    linhas.push(...pausasDe(c).filter((p) => p.dono !== 'pessoa' && p.dono !== 'contestada' && p.cobranca_id === c.id).map((p) => encerrarPausa(p, 'a cobrança foi paga')))
    linhas.push(...cancelarCartoesDaRegua(c.id, 'A cobrança foi paga.'))
    linhas.push(...despesasDe(c.id, 'na_fatura', 'reembolsada'))
    const dona = cobrancaDaNota(c)
    if (politica().nfse?.envio === 'apos_liquidacao' && !banco().lerPor('nota_servico_escritorio', 'cobranca_id', dona.id).some((n) => n.situacao !== 'cancelada')) linhas.push(...notasDaCobranca(dona, []).map((n) => ['nota_servico_escritorio', n] as [string, Reg]))
  } else linhas.push(...despesasDe(c.id, 'reembolsada', 'na_fatura'))
  return linhas
}
const despesasDe = (cobranca_id: string, de: string, para: string) => banco().lerPor('despesa_adiantada', 'cobranca_id', cobranca_id).filter((d) => d.situacao === de).map((d) => ['despesa_adiantada', { ...d, situacao: para }] as [string, Reg])

const eventoDaTroca = (cliente_id: string | null, ref: string, texto: string, motivo: string) => ({ nome: 'recebimento.trocar_resposta', ferramenta: 'recebimento.vincular', cliente_id, ref, texto: `${quem()} trocou a resposta: ${texto} (${motivo})`, dados: { motivo } })
/**
 * O que sai de um recebimento quando ele volta a um estado anterior: `ps`, se tudo ainda está livre. O que já pagou outra cobrança
 * ou voltou ao cliente não sai, e nada o cria de novo: precisa ser desfeito antes. Toda restauração passa por aqui.
 */
function partesLivres(ps: Reg[], dela: string | null): Reg[] {
  const usada = ps.find((p) => devolvidaAqui(p) || (p.cobranca_id && p.cobranca_id !== dela))
  if (usada) recusar(`Parte do que sobrou deste pagamento já ${usada.situacao === 'estornado' ? 'voltou ao cliente' : `pagou ${banco().obter('cobranca', usada.cobranca_id)?.numero ?? 'outra cobrança'}`} (${usada.id}): a resposta não se troca mais por aqui.`)
  return ps
}
/** Voltou menos do que a pessoa escreveu: o resto é crédito do cliente. */
function creditoQueFicou(volta: Reg, dela: Reg, partes: Reg[]): [string, Reg][] {
  const resto = restoDaDevolvida(volta, partes)
  if (!resto) return []
  const parte: Reg = parteLivre(novoId('rc'), volta, dela.id, resto)
  return [['recebimento', parte], avisoDaGestao({ id: `fin-credito-${parte.id}`, cliente_id: dela.cliente_id, titulo: 'Uma parte não voltou ao cliente', corpo: `${dela.numero}: a baixa volta a ${emReais(deReais(volta.valor))}, e ${emReais(resto)} dela não voltaram ao cliente. É crédito dele: devolva ou abata em outra cobrança.`, acao: { modulo: 'financeiro', recebimento_id: parte.id } })]
}
const DESFACA = 'Este recebimento foi conciliado depois da resposta: desfaça a conciliação, troque a resposta e concilie de novo.'
/** "Mesmo" estava errado: a baixa volta ao que era, e o aviso volta a ser um pagamento à espera de resposta. */
function separarDoAviso(m: Reg, r: Reg, motivo: string): Reg {
  const era: Reg = { ...comoEra(m), ...SEM_IDS }
  if ((m.lancamento_id ?? null) !== (era.lancamento_id ?? null)) recusar(DESFACA)
  const dela = exigirLinha('cobranca', era.cobranca_id ?? era.sugestao_cobranca_id, 'a cobrança da baixa')
  // Depois da resposta, quem devolveu? O provedor devolveu o pagamento dele, que é o do aviso; o escritório, o que ele tinha.
  const caiu = m.situacao === 'estornado' && era.situacao !== 'estornado'
  const peloProvedor = caiu && String(m.motivo ?? '').startsWith('Estorno no provedor')
  const aviso: Reg = { ...r, arquivado_em: null, motivo: r.situacao === 'estornado' ? 'Estorno no provedor' : null, talvez_igual_a: m.id, ...(peloProvedor ? { situacao: 'estornado', estornado_em: m.estornado_em, motivo: m.motivo } : {}) }
  const ev = eventoDaTroca(dela.cliente_id, m.id, `os ${emReais(deReais(r.valor))} que o provedor avisou não são a baixa de ${dela.numero}`, motivo)
  if (caiu && !peloProvedor) {
    const voltou = deReais(m.valor_estornado ?? m.valor)
    if (voltou + somar(partesDe(m.id).filter(devolvidaAqui).map((p) => deReais(p.valor))) > deReais(era.valor)) recusar(`O escritório já devolveu ${emReais(voltou)} deste recebimento, mais do que a baixa tinha: a resposta não se troca mais por aqui.`)
    const volta: Reg = { ...era, situacao: 'estornado', valor_estornado: voltou === deReais(era.valor) ? null : paraReais(voltou) }
    gravar([['recebimento', volta], ...creditoQueFicou(volta, dela, partesDe(m.id).filter((p) => !p.extras?.do_provedor)), ...partesDe(m.id).filter((p) => p.extras?.do_provedor).map((p) => arquivar(p, `A resposta foi trocada: ${motivo}`)), ['recebimento', aviso]], ev)
    return aviso
  }
  const mesma = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  // Já devolvida antes da resposta: só o crédito que a resposta criou sai.
  const devolvida = era.situacao === 'estornado'
  const refazer = caiu || (!devolvida && (partesDe(m.id).some((p) => p.extras?.cobriu_antes) || deReais(m.valor) !== deReais(era.valor) || m.situacao !== era.situacao || !mesma(m.extras?.alocacao, era.extras?.alocacao)))
  if (!refazer && !devolvida) {
    // O valor e o que ela paga não mudam: a sobra continua onde está, livre, separada ou já usada, e nada dela se cria de novo.
    const usada = somar(partesDe(m.id).filter((p) => p.situacao !== 'nao_localizado').map((p) => deReais(p.valor)))
    gravar([['recebimento', { ...era, excedente: m.excedente, credito_retido: m.credito_retido }], ['recebimento', aviso]], usada ? { ...ev, texto: `${ev.texto}. Da sobra dela, ${emReais(usada)} já tinham sido usados, e continuam usados` } : ev)
    return aviso
  }
  if (!refazBaixa(dela as never)) recusar(`${dela.numero} já saiu do contas a receber: a resposta não se troca mais por aqui.`)
  // A já devolvida não se refaz: o que voltou ao cliente antes da resposta continua valendo, e sai só o que ela criou.
  const partes = partesLivres(devolvida ? partesDaResposta(m, partesDe(m.id)) : partesDe(m.id), dela.id)
  // Uma gravação por passo: a seguinte já lê o que a anterior deixou.
  const solta: Reg = devolvida ? era : { ...era, situacao: 'nao_localizado', estornado_em: null, valor_estornado: null, motivo: null, cobranca_id: null, sugestao_cobranca_id: dela.id, excedente: 0, parcela_id: null, extras: { ...era.extras, alocacao: undefined, encargos_centavos: undefined } }
  gravar([['recebimento', solta], ...creditoQueFicou(solta, dela, partesDe(m.id).filter((p) => !partes.includes(p))), ...partes.map((p) => arquivar(p, `A resposta foi trocada: ${motivo}`)), ['recebimento', aviso], ...(m.situacao === 'confirmado' ? semEsteRecebimento(dela, m, motivo, 'refeito') : [])], ev)
  for (const p of partes) if (p.cobranca_id) gravar(semEsteRecebimento(exigirLinha('cobranca', dela.id, 'a cobrança'), p, motivo, 'refeito'), ev)
  if (era.situacao !== 'confirmado') return aviso
  const agoraDela = exigirLinha('cobranca', dela.id, 'a cobrança')
  const parcela = (era.extras?.alocacao as PlanoBaixa['alocacao'] | undefined)?.[0]?.parcela_id ?? era.parcela_id ?? null
  const onde = temAberta(agoraDela, parcela) ? parcela : null
  if (temAberta(agoraDela, onde)) gravar(baixa(agoraDela, { parcela_id: onde, valor: deReais(era.valor), pago_em: dia(era.pago_em), meio: era.meio, pagador: era.pagador, origem: era.origem }, solta).linhas, ev)
  return aviso
}
/** "Outro" estava errado: o pagamento sai do que pagou, e a pergunta volta. */
function voltarAPergunta(r: Reg, m: Reg, dada: Resposta, motivo: string): Reg {
  if (r.lancamento_id) recusar(DESFACA)
  if (r.situacao === 'estornado' && !String(r.motivo ?? '').startsWith('Estorno no provedor')) recusar('O escritório já devolveu este pagamento: a resposta não se troca mais por aqui.')
  const c = r.cobranca_id ? exigirLinha('cobranca', r.cobranca_id, 'a cobrança') : null
  if (c && r.situacao === 'confirmado' && !refazBaixa(c as never)) recusar(`${c.numero} já saiu do contas a receber: a resposta não se troca mais por aqui.`)
  const partes = partesLivres(partesDe(r.id), r.cobranca_id ?? null)
  const { respondido: _, origens = [], nao_e = [], ...extras } = (r.extras ?? {}) as { respondido?: Resposta; origens?: string[]; nao_e?: string[] }
  const espera: Reg = { ...r, ...(r.situacao === 'estornado' ? {} : { situacao: 'nao_localizado' }), cobranca_id: null, parcela_id: null, excedente: 0, sugestao_cobranca_id: dada.sugestao, talvez_igual_a: m.id, extras: { ...extras, alocacao: undefined, encargos_centavos: undefined, encargos_faltando_centavos: undefined, nao_e: nao_e.filter((x) => x !== m.id), origens: origens.filter((x) => x !== m.id) } }
  const ev = eventoDaTroca(r.cliente_id, r.id, `os ${emReais(deReais(r.valor))} que o provedor avisou são a baixa de ${dataCurta(dia(m.pago_em))}`, motivo)
  gravar([['recebimento', espera], ...partes.map((p) => arquivar(p, `A resposta foi trocada: ${motivo}`)), ...(origens.includes(m.id) ? [['recebimento', { ...m, entrou_por: null }] as [string, Reg]] : []), ...(c && r.situacao === 'confirmado' ? semEsteRecebimento(c, r, motivo, 'refeito') : [])], ev)
  for (const p of partes) if (p.cobranca_id) gravar(semEsteRecebimento(exigirLinha('cobranca', p.cobranca_id, 'a cobrança'), p, motivo, 'refeito'), ev)
  return espera
}
const SEM_IDS = { id_externo: null, id_fonte: null, e2e_id: null, conexao_id: null, emissao_id: null }

type EventoDaResposta = (texto: string, ref: string, dados: Record<string, unknown>) => Parameters<typeof gravar>[1]
const arquivar = (r: Reg, motivo: string): [string, Reg] => ['recebimento', { ...r, talvez_igual_a: null, arquivado_em: agora().toISOString(), motivo }]
const marcaDe = (r: Reg) => (r.extras?.em_dinheiro ? { em_dinheiro: true } : {})
/** O que cobranças já fora do contas a receber têm como pago por este pagamento, desde que a marca dele caiu. */
const lacunasDe = (r: Reg): Lacuna[] =>
  banco().lerPor('recebimento', 'cliente_id', r.cliente_id).filter((x) => r.id_externo && x.extras?.ficou_pago?.id === r.id_externo && x.cobranca_id).map((x) => ({ id: x.id, cobranca_id: x.cobranca_id, numero: exigirLinha('cobranca', x.cobranca_id, 'a cobrança').numero, alocacao: x.extras.ficou_pago.alocacao, encargos: Number(x.extras.ficou_pago.encargos) }))
/** Um recebimento que não paga nada por si, só tem sobra: o resto dele está em partes. */
const sobrando = (r: Reg, c: Reg, sobra: Centavos): Reg => ({ ...r, situacao: 'confirmado', cobranca_id: c.id, parcela_id: null, sugestao_cobranca_id: null, excedente: paraReais(sobra), extras: { ...r.extras, alocacao: [], encargos_centavos: 0 } })
/** As partes de `r` que cobrem o que faltava, e o que muda em cada cobrança coberta. */
function cobrirNaResposta(antigas: ReturnType<typeof cobrirLacunas>, r: Reg): [string, Reg][] {
  const cobertas = antigas.cobre.filter((x) => x.centavos)
  return [
    ...cobertas.map((x) => {
      const de = exigirLacuna(x.id)
      const { ficou_pago: _, ...extras } = de.extras
      return ['recebimento', { ...de, extras: { ...extras, ...(x.falta ? { ficou_pago: { id: r.id_externo ?? _.id, ...x.falta } } : {}) } }] as [string, Reg]
    }),
    ...cobertas.map((x) => ['recebimento', { id: novoId('rc'), parte_de: r.id, cobranca_id: x.cobranca_id, cliente_id: r.cliente_id, valor: paraReais(x.centavos), moeda: 'BRL', pago_em: dia(r.pago_em), meio: r.meio, tarifa: 0, pagador: r.pagador, origem: r.origem, entrou_por: r.entrou_por ?? null, situacao: 'confirmado', parcela_id: x.alocacao[0]?.parcela_id ?? null, excedente: 0, extras: { alocacao: x.alocacao, encargos_centavos: x.encargos, cobriu_antes: true } }] as [string, Reg]),
    ...[...new Set(cobertas.map((x) => x.cobranca_id))].map((id) => {
      const c = exigirLinha('cobranca', id, 'a cobrança')
      return ['cobranca', { ...c, historico: historico(c, `${emReais(somar(cobertas.filter((x) => x.cobranca_id === id).map((x) => x.centavos)))} do que ela já tinha como pago são do pagamento que o provedor avisou`) }] as [string, Reg]
    }),
    ...(antigas.falta ? [avisoDaGestao({ id: `fin-faltou-${r.id}`, cliente_id: r.cliente_id, titulo: 'Entrou menos do que a cobrança tem como pago', corpo: `${[...new Set(antigas.cobre.map((x) => x.numero))].join(' e ')}:${textoDaFalta(antigas.falta)}`, acao: { modulo: 'financeiro', recebimento_id: r.id } })] : []),
  ]
}
const exigirLacuna = (id: string): Reg => banco().obter('recebimento', id) ?? recusar(`Não encontrei o recebimento ${id}.`, 'NAO_ENCONTRADO')
const idsDe = (r: Reg) => ({ entrou_por: r.entrou_por ?? 'provedor', id_externo: r.id_externo, id_fonte: r.id_fonte, e2e_id: r.e2e_id, conexao_id: r.conexao_id, emissao_id: r.emissao_id })
/** Outro recebimento que pode ser este, de pé ou já devolvido pelo escritório. A mesma regra do aviso (`deQuemEOAviso`), sem os que a pessoa já disse que não são. */
function outraQuePodeSer(r: Reg, c: Reg, da_via: string | null, nao_e: string[], parcela_id: string | null): Reg | undefined {
  // Marcado em dinheiro no painel: a baixa dita por fora também pode ser ele, a começar pela da parcela da via.
  const em_dinheiro = !!r.extras?.em_dinheiro
  const rs = recebimentosDe(c).filter((x) => ['confirmado', 'nao_localizado', 'estornado'].includes(x.situacao) && !x.talvez_igual_a && !nao_e.includes(x.id) && x.id !== r.id && !x.id_externo && !x.parte_de && (x.origem === 'manual' || x.origem === 'conciliacao') && (x.entrou_por !== 'fora' || em_dinheiro) && [c.id, da_via].some((id) => id && [x.cobranca_id, x.sugestao_cobranca_id, x.extras?.veio_de].includes(id)))
  const e = deQuemEOAviso({ manuais: rs.map((x) => ({ id: x.id, cobranca_id: em_dinheiro ? (x.cobranca_id ?? x.sugestao_cobranca_id) : c.id, parcelas: em_dinheiro && x.cobranca_id ? alocacaoDe(x, []).map((a) => a.parcela_id) : [null], devolvida: x.situacao === 'estornado', entrou_por: x.entrou_por ?? null, conciliada: !!x.lancamento_id || x.origem === 'conciliacao', valor: deReais(x.valor), pago_em: dia(x.pago_em) })), em_dinheiro, cobranca_id: em_dinheiro ? (da_via ?? c.id) : c.id, parcela_id: (em_dinheiro && parcela_id) || '', valor: deReais(r.valor), liquido: deReais(r.valor) - deReais(r.tarifa), pago_em: dia(r.pago_em) })
  return e.e === 'novo' ? undefined : rs.find((x) => x.id === e.id)
}
/** O aviso é o dinheiro que o escritório já devolveu: o recebimento devolvido ganha o id e a tarifa, e nada volta a contar como pago. */
function eODevolvido(r: Reg, m: Reg, antigas: ReturnType<typeof cobrirLacunas>, ev: EventoDaResposta) {
  if (m.id_externo || m.arquivado_em) return recusar('O recebimento devolvido já foi ligado a outro pagamento: este é outro.')
  const dela = exigirLinha('cobranca', m.cobranca_id ?? m.sugestao_cobranca_id, 'a cobrança do recebimento')
  const saiuDele = deReais(m.valor_estornado ?? m.valor)
  const saiu = saiuDele + somar(partesDe(m.id).filter((p) => p.situacao === 'estornado').map((p) => deReais(p.valor)))
  const vivas = partesDe(m.id).filter((p) => p.situacao !== 'estornado')
  // O escritório anotou a devolução, e o provedor a fez: é a mesma, e voltou tudo.
  const pelaMesma = r.situacao === 'estornado'
  const x = planejarDevolvido({ valor: deReais(m.valor), saiu, ja_credito: somar(vivas.map((p) => deReais(p.valor))), aviso: { valor: antigas.resto, tarifa: deReais(r.tarifa) }, mes_fechado: mesFechado(m.competencia_caixa) })
  if ('impede' in x) return recusar(x.impede)
  const cobre = somar(antigas.cobre.map((y) => y.centavos))
  // Vale o que o provedor diz que entrou, mesmo que tenha voltado mais: a diferença aparece no caixa, e a gestão é avisada.
  const aMais = pelaMesma ? Math.max(0, x.valor - saiu) : 0
  const devolvido: Reg = { ...m, valor: paraReais(x.valor + cobre), tarifa: paraReais(x.tarifa), ...idsDe(r), valor_estornado: !cobre && x.valor === saiuDele ? null : paraReais(saiuDele), extras: { ...(m.extras ?? {}), ...marcaDe(r), ...guardarBaixa(m, r.id, partesDe(m.id)), pago_no_provedor: dia(r.pago_em) } }
  // Devolvido também pelo provedor, inteiro: nem o crédito que tinha sobrado dele vale, livre ou já usado.
  const caidas = pelaMesma ? partesDe(m.id).filter((p) => p.situacao !== 'estornado') : []
  const motivo = `O pagamento de origem (${m.id}) foi estornado`
  const linhas: [string, Reg][] = [arquivar(r, `É o mesmo dinheiro de ${m.id}`), ['recebimento', devolvido], ...cobrirNaResposta(antigas, devolvido), ...caidas.map((p) => cair(p, r, motivo)), ...(aMais ? [['recebimento', parteQueOProvedorDevolveu(novoId('rc'), devolvido, aMais, dia(r.estornado_em), 'Estorno no provedor')] as [string, Reg]] : [])]
  const credito = pelaMesma ? 0 : x.credito
  // E se agora entrou menos do que isso: o que ainda está livre encolhe, e do que já se usou a gestão é avisada.
  const { mudar, falta } = ajustarPartes(Math.max(0, x.valor - saiu), (pelaMesma ? [] : vivas).map((p) => ({ id: p.id, valor: deReais(p.valor), livre: p.situacao === 'nao_localizado' })))
  for (const y of mudar) {
    const p = vivas.find((z) => z.id === y.id)!
    linhas.push(y.valor ? ['recebimento', { ...p, valor: paraReais(y.valor) }] : arquivar(p, 'O provedor confirmou um valor sem sobra'))
  }
  if (falta) linhas.push(avisoDaGestao({ id: `fin-credito-a-mais-${m.id}`, cliente_id: dela.cliente_id, titulo: 'O crédito usado passou do que sobrou', corpo: `${dela.numero}: do que tinha sobrado do recebimento já devolvido, ${emReais(falta)} já foram usados, e o provedor avisou menos: decida como cobrar.`, acao: { modulo: 'financeiro', recebimento_id: m.id } }))
  if (credito) {
    const parte: Reg = { id: novoId('rc'), parte_de: m.id, cobranca_id: null, sugestao_cobranca_id: dela.id, cliente_id: dela.cliente_id, valor: paraReais(credito), moeda: 'BRL', pago_em: dia(m.pago_em), meio: m.meio, tarifa: 0, pagador: m.pagador, origem: m.origem, situacao: 'nao_localizado', entrou_por: devolvido.entrou_por }
    linhas.push(...(temAberta(dela) ? baixa(dela, { parcela_id: null, valor: credito, pago_em: dia(m.pago_em), meio: m.meio, pagador: m.pagador, origem: m.origem }, parte).linhas : [['recebimento', parte] as [string, Reg], creditoDoCliente(dela, parte)]))
  }
  if (pelaMesma) linhas.push(avisoDaGestao({ id: `fin-devolucao-dupla-${m.id}`, cliente_id: dela.cliente_id, titulo: 'Devolução anotada aqui e no provedor', corpo: `${dela.numero}: o escritório anotou a devolução de ${emReais(saiu)}, e o provedor avisou que devolveu ${emReais(deReais(r.valor))} em ${dataCurta(dia(r.estornado_em))}. Contamos uma só${x.falta ? `, pelo que saiu daqui: foram ${emReais(x.falta)} a mais do que entrou, e o caixa mostra essa diferença` : ''}. Confira no banco se o dinheiro não saiu duas vezes.${pagavam(caidas)}`, acao: { modulo: 'financeiro', recebimento_id: m.id } }))
  if (x.falta && !pelaMesma) linhas.push(avisoDaGestao({ id: `fin-devolvido-a-mais-${m.id}`, cliente_id: dela.cliente_id, titulo: 'Devolvido mais do que entrou', corpo: `${dela.numero}: o escritório devolveu ${emReais(saiu)}, e o provedor avisou ${cobre ? `${emReais(deReais(r.valor))}, dos quais ${emReais(cobre)} são do que ${[...new Set(antigas.cobre.map((y) => y.numero))].join(' e ')} já tinha como pago` : `só ${emReais(deReais(r.valor))}`}. Saíram ${emReais(x.falta)} a mais: decida como cobrar.`, acao: { modulo: 'financeiro', recebimento_id: m.id } }))
  gravar(linhas, ev(`os ${emReais(deReais(r.valor))} que o provedor avisou são o recebimento de ${dela.numero} já devolvido ao cliente${!credito && !pelaMesma && x.sobra ? `; os ${emReais(x.sobra)} que não voltaram são a tarifa` : ''}`, m.id, { valor_centavos: x.valor, devolvido_centavos: saiu, ...(credito ? { credito_centavos: credito } : {}) }))
  reabrirSemPartes(caidas, motivo, ev)
  return { id: m.id, valor_centavos: x.valor, moeda: 'BRL' }
}
/** Que outras cobranças o que tinha sobrado pagava, para quem lê o aviso. */
const pagavam = (caidas: Reg[]) => {
  const outras = caidas.filter((p) => p.cobranca_id).map((p) => `${exigirLinha('cobranca', p.cobranca_id, 'a cobrança').numero} (${emReais(deReais(p.valor))})`)
  return outras.length ? ` O que tinha sobrado dele pagava ${outras.join(' e ')}: confira, porque voltou a faltar.` : ''
}
/** O aviso que o provedor já estornou é esta baixa: o id e o estorno passam para ela, e a cobrança reabre. */
function cairComOEstorno(r: Reg, m: Reg, dela: Reg, via: Reg | undefined, quemDisse: string, ev: EventoDaResposta) {
  const fechado = mesFechado(m.competencia_caixa)
  const [manual, bruto, tarifa] = [deReais(m.valor), deReais(r.valor), deReais(r.tarifa)]
  if (fechado && manual !== bruto && manual !== bruto - tarifa) return recusar(`A baixa manual foi de ${emReais(manual)} e o provedor avisou ${emReais(bruto)}, num mês já fechado: reabra o mês antes de juntar as duas.`)
  const fixo = fechado && manual !== bruto
  const motivo = `O pagamento de origem (${m.id}) foi estornado`
  const partes = partesDe(m.id)
  const caidas = partes.filter((p) => p.situacao !== 'estornado')
  const devolvido = somar(partes.filter((p) => p.situacao === 'estornado').map((p) => deReais(p.valor)))
  const cai: Reg = { ...m, valor: fixo ? m.valor : paraReais(bruto), tarifa: fixo ? 0 : paraReais(tarifa), ...idsDe(r), situacao: 'estornado', estornado_em: dia(r.estornado_em), motivo: r.motivo, extras: { ...(m.extras ?? {}), ...guardarBaixa(m, r.id, partesDe(m.id)), pago_no_provedor: dia(r.pago_em) } }
  const reaberta = semEsteRecebimento(m.cobranca_id ? dela : null, m, `${r.motivo}; é esta baixa, disse ${quemDisse}`)
  const descobertas = caidas.filter(descobre)
  const reabriu = !!via && reaberta.some(([t, l]) => t === 'parcela' && l.id === via.parcela_id && l.situacao === 'aberta')
  // Uma gravação por cobrança que muda: a seguinte já lê o que a anterior deixou.
  gravar([
    arquivar(r, `É o mesmo dinheiro de ${m.id}`),
    ['recebimento', cai],
    ...caidas.map((p) => cair(p, r, motivo)),
    ...reaberta,
    ...(reabriu && via.situacao === 'paga' ? [['emissao_cobranca', { ...via, situacao: 'falhou', erro_codigo: 'ESTORNADA', erro: 'O pagamento foi estornado: emita a 2ª via para cobrar de novo.' }] as [string, Reg]] : []),
    avisoDaGestao({ id: `fin-estorno-${m.id}`, cliente_id: dela.cliente_id, titulo: 'Pagamento estornado', corpo: `${emReais(bruto)} de ${dela.numero} voltaram pelo provedor em ${dataCurta(dia(r.estornado_em))}: era a baixa manual de ${dataCurta(dia(m.pago_em))}, e ela caiu.${dela.sucessora_id || !refazBaixa(dela as never) ? ' A cobrança já saiu do contas a receber: decida como cobrar.' : ''}${devolvido ? ` Atenção: ${emReais(devolvido)} dele já tinham sido devolvidos antes. Agora voltaram de novo, e o caixa conta as duas saídas: cobre a diferença do cliente ou do provedor.` : ''}${descobertas.length ? ` Sobre ${[...new Set(descobertas.map((p) => exigirLinha('cobranca', p.cobranca_id, 'a cobrança').numero))].join(' e ')}:${textoDaFalta(somar(descobertas.map((p) => deReais(p.valor))))}` : ''}`, acao: { modulo: 'financeiro', recebimento_id: m.id } }),
  ], ev(`os ${emReais(bruto)} que o provedor avisou e devolveu são a baixa manual de ${dela.numero}, que cai com o estorno`, m.id, { valor_centavos: fixo ? manual : bruto }))
  reabrirSemPartes(caidas, motivo, ev)
  return { id: m.id, valor_centavos: fixo ? manual : bruto, moeda: 'BRL' }
}
/** O que a parte pagava numa cobrança já fora do contas a receber fica sem dinheiro, e a gestão lê quanto. */
const descobre = (p: Reg) => !!p.cobranca_id && !refazBaixa(exigirLinha('cobranca', p.cobranca_id, 'a cobrança') as never)
/** O provedor devolveu `r` inteiro: o que tinha sobrado dele não vale mais. */
const cair = (p: Reg, r: Reg, motivo: string) => arquivar(descobre(p) ? { ...p, extras: { ...p.extras, ficou_pago: { id: r.id_externo ?? '', alocacao: alocacaoDe(p, []), encargos: Number(p.extras?.encargos_centavos ?? 0) } } } : p, motivo)
/** E a cobrança que cada parte pagava reabre. Uma gravação por cobrança: a seguinte já lê o que a anterior deixou. */
function reabrirSemPartes(caidas: Reg[], motivo: string, ev: EventoDaResposta) {
  for (const p of caidas.filter((x) => x.cobranca_id)) {
    const paga = exigirLinha('cobranca', p.cobranca_id, 'a cobrança do crédito')
    gravar(semEsteRecebimento(paga, p, motivo), ev(`o crédito de ${emReais(deReais(p.valor))} que tinha abatido ${paga.numero} vinha do pagamento estornado, e deixou de valer`, p.id, { credito_centavos: deReais(p.valor) }))
    // Quem abre a cobrança lê que ela ficou paga sem dinheiro, e não só quem viu o aviso.
    if (descobre(p)) {
      const agora_ = exigirLinha('cobranca', paga.id, 'a cobrança')
      gravar([['cobranca', { ...agora_, historico: historico(agora_, semDinheiro(deReais(p.valor))) }]], ev(`${emReais(deReais(p.valor))} de ${paga.numero} ficaram como pagos, sem recebimento`, p.id, { sem_dinheiro_centavos: deReais(p.valor) }))
    }
  }
}

/** A cobrança sem este recebimento. Renegociada: o acordo já conta com ele, e quem decide como cobrar a diferença é uma pessoa. */
export function semEsteRecebimento(c: Reg | null, r: Reg, motivo: string, oque = 'estornado'): [string, Reg][] {
  if (!c) return []
  if (refazBaixa(c as never)) return reabrir(c, parcelasDe(c.id), r, `Recebimento ${oque}: ${motivo}`)
  return [['cobranca', { ...c, historico: historico(c, `Recebimento de ${emReais(deReais(r.valor))} ${oque}${c.sucessora_id ? ' depois de a cobrança ter outra no lugar' : ''}: ${motivo}`) }]]
}
/** O pagamento caiu: reabre só o que nenhum outro pagamento desta cobrança cobre. */
function reabrir(c: Reg, ps: Reg[], r: Reg, texto: string): [string, Reg][] {
  const rs = recebimentosDe(c)
  const pl = estornarComOutros({ parcelas: paraBaixa(c, ps), alocacao: alocacaoDe(r, ps), acordo: emAcordo(c), outros: outrosPagamentos(rs, c.id, r.id), politica: politica() as never })
  return [
    ['cobranca', { ...c, situacao: pl.situacao, valor_pago: paraReais(pl.pago_total), paga_em: pl.situacao === 'paga' ? c.paga_em : null, historico: historico(c, `${texto}${pl.usados.length ? '. Outro pagamento desta cobrança ficou no lugar' : ''}`) }],
    ...pl.parcelas.filter((p) => p.id).map((p) => ['parcela', { ...ps.find((x) => x.id === p.id)!, valor_pago: paraReais(p.pago), situacao: p.situacao }] as [string, Reg]),
    ...pl.usados.map((u) => {
      const x = rs.find((y) => y.id === u.id)!
      return ['recebimento', { ...x, ...recebimentoUsado(x, c.id, { ...u, excedente: u.excedente + retidoDe(x) }) }] as [string, Reg]
    }),
    ...(pl.situacao === 'paga' ? [] : despesasDe(c.id, 'reembolsada', 'na_fatura')),
  ]
}

import { randomBytes } from 'node:crypto'
import { agora, comPrazo, PRAZO_MINIMO, dataCurta, deReais, dia, emReais, hoje, paraReais, somarMeses } from '../dinheiro.ts'
import { autorizado, banco, exigirCartao, exigirLinha, exigirMesAberto, FILAS_FIN, gravar, novoId, pedir, pessoaAtual, politica, quem, quemId, recusar, type Reg } from '../banco-pedido.ts'
import type { E } from '../entradas.ts'
import { emDemonstracao } from '../regras.ts'
import { provedores } from '../provedores/index.ts'
import { encerrarNota, notasDaCobranca } from './cobranca.ts'

/** Lote, notas, fechamento, política, conexões, orçamento, repasse e cenários. */
const MESES_PARA_ORCAR = 6
const so = (f: string) => {
  if (autorizado(f).aprovacao || !pessoaAtual()) recusar('Só uma pessoa faz isto.', 'SO_PESSOA_DECIDE')
}

export const gestao = {
  /** Aprovar o lote pede a emissão: o worker cria as cobranças em blocos, uma vez só por cliente e mês. */
  aprovarLote(e: E<'faturamento.aprovar_lote'>) {
    const l = exigirLinha('lote_faturamento', e.lote_id, 'o lote')
    if (l.situacao !== 'preparado') recusar('Este lote já foi aprovado.', 'JA_DECIDIDO')
    exigirMesAberto(l.competencia)
    const itens = banco().lerPor('lote_item', 'lote_id', l.id).filter((i) => i.situacao === 'incluido')
    if (!itens.length) recusar('O lote não tem cliente para faturar: prepare de novo.')
    // O que a preparação mandou conferir vai no cartão: quem aprova pode não ter aberto o lote.
    const conferir = itens.filter((i) => i.extras?.aviso)
    const avisos = conferir.slice(0, 10).map((i) => `${exigirLinha('cliente', i.cliente_id, 'o cliente').nome}: ${i.extras!.aviso}`).join(' ')
    // O vencimento chega ao cliente: quem aprova lê o que sairia hoje, item por item, e o que acontece se a emissão atrasar.
    const vence = (i: Reg) => comPrazo(dia(i.vencimento))
    const datas = [...new Set(itens.map(vence))].sort().map((d) => `${dataCurta(d)} (${itens.filter((i) => vence(i) === d).length})`).join(', ')
    // Dez cabem no cartão: as de maior valor, que são as que mais custam erradas. As outras estão na lista do lote, com a mesma data.
    const maiores = [...itens].sort((a, b) => Number(b.valor_centavos) - Number(a.valor_centavos) || (a.id < b.id ? -1 : 1)).slice(0, 10)
    const lista = maiores.map((i) => `${exigirLinha('cliente', i.cliente_id, 'o cliente').nome}, ${emReais(Number(i.valor_centavos))}, vence ${dataCurta(vence(i))}`).join('; ')
    const vencimentos = `Vencimentos: ${datas}. Boleto que sair a menos de ${PRAZO_MINIMO} dias do vencimento vence ${PRAZO_MINIMO} dias depois de sair. ${itens.length > 10 ? 'As 10 maiores: ' : ''}${lista}${itens.length > 10 ? `; e mais ${itens.length - 10}, na lista do lote` : ''}`
    exigirCartao({ ferramenta: 'aprovacao.decidir_lote', papel: 'financeiro', registro: { tabela: 'lote_faturamento', id: l.id }, resumo: `Faturamento de ${l.competencia}: ${l.quantidade} cobranças, ${emReais(deReais(l.total))}, com as NFS-e. ${vencimentos}. ${(l.excecoes as unknown[]).length} exceções ficam de fora${conferir.length ? `. Atenção, ${conferir.length} para conferir antes: ${avisos}${conferir.length > 10 ? ` E mais ${conferir.length - 10}, na lista do lote.` : ''}` : ''}` })
    pedir(FILAS_FIN.lote, { lote_id: l.id })
    // Aprovado dias depois de preparado: nenhum boleto sai vencido, nem em cima da hora.
    const adiados = itens.filter((i) => comPrazo(dia(i.vencimento)) !== dia(i.vencimento)).map((i) => ['lote_item', { ...i, vencimento: comPrazo(dia(i.vencimento)), motivo: [i.extras?.aviso, `Vencimento ajustado na aprovação: era ${dataCurta(dia(i.vencimento))}.`].filter(Boolean).join(' ') }] as [string, Reg])
    gravar([...adiados, ['lote_faturamento', { ...l, situacao: 'aprovado', cartao_id: banco().decisao?.cartao_id ?? null, extras: { ...(l.extras ?? {}), aprovado_por: quem(), aprovado_por_id: quemId() } }]], { nome: 'faturamento.aprovar_lote', ferramenta: 'aprovacao.decidir_lote', ref: l.id, texto: `${quem()} aprovou o faturamento de ${l.competencia}: ${l.quantidade} cobranças, ${emReais(deReais(l.total))}`, dados: { quantidade: l.quantidade, total_centavos: deReais(l.total), vencimentos_ajustados: adiados.length } })
    return { id: l.id }
  },

  emitirNota(e: E<'nfse.escritorio.emitir'>) {
    const c = exigirLinha('cobranca', e.cobranca_id, 'a cobrança')
    if (!['emitida', 'paga_parcial', 'paga', 'em_acordo'].includes(c.situacao)) recusar('Só se emite nota de cobrança emitida.')
    if (c.origem === 'acordo') recusar('A nota é dos serviços: emita a da cobrança que deu origem ao acordo.')
    const notas = banco().lerPor('nota_servico_escritorio', 'cobranca_id', c.id)
    if (notas.some((n) => n.situacao === 'emitida' || (n.situacao === 'rascunho' && n.emissao && n.emissao !== 'rejeitada'))) recusar('Esta cobrança já tem nota emitida ou na fila.', 'JA_DECIDIDO')
    exigirMesAberto(c.competencia)
    exigirCartao({ ferramenta: 'nfse.escritorio.emitir', papel: 'financeiro', cliente_id: c.cliente_id, registro: { tabela: 'cobranca', id: c.id }, resumo: `Emitir a NFS-e da cobrança ${c.numero} (reembolso, juros e multa ficam fora da nota)` })
    const contrato = c.contrato_id ? banco().obter('contrato_honorarios', c.contrato_id) : undefined
    // Nota rejeitada ganha outra chave: a anterior já foi respondida pelo emissor.
    const novas = notasDaCobranca(c, (contrato?.retencoes as string[]) ?? [], notas.length + 1)
    if (!novas.length) recusar('Esta cobrança só tem reembolso: não há serviço para a nota.')
    gravar(novas.map((n) => ['nota_servico_escritorio', n]), { nome: 'nfse.escritorio.emitir', ferramenta: 'nfse.escritorio.emitir', cliente_id: c.cliente_id, ref: novas[0]!.id, texto: `${quem()} aprovou a emissão da NFS-e de ${c.numero}: ${novas.length} ${novas.length === 1 ? 'nota' : 'notas'}` })
    return { ids: novas.map((n) => n.id) }
  },

  /** A nota cancelada e a cobrança mudam juntas: cobrança sem nota fica marcada no histórico. */
  cancelarNota(e: E<'nfse.escritorio.cancelar'>) {
    const n = exigirLinha('nota_servico_escritorio', e.nota_id, 'a nota')
    if (n.situacao !== 'emitida' && n.situacao !== 'rascunho') recusar('Esta nota não está valendo.')
    exigirMesAberto(n.competencia)
    const x = exigirCartao({ ferramenta: 'nfse.escritorio.cancelar', papel: 'financeiro', outraPessoa: true, cliente_id: n.cliente_id, registro: { tabela: 'nota_servico_escritorio', id: n.id }, resumo: `Cancelar a NFS-e ${n.numero} (${emReais(deReais(n.valor))}). Motivo: ${e.motivo}` })
    const c = n.cobranca_id ? banco().obter('cobranca', n.cobranca_id) : undefined
    gravar([['nota_servico_escritorio', encerrarNota(n, e.motivo)], ...(c ? [['cobranca', { ...c, historico: [...(c.historico ?? []), { quando: agora().toISOString(), texto: `NFS-e ${n.numero} cancelada: ${e.motivo}` }] }] as [string, Reg]] : [])], { nome: 'nfse.escritorio.cancelar', ferramenta: 'nfse.escritorio.cancelar', cliente_id: n.cliente_id, ref: n.id, texto: `${quem()} aprovou cancelar a NFS-e ${n.numero}: ${e.motivo}`, dados: { motivo: e.motivo, ...x } })
    return { id: n.id }
  },

  fechar(e: E<'fechamento.fechar'>) {
    // Antes de qualquer resposta: o que impede fechar traz cliente e valor.
    autorizado('fechamento.fechar')
    if (e.competencia >= hoje().slice(0, 7)) recusar('O mês ainda não terminou.')
    const fs = banco().ler('fechamento_financeiro')
    const f = fs.find((x) => x.competencia === e.competencia)
    if (f?.situacao === 'fechado') recusar('Este mês já está fechado.', 'JA_DECIDIDO')
    const antes = fs.find((x) => x.competencia < e.competencia && x.situacao !== 'fechado')
    if (antes) recusar(`Feche ${antes.competencia} antes: os meses fecham em ordem.`)
    // Contado no banco: o mês pode ter milhares de movimentos, e o extrato do BPO não entra nem é travado.
    const soltos = banco().contar('lancamento', { igual: { titular_tipo: 'escritorio' }, em: { coluna: 'situacao', valores: ['nao_conciliado', 'sugerido'] }, entre: { coluna: 'data', de: `${e.competencia}-01`, ate: `${somarMeses(e.competencia, 1)}-01` } })
    if (soltos && !e.aceitar_pendencias) recusar(`Há ${soltos} lançamentos sem conciliar em ${e.competencia}. Concilie, ou feche aceitando as pendências com um motivo.`)
    // O caixa do mês não se fecha com dinheiro que talvez já esteja registrado, nem aceitando pendências: mês fechado não muda.
    // Nem com dúvida de mês anterior: a devolução dela pode cair neste, e um escritório novo pode começar a fechar por qualquer mês.
    const emDuvida = { igual: {}, em: { coluna: 'situacao', valores: ['nao_localizado', 'estornado'] }, entre: { coluna: 'a_confirmar_em', de: '0000-00', ate: somarMeses(e.competencia, 1) } }
    const total = banco().contar('recebimento', emDuvida)
    if (total) {
      const rs = banco().espiar('recebimento', banco().achar('recebimento', emDuvida, 50))
      const nomes = new Map(banco().espiar('cliente', rs.flatMap((r) => (r.cliente_id as string | null) ?? [])).map((k) => [k.id, String(k.nome)]))
      const a_confirmar = rs.sort((a, b) => dia(a.pago_em).localeCompare(dia(b.pago_em))).map((r) => ({ recebimento_id: r.id, cliente_id: r.cliente_id, cliente: String(nomes.get(r.cliente_id) || r.pagador), valor_centavos: deReais(r.valor), moeda: 'BRL', pago_em: dia(r.pago_em), baixa_manual_id: r.talvez_igual_a }))
      const lista = a_confirmar.slice(0, 10).map((r) => `${r.cliente}, ${emReais(r.valor_centavos)} em ${dataCurta(r.pago_em)} (${r.recebimento_id})`).join('; ')
      recusar(`Há ${total} ${total === 1 ? 'pagamento' : 'pagamentos'} até ${e.competencia} que ${total === 1 ? 'pode' : 'podem'} ser a baixa manual já feita. Responda cada um antes de fechar: ${lista}${total > 10 ? `; e mais ${total - 10}` : ''}.`, 'REGRA_DE_NEGOCIO', { ferramenta: 'recebimento.resolver_duvida', total, a_confirmar })
    }
    // A conta que veio de um mês fechado está aqui à espera: fechar este a prenderia de novo.
    const deFechado = banco().contar('conta_pagar', { igual: { titular_tipo: 'escritorio', competencia: e.competencia }, em: { coluna: 'situacao', valores: ['capturada', 'contestada'] }, entre: { coluna: 'competencia_fechada', de: '0000-00', ate: '9999-99' } })
    if (deFechado) recusar(`Há ${deFechado} ${deFechado === 1 ? 'conta a pagar de mês já fechado esperando' : 'contas a pagar de meses já fechados esperando'} em ${e.competencia}. Diga em que mês ${deFechado === 1 ? 'ela fica' : 'elas ficam'}, ou descarte com motivo, antes de fechar.`)
    const x = exigirCartao({ ferramenta: 'fechamento.fechar', papel: 'administrador', outraPessoa: true, ...(f ? { registro: { tabela: 'fechamento_financeiro', id: f.id } } : {}), resumo: `Fechar ${e.competencia}: nada mais muda no mês${soltos ? `. Ficam ${soltos} lançamentos sem conciliar: ${e.aceitar_pendencias}` : ''}` })
    const linha: Reg = { ...(f ?? { id: novoId('ff'), competencia: e.competencia }), situacao: 'fechado', fechado_por: quem(), fechado_por_id: quemId(), fechado_em: agora().toISOString() }
    const seguinte = somarMeses(e.competencia, 1)
    gravar([['fechamento_financeiro', linha], ...(fs.some((x) => x.competencia === seguinte) ? [] : [['fechamento_financeiro', { id: novoId('ff'), competencia: seguinte, situacao: 'aberto' }] as [string, Reg]])], { nome: 'fechamento.fechar', ferramenta: 'fechamento.fechar', ref: linha.id, texto: `${quem()} fechou ${e.competencia}`, dados: { pendencias: soltos, ...(e.aceitar_pendencias ? { motivo: e.aceitar_pendencias } : {}), ...x } })
    return { id: linha.id }
  },

  reabrir(e: E<'fechamento.reabrir'>) {
    so('fechamento.reabrir')
    const fs = banco().ler('fechamento_financeiro')
    const f = fs.find((x) => x.competencia === e.competencia && x.situacao === 'fechado') ?? recusar('Este mês não está fechado.')
    if (fs.some((x) => x.competencia > e.competencia && x.situacao === 'fechado')) recusar('Há mês posterior fechado: reabra de trás para a frente.')
    gravar([['fechamento_financeiro', { ...f, situacao: 'reaberto', motivo_reabertura: e.motivo, extras: { ...(f.extras ?? {}), retratos: [...((f.extras?.retratos as unknown[]) ?? []), { em: agora().toISOString(), por: quem(), motivo: e.motivo, retrato: f.retrato ?? null }] } }]], { nome: 'fechamento.reabrir', ferramenta: 'fechamento.reabrir', ref: f.id, texto: `${quem()} reabriu ${e.competencia}: ${e.motivo}` })
    return { id: f.id }
  },

  configurar(e: E<'financeiro.configurar'>) {
    so('financeiro.configurar')
    const p = politica()
    const novo: Reg = {
      ...p, versao: Number(p.versao) + 1,
      juros_mes: e.juros_mes ?? p.juros_mes, multa: e.multa ?? p.multa, prazo_pago_dias: e.prazo_pago_dias ?? p.prazo_pago_dias, acordo_desconto_max: e.acordo_desconto_max ?? p.acordo_desconto_max, acordo_parcelas_max: e.acordo_parcelas_max ?? p.acordo_parcelas_max,
      limite_gestor: e.limite_gestor_centavos ? paraReais(e.limite_gestor_centavos) : p.limite_gestor, limite_dois_aprovadores: e.limite_dois_aprovadores_centavos ? paraReais(e.limite_dois_aprovadores_centavos) : p.limite_dois_aprovadores,
      segregacao_contas_pagar: e.segregacao_contas_pagar ?? p.segregacao_contas_pagar, nfse: e.envio_nfse ? { ...(p.nfse ?? {}), envio: e.envio_nfse } : p.nfse,
      ...(e.aprovar_regua === undefined ? {} : e.aprovar_regua ? { regua_aprovada_em: agora().toISOString(), regua_aprovada_por: quem() } : { regua_aprovada_em: null, regua_aprovada_por: null }),
    }
    if (Number(novo.limite_dois_aprovadores) < Number(novo.limite_gestor)) recusar('O limite de dois aprovadores não pode ser menor que a alçada do Gestor.')
    const mudou = Object.fromEntries(Object.entries(novo).filter(([k, v]) => k !== 'versao' && JSON.stringify(v ?? null) !== JSON.stringify(p[k] ?? null)).map(([k, v]) => [k, { de: p[k] ?? null, para: v }]))
    gravar([['politica_financeira', novo]], { nome: 'financeiro.configurar', ferramenta: 'financeiro.configurar', ref: p.id, texto: `${quem()} mudou a política do Financeiro: ${e.motivo}`, dados: { mudou } })
    return { id: p.id, versao: novo.versao }
  },

  configurarConexao(e: E<'conexao_cobranca.configurar'>) {
    so('conta_bancaria.conectar')
    const p = provedores[e.provedor]!
    const antes = e.conexao_id ? exigirLinha('conexao_cobranca', e.conexao_id, 'a conexão') : null
    if (antes && antes.provedor !== e.provedor) recusar('Trocar de provedor é outra conexão: as cobranças desta continuam ligadas a ela.')
    // A credencial diz de que conta do provedor se fala. Trocada, a consulta não acha os boletos da antiga (e emitiria outros), e o cancelamento lá não os alcança.
    const trocou = antes && (e.ambiente !== antes.ambiente || (!!antes.conexao_ref && !!e.conexao_ref && e.conexao_ref !== antes.conexao_ref))
    const desligou = antes && e.situacao === 'desligada' && antes.situacao !== 'desligada'
    const vivas = trocou || desligou ? banco().contar('emissao_cobranca', { igual: { conexao_id: antes.id }, em: { coluna: 'situacao', valores: ['emitindo', 'em_duvida', 'emitida', 'cancelar'] } }) : 0
    if (vivas) recusar(`Esta conexão tem ${vivas} ${vivas === 1 ? 'boleto ou Pix valendo ou em dúvida' : 'boletos ou Pix valendo ou em dúvida'}: ${desligou ? 'desligada, o pagamento deles se perderia. Pause-a: ela para de emitir e continua ouvindo os avisos.' : 'a credencial e o ambiente dela não mudam. Pause esta e crie uma conexão nova; os antigos continuam sendo tratados por aqui.'}`)
    const cfg = p.conector.configuracao!.safeParse(e.configuracao)
    if (!cfg.success) recusar(`Configuração inválida: ${cfg.error.issues[0]?.path.join('.') || 'campo'} não é aceito pelo ${p.conector.nome}.`, 'ENTRADA_INVALIDA')
    if (Object.keys(e.configuracao).some((k) => /senha|secret|token|chave_api|client/i.test(k))) recusar('Segredo não entra aqui: ele mora no cofre.', 'ENTRADA_INVALIDA')
    const hash = e.webhook_segredo_hash ?? antes?.webhook_segredo_hash ?? null
    if (e.situacao === 'ativa') {
      if (e.ambiente === 'producao' && p.conector.a_confirmar) recusar(`O adaptador do ${p.conector.nome} ainda não foi conferido por inteiro (roteiro do ensaio em BE-E7B.md): não ativa em produção.`)
      if (e.ambiente === 'teste' && !emDemonstracao()) recusar('Conexão de teste não atende cobrança de verdade: aqui só ativa conexão de produção.')
      if (!e.conexao_ref && !antes?.conexao_ref) recusar('Falta a credencial no cofre: conecte antes de ativar.')
      if (p.cabecalho_segredo && !hash) recusar(`O ${p.conector.nome} assina o aviso com um segredo: informe o hash dele antes de ativar.`)
      const outra = banco().ler('conexao_cobranca').find((c) => c.situacao === 'ativa' && c.id !== antes?.id)
      if (outra) recusar(`A conexão "${outra.nome}" já está ativa: pause-a antes.`)
    }
    if (e.conta_bancaria_id) exigirLinha('conta_bancaria', e.conta_bancaria_id, 'a conta bancária')
    // 64 caracteres hexadecimais: o endereço do webhook é, ele mesmo, um segredo.
    const c: Reg = {
      ...(antes ?? { id: novoId('cn'), webhook_endereco: `${novoSegredo()}${novoSegredo()}` }), provedor: e.provedor, nome: e.nome, ambiente: e.ambiente, situacao: e.situacao, configuracao: e.configuracao,
      conta_bancaria_id: e.conta_bancaria_id ?? antes?.conta_bancaria_id ?? null, conexao_ref: e.conexao_ref ?? antes?.conexao_ref ?? null, webhook_segredo_hash: hash,
    }
    if (e.situacao === 'ativa' && antes?.situacao !== 'ativa') pedir(FILAS_FIN.rotina, {})
    gravar([['conexao_cobranca', c]], { nome: 'conexao_cobranca.configurar', ferramenta: 'conta_bancaria.conectar', ref: c.id, texto: `${quem()} ${antes ? 'mudou' : 'criou'} a conexão de cobrança ${e.nome} (${p.conector.nome}, ${e.ambiente === 'teste' ? 'teste' : 'produção'}): ${e.situacao.replaceAll('_', ' ')}` })
    return { id: c.id }
  },

  salvarOrcamento(e: E<'orcamento.salvar'>) {
    so('financeiro.configurar')
    const fechados = banco().ler('fechamento_financeiro').filter((f) => f.situacao === 'fechado').length
    if (fechados < MESES_PARA_ORCAR) recusar(`Ainda não há dados suficientes para ativar o orçamento: são ${MESES_PARA_ORCAR} meses fechados, e há ${fechados}.`)
    if (e.linhas.some((l) => !l.competencia.startsWith(`${e.ano}-`))) recusar(`Todas as linhas são de ${e.ano}.`)
    const chave = (l: { competencia: string; categoria: string; centro_custo_id?: string }) => `${l.competencia}|${l.categoria}|${l.centro_custo_id ?? ''}`
    if (new Set(e.linhas.map(chave)).size !== e.linhas.length) recusar('Há linha repetida (mesmo mês, categoria e centro).')
    const nomes = new Set(banco().ler('categoria_gerencial').map((k) => k.nome))
    const sem = e.linhas.find((l) => !nomes.has(l.categoria))
    if (sem) recusar(`A categoria "${sem.categoria}" não existe no plano gerencial.`)
    const versao = 1 + Math.max(0, ...banco().ler('orcamento').filter((o) => o.ano === e.ano).map((o) => Number(o.versao)))
    const o: Reg = { id: novoId('or'), ano: e.ano, versao, situacao: 'rascunho', premissas: e.premissas ?? null }
    gravar([['orcamento', o], ...e.linhas.map((l) => ['orcamento_linha', { id: novoId('ol'), orcamento_id: o.id, competencia: l.competencia, categoria: l.categoria, centro_custo_id: l.centro_custo_id ?? null, valor_centavos: l.valor_centavos, moeda: 'BRL' }] as [string, Reg])], { nome: 'orcamento.salvar', ferramenta: 'financeiro.configurar', ref: o.id, texto: `${quem()} salvou a versão ${versao} do orçamento de ${e.ano}` })
    return { id: o.id, versao }
  },

  aprovarOrcamento(e: E<'orcamento.aprovar'>) {
    so('financeiro.configurar')
    const o = exigirLinha('orcamento', e.orcamento_id, 'o orçamento')
    if (o.situacao !== 'rascunho') recusar('Este orçamento já foi decidido.', 'JA_DECIDIDO')
    const antes = banco().ler('orcamento').filter((x) => x.ano === o.ano && x.situacao === 'aprovado')
    gravar([...antes.map((x) => ['orcamento', { ...x, situacao: 'revisado' }] as [string, Reg]), ['orcamento', { ...o, situacao: 'aprovado' }]], { nome: 'orcamento.aprovar', ferramenta: 'financeiro.configurar', ref: o.id, texto: `${quem()} aprovou o orçamento de ${o.ano}, versão ${o.versao}` })
    return { id: o.id }
  },

  registrarRepasse(e: E<'repasse_custo.registrar'>) {
    autorizado('avulso.registrar', e.cliente_id)
    exigirLinha('cliente', e.cliente_id, 'o cliente')
    if (banco().lerPor('repasse_custo', 'cliente_id', e.cliente_id).some((r) => r.competencia === e.competencia && r.origem === e.origem && r.descricao === e.descricao)) recusar('Este custo já foi registrado neste mês.', 'JA_DECIDIDO')
    const r: Reg = { id: novoId('rp'), cliente_id: e.cliente_id, competencia: e.competencia, origem: e.origem, descricao: e.descricao, valor_centavos: e.valor_centavos, moeda: 'BRL', decisao: 'pendente' }
    gravar([['repasse_custo', r]], { nome: 'repasse_custo.registrar', ferramenta: 'avulso.registrar', cliente_id: e.cliente_id, ref: r.id, texto: `Custo de ${emReais(e.valor_centavos)} (${e.descricao}) esperando a decisão: absorver ou repassar` })
    return { id: r.id }
  },

  /** Repassar cria um avulso: entra na próxima fatura com o aceite do cliente, como qualquer outro. */
  decidirRepasse(e: E<'repasse_custo.decidir'>) {
    const r = exigirLinha('repasse_custo', e.repasse_id, 'o custo')
    autorizado('avulso.decidir', r.cliente_id)
    if (!pessoaAtual()) recusar('Absorver ou repassar é decisão de uma pessoa.', 'SO_PESSOA_DECIDE')
    if (r.decisao !== 'pendente') recusar('Este custo já foi decidido.', 'JA_DECIDIDO')
    const a: Reg | null = e.decisao === 'repassar' ? { id: novoId('sa'), cliente_id: r.cliente_id, descricao: `${r.descricao} (${r.competencia})`, valor: paraReais(Number(r.valor_centavos)), origem: 'repasse', situacao: e.aceite_ref ? 'a_faturar' : 'proposto', aceite_ref: e.aceite_ref ?? null } : null
    gravar([['repasse_custo', { ...r, decisao: e.decisao, decidido_por: quem(), avulso_id: a?.id ?? null }], ...(a ? [['servico_avulso', a] as [string, Reg]] : [])], { nome: 'repasse_custo.decidir', ferramenta: 'avulso.decidir', cliente_id: r.cliente_id, ref: r.id, texto: `${quem()} decidiu ${e.decisao} ${emReais(Number(r.valor_centavos))} de ${r.descricao}` })
    return { id: r.id, avulso_id: a?.id ?? null }
  },

  salvarCenario(e: E<'caixa.salvar_cenario'>) {
    autorizado('caixa.salvar_cenario')
    const antes = e.cenario_id ? exigirLinha('cenario_caixa', e.cenario_id, 'o cenário') : null
    const c: Reg = { ...(antes ?? { id: novoId('cx') }), nome: e.nome, ajuste_entradas: e.ajuste_entradas_pct, ajuste_saidas: e.ajuste_saidas_pct, premissas: e.premissas, autor: quem() }
    gravar([['cenario_caixa', c]], { nome: 'caixa.salvar_cenario', ferramenta: 'caixa.salvar_cenario', ref: c.id, texto: `${quem()} salvou o cenário "${e.nome}"` })
    return { id: c.id }
  },
}
const novoSegredo = () => randomBytes(16).toString('hex')

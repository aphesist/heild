import { z } from 'zod'
import type { Ferramenta } from '@heild/dominio'
import { comEscritorio, comEscritorioNoPrazo, definirFerramenta, ErroRegra, metadadosDoCatalogo, type BaseExtensao, type ContextoExec, type DefinicaoFerramenta, type Tx } from '@heild/processos'
import { novoId } from './banco-pedido.ts'
import { atrasadoAntesDe, comPrazo, deReais, dia, diaLocal, diasEntre, emReais, hoje, paraReais, percentual, somar, somarDias, somarMeses } from './dinheiro.ts'
import { Comp, Data, Id } from './entradas.ts'
import { importarExtrato } from './extrato.ts'
import { aceitaPagamento, comDadosParaPagar, retidoDe, alcadaQueFalta, esperaDaGestao, descontosDaDivida, descontosDoCliente, MESES_DO_ACUMULADO, normalizar, passaDoLimite, encargos, montarFatura, SETOR, totalDasLinhas, type Linha } from './regras.ts'
import { agrupar, aprovadoresSql, centavos, inserir, type L } from './sql.ts'
import { faturasDaCompetencia } from './trabalho.ts'

/**
 * As leituras do Financeiro e os dois processos que preparam (lote e extrato). Lista sempre por
 * cursor, soma sempre no banco, dinheiro sempre em centavos com a moeda.
 */
const Limite = z.number().int().min(1).max(200).default(50)
const pagina = { limite: Limite, cursor: z.string().max(300).optional() }
const cursorDe = (l: L) => Buffer.from(JSON.stringify([l._quando, l.id])).toString('base64url')
function lerCursor(c?: string): [string, string] | null {
  if (!c) return null
  try {
    return z.tuple([z.string().regex(/^\d{4}-\d\d-\d\d[ T][\d:.+\-Z]+$/), z.string().max(80)]).parse(JSON.parse(Buffer.from(c, 'base64url').toString()))
  } catch {
    throw new ErroRegra('CURSOR_INVALIDO', 'O cursor não vale: comece a lista de novo.', 'cursor')
  }
}
/** Corta a página: pede um a mais ao banco para saber se há outra. */
const fatiar = (ls: readonly L[], limite: number, formato: (l: L) => L) => ({ itens: ls.slice(0, limite).map(formato), proximo: ls.length > limite ? cursorDe(ls[limite - 1]!) : null })
const semData = (d: unknown) => (d == null ? null : dia(d))
/** Meses com fechamento que o orçado e a tendência pedem (09, 13.5). */
const MESES_PARA_COMPARAR = 6

const BRL = { moeda: 'BRL' as const }
/** O que a contestação espera da gestão, e há quantos dias. `_de_pe` é a que ainda não foi encerrada. */
const espera = (c: L) => {
  const x = esperaDaGestao(c._de_pe, c as never)
  return x && { de: x.de, desde: x.desde, dias: diasEntre(diaLocal(x.desde), hoje()) }
}
const dePe = (tx: Tx) => tx`(select p.extras->'contestacao' from pausa_regua p where p.escritorio_id = c.escritorio_id and p.dono = 'contestada' and p.cobranca_id = c.id and p.encerrada_em is null limit 1) as _de_pe`
const porEscrever = (tx: Tx) => tx`(select jsonb_agg(jsonb_build_object('passo_id', x.id, 'tipo', x.extras->>'tipo', 'dias_do_passo', x.dias, 'desde', x.criado_em, 'porque', x.extras->>'porque', 'texto', x.extras->>'texto') order by x.criado_em desc, x.id) from passo_regua x where x.escritorio_id = c.escritorio_id and x.cobranca_id = c.id and x.situacao = 'a_escrever') as _por_escrever`
/** O que a régua não pôde enviar e ninguém escreveu ainda. Paga, pausada ou contestada, não há o que escrever agora. */
const lembretes = (c: L): L[] => (aceitaPagamento(c as never) && !c._de_pe && !(c.regua_pausada_ate && dia(c.regua_pausada_ate) >= hoje()) ? (c._por_escrever ?? []) : [])
const cobrancaCompacta = (c: L) => ({ id: c.id, numero: c.numero, cliente_id: c.cliente_id, cliente: c.cliente, competencia: c.competencia, origem: c.origem, valor_centavos: deReais(c.valor), pago_centavos: deReais(c.valor_pago), ...BRL, vencimento: dia(c.vencimento), situacao: c.situacao, sucessora_id: c.sucessora_id, vencida: aceitaPagamento(c as never) && dia(c.vencimento) < atrasadoAntesDe(hoje()), regua_etapa: c.regua_etapa, regua_pausada_ate: semData(c.regua_pausada_ate), contestacao: c.contestacao ?? null, contestacao_espera: espera(c), lembretes_a_escrever: lembretes(c).map((x) => ({ passo_id: x.passo_id, tipo: x.tipo, dias_do_passo: x.dias_do_passo, desde: x.desde, porque: x.porque })) })

/**
 * Cada leitura pede a permissão da aba dela (09, 10.6): o Administrador e o Gestor do Financeiro
 * leem tudo; quem tem exceção por tela lê só a aba liberada; o Resultado não se libera por exceção,
 * e o custo-hora é só do Administrador. O que junta abas (caixa, conferência do contrato, alçada)
 * pede `financeiro.ler`. São os mesmos nomes da leitura por linha (`leitura.ts`, no núcleo).
 */
const ABA: Record<string, string> = {
  'contrato_honorarios.listar': 'financeiro.ler_contratos',
  'contrato.honorario_na_competencia': 'financeiro.ler_contratos',
  'despesa.listar_pendentes': 'financeiro.ler_contratos',
  'repasse_custo.listar': 'financeiro.ler_contratos',
  'cobranca.listar': 'financeiro.ler_cobrancas',
  'cobranca.obter': 'financeiro.ler_cobrancas',
  'emissao_cobranca.listar_paradas': 'financeiro.ler_cobrancas',
  'recebimento.listar': 'financeiro.ler_cobrancas',
  'credito_cliente.listar': 'financeiro.ler_cobrancas',
  'cobranca.simular_acordo': 'financeiro.ler_cobrancas',
  'inadimplencia.apurar': 'financeiro.ler_cobrancas',
  'lote_faturamento.obter': 'financeiro.ler_cobrancas',
  'conta_pagar.listar': 'financeiro.ler_contas_pagar',
  'lancamento.listar': 'financeiro.ler_conciliacao',
  'resultado.apurar': 'financeiro.ler_resultado',
  'rentabilidade.listar': 'financeiro.ler_resultado',
  'orcamento.comparar': 'financeiro.ler_resultado',
  'custo_hora.apurar': 'custo_hora.propor',
}
function permissaoDeLeitura(nome: string): Ferramenta {
  const f = metadadosDoCatalogo(nome)
  if (!f) throw new Error(`Permissão fora do catálogo: ${nome}`)
  return nome === 'financeiro.ler' ? { ...f, gestao: true } : f
}

export function leiturasDoFinanceiro(b: BaseExtensao): DefinicaoFerramenta[] {
  const ler = <E extends z.ZodObject>(nome: string, descricao: string, entrada: E, executar: (tx: Tx, e: z.output<E>, ctx: ContextoExec) => Promise<unknown>, o: { permissao?: string; nivel?: 'ler' | 'rascunhar' | 'executar'; mcp?: boolean } = {}) =>
    definirFerramenta({
      nome, versao: 1, descricao_modelo: descricao, entrada, exposta_mcp: o.mcp ?? true, recorte: SETOR,
      meta: { ...permissaoDeLeitura(o.permissao ?? ABA[nome] ?? 'financeiro.ler'), nome, nivel: o.nivel ?? 'ler' },
      alvo: (e: L) => ({ setor_id: SETOR, cliente_id: typeof e.cliente_id === 'string' ? e.cliente_id : null }),
      // A que grava (o lote preparado, o extrato) para no prazo do pedido, como a escrita do executor.
      executar: async (e, ctx) => ({ resultado: 'ok', dados: await (o.nivel && o.nivel !== 'ler' ? comEscritorioNoPrazo : comEscritorio)(b.sql, ctx.escritorio_id, (tx) => executar(tx, e as z.output<E>, ctx)) }),
    }) as unknown as DefinicaoFerramenta

  return [
    /* ---------- Listas ---------- */
    ler('cobranca.listar', 'Cobranças do escritório, mais novas primeiro, por cliente, competência ou situação.', z.object({ cliente_id: Id.optional(), competencia: Comp.optional(), situacao: z.enum(['emitida', 'paga_parcial', 'paga', 'em_acordo', 'cancelada', 'substituida', 'baixada_perda']).optional(), so_vencidas: z.boolean().optional(), a_responder: z.boolean().optional().describe('Só as contestadas pelo cliente que esperam a gestão, pagas ou não: a resposta, o desfecho do valor de uma aceita, ou o cancelamento de uma aceita que voltou a ficar em aberto. `contestacao_espera` diz qual, e há quantos dias.'), ...pagina }).strict(), async (tx, e) => {
      const c = lerCursor(e.cursor)
      const ls = await tx`
        select c.*, c.criado_em::text as _quando, ${dePe(tx)}, ${porEscrever(tx)}, k.nome as cliente from cobranca c join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id
        where c.arquivado_em is null ${e.cliente_id ? tx`and c.cliente_id = ${e.cliente_id}` : tx``} ${e.competencia ? tx`and c.competencia = ${e.competencia}` : tx``} ${e.situacao ? tx`and c.situacao = ${e.situacao}` : tx``}
        ${e.so_vencidas ? tx`and c.situacao in ('emitida','paga_parcial','em_acordo') and c.sucessora_id is null and c.vencimento < ${atrasadoAntesDe(hoje())}` : tx``}
        ${e.a_responder ? tx`and c.id in (select p.cobranca_id from pausa_regua p where p.dono = 'contestada' and p.encerrada_em is null and (p.extras->'contestacao'->'valor' is null or (c.situacao in ('emitida','paga_parcial') and (c.extras->'acordo' is null or (c.extras->'acordo'->>'quebrado')::boolean is true))))` : tx``} ${c ? tx`and (c.criado_em, c.id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``}
        order by c.criado_em desc, c.id desc limit ${e.limite + 1}`
      return fatiar(ls, e.limite, cobrancaCompacta)
    }),
    ler('cobranca.obter', 'Uma cobrança com linhas, parcelas, vias, recebimentos, notas, régua e as pausas dela, e quanto custa pagar hoje.', z.object({ cobranca_id: Id }).strict(), async (tx, e) => {
      const [c] = await tx`select c.*, ${dePe(tx)}, ${porEscrever(tx)}, k.nome as cliente from cobranca c join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id where c.id = ${e.cobranca_id}`
      if (!c) throw new ErroRegra('NAO_ENCONTRADO', `Não encontrei a cobrança ${e.cobranca_id}.`, 'cobranca_id')
      const [ps, es, rs, ns, reg, [pol], pausas, faltas] = await Promise.all([
        tx`select * from parcela where cobranca_id = ${c.id} order by numero limit 200`,
        tx`select * from emissao_cobranca where cobranca_id = ${c.id} order by criado_em desc limit 200`,
        tx`select * from recebimento where (cobranca_id = ${c.id} or (cliente_id = ${c.cliente_id} and sugestao_cobranca_id = ${c.id})) and arquivado_em is null order by pago_em desc limit 200`,
        tx`select * from nota_servico_escritorio where cobranca_id = ${c.id} order by criado_em desc limit 50`,
        tx`select id, passo, dias, situacao, cartao_id, criado_em from passo_regua where cobranca_id = ${c.id} order by criado_em desc limit 50`,
        tx`select juros_mes, multa from politica_financeira where arquivado_em is null limit 1`,
        tx`select id, dono, motivo, ate, cobranca_id from pausa_regua where cliente_id = ${c.cliente_id} and encerrada_em is null and (dono = 'contestada' or ate >= ${hoje()}) and (dono = 'marca' or cobranca_id = ${c.id}) order by ate desc, id limit 50`,
        // O pagamento que caiu depois de a cobrança sair do contas a receber: ela continua com ele como pago. O registro está arquivado, e não aparece entre os recebimentos.
        tx`select extras->'ficou_pago' as f from recebimento where cobranca_id = ${c.id} and extras ? 'ficou_pago' limit 200`,
      ])
      // Com outra no lugar (acordo, substituição), nada mais se paga por esta.
      const falta = c.sucessora_id ? 0 : deReais(c.valor) - deReais(c.valor_pago)
      const enc = ['emitida', 'paga_parcial'].includes(c.situacao) ? encargos(falta, dia(c.vencimento), hoje(), { juros_mes: Number(pol?.juros_mes ?? 0), multa: Number(pol?.multa ?? 0) }) : { dias: 0, multa: 0, juros: 0, total: 0 }
      const parcela = ps.find((p) => p.situacao === 'aberta')
      const daVez = parcela ? { linha_digitavel: parcela.linha_digitavel, pix_copia_cola: parcela.pix_copia_cola, url: es.find((x) => x.parcela_id === parcela.id && x.situacao === 'emitida')?.url } : {}
      return {
        ...cobrancaCompacta(c), meio: c.meio, motivo: c.motivo, historico: c.historico,
        linhas: (c.linhas as Linha[]).map((l) => ({ tipo: l.tipo, descricao: l.descricao, servico: l.servico ?? null, valor_centavos: deReais(l.valor) })),
        hoje: { falta_centavos: falta, multa_centavos: enc.multa, juros_centavos: enc.juros, total_centavos: falta + enc.total, dias_de_atraso: enc.dias },
        parcelas: ps.map((p) => ({ id: p.id, numero: p.numero, vencimento: dia(p.vencimento), valor_centavos: deReais(p.valor), pago_centavos: deReais(p.valor_pago), situacao: p.situacao, linha_digitavel: p.linha_digitavel, pix_copia_cola: p.pix_copia_cola })),
        vias: es.map((x) => ({ id: x.id, parcela_id: x.parcela_id, via: x.via, situacao: x.situacao, valor_centavos: centavos(x.valor_centavos), vencimento: dia(x.vencimento), url: x.url, erro_codigo: x.erro_codigo, erro: x.erro })),
        recebimentos: rs.map((r) => ({ id: r.id, valor_centavos: deReais(r.valor), pago_em: dia(r.pago_em), meio: r.meio, situacao: r.situacao, origem: r.origem, excedente_centavos: deReais(r.excedente), tarifa_centavos: deReais(r.tarifa), entrou_por: r.entrou_por, talvez_igual_a: r.talvez_igual_a })),
        notas: ns.map((n) => ({ id: n.id, numero: n.numero, servico: n.servico, codigo: n.codigo, valor_centavos: deReais(n.valor), situacao: n.situacao, emissao: n.emissao, motivo: n.motivo })),
        regua: reg.map((r) => ({ ...r })),
        // Consta como pago, e o dinheiro voltou ou foi desfeito: a gestão decide como cobrar. O próximo pagamento do mesmo boleto cobre isto primeiro.
        pago_sem_dinheiro_centavos: somar(faltas.map((x) => somar((x.f.alocacao as { centavos: number }[]).map((a) => a.centavos)) + Number(x.f.encargos))),
        // Com o boleto e o Pix de agora, pronto para uma pessoa mandar pela conversa.
        lembretes_a_escrever: lembretes(c).map((x) => ({ ...x, texto: x.tipo === 'aviso_formal' ? x.texto : comDadosParaPagar(x.texto, daVez) })),
        // A régua só anda quando não resta nenhuma. `marca` vale para todas as cobranças do cliente.
        pausas: pausas.map((p) => ({ pausa_id: p.id, dono: p.dono, motivo: p.motivo, ate: dia(p.ate), do_cliente_inteiro: p.dono === 'marca' })),
      }
    }),
    ler('emissao_cobranca.listar_paradas', 'Cobranças que não saíram no provedor, com o motivo.', z.object({ ...pagina }).strict(), async (tx, e) => {
      const c = lerCursor(e.cursor)
      const ls = await tx`select *, criado_em::text as _quando from emissao_cobranca where situacao in ('pendente','emitindo','em_duvida','cancelar','falhou') and (situacao <> 'falhou' or not exists (select 1 from emissao_cobranca n where n.escritorio_id = emissao_cobranca.escritorio_id and n.parcela_id = emissao_cobranca.parcela_id and n.via > emissao_cobranca.via)) ${c ? tx`and (criado_em, id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``} order by criado_em desc, id desc limit ${e.limite + 1}`
      return fatiar(ls, e.limite, (x) => ({ id: x.id, cobranca_id: x.cobranca_id, cliente_id: x.cliente_id, situacao: x.situacao, erro_codigo: x.erro_codigo, erro: x.erro, tentativas: x.tentativas, valor_centavos: centavos(x.valor_centavos), ...BRL }))
    }),
    ler('recebimento.listar', 'Recebimentos, mais novos primeiro. `nao_localizado` são os que chegaram sem cobrança; com `talvez_igual_a`, o que pode ser uma baixa manual e espera resposta.', z.object({ situacao: z.enum(['informado', 'confirmado', 'estornado', 'nao_localizado']).optional(), ...pagina }).strict(), async (tx, e) => {
      const c = lerCursor(e.cursor)
      const ls = await tx`select *, criado_em::text as _quando from recebimento where arquivado_em is null ${e.situacao ? tx`and situacao = ${e.situacao}` : tx``} ${c ? tx`and (criado_em, id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``} order by criado_em desc, id desc limit ${e.limite + 1}`
      return fatiar(ls, e.limite, (r) => ({ id: r.id, cobranca_id: r.cobranca_id, sugestao_cobranca_id: r.sugestao_cobranca_id, valor_centavos: deReais(r.valor), excedente_centavos: deReais(r.excedente), tarifa_centavos: deReais(r.tarifa), ...BRL, pago_em: dia(r.pago_em), meio: r.meio, pagador: r.pagador, origem: r.origem, situacao: r.situacao, motivo: r.motivo, entrou_por: r.entrou_por, talvez_igual_a: r.talvez_igual_a, cliente_id: r.cliente_id, parte_de: r.parte_de }))
    }),
    ler('credito_cliente.listar', 'Quanto cada cliente tem de crédito para abater ou devolver, quanto espera resposta e quanto está retido (só existia por uma marca em dinheiro desfeita: `recebimento.decidir_retido`). Com `cliente_id`, também de que recebimentos ele vem.', z.object({ cliente_id: Id.optional(), ...pagina, cursor: Id.optional() }).strict(), async (tx, e) => {
      const ls = await tx`
        select r.cliente_id, k.nome,
          coalesce(sum(case when r.talvez_igual_a is not null then 0 when r.situacao = 'confirmado' then greatest(0, r.excedente - r.credito_retido) else greatest(0, r.valor - r.credito_retido) end), 0) as credito,
          coalesce(sum(least(r.credito_retido, case when r.situacao = 'confirmado' then r.excedente else r.valor end)), 0) as retido,
          coalesce(sum(r.valor) filter (where r.talvez_igual_a is not null), 0) as espera
        from recebimento r join cliente k on k.escritorio_id = r.escritorio_id and k.id = r.cliente_id
        where r.arquivado_em is null and ((r.situacao = 'confirmado' and r.excedente > 0) or r.situacao = 'nao_localizado')
          ${e.cliente_id ? tx`and r.cliente_id = ${e.cliente_id}` : tx``} ${e.cursor ? tx`and r.cliente_id > ${e.cursor}` : tx``}
        group by r.cliente_id, k.nome order by r.cliente_id limit ${e.limite + 1}`
      const de = e.cliente_id ? await tx`select id, cobranca_id, sugestao_cobranca_id, situacao, valor, excedente, credito_retido, cliente_id, pago_em, talvez_igual_a from recebimento where cliente_id = ${e.cliente_id} and arquivado_em is null and ((situacao = 'confirmado' and excedente > 0) or situacao = 'nao_localizado') order by pago_em, id limit 200` : null
      const itens = ls.slice(0, e.limite).map((r) => ({ cliente_id: r.cliente_id, cliente: r.nome, credito_centavos: deReais(r.credito), esperando_resposta_centavos: deReais(r.espera), retido_centavos: deReais(r.retido), ...BRL, ...(de ? { recebimentos: de.map((x) => ({ id: x.id, cobranca_id: x.cobranca_id ?? x.sugestao_cobranca_id, valor_centavos: deReais(x.situacao === 'confirmado' ? x.excedente : x.valor), pago_em: dia(x.pago_em), espera_resposta: !!x.talvez_igual_a, retido_centavos: retidoDe(x), separar_antes: x.situacao === 'confirmado' })) } : {}) }))
      return { itens, proximo: ls.length > e.limite ? itens.at(-1)!.cliente_id : null }
    }),
    ler('conta_pagar.listar', 'Contas a pagar do escritório, mais novas primeiro.', z.object({ situacao: z.enum(['capturada', 'classificada', 'aguardando_aprovacao', 'aprovada', 'agendada', 'paga', 'contestada', 'cancelada']).optional(), competencia: Comp.optional(), vence_ate: Data.optional(), ...pagina }).strict(), async (tx, e) => {
      const c = lerCursor(e.cursor)
      const ls = await tx`select *, criado_em::text as _quando from conta_pagar where titular_tipo = 'escritorio' and arquivado_em is null ${e.situacao ? tx`and situacao = ${e.situacao}` : tx``} ${e.competencia ? tx`and competencia = ${e.competencia}` : tx``} ${e.vence_ate ? tx`and vencimento <= ${e.vence_ate}` : tx``} ${c ? tx`and (criado_em, id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``} order by criado_em desc, id desc limit ${e.limite + 1}`
      return fatiar(ls, e.limite, (x) => ({ id: x.id, fornecedor: x.fornecedor, valor_centavos: deReais(x.valor), ...BRL, vencimento: dia(x.vencimento), competencia: x.competencia, categoria: x.categoria, centro_custo_id: x.centro_custo_id, situacao: x.situacao, alerta: x.alerta, competencia_fechada: x.competencia_fechada, aprovador: x.aprovador_nome, falta_segunda: !!x.primeiro_aprovador_id && x.situacao === 'aguardando_aprovacao' }))
    }),
    ler('lancamento.listar', 'Movimentos do extrato do escritório, com a sugestão de conciliação.', z.object({ situacao: z.enum(['nao_conciliado', 'sugerido', 'conciliado', 'transferencia', 'ignorado']).optional(), conta_id: Id.optional(), ...pagina }).strict(), async (tx, e) => {
      const c = lerCursor(e.cursor)
      const ls = await tx`select *, criado_em::text as _quando from lancamento where titular_tipo = 'escritorio' and arquivado_em is null ${e.situacao ? tx`and situacao = ${e.situacao}` : tx``} ${e.conta_id ? tx`and conta_id = ${e.conta_id}` : tx``} ${c ? tx`and (criado_em, id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``} order by criado_em desc, id desc limit ${e.limite + 1}`
      return fatiar(ls, e.limite, (l) => ({ id: l.id, conta_id: l.conta_id, data: dia(l.data), valor_centavos: deReais(l.valor), ...BRL, descricao: l.descricao_extrato, situacao: l.situacao, vinculo: l.vinculo, categoria: l.categoria, sugestao: l.sugestao, confianca: l.confianca, divergencia: l.divergencia }))
    }),
    ler('contrato_honorarios.listar', 'Contratos de honorários com o valor que vale na competência.', z.object({ cliente_id: Id.optional(), situacao: z.enum(['aguardando_assinatura', 'ativo', 'suspenso', 'encerrado', 'cancelado']).optional(), competencia: Comp.optional(), ...pagina }).strict(), async (tx, e) => {
      const c = lerCursor(e.cursor)
      const comp = e.competencia ?? hoje().slice(0, 7)
      const ls = await tx`
        select k.*, k.criado_em::text as _quando, cl.nome as cliente, (select coalesce(sum(i.valor), 0) from item_contrato i where i.escritorio_id = k.escritorio_id and i.contrato_id = k.id and i.arquivado_em is null and i.vigente_de <= ${comp} and (i.vigente_ate is null or i.vigente_ate > ${comp})) as mensal
        from contrato_honorarios k join cliente cl on cl.escritorio_id = k.escritorio_id and cl.id = k.cliente_id
        where k.arquivado_em is null ${e.cliente_id ? tx`and k.cliente_id = ${e.cliente_id}` : tx``} ${e.situacao ? tx`and k.situacao = ${e.situacao}` : tx``} ${c ? tx`and (k.criado_em, k.id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``} order by k.criado_em desc, k.id desc limit ${e.limite + 1}`
      return fatiar(ls, e.limite, (k) => ({ id: k.id, numero: k.numero, cliente_id: k.cliente_id, cliente: k.cliente, versao: k.versao, situacao: k.situacao, dia_vencimento: k.dia_vencimento, meio: k.meio_pagamento, indice: k.indice, faixa_estourada: k.faixa_estourada, mensal_centavos: deReais(k.mensal), competencia: comp, ...BRL }))
    }),
    ler('conexao_cobranca.listar', 'Conexões com o provedor de cobrança e o caminho do webhook de cada uma.', z.object({}).strict(), async (tx) =>
      (await tx`select * from conexao_cobranca where arquivado_em is null order by criado_em limit 50`).map((c) => ({ id: c.id, provedor: c.provedor, nome: c.nome, ambiente: c.ambiente, situacao: c.situacao, conta_bancaria_id: c.conta_bancaria_id, credencial_ligada: !!c.conexao_ref, segredo_ligado: !!c.webhook_segredo_hash, webhook_caminho: `/v1/webhooks/cobranca/${c.webhook_endereco}` })), { permissao: 'conta_bancaria.conectar', mcp: false }),

    /* ---------- Contrato e cobrança: conferências ---------- */
    ler('contrato.honorario_na_competencia', 'Quanto o contrato de um cliente manda cobrar numa competência, linha a linha.', z.object({ cliente_id: Id, competencia: Comp }).strict(), async (tx, e) => {
      const [f] = await faturasDaCompetencia(tx, e.competencia, [e.cliente_id])
      return f ? { contrato_id: f.contrato.id, numero: f.contrato.numero, competencia: e.competencia, linhas: f.linhas.map((l) => ({ tipo: l.tipo, descricao: l.descricao, valor_centavos: deReais(l.valor) })), total_centavos: f.total, ...BRL, vencimento: f.vencimento, problema: f.problema, aviso: f.aviso } : { contrato_id: null, competencia: e.competencia, linhas: [], total_centavos: 0, ...BRL, problema: 'O cliente não tem contrato valendo nesta competência.' }
    }),
    ler('contrato.conferir_cobranca', 'Compara o que foi cobrado com o que o contrato manda, por cliente, numa competência.', z.object({ competencia: Comp }).strict(), async (tx, e) => {
      const fs = await tx`select k.id, k.cliente_id, c.nome, k.politica_13o, k.decimo_na_entrada, (select min(x.vigente_de) from contrato_honorarios x where x.escritorio_id = k.escritorio_id and x.cliente_id = k.cliente_id and x.situacao in ('ativo','suspenso','encerrado') and x.arquivado_em is null) as vigente_de from contrato_honorarios k join cliente c on c.escritorio_id = k.escritorio_id and c.id = k.cliente_id where (k.situacao = 'ativo' or (k.situacao = 'encerrado' and k.vigente_ate > ${e.competencia})) and k.vigente_de <= ${e.competencia} and k.arquivado_em is null order by c.nome limit 5000`
      const itens = await tx`select * from item_contrato where contrato_id = any(${fs.map((f) => f.id)}) and arquivado_em is null`
      const cobradas = await tx`select id, cliente_id, linhas from cobranca where competencia = ${e.competencia} and situacao not in ('cancelada','substituida','rascunho','aguardando_aprovacao')`
      const porContrato = agrupar(itens, 'contrato_id')
      const porCliente = agrupar(cobradas, 'cliente_id')
      const comparados = fs.map((f) => {
        const devido = montarFatura({ competencia: e.competencia, itens: (porContrato.get(f.id) ?? []) as never, politica_13o: f.politica_13o, entrada: { vigente_de: f.vigente_de, regra: f.decimo_na_entrada }, avulsos: [], despesas: [] }).total
        const cobrado = totalDasLinhas((porCliente.get(f.cliente_id) ?? []).flatMap((c) => (c.linhas as Linha[]).filter((l) => l.tipo === 'item' || l.tipo === 'decimo')))
        return { cliente_id: f.cliente_id, cliente: f.nome, contrato_centavos: devido, cobrado_centavos: cobrado, diferenca_centavos: cobrado - devido }
      })
      const diferentes = comparados.filter((c) => c.diferenca_centavos !== 0)
      return { competencia: e.competencia, ...BRL, conferidos: comparados.length, diferentes: diferentes.slice(0, 500), diferentes_total: diferentes.length }
    }),
    ler('despesa.listar_pendentes', 'Reembolsos que ainda não voltaram: adiantados pelo escritório e ainda não pagos pelo cliente.', z.object({ cliente_id: Id.optional(), ...pagina }).strict(), async (tx, e) => {
      const c = lerCursor(e.cursor)
      const f = tx`situacao in ('registrada','conferida','na_fatura') and arquivado_em is null ${e.cliente_id ? tx`and cliente_id = ${e.cliente_id}` : tx``}`
      const ls = await tx`select *, criado_em::text as _quando from despesa_adiantada where ${f} ${c ? tx`and (criado_em, id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``} order by criado_em desc, id desc limit ${e.limite + 1}`
      const [t] = await tx`select coalesce(sum(valor), 0) as v from despesa_adiantada where ${f}`
      return { ...fatiar(ls, e.limite, (d) => ({ id: d.id, cliente_id: d.cliente_id, descricao: d.descricao, valor_centavos: deReais(d.valor), pago_em: dia(d.pago_em), situacao: d.situacao, tem_comprovante: !!d.comprovante, cobranca_id: d.cobranca_id })), total_centavos: deReais(t!.v), ...BRL }
    }),
    ler('repasse_custo.listar', 'Custos variáveis por cliente e a decisão de cada um (absorver ou repassar).', z.object({ competencia: Comp.optional(), decisao: z.enum(['pendente', 'absorver', 'repassar']).optional(), ...pagina }).strict(), async (tx, e) => {
      const c = lerCursor(e.cursor)
      const ls = await tx`select *, criado_em::text as _quando from repasse_custo where arquivado_em is null ${e.competencia ? tx`and competencia = ${e.competencia}` : tx``} ${e.decisao ? tx`and decisao = ${e.decisao}` : tx``} ${c ? tx`and (criado_em, id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``} order by criado_em desc, id desc limit ${e.limite + 1}`
      return fatiar(ls, e.limite, (r) => ({ id: r.id, cliente_id: r.cliente_id, competencia: r.competencia, origem: r.origem, descricao: r.descricao, valor_centavos: centavos(r.valor_centavos), ...BRL, decisao: r.decisao, avulso_id: r.avulso_id }))
    }),
    ler('cobranca.simular_acordo', 'Simula um acordo sem gravar: saldo, encargos, desconto e quem precisa aprovar.', z.object({ cobranca_id: Id, parcelas: z.number().int().min(1).max(36), desconto_pct: z.number().min(0).max(100).default(0), cobrar_encargos: z.boolean().default(true) }).strict(), async (tx, e) => {
      const [c] = await tx`select * from cobranca where id = ${e.cobranca_id} and situacao in ('emitida','paga_parcial','em_acordo') and sucessora_id is null`
      if (!c) throw new ErroRegra('NAO_ENCONTRADO', 'Não encontrei uma cobrança em aberto com este id.', 'cobranca_id')
      const [p] = await tx`select * from politica_financeira where arquivado_em is null limit 1`
      const ps = await tx`select * from parcela where cobranca_id = ${c.id} and situacao = 'aberta'`
      const abertas = ps.length ? ps.map((x) => ({ falta: deReais(x.valor) - deReais(x.valor_pago), v: dia(x.vencimento) })) : [{ falta: deReais(c.valor) - deReais(c.valor_pago), v: dia(c.vencimento) }]
      const saldo = somar(abertas.map((x) => x.falta))
      const devidos = somar(abertas.map((x) => encargos(x.falta, x.v, hoje(), { juros_mes: Number(p!.juros_mes), multa: Number(p!.multa) }).total))
      const enc = e.cobrar_encargos ? devidos : 0
      const desconto = percentual(saldo + enc, e.desconto_pct)
      // A mesma conta do pedido: o que já se descontou desta dívida e o que o cliente teve em doze meses.
      const cobrancas = await tx`select id, origem, situacao, linhas, extras from cobranca where cliente_id = ${c.cliente_id} and origem = 'acordo'`
      const aditivos = await tx`select a.situacao, a.extras from aditivo a join contrato_honorarios k on k.escritorio_id = a.escritorio_id and k.id = a.contrato_id where k.cliente_id = ${c.cliente_id}`
      const jaDado = descontosDoCliente({ aditivos: [...aditivos], cobrancas: [...cobrancas], desde: `${somarMeses(hoje().slice(0, 7), -MESES_DO_ACUMULADO)}${hoje().slice(7)}` })
      const antes = descontosDaDivida(c, (id) => cobrancas.find((x) => x.id === id))
      const maximo = Number(p!.acordo_desconto_max)
      const acima = passaDoLimite({ desconto: desconto + devidos - enc, base: saldo + devidos, antes: jaDado, maximo }) || (antes?.desconto ?? 0) + desconto > percentual(antes?.divida ?? saldo + enc, maximo) || e.parcelas > Number(p!.acordo_parcelas_max)
      return { saldo_centavos: saldo, encargos_centavos: enc, desconto_centavos: desconto, total_centavos: saldo + enc - desconto, parcelas: e.parcelas, ...BRL, desconto_em_doze_meses_pct: Math.round(jaDado * 10) / 10, quem_aprova: acima ? 'administrador' : 'financeiro', outra_pessoa: desconto > 0 || devidos > enc }
    }),

    /* ---------- Gestão ---------- */
    ler('financeiro.conferir_alcada', 'Diz se a equipe de agora consegue cumprir a alçada configurada de contas a pagar, e o que falta.', z.object({}).strict(), async (tx) => {
      const [p] = await tx`select limite_gestor, limite_dois_aprovadores, segregacao_contas_pagar from politica_financeira where arquivado_em is null limit 1`
      if (!p) throw new ErroRegra('REGRA_DE_NEGOCIO', 'O escritório ainda não tem política financeira: configure o Financeiro.')
      const quem = await aprovadoresSql(tx)
      const o = { limite_gestor: deReais(p.limite_gestor), limite_dois: deReais(p.limite_dois_aprovadores), segregacao: p.segregacao_contas_pagar !== false, aprovadores: quem }
      const avisos = alcadaQueFalta(o)
      return { cumprida: !avisos.some((a) => a.impede), avisos: avisos.map((a) => ({ acima_de_centavos: a.acima_de, impede: a.impede, mensagem: a.mensagem })), administradores: quem.filter((a) => a.papel === 'administrador').length, gestores: quem.filter((a) => a.papel === 'gestor').length, limite_gestor_centavos: o.limite_gestor, limite_dois_aprovadores_centavos: o.limite_dois, ...BRL }
    }),
    ler('inadimplencia.apurar', 'Quanto está vencido, por faixa de atraso e por cliente (os maiores).', z.object({ maiores: z.number().int().min(1).max(100).default(20) }).strict(), async (tx, e) => {
      const hj = hoje()
      // O que venceu em dia sem banco só atrasa depois do primeiro dia útil.
      const d = atrasadoAntesDe(hj)
      const abertas = tx`(select c.cliente_id, c.id, coalesce(p.vencimento, c.vencimento) as v, round((coalesce(p.valor - p.valor_pago, c.valor - c.valor_pago)) * 100) as f from cobranca c left join parcela p on p.escritorio_id = c.escritorio_id and p.cobranca_id = c.id and p.situacao = 'aberta' where c.situacao in ('emitida','paga_parcial','em_acordo') and c.sucessora_id is null) x`
      const [t] = await tx`select coalesce(sum(f), 0) as aberto, coalesce(sum(f) filter (where v < ${d}), 0) as vencido,
        coalesce(sum(f) filter (where v < ${d} and v >= ${d}::date - 30), 0) as ate30, coalesce(sum(f) filter (where v < ${d}::date - 30 and v >= ${d}::date - 60), 0) as ate60, coalesce(sum(f) filter (where v < ${d}::date - 60 and v >= ${d}::date - 90), 0) as ate90, coalesce(sum(f) filter (where v < ${d}::date - 90), 0) as mais90 from ${abertas}`
      const cs = await tx`select x.cliente_id, k.nome, sum(f) as f, min(v) as desde, count(distinct x.id)::int as n from ${abertas} join cliente k on k.id = x.cliente_id where v < ${d} group by 1, 2 order by 3 desc, 1 limit ${e.maiores}`
      return { ...BRL, aberto_centavos: centavos(t!.aberto), vencido_centavos: centavos(t!.vencido), faixas: { ate_30: centavos(t!.ate30), de_31_a_60: centavos(t!.ate60), de_61_a_90: centavos(t!.ate90), mais_de_90: centavos(t!.mais90) }, clientes: cs.map((c) => ({ cliente_id: c.cliente_id, cliente: c.nome, vencido_centavos: centavos(c.f), desde: dia(c.desde), cobrancas: c.n })) }
    }),
    ler('caixa.projetar', 'Fluxo de caixa por semana (13 semanas): contas a receber e a pagar já conhecidas e os contratos dos próximos meses, com o cenário escolhido.', z.object({ cenario_id: Id.optional() }).strict(), async (tx, e) => {
      const d = hoje()
      const fim = somarDias(d, 90)
      const [cen] = e.cenario_id ? await tx`select * from cenario_caixa where id = ${e.cenario_id}` : []
      if (e.cenario_id && !cen) throw new ErroRegra('NAO_ENCONTRADO', 'Não encontrei este cenário.', 'cenario_id')
      const [s] = await tx`select coalesce(sum(saldo), 0) as v, min(saldo_em) as em from conta_bancaria where titular_tipo = 'escritorio' and situacao <> 'inativa' and tipo <> 'cartao' and arquivado_em is null`
      const entra = await tx`select greatest(coalesce(p.vencimento, c.vencimento), ${d}::date) as v, sum(round((coalesce(p.valor - p.valor_pago, c.valor - c.valor_pago)) * 100)) as f from cobranca c left join parcela p on p.escritorio_id = c.escritorio_id and p.cobranca_id = c.id and p.situacao = 'aberta' where c.situacao in ('emitida','paga_parcial','em_acordo') and c.sucessora_id is null and coalesce(p.vencimento, c.vencimento) <= ${fim} group by 1`
      const sai = await tx`select greatest(vencimento, ${d}::date) as v, sum(round(valor * 100)) as f from conta_pagar where titular_tipo = 'escritorio' and situacao in ('capturada','classificada','aguardando_aprovacao','aprovada','agendada') and vencimento <= ${fim} group by 1`
      const previstas: { v: string; f: number }[] = []
      for (let i = 0; i < 4; i++) for (const f of await faturasDaCompetencia(tx, somarMeses(d.slice(0, 7), i))) if (!f.problema && f.vencimento > d && f.vencimento <= fim) previstas.push({ v: f.vencimento, f: f.total })
      const ajuste = (c: number, pct: unknown) => c + percentual(c, Number(pct ?? 0))
      let saldo = deReais(s!.v)
      const semanas = Array.from({ length: 13 }, (_, i) => {
        const de = somarDias(d, i * 7)
        const ate = somarDias(de, 6)
        const na = (ls: readonly L[]) => ls.filter((l) => dia(l.v) >= de && dia(l.v) <= ate).reduce((t, l) => t + centavos(l.f), 0)
        const entradas = ajuste(na(entra) + na(previstas), cen?.ajuste_entradas)
        const saidas = ajuste(na(sai), cen?.ajuste_saidas)
        saldo += entradas - saidas
        return { de, ate, entradas_centavos: entradas, saidas_centavos: saidas, saldo_centavos: saldo }
      })
      return { ...BRL, saldo_inicial_centavos: deReais(s!.v), saldo_de: s!.em, cenario: cen ? { id: cen.id, nome: cen.nome } : null, semanas, aviso: 'As saídas são só as contas já lançadas: folha e tributos futuros entram quando forem capturados.' }
    }),
    ler('resultado.apurar', 'Resultado gerencial de uma competência: receita por setor, gastos por natureza, recebido no caixa. Mês fechado devolve o retrato do fechamento.', z.object({ competencia: Comp }).strict(), async (tx, e, ctx) => {
      return paraQuemLe(tx, ctx, await resultadoDe(tx, ctx.escritorio_id, e.competencia))
    }),
    ler('fechamento.conferir', 'O que falta para fechar uma competência: pagamentos que esperam resposta, deste mês ou de anterior, e contas a pagar de mês já fechado à espera de uma pessoa (impedem); e lançamentos sem conciliar (dá para aceitar com motivo).', z.object({ competencia: Comp }).strict(), async (tx, e) => {
      const [f] = await tx`select situacao from fechamento_financeiro where competencia = ${e.competencia} order by criado_em desc limit 1`
      const [n] = await tx`
        select (select count(*)::int from recebimento where a_confirmar_em <= ${e.competencia}) as a_confirmar,
               (select count(*)::int from lancamento where titular_tipo = 'escritorio' and situacao in ('nao_conciliado','sugerido') and arquivado_em is null and data >= ${`${e.competencia}-01`} and data < ${`${somarMeses(e.competencia, 1)}-01`}) as sem_conciliar`
      const rs = await tx`select r.id, r.cliente_id, coalesce(k.nome, r.pagador) as cliente, r.valor, r.pago_em, r.talvez_igual_a, r.extras->>'duvida_desde' as desde from recebimento r left join cliente k on k.escritorio_id = r.escritorio_id and k.id = r.cliente_id where r.a_confirmar_em <= ${e.competencia} order by r.pago_em, r.id limit 50`
      const cs = await tx`select id, fornecedor, valor, vencimento, situacao, competencia_fechada, count(*) over ()::int as total from conta_pagar where titular_tipo = 'escritorio' and competencia = ${e.competencia} and competencia_fechada is not null and situacao in ('capturada','contestada') and arquivado_em is null order by vencimento, id limit 50`
      return { competencia: e.competencia, situacao: f?.situacao ?? 'aberto', contas_de_mes_fechado: cs[0]?.total ?? 0, contas_a_decidir: cs.map((c) => ({ conta_id: c.id, fornecedor: c.fornecedor, valor_centavos: deReais(c.valor), ...BRL, vencimento: dia(c.vencimento), situacao: c.situacao, competencia_fechada: c.competencia_fechada })), pagamentos_a_confirmar: n!.a_confirmar, lancamentos_sem_conciliar: n!.sem_conciliar, a_confirmar: rs.map((r) => ({ recebimento_id: r.id, cliente_id: r.cliente_id, cliente: r.cliente, valor_centavos: deReais(r.valor), ...BRL, pago_em: dia(r.pago_em), baixa_manual_id: r.talvez_igual_a, espera_desde: r.desde })) }
    }),
    ler('custo_hora.apurar', 'Custo da hora do mês: gastos que entram no custo ÷ horas produtivas do Timesheet, ao lado do valor em uso.', z.object({ competencia: Comp }).strict(), async (tx, e, ctx) => {
      const r = await resultadoDe(tx, ctx.escritorio_id, e.competencia)
      const t = await custoHoraDoTimesheet(tx, e.competencia)
      const gastos = Number(r.gastos_no_custo_hora_centavos)
      return { competencia: e.competencia, ...BRL, provisorio: r.situacao !== 'fechado', gastos_centavos: gastos, horas_produtivas: t?.horas_produtivas ?? null, apurado_centavos: t?.horas_produtivas ? Math.round(gastos / t.horas_produtivas) : null, em_uso: t ? { competencia: t.competencia, valor_centavos: t.valor_centavos } : null, observacao: t ? null : 'O Timesheet ainda não tem as horas produtivas: não há como apurar.' }
    }),
    ler('rentabilidade.listar', 'Rentabilidade por cliente numa competência, com as duas margens: pelo faturado e pelo recebido.', z.object({ competencia: Comp, limite: Limite, a_partir_de: Id.optional() }).strict(), async (tx, e, ctx) => {
      const ls = await tx`
        with fat as (select b.cliente_id, sum(round((l->>'valor')::numeric * 100)) as c from cobranca b cross join lateral jsonb_array_elements(b.linhas) l where b.competencia = ${e.competencia} and b.situacao not in ('rascunho','aguardando_aprovacao','cancelada','substituida') and coalesce(l->>'tipo', 'item') not in ('reembolso','acordo') group by 1),
        rec as (select b.cliente_id, sum(round((r.valor - r.excedente) * 100)) as c from recebimento r join cobranca b on b.escritorio_id = r.escritorio_id and b.id = r.cobranca_id where b.competencia = ${e.competencia} and r.situacao = 'confirmado' group by 1),
        ts as (select cliente_id, sum(horas) as h, sum(round(horas * custo_hora * 100)) as c, sum(round(variaveis * 100)) as v from fechamento_timesheet where competencia = ${e.competencia} group by 1),
        rep as (select cliente_id, sum(valor_centavos) as c from repasse_custo where competencia = ${e.competencia} and decisao <> 'repassar' group by 1)
        select k.id, k.nome, coalesce(fat.c, 0) as fat, coalesce(rec.c, 0) as rec, ts.h, ts.c as custo, coalesce(ts.v, 0) + coalesce(rep.c, 0) as var
        from cliente k left join fat on fat.cliente_id = k.id left join rec on rec.cliente_id = k.id left join ts on ts.cliente_id = k.id left join rep on rep.cliente_id = k.id
        where (fat.c is not null or ts.h is not null) ${e.a_partir_de ? tx`and k.id > ${e.a_partir_de}` : tx``} order by k.id limit ${e.limite + 1}`
      const pct = (m: number, base: number) => (base > 0 ? Math.round((m / base) * 1000) / 10 : null)
      const itens = ls.slice(0, e.limite).map((l) => {
        const custo = l.custo == null ? null : centavos(l.custo) + centavos(l.var)
        const m = (v: number) => (custo == null ? null : { margem_centavos: v - custo, margem_pct: pct(v - custo, v) })
        return { cliente_id: l.id, cliente: l.nome, faturado_centavos: centavos(l.fat), recebido_centavos: centavos(l.rec), ...(veTudo(ctx) ? { horas: l.h == null ? null : Number(l.h) } : {}), custo_centavos: custo, pelo_faturado: m(centavos(l.fat)), pelo_recebido: m(centavos(l.rec)) }
      })
      return { competencia: e.competencia, ...BRL, itens, proximo: ls.length > e.limite ? itens.at(-1)!.cliente_id : null, observacao: 'Cliente sem horas fechadas no Timesheet aparece sem margem.' }
    }),
    ler('orcamento.comparar', 'Orçado e realizado de uma competência, por categoria.', z.object({ competencia: Comp }).strict(), async (tx, e, ctx) => {
      const [n] = await tx`select count(*)::int as n from fechamento_financeiro where situacao = 'fechado'`
      const [o] = await tx`select id, versao from orcamento where ano = ${Number(e.competencia.slice(0, 4))} and situacao = 'aprovado' order by versao desc limit 1`
      if (n!.n < MESES_PARA_COMPARAR || !o) return { competencia: e.competencia, disponivel: false, motivo: n!.n < MESES_PARA_COMPARAR ? `Ainda não há dados suficientes para ativar: são ${MESES_PARA_COMPARAR} meses fechados, e há ${n!.n}.` : 'Não há orçamento aprovado para o ano.' }
      const r = await paraQuemLe(tx, ctx, await resultadoDe(tx, ctx.escritorio_id, e.competencia))
      const nome = await nomeVisivel(tx, ctx)
      const orcado = await tx`select categoria, sum(valor_centavos) as c from orcamento_linha where orcamento_id = ${o.id} and competencia = ${e.competencia} group by 1`
      const feito = r.por_categoria as Record<string, number>
      const mapa = new Map<string, number>()
      for (const x of orcado) {
        const k = nome(x.categoria as string)
        if (k) mapa.set(k, (mapa.get(k) ?? 0) + centavos(x.c))
      }
      return { competencia: e.competencia, disponivel: true, versao: o.versao, provisorio: r.situacao !== 'fechado', ...BRL, linhas: [...new Set([...mapa.keys(), ...Object.keys(feito)])].sort().map((k) => ({ categoria: k, orcado_centavos: mapa.get(k) ?? 0, realizado_centavos: feito[k] ?? 0, diferenca_centavos: (feito[k] ?? 0) - (mapa.get(k) ?? 0) })) }
    }),
    ler('lote_faturamento.obter', 'Um lote de faturamento com os clientes incluídos e as exceções.', z.object({ lote_id: Id, situacao: z.enum(['incluido', 'excecao', 'emitido']).optional(), ...pagina }).strict(), async (tx, e) => {
      const [l] = await tx`select * from lote_faturamento where id = ${e.lote_id}`
      if (!l) throw new ErroRegra('NAO_ENCONTRADO', 'Não encontrei este lote.', 'lote_id')
      const c = lerCursor(e.cursor)
      // Antes de aprovado, a data é a que sairia hoje, e não a do dia em que o lote foi preparado: é a mesma conta do cartão e da emissão.
      const ls = await tx`select i.*, i.criado_em::text as _quando, k.nome as cliente from lote_item i join cliente k on k.escritorio_id = i.escritorio_id and k.id = i.cliente_id where i.lote_id = ${l.id} ${e.situacao ? tx`and i.situacao = ${e.situacao}` : tx``} ${c ? tx`and (i.criado_em, i.id) < (${c[0]}::text::timestamptz, ${c[1]})` : tx``} order by i.criado_em desc, i.id desc limit ${e.limite + 1}`
      return { id: l.id, competencia: l.competencia, situacao: l.situacao, quantidade: l.quantidade, total_centavos: deReais(l.total), ...BRL, ...fatiar(ls, e.limite, (i) => ({ id: i.id, cliente_id: i.cliente_id, cliente: i.cliente, valor_centavos: centavos(i.valor_centavos), vencimento: i.vencimento && l.situacao === 'preparado' && i.situacao === 'incluido' ? comPrazo(dia(i.vencimento)) : semData(i.vencimento), situacao: i.situacao, motivo: i.motivo, cobranca_id: i.cobranca_id, linhas: (i.linhas as Linha[]).map((x) => ({ tipo: x.tipo, descricao: x.descricao, valor_centavos: deReais(x.valor) })) })) }
    }),

    /* ---------- Preparar (rascunho, sem efeito fora) ---------- */
    ler('faturamento.preparar_lote', 'Monta (ou refaz) o lote do mês: uma fatura por cliente, com itens, 13º, avulsos aceitos e reembolsos. Não emite nada.', z.object({ competencia: Comp }).strict(), async (tx, e, ctx) => {
      const [fechado] = await tx`select 1 from fechamento_financeiro where competencia = ${e.competencia} and situacao = 'fechado'`
      if (fechado) throw new ErroRegra('COMPETENCIA_FECHADA', `A competência ${e.competencia} está fechada.`, 'competencia')
      await tx`select pg_advisory_xact_lock(hashtextextended(${`lote|${ctx.escritorio_id}|${e.competencia}`}, 0))`
      const [antes] = await tx`select * from lote_faturamento where competencia = ${e.competencia} and arquivado_em is null order by criado_em desc limit 1 for update`
      if (antes?.situacao === 'aprovado') throw new ErroRegra('REGRA_DE_NEGOCIO', 'O lote deste mês foi aprovado e está sendo emitido: espere terminar.')
      const fs = await faturasDaCompetencia(tx, e.competencia)
      const semContrato = await tx`select c.id from cliente c where c.estado_ciclo = 'ativo' and c.arquivado_em is null and not exists (select 1 from contrato_honorarios k where k.escritorio_id = c.escritorio_id and k.cliente_id = c.id and k.situacao = 'ativo') order by c.nome limit 5000`
      const refaz = antes?.situacao === 'preparado'
      const lote_id = refaz ? (antes.id as string) : novoId('lf')
      const itens: L[] = fs.map((f) => {
        // Vencimento apertado (lote preparado tarde) vai para dali a cinco dias, e a linha diz isso.
        const vencimento = comPrazo(f.vencimento)
        const atrasado = vencimento !== f.vencimento
        return { id: novoId('li'), lote_id, cliente_id: f.contrato.cliente_id, contrato_id: f.contrato.id, vencimento, meio: f.contrato.meio_pagamento, linhas: f.linhas, valor_centavos: Math.max(0, f.total), situacao: f.problema ? 'excecao' : 'incluido', motivo: f.problema ?? ([f.aviso, atrasado ? `Vencimento ajustado: o dia ${f.contrato.dia_vencimento} ficou perto demais.` : null].filter(Boolean).join(' ') || null), extras: { hash: f.hash, ...(f.aviso && !f.problema ? { aviso: f.aviso } : {}) } }
      })
      for (const c of semContrato) itens.push({ id: novoId('li'), lote_id, cliente_id: c.id, linhas: [], valor_centavos: 0, situacao: 'excecao', motivo: 'Cliente ativo sem contrato de honorários.' })
      const dentro = itens.filter((i) => i.situacao === 'incluido')
      const total = somar(dentro.map((i) => i.valor_centavos as number))
      const tipo = (t: string) => dentro.reduce((s, i) => s + (i.linhas as Linha[]).filter((l) => l.tipo === t).length, 0)
      const excecoes = itens.filter((i) => i.situacao === 'excecao').slice(0, 200).map((i) => ({ cliente_id: i.cliente_id, motivo: i.motivo }))
      const mudancas = fs.filter((f) => f.contrato.faixa_estourada).slice(0, 200).map((f) => ({ cliente_id: f.contrato.cliente_id, texto: f.contrato.faixa_estourada }))
      const campos = { situacao: 'preparado', quantidade: dentro.length, total: paraReais(total), decimos: tipo('decimo'), avulsos: tipo('avulso'), excecoes: tx.json(excecoes as never), mudancas: tx.json(mudancas as never), agregado: tx.json({ reembolsos: tipo('reembolso'), preparado_em: new Date().toISOString() } as never) }
      if (refaz) {
        // A linha do lote muda sempre: um cartão aberto sobre a versão anterior deixa de valer.
        await tx`update lote_faturamento set ${tx(campos as never)} where id = ${lote_id}`
        for (const i of itens) {
          await tx`insert into lote_item ${tx({ escritorio_id: ctx.escritorio_id, contrato_id: null, vencimento: null, meio: null, ...i, linhas: tx.json(i.linhas as never), extras: i.extras ? tx.json(i.extras as never) : null } as never)}
            on conflict (escritorio_id, lote_id, cliente_id) do update set contrato_id = excluded.contrato_id, vencimento = excluded.vencimento, meio = excluded.meio, linhas = excluded.linhas, valor_centavos = excluded.valor_centavos, situacao = excluded.situacao, motivo = excluded.motivo, extras = excluded.extras`
        }
        await tx`update lote_item set situacao = 'excecao', motivo = 'Saiu do lote: o contrato não vale mais neste mês.', valor_centavos = 0, linhas = '[]' where lote_id = ${lote_id} and not (cliente_id = any(${itens.map((i) => i.cliente_id as string)}))`
      } else {
        await tx`insert into lote_faturamento ${tx({ escritorio_id: ctx.escritorio_id, id: lote_id, competencia: e.competencia, ...campos } as never)}`
        await inserir(tx, ctx.escritorio_id, 'lote_item', itens.map((i) => ({ contrato_id: null, vencimento: null, meio: null, extras: null, ...i })))
      }
      await b.eventos.gravar(tx, ctx, { nome: 'faturamento.preparar_lote', ferramenta: 'faturamento.preparar_lote', nivel: 'rascunhar', resultado: 'ok', setor: SETOR, resultado_ref: lote_id, texto: `Lote de ${e.competencia} ${refaz ? 'refeito' : 'preparado'}: ${dentro.length} clientes, ${emReais(total)}, ${itens.length - dentro.length} exceções`, argumentos_resumo: { quantidade: dentro.length, total_centavos: total } })
      return { lote_id, competencia: e.competencia, quantidade: dentro.length, total_centavos: total, ...BRL, avisos: fs.filter((f) => f.aviso && !f.problema).slice(0, 200).map((f) => ({ cliente_id: f.contrato.cliente_id, texto: f.aviso })), excecoes: itens.length - dentro.length, mudancas: mudancas.length }
    }, { permissao: 'faturamento.preparar_lote', nivel: 'rascunhar' }),
    ler('extrato.importar', 'Importa um extrato OFX do escritório: não repete movimento e sugere o par de cada um.', z.object({ conta_id: Id, ofx: z.string().min(50).max(900_000) }).strict(), (tx, e, ctx) => importarExtrato(tx, b.eventos, ctx, e), { permissao: 'conciliacao.confirmar', nivel: 'executar', mcp: false }),
  ]
}

/** O mês fechado diz sempre o mesmo número: o do retrato gravado no fechamento. */
async function resultadoDe(tx: Tx, esc: string, competencia: string): Promise<L> {
  const [f] = await tx`select situacao, retrato, fechado_em from fechamento_financeiro where competencia = ${competencia} order by criado_em desc limit 1`
  if (f?.situacao === 'fechado' && f.retrato) return { ...f.retrato, situacao: 'fechado', fechado_em: f.fechado_em }
  const [r] = await tx`select public.financeiro_resultado(${esc}, ${competencia}) as r`
  return { ...r!.r, situacao: f?.situacao ?? 'aberto' }
}

/** O Gestor do Financeiro lê o Resultado, mas não a remuneração de cada um nem a distribuição (09, 10.6). */
const veTudo = (ctx: ContextoExec) => ctx.ator.tipo === 'pessoa' && ctx.ator.perfil.papel === 'administrador'
const PESSOAL = 'Pessoal'
/** O nome com que a categoria aparece para quem lê: `null` é distribuição (não aparece), e o que é pago a pessoas vem somado. */
async function nomeVisivel(tx: Tx, ctx: ContextoExec): Promise<(categoria: string) => string | null> {
  if (veTudo(ctx)) return (c) => c
  const ks = new Map((await tx`select nome, grupo, natureza from categoria_gerencial`).map((k) => [k.nome as string, k]))
  return (c) => {
    const k = ks.get(c)
    if (k?.natureza === 'distribuicao' || /DISTRIBUICAO/.test(normalizar(c))) return null
    return k?.grupo === PESSOAL || /PRO LABORE|SALARIO/.test(normalizar(c)) ? PESSOAL : c
  }
}
async function paraQuemLe(tx: Tx, ctx: ContextoExec, r: L): Promise<L> {
  if (veTudo(ctx)) return r
  const nome = await nomeVisivel(tx, ctx)
  const { gastos_no_custo_hora_centavos: _custo, por_natureza, por_categoria, ...resto } = r
  const { distribuicao: _dist, ...naturezas } = por_natureza as Record<string, number>
  const categorias: Record<string, number> = {}
  for (const [c, v] of Object.entries(por_categoria as Record<string, number>)) {
    const k = nome(c)
    if (k) categorias[k] = (categorias[k] ?? 0) + v
  }
  return { ...resto, por_natureza: naturezas, por_categoria: categorias, observacao: 'Distribuição e remuneração por pessoa só aparecem para o Administrador.' }
}

/**
 * Leitura do Timesheet (trilha E7-A): só estas colunas de `custo_hora` e de `fechamento_timesheet`.
 * Mês aberto lê o vigente. Mês fechado lá não muda mais: o valor sai da fotografia, e as horas
 * produtivas, da definição que existia quando ela foi tirada, porque uma nova pode valer desde
 * mês fechado. Se nenhuma existia (dado importado), a mais antiga.
 */
async function custoHoraDoTimesheet(tx: Tx, competencia: string) {
  const [t] = await tx`
    with foto as (select min(criado_em) as em, max(custo_hora) filter (where pacote = 'contabil') as valor from fechamento_timesheet where competencia = ${competencia}),
    def as (select c.competencia, c.horas_produtivas, c.valor, c.criado_em, f.valor as valor_foto, (f.em is null or c.criado_em <= f.em) as valia from custo_hora c cross join foto f where c.competencia <= ${competencia} and c.arquivado_em is null)
    select competencia, horas_produtivas, coalesce(valor_foto, valor) as valor from def
    order by valia desc, case when valia then competencia end desc, case when valia then criado_em end desc, criado_em limit 1`
  return t ? { competencia: t.competencia as string, horas_produtivas: Number(t.horas_produtivas), valor_centavos: deReais(t.valor) } : null
}

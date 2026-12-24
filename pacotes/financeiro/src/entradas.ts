import { z } from 'zod'
import { DESFECHOS, documentoNormalizado, documentoServe, SERVICOS } from './regras.ts'

/** As entradas das ferramentas de escrita. Dinheiro sempre em centavos inteiros, com a moeda explícita. */
export const Id = z.string().min(1).max(80)
export const Comp = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Competência no formato AAAA-MM.')
export const Data = z.iso.date()
const Motivo = z.string().trim().min(3).max(500)
const Texto = z.string().trim().min(1).max(300)
/** Teto de R$ 10 milhões: erro de digitação não vira cobrança. */
export const Valor = z.number().int().positive().max(1_000_000_000)
const Moeda = z.literal('BRL').default('BRL')
const Meio = z.enum(['boleto', 'pix'])
const Servico = z.enum(SERVICOS)
const Documento = z.string().min(11).max(14).refine(documentoNormalizado, 'CPF ou CNPJ sem pontuação (o CNPJ pode ter letras maiúsculas).').refine(documentoServe, 'CNPJ inválido: o dígito verificador não confere.')
const LinhaCobranca = z.object({ tipo: z.enum(['item', 'avulso']).default('item'), descricao: Texto, valor_centavos: Valor, servico: Servico.optional() }).strict()
const ItemContrato = z.object({ servico: Servico, descricao: Texto, valor_centavos: Valor, tipo_cobranca: z.enum(['fixo', 'por_faixa', 'por_unidade']).default('fixo'), faixa: z.string().max(80).optional() }).strict()
const lista = <T extends z.ZodType>(t: T, max = 100) => z.array(t).max(max)
const o = <T extends z.ZodRawShape>(s: T) => z.object(s).strict()
const Pct = z.number().min(0).max(100)

export const entradas = {
  // Contratos, reajuste, avulsos e despesas
  'contrato.criar': o({ cliente_id: Id, vigente_de: Comp, dia_vencimento: z.number().int().min(1).max(28), meio_pagamento: Meio, indice: z.enum(['IPCA', 'INPC', 'IGP-M', 'salário mínimo', 'sem reajuste']), data_base: z.number().int().min(0).max(12), politica_13o: z.enum(['nenhum', 'dezembro', 'duas_parcelas', 'diluido']), decimo_na_entrada: z.enum(['proporcional', 'integral']).default('integral'), retencoes: lista(z.string().max(20), 10).default([]), itens: lista(ItemContrato, 30).min(1), moeda: Moeda }),
  'contrato.registrar_assinatura': o({ contrato_id: Id, assinatura_ref: Texto }),
  'contrato.aditar': o({ contrato_id: Id, tipo: z.enum(['escopo', 'faixa', 'desconto', 'vencimento']), vigente_de: Comp, resumo: Texto, incluir: lista(ItemContrato, 30).default([]), alterar: lista(o({ item_id: Id, valor_centavos: Valor }), 30).default([]), encerrar_itens: lista(Id, 30).default([]), dia_vencimento: z.number().int().min(1).max(28).optional(), moeda: Moeda }),
  'contrato.enviar_aditivo': o({ aditivo_id: Id }),
  'contrato.registrar_aceite': o({ aditivo_id: Id, aceito: z.boolean(), aceite_ref: Texto }),
  'contrato.encerrar': o({ contrato_id: Id, vigente_ate: Comp, motivo: Motivo }),
  'reajuste.comunicar': o({ contrato_id: Id, percentual: z.number().min(0.01).max(50), vigente_de: Comp, motivo: Motivo.optional() }),
  'reajuste.aplicar': o({ aditivo_id: Id }),
  'avulso.registrar': o({ cliente_id: Id, descricao: Texto, valor_centavos: Valor, moeda: Moeda, atividade_id: Id.optional(), tarefa_id: Id.optional(), aceite_ref: Texto.optional() }),
  'avulso.decidir': o({ avulso_id: Id, decisao: z.enum(['aceito', 'cancelado']), aceite_ref: Texto.optional(), motivo: Motivo.optional() }),
  'despesa.registrar': o({ cliente_id: Id, tipo: Texto, descricao: Texto, valor_centavos: Valor, moeda: Moeda, pago_em: Data, comprovante: Texto.optional() }),
  'despesa.conferir': o({ despesa_id: Id, comprovante: Texto.optional() }),
  'despesa.perdoar': o({ despesa_id: Id, motivo: Motivo }),

  // Faturamento e cobrança
  'faturamento.aprovar_lote': o({ lote_id: Id }),
  'cobranca.criar': o({ cliente_id: Id, competencia: Comp, vencimento: Data, meio: Meio, linhas: lista(LinhaCobranca, 50).default([]), avulso_ids: lista(Id, 50).optional(), despesa_ids: lista(Id, 50).optional(), moeda: Moeda, confirmar_duplicada: Motivo.optional() }),
  'cobranca.cancelar': o({ cobranca_id: Id, motivo: Motivo }),
  'cobranca.substituir': o({ cobranca_id: Id, vencimento: Data, linhas: lista(LinhaCobranca, 50).min(1).optional(), meio: Meio.optional(), motivo: Motivo, moeda: Moeda }),
  'cobranca.segunda_via': o({ cobranca_id: Id, parcela_id: Id.optional(), pagar_em: Data, apesar_do_credito: Motivo.optional().describe('Só quando o cliente tem crédito no escritório: por que emitir sem abater nem devolver.') }),
  'cobranca.propor_acordo': o({ cobranca_id: Id, parcelas: z.number().int().min(1).max(36), primeiro_vencimento: Data, desconto_pct: Pct.default(0), cobrar_encargos: z.boolean().default(true) }),
  'acordo.quebrar': o({ cobranca_id: Id, vencimento: Data, motivo: Motivo }),
  'cobranca.pausar_regua': o({ cobranca_id: Id, ate: Data.nullable(), motivo: Motivo, pausa_id: Id.optional().describe('Ao retomar, qual pausa sai. Sem ela, sai a mais longa que não seja contestação do cliente (essa, só a resposta a ele encerra); as outras continuam.') }),
  'cobranca.contestar': o({ cobranca_id: Id, motivo: Motivo }),
  'cobranca.responder_contestacao': o({ cobranca_id: Id, resposta: z.enum(['aceita', 'recusada']).describe('`recusada`: a cobrança está certa, e a régua volta. `aceita`: o cliente tem razão; na que ainda se cobra, cancele ou substitua antes.'), texto: Motivo.describe('O que o cliente vai ler.') }),
  'cobranca.resolver_lembrete': o({ cobranca_id: Id, passo_id: Id, desfecho: z.enum(['escrito', 'dispensado']).describe('`escrito`: uma pessoa já escreveu ao cliente. `dispensado`: não vai ser escrito, e o motivo é obrigatório.'), motivo: Motivo.optional() }),
  'cobranca.registrar_desfecho': o({ cobranca_id: Id, desfecho: z.enum(DESFECHOS), texto: Motivo.describe('O que o cliente vai ler. Em `nada_a_devolver`, o motivo.') }),
  'cobranca.baixar_perda': o({ cobranca_id: Id, motivo: Motivo }),
  'cobranca.enviar_lembrete': o({ cobranca_id: Id, passo_id: Id, texto: z.string().trim().min(5).max(1500) }),
  'cobranca.resolver_emissao': o({ emissao_id: Id, saiu: z.boolean(), id_externo: z.string().min(1).max(100).optional(), linha_digitavel: z.string().max(80).optional() }),
  'suspensao.aplicar': o({ cobranca_id: Id, medida: z.enum(['aviso_formal', 'pausa_parcial']) }),
  'recebimento.informar': o({ cobranca_id: Id, pago_em: Data, meio: Texto, pagador: Texto, valor_centavos: Valor.optional(), moeda: Moeda, comprovante: Texto.optional() }),
  'recebimento.baixar': o({ cobranca_id: Id, parcela_id: Id.optional(), valor_centavos: Valor, moeda: Moeda, pago_em: Data, meio: Texto, pagador: Texto, comprovante: Texto, entrou_por: z.enum(['provedor', 'fora']).describe('Por onde o dinheiro entrou. `provedor`: pelo boleto ou Pix da cobrança, visto no repasse. `fora`: TED, Pix direto na conta, dinheiro ou cheque.'), confirmar_outro: Motivo.optional() }),
  'recebimento.resolver_duvida': o({ recebimento_id: Id, resposta: z.enum(['mesmo', 'outro']), motivo: Motivo.optional() }),
  'recebimento.trocar_resposta': o({ recebimento_id: Id.describe('O recebimento que ficou com a resposta: a baixa, se foi "mesmo"; o pagamento avisado, se foi "outro".'), resposta: z.enum(['mesmo', 'outro']).describe('A resposta certa.'), motivo: Motivo }),
  'recebimento.decidir_retido': o({ recebimento_id: Id, entrou: z.boolean().describe('O dinheiro entrou mesmo? Verdadeiro: vira crédito do cliente. Falso: sai do caixa.'), motivo: Motivo }),
  'recebimento.vincular': o({ recebimento_id: Id, cobranca_id: Id, parcela_id: Id.optional() }),
  'recebimento.separar_excedente': o({ recebimento_id: Id }),
  'recebimento.estornar': o({ recebimento_id: Id, motivo: Motivo }),
  'nfse.escritorio.emitir': o({ cobranca_id: Id }),
  'nfse.escritorio.cancelar': o({ nota_id: Id, motivo: Motivo }),

  // Contas a pagar e conciliação
  'conta_pagar.capturar': o({ fornecedor: Texto, fornecedor_documento: Documento.optional(), valor_centavos: Valor, moeda: Moeda, vencimento: Data, competencia: Comp, origem: z.enum(['manual', 'email', 'dda', 'recorrente']).default('manual'), categoria: Texto.default('A classificar'), centro_custo_id: Id.optional(), codigo_barras: z.string().regex(/^[\d. ]{44,60}$/).optional(), confirmar_duplicada: Motivo.optional() }),
  'conta_pagar.classificar': o({ conta_id: Id, categoria: Texto, centro_custo_id: Id.optional(), competencia: Comp.optional() }),
  'conta_pagar.aprovar': o({ conta_id: Id }),
  'conta_pagar.baixar': o({ conta_id: Id, pago_em: Data, comprovante: Texto }),
  'conta_pagar.cancelar': o({ conta_id: Id, motivo: Motivo }),
  'conta_pagar.contestar': o({ conta_id: Id, motivo: Motivo }),
  'conciliacao.confirmar': o({ lancamento_id: Id, vinculo: o({ tipo: z.enum(['cobranca', 'conta_pagar', 'transferencia', 'repasse', 'nenhum']).describe('`repasse`: um crédito do provedor que soma vários pagamentos; diga quais em `recebimento_ids`.'), id: Id.optional(), recebimento_ids: lista(Id, 200).min(1).optional() }), mesmo_dinheiro: z.boolean().describe('Só quando já há recebimento deste valor e o extrato não diz de quem é o crédito: true se é o mesmo dinheiro, false se é outro pagamento.').optional(), categoria: Texto.optional(), centro_custo_id: Id.optional() }),
  'conciliacao.desfazer': o({ lancamento_id: Id, motivo: Motivo, mesmo_dinheiro: z.literal(false).describe('Só quando a recusa apontar um crédito sem nome que pode ser o repasse do boleto que fica solto: `false` diz que é outro dinheiro.').optional() }),
  'conciliacao.ajustar': o({ lancamento_id: Id, valor_centavos: z.number().int().min(-1_000_000_000).max(1_000_000_000).refine((v) => v !== 0, 'O ajuste não pode ser zero.'), moeda: Moeda, data: Data, categoria: Texto, motivo: Motivo }),
  'regra_categorizacao.propor': o({ padrao: z.string().trim().min(4).max(120), categoria: Texto, centro_custo_id: Id.optional(), exemplo: Texto.optional() }),
  'regra_categorizacao.aprovar': o({ regra_id: Id, decisao: z.enum(['ativa', 'pausada']) }),

  // Gestão
  'fechamento.fechar': o({ competencia: Comp, aceitar_pendencias: Motivo.optional() }),
  'fechamento.reabrir': o({ competencia: Comp, motivo: Motivo }),
  'financeiro.configurar': o({ juros_mes: z.number().min(0).max(1, 'Juros de mora até 1% ao mês.').optional(), multa: z.number().min(0).max(2, 'Multa até 2%.').optional(), prazo_pago_dias: z.number().int().min(1).max(10).optional(), acordo_desconto_max: Pct.optional(), acordo_parcelas_max: z.number().int().min(1).max(36).optional(), limite_gestor_centavos: Valor.optional(), limite_dois_aprovadores_centavos: Valor.optional(), segregacao_contas_pagar: z.boolean().optional(), aprovar_regua: z.boolean().optional(), envio_nfse: z.enum(['com_a_cobranca', 'apos_liquidacao']).optional(), motivo: Motivo }),
  'conexao_cobranca.configurar': o({ conexao_id: Id.optional(), provedor: z.enum(['asaas', 'efi', 'inter']), nome: Texto, ambiente: z.enum(['teste', 'producao']), situacao: z.enum(['teste_pendente', 'ativa', 'pausada', 'desligada']), conta_bancaria_id: Id.optional(), conexao_ref: Id.optional(), configuracao: z.record(z.string().max(40), z.union([z.string().max(500), z.number(), z.boolean()])).default({}), webhook_segredo_hash: z.string().regex(/^[0-9a-f]{64}$/, 'Mande o SHA-256 do segredo, nunca o segredo.').optional() }),
  'orcamento.salvar': o({ ano: z.number().int().min(2020).max(2100), premissas: z.string().max(2000).optional(), linhas: lista(o({ competencia: Comp, categoria: Texto, centro_custo_id: Id.optional(), valor_centavos: z.number().int().min(0).max(1_000_000_000) }), 600).min(1), moeda: Moeda }),
  'orcamento.aprovar': o({ orcamento_id: Id }),
  'repasse_custo.registrar': o({ cliente_id: Id, competencia: Comp, origem: Texto, descricao: Texto, valor_centavos: Valor, moeda: Moeda }),
  'repasse_custo.decidir': o({ repasse_id: Id, decisao: z.enum(['absorver', 'repassar']), aceite_ref: Texto.optional() }),
  'caixa.salvar_cenario': o({ cenario_id: Id.optional(), nome: Texto, ajuste_entradas_pct: z.number().min(-100).max(500), ajuste_saidas_pct: z.number().min(-100).max(500), premissas: z.string().max(1000).default('') }),
}
export type NomeEscrita = keyof typeof entradas
export type E<N extends NomeEscrita> = z.output<(typeof entradas)[N]>

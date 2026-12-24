import type { FerramentaEscrita } from '@heild/dominio'
import { entradas, type E, type NomeEscrita } from './entradas.ts'
import { cobrancas } from './operacoes/cobranca.ts'
import { contratos } from './operacoes/contratos.ts'
import { gestao } from './operacoes/gestao.ts'
import { pagarContas } from './operacoes/pagar.ts'

/**
 * As ferramentas de escrita do Financeiro. Cada uma é uma operação do executor da B1
 * (idempotência, cartão, versão da linha, evento na cadeia); o que ela pode mora na operação.
 */
const tabela: { [N in NomeEscrita]: [(e: E<N>) => unknown, string] } = {
  'contrato.criar': [contratos.criar, 'Monta o contrato de honorários de um cliente, com itens por serviço. Fica esperando assinatura.'],
  'contrato.registrar_assinatura': [contratos.registrarAssinatura, 'Registra a assinatura e ativa o contrato. Um contrato ativo por cliente.'],
  'contrato.aditar': [contratos.aditar, 'Prepara um aditivo (escopo, faixa, desconto, vencimento). Nunca retroativo.'],
  'contrato.enviar_aditivo': [contratos.enviarAditivo, 'Envia o aditivo para assinatura. Sempre com cartão.'],
  'contrato.registrar_aceite': [contratos.registrarAceite, 'Registra a resposta do cliente ao aditivo; o aceite faz valer.'],
  'contrato.encerrar': [contratos.encerrar, 'Encerra o contrato. Sempre com cartão.'],
  'reajuste.comunicar': [contratos.comunicarReajuste, 'Primeiro passo do reajuste: comunica ao cliente. Fora do aniversário do contrato, ou antes de doze meses do último, pede motivo. Cartão do Administrador.'],
  'reajuste.aplicar': [contratos.aplicarReajuste, 'Segundo passo do reajuste: aplica o que foi comunicado. Cartão do Administrador.'],
  'avulso.registrar': [contratos.registrarAvulso, 'Registra serviço fora do contrato. Só entra na fatura com o aceite do cliente.'],
  'avulso.decidir': [contratos.decidirAvulso, 'Registra o aceite ou cancela o serviço avulso. Cancelar é cartão de outra pessoa.'],
  'despesa.registrar': [contratos.registrarDespesa, 'Registra despesa adiantada pelo escritório para um cliente.'],
  'despesa.conferir': [contratos.conferirDespesa, 'Confere o comprovante da despesa: ela entra na próxima fatura como reembolso.'],
  'despesa.perdoar': [contratos.perdoarDespesa, 'Perdoa a despesa adiantada, com motivo. Cartão de outra pessoa.'],
  'faturamento.aprovar_lote': [gestao.aprovarLote, 'Aprova o lote do mês e manda emitir cobranças e notas. Sempre com cartão.'],
  'cobranca.criar': [cobrancas.criar, 'Cria cobrança avulsa (linhas, avulsos aceitos e reembolsos). Sempre com cartão.'],
  'cobranca.cancelar': [cobrancas.cancelar, 'Cancela cobrança sem pagamento, com motivo. Sempre com cartão.'],
  'cobranca.substituir': [cobrancas.substituir, 'Troca uma cobrança por outra, com motivo. Sempre com cartão.'],
  'cobranca.segunda_via': [cobrancas.segundaVia, 'Emite a 2ª via com multa e juros até a data escolhida.'],
  'cobranca.propor_acordo': [cobrancas.acordo, 'Parcela o saldo. Acima do limite da política, o cartão é do Administrador.'],
  'acordo.quebrar': [cobrancas.quebrarAcordo, 'Quebra um acordo com parcela vencida: o desconto deixa de valer, e o que falta da dívida original vira cobrança nova. Só por pessoa, e outra aprova.'],
  'cobranca.pausar_regua': [cobrancas.pausarRegua, 'Pausa os lembretes de uma cobrança ou, com data nula, tira uma pausa. A régua só anda quando não resta nenhuma.'],
  'cobranca.baixar_perda': [cobrancas.baixarPerda, 'Baixa o saldo como perda. Cartão do Administrador.'],
  'cobranca.enviar_lembrete': [cobrancas.enviarLembrete, 'Envia ao cliente o lembrete da régua que esperou o cartão.'],
  'cobranca.resolver_emissao': [cobrancas.resolverEmissao, 'Diz se uma emissão em dúvida saiu no provedor, depois de conferir no painel dele.'],
  'cobranca.contestar': [cobrancas.contestar, 'O cliente contesta uma cobrança dele: a régua para, o que ela já tinha pedido cai e a gestão do Financeiro é avisada. O valor não muda.'],
  'cobranca.responder_contestacao': [cobrancas.responderContestacao, 'A gestão responde ao cliente que contestou, e só isso encerra a contestação: nem pagamento, nem prazo. Recusada, a régua volta. O cliente lê o texto. Aceita em cobrança paga ou em acordo, abre a pendência do valor. Só o Administrador ou o Gestor do Financeiro.'],
  'cobranca.registrar_desfecho': [cobrancas.registrarDesfecho, 'Fecha a pendência da contestação aceita em cobrança paga ou em acordo: diz se o valor foi devolvido, abatido na próxima cobrança ou se não há o que devolver. Só registra, não move dinheiro. O cliente lê o texto. Só o Administrador ou o Gestor do Financeiro.'],
  'cobranca.resolver_lembrete': [cobrancas.resolverLembrete, 'Registra que uma pessoa escreveu ao cliente o lembrete ou o aviso formal que a régua não pôde enviar, ou o dispensa com motivo. Não envia nada. Só o Administrador ou o Gestor do Financeiro.'],
  'suspensao.aplicar': [cobrancas.suspender, 'Aviso formal ou pausa parcial por débito. Nunca pausa obrigação, prazo, guia ou documento devido. Cartão do Administrador.'],
  'recebimento.informar': [cobrancas.informarPagamento, 'O cliente disse que pagou: pausa a régua e espera o banco. Não baixa.'],
  'recebimento.baixar': [cobrancas.baixar, 'Baixa manual com comprovante, dizendo por onde o dinheiro entrou (pelo provedor ou por fora). Em acordo, diga a parcela.'],
  'recebimento.resolver_duvida': [cobrancas.resolverDuvida, 'Responde se o pagamento que o provedor avisou é o mesmo da baixa manual ou se são dois. Se são dois, o segundo é crédito do cliente.'],
  'recebimento.decidir_retido': [cobrancas.decidirRetido, 'Diz se entrou mesmo o crédito que só existia por uma marca em dinheiro desfeita no provedor: verdadeiro o libera, falso o tira do caixa. Só o Administrador ou o Gestor do Financeiro, com motivo.'],
  'recebimento.trocar_resposta': [cobrancas.trocarResposta, 'Troca a resposta de uma pergunta sobre o aviso do provedor ("mesmo" ou "outro") que estava errada, e refaz o efeito. Só o Administrador ou o Gestor do Financeiro, com motivo e com o mês aberto.'],
  'recebimento.vincular': [cobrancas.vincular, 'Liga um recebimento sem cobrança a uma cobrança em aberto.'],
  'recebimento.separar_excedente': [cobrancas.separarExcedente, 'Transforma o que sobrou de um pagamento em crédito do cliente, para abater em outra cobrança ou devolver sem mexer no resto.'],
  'recebimento.estornar': [cobrancas.estornar, 'Registra o estorno de um recebimento e reabre a cobrança. Sempre com cartão.'],
  'nfse.escritorio.emitir': [gestao.emitirNota, 'Emite a NFS-e do escritório para uma cobrança. Sempre com cartão.'],
  'nfse.escritorio.cancelar': [gestao.cancelarNota, 'Cancela a NFS-e do escritório, com motivo. Sempre com cartão.'],
  'conta_pagar.capturar': [pagarContas.capturar, 'Lança uma conta a pagar do escritório. Avisa quando parece repetida. A que uma busca traz de mês fechado entra no mês aberto, à espera de uma pessoa dizer em que mês fica.'],
  'conta_pagar.classificar': [pagarContas.classificar, 'Classifica a conta (categoria e centro) e manda para aprovação.'],
  'conta_pagar.aprovar': [pagarContas.aprovar, 'Aprova o pagamento conforme a alçada. Quem lançou não aprova. A liberação final é no banco.'],
  'conta_pagar.baixar': [pagarContas.baixar, 'Registra o pagamento de uma conta aprovada, com comprovante.'],
  'conta_pagar.cancelar': [pagarContas.cancelar, 'Descarta uma conta não paga, com motivo.'],
  'conta_pagar.contestar': [pagarContas.contestar, 'Contesta uma conta em aberto, com motivo.'],
  'conciliacao.confirmar': [pagarContas.conciliar, 'Confirma o par de um lançamento do extrato: baixa a cobrança, paga a conta, liga o repasse do provedor aos pagamentos dele ou classifica.'],
  'conciliacao.desfazer': [pagarContas.desfazer, 'Desfaz uma conciliação errada, com motivo: o lançamento volta a ficar solto, e o que ela criou sai. Sempre com cartão de outra pessoa.'],
  'conciliacao.ajustar': [pagarContas.ajustar, 'Cria lançamento de ajuste para uma diferença do extrato. Sempre com cartão.'],
  'regra_categorizacao.propor': [pagarContas.proporRegra, 'Propõe uma regra de categorização a partir do texto do extrato.'],
  'regra_categorizacao.aprovar': [pagarContas.decidirRegra, 'Ativa ou pausa uma regra de categorização.'],
  'fechamento.fechar': [gestao.fechar, 'Fecha o mês: nada mais muda nele. Cartão do Administrador.'],
  'fechamento.reabrir': [gestao.reabrir, 'Reabre o último mês fechado, com motivo. O retrato anterior fica guardado.'],
  'financeiro.configurar': [gestao.configurar, 'Muda a política do Financeiro (encargos, alçadas, régua, notas).'],
  'conexao_cobranca.configurar': [gestao.configurarConexao, 'Cria ou muda a conexão com o provedor de cobrança. Segredos ficam no cofre.'],
  'orcamento.salvar': [gestao.salvarOrcamento, 'Salva uma versão do orçamento do ano. Pede seis meses fechados.'],
  'orcamento.aprovar': [gestao.aprovarOrcamento, 'Aprova uma versão do orçamento.'],
  'repasse_custo.registrar': [gestao.registrarRepasse, 'Registra um custo variável de um cliente para decidir.'],
  'repasse_custo.decidir': [gestao.decidirRepasse, 'Absorve o custo ou repassa como serviço avulso.'],
  'caixa.salvar_cenario': [gestao.salvarCenario, 'Salva um cenário de caixa (ajuste de entradas e saídas, em %).'],
}

/** O que quem aprova pode mudar no cartão: só o texto do lembrete. Valor, cliente e cobrança, nunca: recusa e pede de novo. */
const EDITAVEIS: Partial<Record<NomeEscrita, string[]>> = { 'cobranca.enviar_lembrete': ['texto'] }
/** Fora do MCP: configuração e atos que são só da tela. */
const SO_TELA = new Set<string>(['financeiro.configurar', 'conexao_cobranca.configurar', 'fechamento.reabrir', 'cobranca.resolver_emissao', 'orcamento.aprovar'])
const ERROS = ['NAO_ENCONTRADO', 'NEGADO', 'REGRA_DE_NEGOCIO', 'COMPETENCIA_FECHADA', 'JA_DECIDIDO', 'SO_PESSOA_DECIDE'] as const

export const ferramentasDoFinanceiro: FerramentaEscrita[] = (Object.keys(tabela) as NomeEscrita[]).map((nome) => ({
  tipo: 'escrita', nome, versao: 1, descricao_modelo: tabela[nome][1], entrada: entradas[nome], erros: [...ERROS] as never, exposta_mcp: !SO_TELA.has(nome), editaveis: EDITAVEIS[nome], chamada: (e) => ({ operacao: `financeiro.${nome}`, argumentos: [e] }),
}))

/** As mesmas, como operações do executor. A entrada é validada de novo: o cartão pode ter sido editado. */
export const operacoesDoFinanceiro = (Object.keys(tabela) as NomeEscrita[]).map((nome) => ({
  nome: `financeiro.${nome}`, metodo: 'rodar', repositorio: { regras: { ferramentas: {} as Record<string, string> }, rodar: (e: unknown) => (tabela[nome][0] as (x: unknown) => unknown)(entradas[nome].parse(e)) },
}))

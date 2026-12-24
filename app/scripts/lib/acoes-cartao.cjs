// Lista fechada das ações que um cartão de aprovação executa. Cada uma diz se manda
// algo a cliente; quem manda tem `registrarEnvio` no código, e é daí que sai a mensagem
// que o cartão mostra (`aoCliente`). Ação nova entra numa das duas listas, senão o
// build para (regra-ao-cliente.cjs).
//
// A chave é a ação guardada no cartão. Cartão solto (escrito à mão no chat) entra pelo
// id, com "…" no que varia. As ações das abas do Painel entram como `acao.aba › rótulo`.

/** Chegam ao cliente. O valor é a chave do `registrarEnvio`, quando não é a própria. */
const MANDA = {
  // Painel: Fiscal, Contábil e Consultoria
  'fiscal.guia.enviar': '',
  'fiscal.guia.cobrar': '',
  'fiscal.resumo.enviar': '',
  'contabil.perguntar': '',
  'contabil.cobrar': '',
  'contabil.relatorio.enviar': '',
  'contabil.declaracao.enviar': '',
  'consultoria.parecer.enviar': '',
  'consultoria.estudo.enviar': '',
  'acao.aba › Enviar guias ao cliente': 'acao.aba',
  'acao.aba › Revisar e enviar parecer': 'acao.aba',
  // Painel: Societário, Obrigações, Documentos, DP, Notas e trilha
  'contrato.enviar_assinatura': '',
  'societario.regua_certificados': '',
  'societario.pedir_acessos_lote': '',
  'obrigacoes.cobrar_lote': '',
  'documento.enviar_cliente': '',
  'dp.contrato': '',
  'dp.pacote': '',
  'dp.simulado': '',
  'dp.termo': '',
  'notas.orientar_autxml': '',
  'notas.emitir_rascunho': '',
  'trilha.dossie': '',
  // Financeiro
  lote: '',
  emitir_avulsa: '',
  substituir_cobranca: '',
  acordo: '',
  regua_firme: '',
  aviso_formal: '',
  pausa_parcial: '',
  aditivo_assinatura: '',
  reajuste: '',
  propor_avulso: '',
  // App do cliente
  's10.reenvio': '',
  's10.simulado': '',
  's10.declaracao': '',
  's10.termo': '',
  's10.resposta': '',
  // Arquivos, implantação e BPO
  's09-envio-…': 's09.envio',
  's09-campanha-…': 's09.campanha',
  's08a-convite-…': 's08a.convite',
  // Demonstração
  k3: '',
  sk2: '',
  fik1: 'lote',
  'sim-fin1': 'lote',
  'sim-fis1': '',
  'sim-dp1': '',
  'sim-pix': '',
  'sim-docs': '',
}

/** Não chegam ao cliente. O valor diz o que fazem. */
const NAO_MANDA = {
  'fiscal.caixa.abrir': 'abre a mensagem do órgão e cria a tarefa',
  'fiscal.transmitir': 'transmite ao órgão',
  'fiscal.lote': 'transmite ao órgão',
  'fiscal.intimacao.responder': 'responde ao órgão',
  'contabil.core.enviar': 'manda ao sistema contábil',
  'contabil.reabrir': 'reabre a competência',
  'societario.regularizar': 'abre a regularização por dentro',
  'cliente.versionar_perfil': 'grava uma versão do perfil',
  'cliente.mudar_estado': 'muda o estado no cadastro',
  'gestao.redistribuir': 'troca responsáveis da equipe',
  'dp.importar': 'grava empregados',
  'dp.esocial': 'transmite ao eSocial',
  'dp.cat': 'transmite a CAT',
  'ciclo.mudar': 'muda a etapa do cliente',
  'tarefa.preparada': 'conclui a tarefa',
  'notas.manifestar': 'manifesta na Sefaz',
  'notas.ajustar_cancelada': 'ajusta a escrituração',
  'notas.contestar_cte': 'manifesta na Sefaz',
  'notas.encerrar_captura': 'encerra a captura',
  'acao.aba › Versionar perfil': 'grava uma versão do perfil',
  'acao.aba › Mudar estado do cliente': 'muda o estado no cadastro',
  'acao.aba › Manifestar evento conclusivo': 'manifesta na Sefaz',
  'acao.aba › Transmitir DCTFWeb 10/2026': 'transmite ao órgão',
  'acao.aba › Transmitir S-2200': 'transmite ao eSocial',
  'acao.aba › Enviar competência ao core': 'manda ao sistema contábil',
  'acao.aba › Redistribuir carteira em lote': 'troca responsáveis da equipe',
  cancelar_cobranca: 'cancela no banco e na nota',
  corrigir_nota: 'corrige a NFS-e na prefeitura',
  cancelar_nota: 'cancela a NFS-e na prefeitura',
  aprovar_contas: 'agenda contas a pagar do escritório',
  ajuste_conciliacao: 'lança a diferença',
  cobrar_extra_faixa: 'entra na próxima fatura',
  aplicar_reajuste: 'muda o valor do contrato já comunicado',
  fechar_mes: 'fecha o mês do escritório',
  's01-obs-…': 'encerra a observação do integrante',
  's01-promo-…': 'muda o que o integrante faz sozinho',
  's06-reaj-…': 'pede o reajuste ao Financeiro, que comunica em outro cartão',
  's09-importar-…': 'grava clientes importados',
  's09-raiox-lote': 'aceita sugestões do Raio-X',
  dk0: 'gera os contratos',
  dk1: 'gera os contratos',
  fk1: 'transmite ao órgão; as guias saem em outro cartão',
}

module.exports = { MANDA, NAO_MANDA }

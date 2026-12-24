// Lista fechada dos envios diretos: a própria pessoa manda algo a cliente, a lead ou a
// contratante, sem cartão de aprovação. Todos passam por `useEnvioDireto`, que mostra o
// destinatário, a mensagem inteira e os anexos antes de mandar. Envio novo entra aqui,
// senão o build para (regra-ao-cliente.cjs). O valor diz o que sai.
const ENVIO_DIRETO = {
  // Fluxos comuns
  'conversa.cobrar': 'cobrança ou documento, pela gaveta Cobrar',
  'chat.previa': 'rascunho de mensagem no chat do integrante',
  'tarefa.cobrar': 'cobrança da tarefa que espera o cliente',
  'aba.pedir': 'pedido ou cobrança pela lista de Ações do setor (certificado A1, variáveis, extratos)',
  // Painel
  'fiscal.das': 'guia do DAS',
  'fiscal.irpf_documentos': 'pedido de documentos do IRPF',
  'contabil.open_finance': 'pedido de consentimento do Open Finance',
  'dp.variaveis': 'pedido das variáveis da folha',
  'dp.variaveis_lote': 'o mesmo, para a carteira',
  'dp.cobrar_simulado': 'cobrança da resposta do simulado',
  'societario.pedir_a1': 'pedido do certificado A1',
  'societario.pedir_acesso': 'pedido de procuração, com o passo a passo',
  'societario.convite': 'convite do app',
  'societario.reenviar_convite': 'convite do app, de novo',
  'notas.enviar_xml': 'arquivos de notas pedidos pelo cliente',
  'trilha.carta_anterior': 'carta única ao contador anterior',
  'ficha.propor_alcada': 'proposta de alçada de pagamento',
  // CRM
  'crm.agendar': 'horários livres para a reunião',
  'crm.lead_proposta': 'proposta ao lead',
  'crm.lead_contrato': 'contrato do lead para assinar',
  'crm.lead_retomada': 'retomada de contato com o lead',
  'crm.lead_convite': 'convite do app ao fechar o contrato',
  'crm.comunicado_reenvio': 'comunicado por e-mail a quem o WhatsApp falhou',
  // Financeiro
  'cobranca.recibo': 'recibo da baixa manual',
  'cobranca.nao_localizado': 'aviso de pagamento não localizado',
  'cobranca.contestacao': 'aviso de cobrança parada por contestação',
  'cobranca.convite_pix': 'convite ao Pix Automático',
  // BPO: a empresa
  'bpo.termo': 'termo de tratamento de dados',
  'bpo.relatorio': 'relatório do mês',
  'bpo.fechamento': 'fechamento, para o contador da empresa',
  'bpo.fechar_mes': 'o mesmo, ao fechar o mês',
  'bpo.extrato': 'extrato de volume',
  'bpo.lote': 'lote de pagamentos para aprovar',
  'bpo.lembrar_lote': 'lembrete a quem aprova o lote',
  'bpo.propor_modo': 'proposta de modo de pagamento',
  'bpo.propor_alcada': 'proposta de alçadas',
  'bpo.consentimento': 'renovação do consentimento do banco',
  'bpo.reautorizar_erp': 'nova autorização do ERP',
  'bpo.lembrar': 'lembrete a quem está com a bola',
  'bpo.cobrar_bola': 'cobrança do pedido parado',
  'bpo.pedir_falta': 'o que falta no pedido',
  'bpo.novo_pedido': 'o que falta no pedido novo',
  'bpo.lembrar_atrasados': 'lembrete a quem deve à empresa',
  // BPO: o contratante
  'bpo.cobrar_contratante': 'cobrança dos pedidos parados',
  'bpo.revisao_rt': 'revisão ao responsável técnico',
  'bpo.lembrar_rt': 'lembrete ao responsável técnico',
  'bpo.relatorio_contratante': 'relatório do mês',
  'bpo.convidar': 'convite do portal',
  'bpo.reenviar_convite': 'convite do portal, de novo',
  'bpo.reativar_convite': 'convite do portal, reativado',
}

/** Avisos que dizem "enviado" (ou parecido) onde o código ao redor não manda nada a cliente. Arquivo › começo do texto: motivo. */
const DIZEM_ENVIADO = {
  'ambiente/documentos.tsx › … enviado para a impressora': 'impressão',
  'telas/arquivos/acoes-documento.tsx › Mudança de cliente enviada para conferência': 'vai ao Gestor',
  'telas/bpo/Contratantes.tsx › Pedido enviado ao BPO': 'do contratante para o BPO',
  'telas/bpo/Contratantes.tsx › Convite enviado a …': 'o formulário ConvidarPessoa já mostrou e mandou (bpo.convidar)',
  'telas/bpo/GestaoBpo.tsx › Proposta de aditivo enviada ao Financeiro': 'vai ao Financeiro, que propõe por cartão',
  'telas/bpo/PortalConvidado.tsx › Pedido enviado.': 'do contratante para o BPO',
  'telas/bpo/PortalConvidado.tsx › Enviado: …': 'do contratante para o BPO',
  'telas/bpo/PortalConvidado.tsx › Contestação enviada': 'do contratante para o BPO',
  'telas/config/UsuariosTela.tsx › Convite reenviado para …': 'pessoa da equipe',
  'telas/config/UsuariosTela.tsx › Convite enviado para …': 'pessoa da equipe',
  'telas/implantacao/ImplantacaoTela.tsx › Convite enviado para …': 'pessoa da equipe',
  'telas/config/armazenamento-s09b.tsx › Passo a passo enviado por e-mail': 'administrador do armazenamento do escritório',
  'telas/config/tema-s09.tsx › Nome enviado à Meta': 'vai à Meta',
  'telas/crm/ComunicadosTela.tsx › Comunicado enviado para aprovação': 'vai a quem aprova',
  'telas/crm/ConversasTela.tsx › ; o cliente foi avisado': 'transferência: a gaveta e a sugestão mostram o aviso, e `transferir` o põe na conversa',
  'telas/crm/numero-unico/motor.ts › Enviado a …': 'envio automático do CRM, aprovado no cartão dele ou por categoria',
  'telas/painel/notas/acoes.ts › Ajuste enviado ao core': 'vai ao sistema contábil',
  'telas/timesheet/acoes.tsx › Contestação enviada ao Gestor': 'vai ao Gestor',
  'telas/timesheet/configuracao.tsx › Pedido enviado à plataforma': 'vai à plataforma',
}

module.exports = { ENVIO_DIRETO, DIZEM_ENVIADO }

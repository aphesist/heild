import type { NomeTabela } from '../modelo/entidades'

/**
 * A declaração de quem lê cada tabela (BE-SYNC). Toda tabela tem de estar aqui: é por esta
 * declaração que a linha sai do servidor (`leitura.ts`), e o que não está declarado não sai.
 *
 * **Tabela nova**
 *  - No modelo da tela (`Tabelas`, em `modelo/entidades.ts`): uma linha em `REGRAS_DE_LEITURA`.
 *    Sem ela o typecheck falha.
 *  - Só no servidor (criada em SQL e lida apenas por ferramenta própria): uma linha em
 *    `TABELAS_DO_SERVIDOR`, com o motivo. Sem ela falha o `servidor/test/regras-leitura.test.ts`.
 */

/** Quem da equipe lê a linha. O Administrador lê o que a assinatura libera; o cartão e o aviso ainda seguem a pessoa. */
export type QuemLe =
  /** Toda conta da equipe. */
  | 'equipe'
  /** Quem tem o setor da linha; sem setor, quem tem o cliente na carteira; sem nenhum dos dois, só o Administrador. */
  | 'linha'
  /** Como `linha`, mas a linha sem setor e sem cliente é de toda a equipe. */
  | 'linha_ou_equipe'
  /** A própria pessoa (`usuario_id` ou `usuario_dono_id`), o Gestor do setor da linha e o Administrador. */
  | 'pessoa'
  /** Quem lê a conversa da linha (`conversa_id`), no setor e na carteira dela. */
  | 'conversa'
  /** Só Gestor e Administrador, dentro da carteira. */
  | 'gestores'
  /** Quem passa em uma destas ferramentas de leitura do catálogo, com o setor e o cliente da linha. */
  | { ferramentas: string[] }

/** O que a pessoa do cliente recebe: nada, só o do cliente dela (`cliente_id`), ou a linha geral que monta a tela. */
export type ClienteLe = 'nunca' | 'dele' | 'geral'

export interface RegraDeLeitura {
  equipe: QuemLe
  cliente: ClienteLe
}

const r = (equipe: QuemLe, cliente: ClienteLe = 'nunca'): RegraDeLeitura => ({ equipe, cliente })
const por = (...ferramentas: string[]): QuemLe => ({ ferramentas })

/**
 * Financeiro do escritório (09, R8 e 10.6): cada tabela é lida pela ferramenta da aba dela.
 * Administrador e Gestor com o setor Financeiro leem tudo; o Membro, só a aba que uma exceção
 * na conta libera; o Resultado não se libera por exceção.
 */
export const FIN = {
  visao: 'financeiro.ler',
  contratos: 'financeiro.ler_contratos',
  cobrancas: 'financeiro.ler_cobrancas',
  pagar: 'financeiro.ler_contas_pagar',
  conciliacao: 'financeiro.ler_conciliacao',
  resultado: 'financeiro.ler_resultado',
} as const
/** Cadastro de apoio (categorias, centros de custo, política): serve a qualquer aba, então basta uma. */
export const FIN_QUALQUER_ABA = [FIN.visao, FIN.contratos, FIN.cobrancas, FIN.pagar, FIN.conciliacao]

export const REGRAS_DE_LEITURA: Record<NomeTabela, RegraDeLeitura> = {
  // Escritório e contas: a lista da equipe é de toda a equipe (decisão do Enzo de 15/11/2026).
  escritorio: r('equipe', 'geral'),
  assinatura: r('equipe'), // o plano do escritório não é assunto do cliente
  setor: r('equipe', 'geral'),
  usuario: r('equipe', 'geral'), // para o cliente, só nome e papel (`projetarLinha`)
  integrante: r('equipe'), // as instruções do integrante são internas
  vinculo_setor: r('equipe'),
  excecao_tela: r('equipe'),
  carteira_cliente: r('equipe'),
  convite: r('equipe'),
  pessoa: r('equipe'),
  identidade: r('equipe'),
  registro_tela: r('equipe'), // a cópia da conversa com o Assistente, só o dono (`leitura.ts`)
  // Cadastro do cliente e trabalho
  cliente: r(por('cliente.listar'), 'dele'),
  versao_perfil: r(por('cliente.listar'), 'dele'),
  obrigacao: r(por('obrigacao.listar')),
  tarefa: r('linha', 'dele'),
  documento: r(por('documento.listar'), 'dele'), // folha e holerite, só quem `documentos.ts` diz
  registro_entrega: r(por('documento.listar')),
  nota_emitida: r('linha', 'dele'),
  evento: r('linha_ou_equipe'), // o das ferramentas do Financeiro segue a aba (`leitura.ts`)
  cartao_aprovacao: r('linha'), // quem decide, pediu ou responde por ele, ou tem o setor ou cliente do cartão (`leitura.ts`)
  notificacao: r('linha_ou_equipe', 'dele'), // a de uma pessoa, só ela
  item_fila: r('linha_ou_equipe'), // sem o `resumo`, que repete o cartão (`projetarLinha`)
  mensagem_integrante: r('linha'), // a do Assistente, só quem escreveu; a do time, o setor do integrante (`leitura.ts`)
  // Conversas
  lead: r(por('lead.listar')), // só Gestão e Atendimento (04, 10.1)
  conversa: r(por('conversa.listar'), 'dele'),
  mensagem: r('conversa'),
  conversa_interna: r('linha_ou_equipe'), // grupo e canal privado, só quem participa
  participacao: r('linha_ou_equipe'), // idem
  mensagem_interna: r('linha_ou_equipe'), // idem
  // Timesheet: o tempo é da pessoa; o custo, dos gestores (05, 8.1 e 8.4)
  sessao_trabalho: r('pessoa'),
  item_confirmacao: r('pessoa'),
  pulso_portal: r('pessoa'),
  vinculo_extensao: r('pessoa'),
  ausencia: r('pessoa'),
  custo_hora: r('gestores'),
  fechamento_timesheet: r('gestores'),
  portal_extensao: r('equipe'),
  conector_core: r('equipe'),
  equivalencia_core: r('equipe'),
  duracao_padrao: r('equipe'),
  // Financeiro do escritório
  contrato_honorarios: r(por(FIN.contratos), 'dele'),
  item_contrato: r(por(FIN.contratos)),
  aditivo: r(por(FIN.contratos)),
  item_tabela_avulsos: r(por(FIN.contratos)),
  servico_avulso: r(por(FIN.contratos), 'dele'),
  despesa_adiantada: r(por(FIN.contratos), 'dele'),
  lote_faturamento: r(por(FIN.cobrancas)),
  cobranca: r(por(FIN.cobrancas), 'dele'),
  parcela: r(por(FIN.cobrancas)),
  recebimento: r(por(FIN.cobrancas)),
  nota_servico_escritorio: r(por(FIN.cobrancas), 'dele'),
  conta_pagar: r(por(FIN.pagar)),
  conta_bancaria: r(por(FIN.conciliacao)),
  lancamento: r(por(FIN.conciliacao)),
  regra_categorizacao: r(por(FIN.conciliacao)),
  cenario_caixa: r(por(FIN.visao)),
  fechamento_financeiro: r(por(FIN.resultado)),
  centro_custo: r(por(...FIN_QUALQUER_ABA)),
  categoria_gerencial: r(por(...FIN_QUALQUER_ABA)),
  politica_financeira: r(por(...FIN_QUALQUER_ABA)),
  // BPO: quem tem o setor; o honorário e a margem somem da linha de quem não pode ver (`projetarLinha`)
  subinquilino: r(por('bpo.ler')),
  bpo_configuracao: r(por('bpo.ler')),
  bpo_convidado: r(por('bpo.ler')),
  bpo_perfil: r(por('bpo.ler'), 'dele'),
  bpo_conexao_erp: r(por('bpo.ler'), 'dele'),
  bpo_conta_bancaria: r(por('bpo.ler'), 'dele'),
  bpo_fornecedor: r(por('bpo.ler'), 'dele'),
  bpo_conta: r(por('bpo.ler'), 'dele'),
  bpo_lote: r(por('bpo.ler'), 'dele'),
  bpo_alcada: r(por('bpo.ler'), 'dele'),
  bpo_item_fila: r(por('bpo.ler'), 'dele'),
  bpo_rotina: r(por('bpo.ler')),
  bpo_transacao: r(por('bpo.ler')),
  bpo_entrega: r(por('bpo.ler'), 'dele'),
  bpo_volume: r(por('bpo.ler'), 'dele'),
  bpo_documento: r(por('bpo.ler')),
}

/**
 * Tabelas que só o servidor lê: nunca vão no `sincronizar`, no aviso do SSE nem na leitura
 * genérica. O valor é o motivo, ou a ferramenta que as lê. Cada trilha acrescenta as suas num
 * bloco próprio.
 */
export const TABELAS_DO_SERVIDOR: Record<string, string> = {
  // Executor, trilha e login (B1, B5)
  cadeia_evento: 'cabeça da cadeia de eventos',
  idempotencia: 'resposta guardada por chave',
  mudanca: 'fila dos avisos do SSE',
  remocao: 'exclusões para o delta',
  evento_leitura: 'registro de quem leu o quê (P6)',
  selo_leitura: 'selo do registro de leituras',
  conta_auth: 'ligação da conta com o login',
  codigo_primeiro_acesso: 'código de primeiro acesso (só o hash)',
  // Motor (B2)
  procedimento_versao: 'motor: versões dos procedimentos',
  procedimento_config: 'motor: configuração por escritório',
  execucao: 'motor: lida por processo.obter',
  passo_execucao: 'motor: lida por processo.obter',
  chamada_modelo: 'motor: custo e uso de IA',
  efeito_externo: 'motor: efeitos já feitos',
  gatilho: 'motor: agenda e eventos',
  memoria_setor: 'motor: memória do setor',
  limite_execucao: 'motor: limites',
  bolsa_setor: 'motor: orçamento por setor',
  reserva_orcamento: 'motor: reservas de orçamento',
  comparacao_sombra: 'motor: modo sombra',
  competencia_contabil: 'motor: estado da competência',
  entrega_obrigacao: 'motor: entregas das obrigações',
  // Integrantes (B3)
  pedido_assistente: 'lida por assistente.obter, só pelo dono do pedido',
  // Agente do servidor do escritório (BE-E4B)
  dispositivo_agente: 'agente: máquinas vinculadas, com a chave pública',
  codigo_agente: 'agente: código de instalação (só o hash)',
  agente_arquivo: 'agente: índice dos arquivos do servidor do escritório',
  agente_comando: 'agente: fila de comandos',
  agente_nonce: 'agente: números já usados',
  // Documentos e app do cliente (BE-E2)
  conexao_armazenamento: 'arquivos: conta do armazenamento do escritório (o segredo fica fora do banco)',
  raiz_armazenamento: 'arquivos: pastas indexadas',
  pasta_cliente: 'arquivos: pasta de cada cliente',
  documento_arquivo: 'arquivos: índice, conferência e leitura do arquivo',
  envio_arquivo: 'arquivos: envios em andamento',
  pasta_visivel: 'lida por pasta.listar',
  login_cliente: 'app do cliente: login da pessoa',
  conta_cliente: 'app do cliente: empresa e áreas de cada login',
  convite_cliente: 'app do cliente: convite (só o hash)',
  pendencia_resposta: 'app do cliente: o que ele respondeu na pendência',
  link_compartilhado: 'arquivos: link de fora (só o hash)',
  pacote_documentos: 'arquivos: pacote para baixar',
  email_enviado: 'e-mail: controle de envio',
  // CRM (BE-E6): lidas pelas ferramentas de conversa, canal, fluxo e modelo, com o setor e a carteira conferidos nelas
  contato_cliente: 'crm: por quais clientes a pessoa responde; lida por identidade.resolver',
  pessoa_nome_confirmado: 'crm: o nome de contato que alguém da equipe confirmou; dele o banco calcula o que o cliente lê',
  canal: 'crm: números e caixas; lida por canal.listar',
  aceite_risco_whatsapp: 'crm: aceite do risco, com IP e navegador; lida por whatsapp_web.clausula_risco',
  ritmo_canal: 'crm: envios por janela, para o ritmo',
  contato_canal: 'crm: janela, consentimento e descadastro de cada contato no canal',
  fluxo_atendimento: 'crm: lida por fluxo.obter',
  fluxo_versao: 'crm: lida por fluxo.obter',
  execucao_fluxo: 'crm: onde cada conversa está no fluxo; lida por fluxo.metricas',
  modelo_mensagem: 'crm: lida por modelo_mensagem.listar',
  mensagem_versao: 'crm: texto anterior da mensagem que mudou (prova)',
  webhook_recebido: 'crm: corpo bruto do que o canal mandou',
  entrega_mensagem: 'crm: fila de saída; lida por mensagem.listar e canal.saude',
  interesse_servico: 'crm: serviço extra que o cliente pediu; lida por servico_extra.interesses e servico_extra.meus_interesses',
  // MCP aberto (BE-MCP)
  mcp_escritorio: 'MCP aberto: configuração do escritório, lida pela gestão dele',
  mcp_conector: 'MCP aberto: conectores cadastrados, lidos pela gestão dele',
  mcp_cliente: 'MCP aberto: aplicativos registrados',
  mcp_conexao: 'MCP aberto: autorizações, lidas pela gestão dele',
  mcp_codigo: 'MCP aberto: resumo dos códigos de autorização',
  mcp_token: 'MCP aberto: resumo dos tokens',
  mcp_chamada: 'MCP aberto: trilha das chamadas, lida pela gestão dele',
  // Timesheet (BE-E7A)
  atividade_pulso: 'timesheet: sinais crus de presença; só a derivação lê',
  derivacao_pendente: 'timesheet: fila da derivação',
  extensao_codigo: 'extensão: código de vínculo (só o hash)',
  extensao_dispositivo: 'extensão: navegadores vinculados (só o hash do token); lidos por extensao.* da própria pessoa',
  extensao_token_morto: 'extensão: tokens trocados (só o hash)',
  extensao_ciencia: 'extensão: ciência da captura de downloads',
  extensao_busca: 'extensão: contagem das buscas de cliente (limite de uso)',
  // Cofre, conectores e notas (BE-E4A)
  credencial: 'cofre: certificados e tokens, sem o segredo; lida por credencial.listar',
  credencial_uso: 'cofre: trilha de cada uso, lida por credencial.usar',
  conector: 'conectores: catálogo publicado',
  conexao: 'conectores: o que está ligado, lida por conector.ver',
  conexao_cursor: 'conectores: até onde cada captura leu',
  conexao_lacuna: 'conectores: o que falta buscar',
  conexao_execucao: 'conectores: fila e histórico das chamadas',
  conexao_item: 'conectores: documento capturado, antes de virar nota',
  conexao_cache: 'conectores: resposta guardada de consulta',
  conector_cache_global: 'conectores: resposta guardada que não é de um escritório',
  conector_ritmo_global: 'conectores: ritmo dividido entre os escritórios',
  conexao_ritmo: 'conectores: ritmo e pausa de cada conexão',
  conexao_consumo: 'conectores: gasto do mês por conector',
  conector_teto: 'conectores: teto do mês por conector',
  nota: 'notas: lida por nota.listar_entradas, nota.listar_saidas e nota.obter',
  nota_evento: 'notas: eventos de cada nota, lidos por nota.obter',
  // Fora do esquema `public`, que é o único que o executor enxerga: declaradas com o esquema na frente
  'heild_interno.migracao': 'controle das migrações aplicadas',
  'heild_interno.ambiente': 'se o banco é de demonstração (só o dono do banco grava)',
  // Fontes públicas (BE-E8): dado aberto, sem escritório; lido pelas ferramentas de `@heild/conectores-abertos`
  'fontes.cache': 'fontes: resposta guardada de consulta pública',
  'fontes.cnpj_versao': 'fontes: versão da base do CNPJ em uso',
  'fontes.cnpj_carga': 'fontes: carga da base do CNPJ',
  'fontes.cnpj_empresa': 'fontes: base pública do CNPJ',
  'fontes.cnpj_estabelecimento': 'fontes: base pública do CNPJ',
  'fontes.cnpj_simples': 'fontes: base pública do CNPJ',
  'fontes.cnpj_socio': 'fontes: base pública do CNPJ',
  'fontes.cnpj_dicionario': 'fontes: base pública do CNPJ',
}

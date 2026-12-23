import type { NomeTabela } from '@heild/dominio'

/**
 * O que o login do app do cliente recebe: lista fechada, tabela a tabela e campo a campo. Tabela fora
 * da lista não vai; campo fora da lista também não, nem os que forem criados depois. Vale igual no
 * `sincronizar`, no fluxo, na leitura e na resposta das escritas (`recorte.ts`).
 *
 * `extras` nunca está aqui: é onde a tela do escritório guarda anotação, ficha e rascunho. O que a
 * tarefa e o documento precisam dele, `recorte.ts` monta.
 */
const BASE = ['id', 'escritorio_id', 'criado_em', 'atualizado_em', 'arquivado_em', 'versao_linha']
const DO_CLIENTE = [...BASE, 'cliente_id']
const l = (base: string[], campos: string) => [...base, ...campos.split(' ')]

export const CAMPOS_DO_LOGIN: Partial<Record<NomeTabela, readonly string[]>> = {
  escritorio: l(BASE, 'razao_social nome_fantasia cnpj crc fuso_horario situacao tema_id'),
  setor: l(BASE, 'codigo nome_padrao nome_exibido ativo'),
  usuario: l(BASE, 'nome papel situacao'),
  cliente: l(BASE, 'tipo codigo documento nome estado_ciclo regime servicos_contratados'),
  versao_perfil: l(DO_CLIENTE, 'vigente_de vigente_ate regime cnaes uf municipio_ibge servicos_contratados'),
  tarefa: l(DO_CLIENTE, 'setor_id atividade_id titulo competencia origem status status_desde prazo_legal prazo_interno conversa_id'),
  conversa: l(DO_CLIENTE, 'setor_id pessoa_id status canal_resposta_atual ultima_mensagem_em'),
  // Sem `caminho` e `backend_id`: a pasta do escritório e o índice são de dentro.
  documento: l(DO_CLIENTE, 'tipo competencia nome_arquivo mime tamanho_bytes hash_sha256 origem visivel_ao_cliente versao versao_de tarefa_id'),
  notificacao: l(DO_CLIENTE, 'setor_id destinatario_tipo destinatario_ids categoria prioridade titulo corpo acao publicada_por_tipo lida_por quando'),
  cobranca: l(DO_CLIENTE, 'numero competencia linhas valor vencimento meio situacao paga_em substitui_id'),
  contrato_honorarios: l(DO_CLIENTE, 'numero versao vigente_de vigente_ate situacao dia_vencimento meio_pagamento indice data_base politica_13o'),
  servico_avulso: l(DO_CLIENTE, 'atividade_id descricao valor origem tarefa_id situacao cobranca_id'),
  despesa_adiantada: l(DO_CLIENTE, 'tipo descricao valor pago_em situacao cobranca_id'),
  nota_servico_escritorio: l(DO_CLIENTE, 'cobranca_id numero competencia servico codigo iss valor retencoes situacao substitui_id'),
  nota_emitida: l(DO_CLIENTE, 'numero situacao'),
  bpo_perfil: l(DO_CLIENTE, 'situacao escopo modo_pagamento teto_m2 responsavel_nome caixa_minimo termo_aceito_em janela sla volume honorario'),
  bpo_alcada: l(DO_CLIENTE, 'situacao faixa1 faixa2 janela pessoas proposta_por_nome aceito_por aceito_em vigencia_ate'),
  bpo_conexao_erp: l(DO_CLIENTE, 'provedor modo situacao ultima_sincronizacao'),
  bpo_conta: l(DO_CLIENTE, 'tipo contraparte categoria valor vencimento etapa lote_id motivo'),
  bpo_conta_bancaria: l(DO_CLIENTE, 'nome saldo saldo_em via consentimento_ate'),
  bpo_entrega: l(DO_CLIENTE, 'competencia tipo situacao documento_id enviado_em'),
  bpo_item_fila: l(DO_CLIENTE, 'departamento tipo texto codigo prazo prazo_legal bola situacao faltando valor visibilidade'),
  bpo_lote: l(DO_CLIENTE, 'titulo conta_ids total saldo expira_em situacao aprovacoes removidos motivo preparado_por conferido_por aprovadores_necessarios modo_pagamento cartao_id'),
  bpo_volume: l(DO_CLIENTE, 'competencia itens contestacoes situacao extra_valor'),
}

/**
 * Sem login próprio só existe na demonstração (em produção a sessão nem abre). A tela dela ainda grava
 * linhas direto, e grava só nestas tabelas.
 */
export const TABELAS_DA_DEMONSTRACAO = new Set<string>([
  'evento', 'notificacao', 'tarefa', 'conversa', 'mensagem', 'pessoa', 'identidade', 'documento', 'registro_entrega', 'cliente', 'nota_emitida', 'servico_avulso',
  'bpo_lote', 'bpo_conta', 'bpo_alcada', 'bpo_perfil', 'bpo_item_fila', 'bpo_conexao_erp', 'bpo_volume',
])

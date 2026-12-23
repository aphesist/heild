import type { NomeTabela } from '../modelo/entidades'

/**
 * O que a porta genérica (`POST /v1/operacoes`: operação de repositório e comando `linhas`) aceita
 * de cada tabela fora da demonstração (BE-SYNC). O padrão é FECHADO: o que não está escrito aqui
 * responde USE_FERRAMENTA_TIPADA. Na demonstração a porta continua aberta, com a regra do repositório.
 *
 * **Tabela nova**
 *  - No modelo da tela (`Tabelas`): uma linha em `REGRAS_DE_ESCRITA`; sem ela o typecheck falha.
 *    Quase sempre `so('a ferramenta dela')`.
 *  - Só no servidor (`TABELAS_DO_SERVIDOR`): nada a fazer, a porta genérica nunca grava nela.
 *
 * Só entra na lista permitida o que não deixa quem chama escolher autor, origem, estado, valor
 * aprovado ou dono: `extras`, `situacao`, `status` e `*_por` nunca estão nos campos. Um método entra
 * em `metodos` quando os argumentos são fixos e a regra inteira está no repositório.
 */
export interface RegraDeEscrita {
  /** Por onde se grava o resto: a ferramenta tipada, ou a fase que ainda vai criá-la. */
  por: string
  /** Campos aceitos ao criar. Sem a lista, não cria. */
  criar?: string[]
  /** Campos aceitos ao atualizar. Sem a lista, não atualiza. */
  atualizar?: string[]
  /** Outras operações genéricas aceitas. */
  outras?: ('arquivar' | 'desarquivar' | 'excluir' | 'reordenar')[]
  /** Métodos próprios do repositório aceitos (`contas.conferir`...). */
  metodos?: string[]
}

const so = (por: string, aceita: Omit<RegraDeEscrita, 'por'> = {}): RegraDeEscrita => ({ por, ...aceita })
const F1 = so('a ferramenta tipada da entidade')
const CRM = so('conversa.*, mensagem.* e lead.* (BE-E6)')
const FIN = so('as ferramentas do Financeiro (BE-E7B)')
const ARQUIVOS = so('documento.* (BE-E2)')
const TEMPO = so('timesheet.*, extensao.*, core.* e ausencia.registrar (BE-E7A)')
const BPO = so('ferramenta do BPO, ainda por criar (F6)')

export const REGRAS_DE_ESCRITA: Record<NomeTabela, RegraDeEscrita> = {
  escritorio: F1,
  assinatura: F1,
  setor: F1,
  usuario: F1,
  vinculo_setor: F1,
  excecao_tela: F1,
  carteira_cliente: F1,
  convite: F1,
  pessoa: F1,
  identidade: F1,
  cliente: F1,
  versao_perfil: F1,
  obrigacao: F1,
  tarefa: F1,
  cartao_aprovacao: F1,
  notificacao: F1,
  conversa_interna: F1,
  participacao: F1,
  mensagem_interna: F1,
  registro_tela: so('tela.lembrar e tela.esquecer'),
  // A trilha é do servidor: cada ferramenta grava o evento dela, com o ator do token.
  evento: so('nenhuma: quem grava o evento é a ferramenta que fez a mudança'),
  integrante: so('ferramenta dos integrantes, ainda por criar'),
  mensagem_integrante: so('o chat do assistente (BE-E3)'),
  item_fila: so('o motor de processos (B2)'),
  lead: CRM,
  conversa: CRM,
  mensagem: CRM,
  documento: ARQUIVOS,
  registro_entrega: ARQUIVOS,
  nota_emitida: so('notas.* e nota.* (BE-E4A); a emissão ainda por criar'),
  // Timesheet: só o que confere que a pessoa é a dona e monta a sessão por dentro.
  sessao_trabalho: { ...TEMPO, metodos: ['confirmar', 'corrigir', 'contestar', 'decidirContestacao', 'lancarManual', 'duplicarManual', 'pararCronometro'] },
  item_confirmacao: { ...TEMPO, metodos: ['marcar', 'confirmar', 'confirmarLote', 'descartar'] },
  ausencia: TEMPO,
  custo_hora: TEMPO,
  vinculo_extensao: TEMPO,
  pulso_portal: TEMPO,
  portal_extensao: TEMPO,
  conector_core: TEMPO,
  equivalencia_core: TEMPO,
  duracao_padrao: TEMPO,
  fechamento_timesheet: TEMPO,
  contrato_honorarios: FIN,
  item_contrato: FIN,
  aditivo: FIN,
  item_tabela_avulsos: FIN,
  servico_avulso: FIN,
  despesa_adiantada: FIN,
  lote_faturamento: FIN,
  cobranca: FIN,
  parcela: FIN,
  recebimento: FIN,
  nota_servico_escritorio: FIN,
  conta_bancaria: FIN,
  lancamento: FIN,
  conta_pagar: FIN,
  centro_custo: FIN,
  categoria_gerencial: FIN,
  regra_categorizacao: FIN,
  fechamento_financeiro: FIN,
  politica_financeira: FIN,
  cenario_caixa: FIN,
  // BPO: nenhuma trilha da onda 2 traz as ferramentas dele. Fica o cadastro sem dinheiro nem acesso e a
  // transição com regra própria. De fora, de propósito: `contas.capturar`, `alcadas.propor` e
  // `documentosBpo.receber` (aceitam etapa e situação de quem chama), `lotes.aprovar`, `recusar` e
  // `liberar` e `alcadas.aceitar` e `recusar` (o nome de quem decide vem na chamada),
  // `contas.tirarDoLote`, `lotes.refazer`, `lotes.expirar` e `alcadas.retirar` (não conferem o estado).
  subinquilino: { ...BPO, atualizar: ['tema_id', 'modo_contato', 'convidados_max'] },
  bpo_configuracao: { ...BPO, atualizar: ['pesos', 'limiar_amarelo', 'limiar_vermelho'] },
  bpo_rotina: { ...BPO, criar: ['cliente_id', 'cadencia', 'nome', 'quando', 'codigo', 'ativa'], atualizar: ['cadencia', 'nome', 'quando', 'ativa'], outras: ['excluir', 'reordenar'] },
  bpo_conta: { ...BPO, metodos: ['conferir', 'clienteConfere', 'porNoProximoLote', 'cancelar', 'marcarPaga'] },
  bpo_item_fila: { ...BPO, metodos: ['completar', 'passarBola', 'reatribuir', 'resolver', 'reabrir'] },
  bpo_documento: { ...BPO, metodos: ['registrarLeitura', 'lancar', 'anexar', 'vincularComprovante', 'descartar'] },
  bpo_perfil: BPO,
  bpo_conexao_erp: BPO,
  bpo_conta_bancaria: BPO,
  bpo_fornecedor: BPO,
  bpo_lote: BPO,
  bpo_alcada: BPO,
  bpo_transacao: BPO,
  bpo_entrega: BPO,
  bpo_volume: BPO,
  bpo_convidado: BPO,
}

/** Objetos de operação da S08b, que não são repositório de uma tabela. */
export const OBJETOS_DE_OPERACAO: Record<string, RegraDeEscrita> = {
  filaOperacao: { ...BPO, metodos: ['comentar', 'cobrar', 'resolver', 'reabrir'] },
  conciliacaoOperacao: { ...BPO, metodos: ['conciliar', 'desfazer', 'marcarBaixaLancada', 'marcarContaLancada'] },
  fechamentoOperacao: { ...BPO, metodos: ['aprovarRascunho', 'executar', 'reabrir'] },
}

/** Campos que a tela manda e o servidor põe ou confere sozinho. */
const DO_SERVIDOR = new Set(['id', 'escritorio_id', 'criado_em', 'atualizado_em', 'versao_linha', 'ordem'])
const GENERICAS = new Set(['criar', 'atualizar', 'arquivar', 'desarquivar', 'excluir', 'reordenar', 'mover', 'reverter', 'desfazerCriacao'])
const objeto = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/**
 * O que a porta genérica recusa desta operação: `null` se aceita, `''` se a operação inteira é
 * recusada, ou o nome do primeiro campo que não é aceito.
 */
export function recusaDaOperacao(regra: RegraDeEscrita | undefined, metodo: string, argumentos: unknown[]): string | null {
  if (!regra) return ''
  if (!GENERICAS.has(metodo)) return regra.metodos?.includes(metodo) ? null : ''
  if (metodo === 'criar') return regra.criar ? foraDe(regra.criar, preenchidos(objeto(argumentos[0]))) : ''
  if (metodo === 'atualizar') return regra.atualizar ? foraDe(regra.atualizar, objeto(argumentos[1])) : ''
  return (regra.outras as string[] | undefined)?.includes(metodo) ? null : ''
}

/** O mesmo para uma linha do comando `linhas`: a nova pelos campos de criar; a que existe, só pelo que mudou. */
export function recusaDaLinha(regra: RegraDeEscrita | undefined, linha: Record<string, unknown>, antes: Record<string, unknown> | undefined, igual: (a: unknown, b: unknown) => boolean): string | null {
  const campos = antes ? regra?.atualizar : regra?.criar
  if (!campos) return ''
  const mudou = antes ? Object.fromEntries(Object.entries(linha).filter(([k, v]) => !igual(v ?? null, antes[k] ?? null))) : preenchidos(linha)
  return foraDe(campos, mudou)
}

/** Na linha nova, campo vazio é o mesmo que não mandar. Na que existe, esvaziar também é mudar. */
const preenchidos = (dados: Record<string, unknown>) => Object.fromEntries(Object.entries(dados).filter(([, v]) => v !== undefined && v !== null))
const foraDe = (aceitos: string[], dados: Record<string, unknown>) => Object.keys(dados).find((k) => !DO_SERVIDOR.has(k) && !aceitos.includes(k)) ?? null

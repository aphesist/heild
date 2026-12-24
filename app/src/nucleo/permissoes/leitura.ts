import { autorizar, type Alvo } from './autorizar'
import { alvoDoCartao, estaNaLista, quemPodeAprovar, type CartaoADecidir } from './decisao'
import { podeLerDocumento } from './documentos'
import { ferramentas } from './ferramentas'
import type { Ator, Contexto, Perfil } from './perfil'
import { FIN, FIN_QUALQUER_ABA, REGRAS_DE_LEITURA, type RegraDeLeitura } from './regras-leitura'
import type { NomeTabela, Registro } from '../modelo/entidades'

/**
 * Quem lê o quê (B5; ARQUITETURA 6.1 e 6.3). Uma regra só para o `sincronizar`, o SSE
 * (`/v1/eventos/fluxo`) e o `useConsulta`, rodando igual no navegador e no servidor:
 *
 *  - **classe** da tabela: 1 inteira na sessão, 2 janela do trabalho aberto, 3 só por
 *    consulta paginada (nunca no `sincronizar`);
 *  - **linha a linha**, a função `autorizar` no nível ler, com o setor e o cliente da linha
 *    (setor, carteira e exceção por tela); o que é da pessoa (aviso, conversa interna) só
 *    vai para ela; a pessoa do cliente só recebe o que é do cliente dela.
 *
 * As tabelas das fases seguintes (CRM na F5; Timesheet, Financeiro e BPO na F6; documentos
 * na F2) seguem na classe 1 de transição, ainda filtradas por setor e carteira: o desenho
 * deixa a tabela ainda não migrada seguir como está, só com dado de demonstração
 * (ARQUITETURA 5). A classe definitiva delas está em `CLASSE_DESENHO`.
 */

export type Classe = 1 | 2 | 3

/**
 * Classe de cada tabela no desenho (ARQUITETURA 6.1). Toda tabela declara a sua: sem ela o typecheck
 * falha. É a que vale fora da demonstração; nela, ver `TABELAS_F1`.
 */
export const CLASSE_DESENHO: Record<NomeTabela, Classe> = {
  // 1 · Inteira na sessão: cadastro e configuração
  escritorio: 1, assinatura: 1, pessoa: 1, identidade: 1, usuario: 1, vinculo_setor: 1, excecao_tela: 1, carteira_cliente: 1, convite: 1, setor: 1,
  cliente: 1, versao_perfil: 1, obrigacao: 1, lead: 1, integrante: 1, registro_tela: 1, custo_hora: 1, vinculo_extensao: 1, portal_extensao: 1,
  conector_core: 1, equivalencia_core: 1, duracao_padrao: 1, subinquilino: 1, bpo_configuracao: 1, bpo_perfil: 1, bpo_conexao_erp: 1,
  bpo_conta_bancaria: 1, bpo_fornecedor: 1, bpo_alcada: 1, bpo_rotina: 1, bpo_convidado: 1, contrato_honorarios: 1, item_contrato: 1,
  item_tabela_avulsos: 1, conta_bancaria: 1, centro_custo: 1, categoria_gerencial: 1, regra_categorizacao: 1, politica_financeira: 1,
  // 2 · Janela
  tarefa: 2, conversa: 2, cartao_aprovacao: 2, notificacao: 2, item_fila: 2, mensagem_integrante: 2, conversa_interna: 2, participacao: 2,
  sessao_trabalho: 2, item_confirmacao: 2, ausencia: 2, cobranca: 2, parcela: 2, conta_pagar: 2, nota_emitida: 2, servico_avulso: 2,
  despesa_adiantada: 2, lote_faturamento: 2, fechamento_timesheet: 2, fechamento_financeiro: 2, cenario_caixa: 2, aditivo: 2,
  bpo_item_fila: 2, bpo_lote: 2, bpo_conta: 2,
  // 3 · Consulta paginada
  evento: 3, mensagem: 3, mensagem_interna: 3, documento: 3, registro_entrega: 3, lancamento: 3, recebimento: 3,
  nota_servico_escritorio: 3, bpo_transacao: 3, bpo_entrega: 3, bpo_volume: 3, bpo_documento: 3, pulso_portal: 3,
}

/**
 * As tabelas que a F1 já migrou (ARQUITETURA 7, F1: os repositórios do núcleo). Só nelas a
 * classe do desenho vale na demonstração; as outras ficam nela na classe 1 de transição até a tela
 * delas consultar por página. Fora da demonstração vale sempre a do desenho (BE-SYNC).
 */
export const TABELAS_F1 = new Set<NomeTabela>([
  'escritorio', 'assinatura', 'setor', 'usuario', 'vinculo_setor', 'excecao_tela', 'carteira_cliente', 'convite', 'pessoa', 'identidade',
  'cliente', 'versao_perfil', 'obrigacao', 'tarefa', 'cartao_aprovacao', 'notificacao', 'conversa_interna', 'participacao', 'mensagem_interna',
  'registro_tela', 'evento',
])

export const classeDaTabela = (t: NomeTabela, demonstracao = true): Classe => (!demonstracao || TABELAS_F1.has(t) ? CLASSE_DESENHO[t] : 1)

/** Janela da classe 2, em dias, para o que já fechou (o aberto vai sempre). */
export const JANELA_DIAS: Partial<Record<NomeTabela, number>> = { tarefa: 60, cartao_aprovacao: 30 }

/**
 * Fora da demonstração, a janela das outras tabelas grandes da classe 2 (BE-SYNC). `aberta`: o estado em
 * que a linha vai sempre, tenha a idade que tiver. As que não estão aqui vão inteiras, ainda filtradas
 * pela leitura, até a fase delas definir a janela.
 */
export const JANELA_FORA_DA_DEMO: Partial<Record<NomeTabela, { dias: number; campo: string; aberta?: { campo: string; valores: string[] } }>> = {
  conversa: { dias: 60, campo: 'ultima_mensagem_em', aberta: { campo: 'status', valores: ['nova', 'em_atendimento', 'aguardando_cliente', 'aguardando_interno'] } },
  sessao_trabalho: { dias: 62, campo: 'inicio' },
  item_confirmacao: { dias: 60, campo: 'inicio', aberta: { campo: 'situacao', valores: ['pendente', 'marcado'] } },
  ausencia: { dias: 90, campo: 'fim' },
  notificacao: { dias: 60, campo: 'criado_em' },
  mensagem_integrante: { dias: 60, campo: 'criado_em' },
}

type Linha = Registro & Record<string, unknown>

/**
 * O cartão e o evento levam o valor no texto e nos argumentos: os das ferramentas do Financeiro
 * são lidos pela mesma aba da ferramenta.
 */
const LER_DA_ABA: Record<string, string> = {
  'aba.financeiro.contratos': FIN.contratos,
  'aba.financeiro.cobrancas': FIN.cobrancas,
  'aba.financeiro.contas_pagar': FIN.pagar,
  'aba.financeiro.conciliacao': FIN.conciliacao,
  'aba.financeiro.visao': FIN.visao,
  'aba.financeiro.caixa': FIN.visao,
}
const LER_POR_FERRAMENTA = new Map<string, string[]>([['custo_hora.definir', [FIN.resultado]]])
for (const f of ferramentas) {
  if (f.modulo !== 'financeiro' || f.nivel === 'ler') continue
  LER_POR_FERRAMENTA.set(f.nome, [LER_DA_ABA[f.tela ?? ''] ?? FIN.resultado])
}
const COM_FERRAMENTA = new Set<NomeTabela>(['cartao_aprovacao', 'evento'])
/** O cartão de uma ferramenta só do BPO (o lote de pagamento) é do setor dele, mesmo com cliente. */
const SO_DO_BPO = new Set(ferramentas.filter((f) => f.modulo === 'bpo').map((f) => f.nome))
/** O integrante do Financeiro: a conversa do time com ele fala de fatura e honorário (09, 10.6 e R4). */
const SESSAO_DO_FINANCEIRO = 'time:i-financeiro'
/** A conversa da pessoa com o Assistente: a linha da mensagem e a cópia que a tela guarda. */
const CONVERSA_PARTICULAR = 'assistente:'
const TELA_PARTICULAR = 's01:assistente:'
/** O que aconteceu com um cartão (criado, decidido, comentado, cancelado): a frase traz o resumo dele. */
const EVENTO_DE_CARTAO = /^(cartao_aprovacao|aprovacao)\./
/** Integrantes que atendem o escritório inteiro. */
const SETORES_DE_TODOS = new Set(['geral', 'consultor'])

/**
 * Decisão do Enzo de 15/11/2026: a lista da equipe é de toda a equipe, como o diretório do
 * Teams (nome, foto, setor, papel e carteira). O que é custo e desempenho de cada pessoa fica
 * com Gestor e Administrador (`gestores` e `pessoa` em `regras-leitura.ts`). Salário e
 * avaliações ainda não têm tabela: quando tiverem, a regra é declarada lá.
 */
const gereOuAdministra = (p: Perfil) => p.papel === 'administrador' || p.papel === 'gestor'

/**
 * Quem vê o custo-hora do escritório, na sincronização e nos relatórios: Administrador e Gestor;
 * com a restrição ligada na configuração do Timesheet, só o Administrador.
 */
export const veCustoHora = (papel: string | undefined, soAdministrador: boolean | undefined) => papel === 'administrador' || (papel === 'gestor' && !soAdministrador)

/** Os eventos sobre o tempo de alguém (os do mês e da configuração são do escritório). */
const EVENTO_DA_PESSOA = /^(ausencia\.|extensao\.(?!portal)|timesheet\.(confirmar|confirmar_lote|contestar|decidir_contestacao|lancar|lancamento\.|cronometro\.|revisar_anomalia|atribuir_artefato|registrar|descartar|marcar))/

/** O alvo de autorização de uma linha: setor e cliente, quando a linha tem. */
export function alvoDaLinha(t: NomeTabela, l: Linha): Alvo {
  if (t === 'cliente') return { cliente_id: l.id }
  if (t === 'cartao_aprovacao') return alvoDoCartao(l as CartaoADecidir)
  // Conversa que ainda não tem setor está na triagem: é de Gestão e Atendimento (04, 3.2).
  if (t === 'conversa' && !l.setor_id) return { setor_id: 'gestao_atendimento', cliente_id: typeof l.cliente_id === 'string' ? l.cliente_id : null }
  if (t === 'obrigacao') return { setor_id: (l.gera_tarefa_para_setor as string | null) ?? null }
  const setor = typeof l.setor_id === 'string' ? l.setor_id : null
  const cliente = typeof l.cliente_id === 'string' ? l.cliente_id : typeof l.titular_cliente_id === 'string' ? l.titular_cliente_id : null
  return { ...(setor ? { setor_id: setor } : {}), ...(cliente ? { cliente_id: cliente } : {}) }
}

/** As ferramentas do catálogo com que a linha é lida (basta uma permitir), ou o alcance direto. */
function ferramentasDeLeitura(t: NomeTabela, l: Linha, alvo: Alvo): string[] | 'equipe' | 'administrador' {
  const { equipe } = REGRAS_DE_LEITURA[t]
  const daFerramenta = COM_FERRAMENTA.has(t) ? LER_POR_FERRAMENTA.get(String(l.ferramenta)) : undefined
  if (daFerramenta) return daFerramenta
  // O evento do cartão se lê como o cartão: sem setor nem cliente, é do Administrador e de quem agiu.
  if (t === 'cartao_aprovacao' || (t === 'evento' && EVENTO_DE_CARTAO.test(String(l.nome)))) {
    if (SO_DO_BPO.has(String(l.ferramenta))) return ['bpo.ler']
    if (alvo.setor_id) return ['tarefa.listar']
    // Cartão de execução sempre diz o setor: sem ele, a carteira não abre o que o motor preparou.
    return alvo.cliente_id && !l.execucao_id ? ['cliente.listar'] : 'administrador'
  }
  // O caixa é do escritório ou da empresa do BPO (titular): cada um segue o próprio setor (10, F1).
  if (typeof equipe === 'object') return l.titular_tipo && l.titular_tipo !== 'escritorio' ? ['bpo.ler'] : equipe.ferramentas
  if (equipe === 'equipe') return 'equipe'
  // Linha de um setor: o vínculo ao setor manda (a ferramenta de leitura do Painel, setor = alvo).
  if (alvo.setor_id) return ['tarefa.listar']
  // Linha só de um cliente: a carteira manda.
  if (alvo.cliente_id) return ['cliente.listar']
  return equipe === 'linha' ? 'administrador' : 'equipe'
}

/** O que é da pessoa: só ela recebe (aviso, conversa interna de que participa). */
function daPessoa(t: NomeTabela, l: Linha, usuarioId: string, participacoes: ReadonlySet<string>): boolean | null {
  if (t === 'registro_tela' && l.id.startsWith(TELA_PARTICULAR)) return l.id === TELA_PARTICULAR + usuarioId
  // O estado da extensão e a pausa são só da pessoa: pausar é direito, não é dado de gestão.
  if (t === 'vinculo_extensao') return l.usuario_id === usuarioId
  if (t === 'notificacao') {
    const ids = Array.isArray(l.destinatario_ids) ? (l.destinatario_ids as string[]) : []
    return l.destinatario_tipo !== 'usuario' || ids.includes(usuarioId)
  }
  if (t === 'participacao') return l.usuario_id === usuarioId || participacoes.has(String(l.conversa_interna_id))
  if (t === 'conversa_interna') return l.tipo === 'canal_geral' || l.tipo === 'canal_setor' || participacoes.has(l.id)
  if (t === 'mensagem_interna') return participacoes.has(String(l.conversa_interna_id)) || null
  return null
}

export interface EscopoLeitura {
  ctx: Contexto
  /** Conversas internas de que a pessoa participa (para canal privado e grupo). */
  participacoes?: ReadonlySet<string>
  /** Conversas internas abertas a todos (canais), para a leitura de mensagem interna. */
  canais?: ReadonlySet<string>
  /**
   * Conversas com cliente que a pessoa lê: as dos setores dela e o histórico das que foram transferidas
   * para eles (04, 10.1). A mensagem não tem setor: segue a conversa dela.
   */
  conversas?: ReadonlySet<string>
  /** O setor de cada integrante, para a conversa do time com ele. */
  integrantes?: ReadonlyMap<string, string>
  /** Ligado pelo escritório: o custo-hora só o Administrador lê (desligado: Gestor e Administrador). */
  custoSoAdmin?: boolean
  /** Do Gestor: quem está num setor que ele gere (para a linha que é da pessoa e não tem setor). */
  equipeGerida?: ReadonlySet<string>
}

/** A conversa com um integrante: a do Assistente é de quem escreveu; a do time, de quem tem o setor dele. */
function podeLerDoIntegrante(e: EscopoLeitura, l: Linha, perfil: Perfil | undefined): boolean {
  const chave = String(l.sessao_chave)
  if (chave.startsWith(CONVERSA_PARTICULAR)) return !!perfil && ((l.extras as { dono_id?: unknown } | null | undefined)?.dono_id ?? l.autor_id) === perfil.usuario_id
  if (chave === SESSAO_DO_FINANCEIRO) return FIN_QUALQUER_ABA.some((f) => autorizar(e.ctx, f, {}, 'ler').permitido)
  const setor = e.integrantes?.get(chave.slice(chave.indexOf(':') + 1))
  if (!setor) return !perfil || perfil.papel === 'administrador'
  return SETORES_DE_TODOS.has(setor) || autorizar(e.ctx, 'tarefa.listar', { setor_id: setor.startsWith('bpo_') ? 'bpo_financeiro' : setor }, 'ler').permitido
}

/** O cartão de quem o decide, o decidiu, o pediu ou responde por ele, seja de que setor for. */
function ehDoCartao(ctx: Contexto, l: Linha, perfil: Perfil | undefined): boolean {
  if (ctx.ator.tipo === 'integrante' && l.pedido_por_id === ctx.ator.id) return true
  if (!perfil) return false
  return [l.usuario_dono_id, l.pedido_por_id, l.decidido_por].includes(perfil.usuario_id) || estaNaLista(perfil, quemPodeAprovar(l as CartaoADecidir))
}

/**
 * A pessoa (ou o integrante, ou a pessoa do cliente) pode ler esta linha? É a mesma decisão
 * no `sincronizar`, no aviso do SSE e no `useConsulta`.
 */
export function podeLerLinha(e: EscopoLeitura, t: NomeTabela, l: Linha): boolean {
  const a = e.ctx.ator
  if (a.tipo === 'sistema') return true
  // Tabela sem regra declarada não sai para ninguém.
  const regra = REGRAS_DE_LEITURA[t] as RegraDeLeitura | undefined
  if (!regra) return false
  if (a.tipo === 'pessoa_cliente') {
    if (regra.cliente === 'nunca') return false
    if (t === 'cliente') return l.id === a.cliente_id
    if (typeof l.cliente_id === 'string') return l.cliente_id === a.cliente_id && (SO_DO_CLIENTE[t]?.(l, a.pessoa_id) ?? true)
    return regra.cliente === 'geral'
  }
  // Folha e holerite: só quem a tabela de `documentos.ts` diz.
  if (t === 'documento' && !podeLerDocumento(e.ctx, l)) return false
  const perfil = a.tipo === 'pessoa' ? a.perfil : a.dono
  if (perfil) {
    const propria = daPessoa(t, l, perfil.usuario_id, e.participacoes ?? new Set())
    if (propria === false) return false
    if (t === 'mensagem_interna' && propria === null && !(e.canais ?? new Set()).has(String(l.conversa_interna_id))) return false
  }
  // O evento do tempo e da ausência de alguém é dado da pessoa, não linha do tempo da equipe
  // (05, 8.2: o colega nunca vê horas nem contestações de outros).
  // Pausar a extensão é direito, não é dado de gestão: nem a tentativa recusada sai da pessoa.
  if (t === 'evento' && l.ferramenta === 'extensao.pausar') return !!perfil && l.ator_id === perfil.usuario_id
  if (t === 'evento' && EVENTO_DA_PESSOA.test(String(l.ferramenta))) {
    if (!perfil) return false
    const dono = String(l.usuario_dono_id ?? l.ator_id)
    if (dono === perfil.usuario_id || l.ator_id === perfil.usuario_id || perfil.papel === 'administrador') return true
    if (perfil.papel !== 'gestor') return false
    const setor = typeof l.setor_id === 'string' ? l.setor_id : null
    if (!setor) return !!e.equipeGerida?.has(dono)
    return perfil.vinculos.some((v) => v.modo === 'gestao' && v.setor === setor)
  }
  if (t === 'conversa' && e.conversas?.has(l.id)) return true
  if (regra.equipe === 'conversa') return !perfil || perfil.papel === 'administrador' || !!e.conversas?.has(String(l.conversa_id))
  if (regra.equipe === 'gestores' && !(perfil && gereOuAdministra(perfil))) return false
  if (t === 'custo_hora' && !veCustoHora(perfil?.papel, e.custoSoAdmin)) return false
  if (regra.equipe === 'pessoa') {
    if (!perfil) return false
    if ((l.usuario_dono_id ?? l.usuario_id) === perfil.usuario_id || perfil.papel === 'administrador') return true
    const setor = typeof l.setor_id === 'string' ? l.setor_id : null
    if (perfil.papel !== 'gestor') return false
    // Linha sem setor (pulso, ausência): vale o setor da pessoa.
    if (!setor && e.equipeGerida) return e.equipeGerida.has(String(l.usuario_dono_id ?? l.usuario_id))
    return perfil.vinculos.some((v) => v.modo === 'gestao' && (!setor || v.setor === setor))
  }
  // O que é da própria pessoa (a sessão de trabalho dela, o que um integrante fez em nome dela) ela sempre vê.
  if (perfil && (l.usuario_id === perfil.usuario_id || l.usuario_dono_id === perfil.usuario_id)) return true
  const alvo = alvoDaLinha(t, l)
  if (t === 'mensagem_integrante') return podeLerDoIntegrante(e, l, perfil)
  if (t === 'cartao_aprovacao' && ehDoCartao(e.ctx, l, perfil)) return true
  const fs = ferramentasDeLeitura(t, l, alvo)
  if (fs === 'equipe') return true
  if (fs === 'administrador') return !perfil || perfil.papel === 'administrador'
  return fs.some((f) => autorizar(e.ctx, f, alvo, 'ler').permitido)
}

/** O que o escritório espera dele. Com `orgao`, os itens são o protocolo de um órgão, não pendência dele. */
const itensDele = (l: Linha) => {
  const d = l.aguardando_detalhe as { itens?: string[]; orgao?: unknown } | null | undefined
  return d?.itens?.length && !d.orgao ? d.itens : null
}

const EM_PREPARO = new Set(['rascunho', 'aguardando_aprovacao'])
/** Linhas do cliente que ele não recebe: o trabalho interno do escritório sobre ele. */
const SO_DO_CLIENTE: Partial<Record<NomeTabela, (l: Linha, pessoa?: string) => boolean>> = {
  // Só o que ele pediu e o que o escritório espera dele (06, 4.1 e 4.3).
  tarefa: (l) => l.origem === 'pedido_cliente' || l.status === 'aguardando_cliente' || (!!itensDele(l) && l.status !== 'concluida' && l.status !== 'cancelada'),
  bpo_item_fila: (l) => l.visibilidade === 'compartilhada',
  // Só para o lote dizer "fornecedor recorrente": o que é novo ou mudou de banco é conferência do escritório.
  bpo_fornecedor: (l) => l.risco === 'recorrente',
  // O documento que o escritório liberou, ou que ele mesmo mandou.
  documento: (l) => l.visivel_ao_cliente === true || l.enviado_por_tipo === 'pessoa' || l.origem === 'upload_cliente_app',
  // O que ainda está em preparo é do escritório.
  contrato_honorarios: (l) => l.situacao !== 'rascunho',
  cobranca: (l) => !EM_PREPARO.has(String(l.situacao)),
  nota_servico_escritorio: (l) => !EM_PREPARO.has(String(l.situacao)),
  // O aviso à equipe sobre o cliente não é aviso ao cliente (`todos` é a equipe inteira). O de pessoa é de quem está na lista; sem lista, de todas as pessoas da empresa.
  notificacao: (l, pessoa) => l.destinatario_tipo === 'pessoa' && (!Array.isArray(l.destinatario_ids) || !l.destinatario_ids.length || (!!pessoa && l.destinatario_ids.includes(pessoa))),
}
const BASE = ['id', 'escritorio_id', 'criado_em', 'atualizado_em', 'arquivado_em', 'ordem', 'versao_linha']
const DELE = [...BASE, 'cliente_id']
const campos = (base: string[], nomes: string): readonly string[] => [...base, ...nomes.split(' ')]
/**
 * O que o app do cliente recebe: lista fechada, tabela a tabela e campo a campo (BE-E2). Tabela fora da
 * lista não vai; campo fora da lista também não, nem o que for criado depois. Vale igual no `sincronizar`,
 * no aviso do SSE, na leitura tipada e na resposta das escritas.
 *
 * `extras` nunca está aqui: dele só saem as chaves de `EXTRAS_DO_CLIENTE` e o que `projetarParaOCliente`
 * monta para a tarefa e o documento.
 */
export const CAMPOS_DO_CLIENTE: Partial<Record<NomeTabela, readonly string[]>> = {
  escritorio: campos(BASE, 'razao_social nome_fantasia cnpj crc fuso_horario situacao tema_id'),
  setor: campos(BASE, 'codigo nome_padrao nome_exibido ativo'),
  usuario: campos(BASE, 'nome papel situacao'),
  cliente: campos(BASE, 'tipo codigo documento nome estado_ciclo regime servicos_contratados'),
  versao_perfil: campos(DELE, 'vigente_de vigente_ate regime cnaes uf municipio_ibge servicos_contratados'),
  tarefa: campos(DELE, 'setor_id atividade_id titulo competencia origem status status_desde prazo_legal prazo_interno conversa_id'),
  conversa: campos(DELE, 'setor_id pessoa_id pessoa_nome status canal_resposta_atual ultima_mensagem_em'),
  // Sem `caminho` e `backend_id`: a pasta do escritório e o índice são de dentro.
  documento: campos(DELE, 'tipo competencia nome_arquivo mime tamanho_bytes hash_sha256 origem visivel_ao_cliente versao versao_de tarefa_id'),
  notificacao: campos(DELE, 'setor_id destinatario_tipo categoria prioridade titulo corpo acao publicada_por_tipo quando'),
  cobranca: campos(DELE, 'numero competencia linhas valor vencimento meio situacao paga_em substitui_id'),
  contrato_honorarios: campos(DELE, 'numero versao vigente_de vigente_ate situacao dia_vencimento meio_pagamento indice data_base politica_13o'),
  servico_avulso: campos(DELE, 'atividade_id descricao valor origem tarefa_id situacao cobranca_id'),
  despesa_adiantada: campos(DELE, 'tipo descricao valor pago_em situacao cobranca_id'),
  nota_servico_escritorio: campos(DELE, 'cobranca_id numero competencia servico codigo iss valor retencoes situacao substitui_id'),
  nota_emitida: campos(DELE, 'numero situacao'),
  bpo_perfil: campos(DELE, 'situacao escopo modo_pagamento teto_m2 responsavel_nome caixa_minimo termo_aceito_em janela escalonamento sla volume honorario fluxo'),
  bpo_alcada: campos(DELE, 'situacao faixa1 faixa2 janela pessoas proposta_por_nome aceito_por aceito_em vigencia_ate'),
  bpo_conexao_erp: campos(DELE, 'provedor modo situacao ultima_sincronizacao'),
  // Sem `alerta`: a equipe escreve nele o que é de dentro (o fornecedor que mudou de banco, a dúvida da conferência).
  bpo_conta: campos(DELE, 'tipo contraparte categoria valor vencimento etapa lote_id motivo'),
  bpo_conta_bancaria: campos(DELE, 'nome saldo saldo_em via consentimento_ate'),
  bpo_entrega: campos(DELE, 'competencia tipo situacao documento_id enviado_em'),
  bpo_fornecedor: campos(DELE, 'nome risco'),
  bpo_item_fila: campos(DELE, 'departamento tipo texto codigo prazo prazo_legal bola situacao faltando valor visibilidade'),
  bpo_lote: campos(DELE, 'titulo conta_ids total saldo expira_em situacao aprovacoes removidos motivo preparado_por conferido_por aprovadores_necessarios modo_pagamento cartao_id'),
  bpo_volume: campos(DELE, 'competencia itens contestacoes situacao extra_valor'),
}

/** De `extras`, onde a tela do escritório guarda anotação, ficha e rascunho, o cliente só recebe estas chaves. */
const EXTRAS_DO_CLIENTE: Partial<Record<NomeTabela, string[]>> = {
  bpo_volume: ['extrato_enviado_em', 'prazo_contestacao'],
  bpo_alcada: ['modo_pagamento', 'teto_m2'],
}

/** A linha para a pessoa do cliente: só os campos da lista. Lista que não vai chega vazia, e não ausente: a tela a percorre. */
function projetarParaOCliente(t: NomeTabela, l: Linha, a: Extract<Ator, { tipo: 'pessoa_cliente' }>): Linha {
  const vao = new Set(CAMPOS_DO_CLIENTE[t] ?? ['id'])
  const r: Record<string, unknown> = {}
  for (const [c, v] of Object.entries(l)) if (vao.has(c)) r[c] = v
    else if (Array.isArray(v)) r[c] = []
  // Vazia, e não nula: a tela lê o cenário de dentro dela.
  if (t === 'escritorio') r.configuracao = {}
  // O nome do contato só vai como alguém da equipe o confirmou (`pessoa_nome_cliente`, que o banco calcula), a ele mesmo
  // ou ao sócio. O do cadastro (`pessoa_nome`), que um integrante pode ter escrito, não vai a ninguém do cliente.
  if (t === 'conversa') r.pessoa_nome = a.papeis?.includes('socio') || (!!a.pessoa_id && l.pessoa_id === a.pessoa_id) ? (l.pessoa_nome_cliente ?? null) : null
  if (t === 'mensagem' && l.autor_tipo === 'pessoa' && 'autor_nome' in r) r.autor_nome = null
  if ('extras' in l) {
    const extras = (l.extras ?? {}) as Record<string, unknown>
    const levam = (EXTRAS_DO_CLIENTE[t] ?? []).filter((c) => c in extras)
    r.extras = levam.length ? Object.fromEntries(levam.map((c) => [c, extras[c]])) : null
  }
  const x = (l.extras ?? {}) as { pedido?: { tipo?: unknown }; area?: unknown }
  // Do pedido vai só o tipo, que ele mesmo escolheu; do que falta, só os itens.
  if (t === 'tarefa' && l.origem === 'pedido_cliente' && typeof x.pedido?.tipo === 'string') r.extras = { pedido: { tipo: x.pedido.tipo } }
  if (t === 'tarefa' && 'aguardando_detalhe' in l) {
    const itens = itensDele(l)
    r.aguardando_detalhe = itens ? { itens } : null
  }
  if (t === 'documento') r.extras = { area: x.area ?? null }
  // Quem aprovou, quando e por onde; o id do login fica na trilha do escritório.
  if (t === 'bpo_lote' && Array.isArray(l.aprovacoes)) r.aprovacoes = (l.aprovacoes as Record<string, unknown>[]).map(({ nome, quando, canal }) => ({ nome, quando, canal }))
  return r as Linha
}

/** Linha da janela da classe 2: aberta, ou fechada há menos de `JANELA_DIAS`. */
export function naJanela(t: NomeTabela, l: Linha, agora = Date.now()): boolean {
  const dias = JANELA_DIAS[t]
  if (!dias) return true
  const limite = new Date(agora - dias * 86_400_000).toISOString()
  if (t === 'tarefa') return (l.status !== 'concluida' && l.status !== 'cancelada') || String(l.atualizado_em ?? l.criado_em) >= limite
  if (t === 'cartao_aprovacao') return l.status === 'pendente' || String(l.decidido_em ?? l.atualizado_em ?? l.criado_em) >= limite
  return true
}

/**
 * A linha como a conta pode ver: some só o campo restrito, quando o resto da linha é dela.
 *  - para a pessoa do cliente, ver `projetarParaOCliente`;
 *  - o honorário do BPO e do contratante é de quem gere o setor, e a margem é só do
 *    Administrador (09, R8; 10, 5.4): o Membro do BPO vê o caixa da empresa, nunca o que ela
 *    paga ao escritório. Quem não vê o campo também não o grava (a escrita pede gestão).
 */
export function projetarLinha(e: EscopoLeitura, t: NomeTabela, l: Linha): Linha {
  const a = e.ctx.ator
  if (a.tipo === 'sistema') return l
  // A resposta guardada da decisão leva as linhas que a ação mexeu: é só do servidor.
  if (t === 'cartao_aprovacao' && 'resposta' in l) {
    const { resposta: _doServidor, ...resto } = l
    return resto as Linha
  }
  // O recado ao integrante repete a frase e os valores do cartão, que pode ser mais restrito que o setor (a aba do Financeiro): é só do servidor.
  if (t === 'item_fila' && 'resumo' in l) {
    const { resumo: _doServidor, ...resto } = l
    return resto as Linha
  }
  if (a.tipo === 'pessoa_cliente') return projetarParaOCliente(t, l, a)
  // O honorário guardado na versão do perfil é do contrato: a carteira abre o cadastro, não o que a empresa paga.
  if (t === 'versao_perfil' && l.honorario != null && !autorizar(e.ctx, FIN.contratos, alvoDaLinha(t, l), 'ler').permitido) return { ...l, honorario: null } as Linha
  // Com o custo-hora restrito ao Administrador, o custo não sai nem se deduz: o da máquina (sessão de
  // integrante e evento) e, no fechamento, o custo-hora, o honorário e o variável, de onde ele se calcula.
  if (e.custoSoAdmin) {
    if ((t === 'sessao_trabalho' || t === 'evento') && l.custo) return { ...l, custo: { ...(l.custo as object), centavos: undefined } } as Linha
    if (t === 'fechamento_timesheet') {
      const { custo_hora: _hora, honorario: _honorario, variaveis: _variaveis, ...resto } = l as Linha & Record<string, unknown>
      return resto as Linha
    }
  }
  const campos = HONORARIO_DO_BPO[t]
  const perfil = a.tipo === 'pessoa' ? a.perfil : a.dono
  if (!campos || !perfil || perfil.papel === 'administrador') return l
  const gere = perfil.vinculos.some((v) => v.setor === 'bpo_financeiro' && v.modo === 'gestao')
  const some = [...(gere ? [] : campos.honorario), ...(campos.margem ?? [])]
  if (!some.length) return l
  const r = { ...l, ...Object.fromEntries(some.map((c) => [c, null])) } as Linha
  // O crédito do SLA fechado é um percentual do honorário: some junto.
  const extras = l.extras as { sla_fechado?: object } | null | undefined
  if (!gere && extras?.sla_fechado) r.extras = { ...extras, sla_fechado: { ...extras.sla_fechado, credito: null } } as Linha['extras']
  return r
}
const HONORARIO_DO_BPO: Partial<Record<NomeTabela, { honorario: string[]; margem?: string[] }>> = {
  bpo_perfil: { honorario: ['honorario'] },
  bpo_volume: { honorario: ['extra_valor'] },
  subinquilino: { honorario: ['honorario_mes'], margem: ['margem'] },
}

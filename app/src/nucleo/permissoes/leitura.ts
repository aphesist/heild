import { autorizar, type Alvo } from './autorizar'
import { ferramentas } from './ferramentas'
import type { Contexto, Perfil } from './perfil'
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

/** Classe de cada tabela no desenho (ARQUITETURA 6.1). Fora da lista: classe 1. */
export const CLASSE_DESENHO: Partial<Record<NomeTabela, Classe>> = {
  // 2 · Janela
  tarefa: 2, conversa: 2, cartao_aprovacao: 2, notificacao: 2, item_fila: 2, mensagem_integrante: 2, conversa_interna: 2, participacao: 2,
  sessao_trabalho: 2, item_confirmacao: 2, ausencia: 2, cobranca: 2, parcela: 2, conta_pagar: 2, nota_emitida: 2, servico_avulso: 2,
  despesa_adiantada: 2, lote_faturamento: 2, fechamento_timesheet: 2, fechamento_financeiro: 2, cenario_caixa: 2, aditivo: 2,
  bpo_item_fila: 2, bpo_lote: 2, bpo_conta: 2,
  // 3 · Consulta paginada
  evento: 3, mensagem: 3, mensagem_interna: 3, documento: 3, registro_entrega: 3, lancamento: 3, recebimento: 3,
  nota_servico_escritorio: 3, bpo_transacao: 3, bpo_entrega: 3, bpo_volume: 3, pulso_portal: 3,
}

/**
 * As tabelas que a F1 já migrou (ARQUITETURA 7, F1: os repositórios do núcleo). Só nelas a
 * classe do desenho vale agora; as outras ficam na classe 1 de transição até a fase delas.
 */
export const TABELAS_F1 = new Set<NomeTabela>([
  'escritorio', 'assinatura', 'setor', 'usuario', 'vinculo_setor', 'excecao_tela', 'carteira_cliente', 'convite', 'pessoa', 'identidade',
  'cliente', 'versao_perfil', 'obrigacao', 'tarefa', 'cartao_aprovacao', 'notificacao', 'conversa_interna', 'participacao', 'mensagem_interna',
  'registro_tela', 'evento',
])

export const classeDaTabela = (t: NomeTabela): Classe => (TABELAS_F1.has(t) ? (CLASSE_DESENHO[t] ?? 1) : 1)

/** Janela da classe 2, em dias, para o que já fechou (o aberto vai sempre). */
export const JANELA_DIAS: Partial<Record<NomeTabela, number>> = { tarefa: 60, cartao_aprovacao: 30 }

type Linha = Registro & Record<string, unknown>

/**
 * Financeiro do escritório (09, R8 e 10.6): cada tabela é lida pela ferramenta da aba dela.
 * Administrador e Gestor com o setor Financeiro leem tudo; o Membro, só a aba que uma exceção
 * na conta libera; o Resultado não se libera por exceção.
 */
const FIN_CONTRATOS = 'financeiro.ler_contratos'
const FIN_COBRANCAS = 'financeiro.ler_cobrancas'
const FIN_PAGAR = 'financeiro.ler_contas_pagar'
const FIN_CONCILIACAO = 'financeiro.ler_conciliacao'
const FIN_RESULTADO = 'financeiro.ler_resultado'
/** Cadastro de apoio (categorias, centros de custo, política): serve a qualquer aba, então basta uma. */
const FIN_QUALQUER_ABA = ['financeiro.ler', FIN_CONTRATOS, FIN_COBRANCAS, FIN_PAGAR, FIN_CONCILIACAO]
const LER_FINANCEIRO: Partial<Record<NomeTabela, string | string[]>> = {
  contrato_honorarios: FIN_CONTRATOS,
  item_contrato: FIN_CONTRATOS,
  aditivo: FIN_CONTRATOS,
  item_tabela_avulsos: FIN_CONTRATOS,
  servico_avulso: FIN_CONTRATOS,
  despesa_adiantada: FIN_CONTRATOS,
  lote_faturamento: FIN_COBRANCAS,
  cobranca: FIN_COBRANCAS,
  parcela: FIN_COBRANCAS,
  recebimento: FIN_COBRANCAS,
  nota_servico_escritorio: FIN_COBRANCAS,
  conta_pagar: FIN_PAGAR,
  conta_bancaria: FIN_CONCILIACAO,
  lancamento: FIN_CONCILIACAO,
  regra_categorizacao: FIN_CONCILIACAO,
  cenario_caixa: 'financeiro.ler',
  fechamento_financeiro: FIN_RESULTADO,
  centro_custo: FIN_QUALQUER_ABA,
  categoria_gerencial: FIN_QUALQUER_ABA,
  politica_financeira: FIN_QUALQUER_ABA,
}

/**
 * O cartão e o evento levam o valor no texto e nos argumentos: os das ferramentas do Financeiro
 * são lidos pela mesma aba da ferramenta. Nome que o BPO também usa (`conta_pagar.capturar`)
 * vale para os dois setores.
 */
const LER_DA_ABA: Record<string, string> = {
  'aba.financeiro.contratos': FIN_CONTRATOS,
  'aba.financeiro.cobrancas': FIN_COBRANCAS,
  'aba.financeiro.contas_pagar': FIN_PAGAR,
  'aba.financeiro.conciliacao': FIN_CONCILIACAO,
  'aba.financeiro.visao': 'financeiro.ler',
  'aba.financeiro.caixa': 'financeiro.ler',
}
const LER_POR_FERRAMENTA = new Map<string, string[]>([['custo_hora.definir', [FIN_RESULTADO]]])
for (const f of ferramentas) {
  if (f.modulo !== 'financeiro' || f.nivel === 'ler') continue
  LER_POR_FERRAMENTA.set(f.nome, [LER_DA_ABA[f.tela ?? ''] ?? FIN_RESULTADO, ...(ferramentas.some((x) => x.nome === f.nome && x.modulo === 'bpo') ? ['bpo.ler'] : [])])
}
const COM_FERRAMENTA = new Set<NomeTabela>(['cartao_aprovacao', 'evento'])
/** O integrante do Financeiro: a conversa do time com ele fala de fatura e honorário (09, 10.6 e R4). */
const SESSAO_DO_FINANCEIRO = 'time:i-financeiro'

/** Ferramenta de leitura pela qual a linha de cada módulo é autorizada (o setor vem da linha). */
const LER_POR_TABELA: Partial<Record<NomeTabela, string>> = {
  cliente: 'cliente.listar',
  versao_perfil: 'cliente.listar',
  obrigacao: 'obrigacao.listar',
  conversa: 'conversa.listar',
  mensagem: 'conversa.listar',
  lead: 'conversa.listar',
  documento: 'documento.listar',
  registro_entrega: 'documento.listar',
  cartao_aprovacao: 'aprovacao.listar',
}
const LER_POR_PREFIXO: [string, string][] = [
  ['bpo_', 'bpo.ler'],
  ['subinquilino', 'bpo.ler'],
]

/**
 * Cadastro da equipe (classe 1): a estrutura das contas, não dado do setor. A coluna
 * `setor_id` aqui diz a que setor a conta pertence; quem é da equipe vê a equipe inteira
 * (é o que monta os perfis, as listas de pessoas e o "agindo como"). Para a pessoa do
 * cliente, continuam fora (SO_EQUIPE).
 */
const CADASTRO_DA_EQUIPE = new Set<NomeTabela>(['usuario', 'vinculo_setor', 'excecao_tela', 'carteira_cliente', 'convite', 'setor', 'integrante'])

/**
 * Decisão do Enzo de 15/11/2026: a lista da equipe é de toda a equipe, como o diretório do
 * Teams (nome, foto, setor, papel e carteira: o CADASTRO_DA_EQUIPE acima). O que é custo e
 * desempenho de cada pessoa fica com Gestor e Administrador:
 *  - o custo do escritório (custo-hora) e o fechamento do timesheet por cliente (que leva o
 *    custo-hora e o honorário): só Gestor e Administrador;
 *  - o timesheet de cada pessoa (sessões, confirmações, portais, extensão e ausências): a
 *    própria pessoa, o Administrador e o Gestor que gere o setor da linha (qualquer Gestor,
 *    quando a linha não tem setor).
 * Salário e avaliações ainda não têm tabela: quando tiverem, entram aqui.
 */
const CUSTO_DO_ESCRITORIO = new Set<NomeTabela>(['custo_hora', 'fechamento_timesheet'])
const TIMESHEET_DA_PESSOA = new Set<NomeTabela>(['sessao_trabalho', 'item_confirmacao', 'pulso_portal', 'vinculo_extensao', 'ausencia'])
const gereOuAdministra = (p: Perfil) => p.papel === 'administrador' || p.papel === 'gestor'

/** O alvo de autorização de uma linha: setor e cliente, quando a linha tem. */
export function alvoDaLinha(t: NomeTabela, l: Linha): Alvo {
  if (t === 'cliente') return { cliente_id: l.id }
  if (t === 'obrigacao') return { setor_id: (l.gera_tarefa_para_setor as string | null) ?? null }
  const setor = typeof l.setor_id === 'string' ? l.setor_id : null
  const cliente = typeof l.cliente_id === 'string' ? l.cliente_id : typeof l.titular_cliente_id === 'string' ? l.titular_cliente_id : null
  return { ...(setor ? { setor_id: setor } : {}), ...(cliente ? { cliente_id: cliente } : {}) }
}

/** As ferramentas do catálogo com que a linha é lida: basta uma permitir. Vazio: toda a equipe lê. */
export function ferramentasDeLeitura(t: NomeTabela, l: Linha, alvo: Alvo = alvoDaLinha(t, l)): string[] {
  const financeiro = LER_FINANCEIRO[t]
  // O caixa é do escritório ou da empresa do BPO (titular): cada um segue o próprio setor (10, F1).
  if (financeiro) return l.titular_tipo && l.titular_tipo !== 'escritorio' ? ['bpo.ler'] : [financeiro].flat()
  const daFerramenta = COM_FERRAMENTA.has(t) ? LER_POR_FERRAMENTA.get(String(l.ferramenta)) : undefined
  if (daFerramenta) return daFerramenta
  if (t === 'mensagem_integrante' && l.sessao_chave === SESSAO_DO_FINANCEIRO) return FIN_QUALQUER_ABA
  const direta = LER_POR_TABELA[t] ?? LER_POR_PREFIXO.find(([p]) => t.startsWith(p))?.[1]
  if (direta) return [direta]
  // Linha de um setor: o vínculo ao setor manda (a ferramenta de leitura do Painel, setor = alvo).
  if (alvo.setor_id) return ['tarefa.listar']
  // Linha só de um cliente: a carteira manda.
  if (alvo.cliente_id) return ['cliente.listar']
  return []
}

/** Tabelas que a pessoa do cliente nunca recebe (configuração e trilha internas da equipe). */
const SO_EQUIPE = new Set<NomeTabela>(['vinculo_setor', 'excecao_tela', 'carteira_cliente', 'convite', 'registro_tela', 'conversa_interna', 'participacao', 'mensagem_interna', 'item_fila', 'mensagem_integrante', 'evento', 'cartao_aprovacao', 'custo_hora', 'fechamento_timesheet', 'sessao_trabalho', 'item_confirmacao', 'pulso_portal'])
/** Tabelas sem cliente que o app do cliente precisa para montar a tela. */
const GERAIS_DO_CLIENTE = new Set<NomeTabela>(['escritorio', 'assinatura', 'setor', 'integrante', 'usuario'])

/** O que é da pessoa: só ela recebe (aviso, conversa interna de que participa). */
function daPessoa(t: NomeTabela, l: Linha, usuarioId: string, participacoes: ReadonlySet<string>): boolean | null {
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
}

/**
 * A pessoa (ou o integrante, ou a pessoa do cliente) pode ler esta linha? É a mesma decisão
 * no `sincronizar`, no aviso do SSE e no `useConsulta`.
 */
export function podeLerLinha(e: EscopoLeitura, t: NomeTabela, l: Linha): boolean {
  const a = e.ctx.ator
  if (a.tipo === 'sistema') return true
  if (a.tipo === 'pessoa_cliente') {
    if (SO_EQUIPE.has(t)) return false
    if (t === 'cliente') return l.id === a.cliente_id
    if (typeof l.cliente_id === 'string') return l.cliente_id === a.cliente_id
    return GERAIS_DO_CLIENTE.has(t)
  }
  const perfil = a.tipo === 'pessoa' ? a.perfil : a.dono
  if (perfil) {
    const propria = daPessoa(t, l, perfil.usuario_id, e.participacoes ?? new Set())
    if (propria === false) return false
    if (t === 'mensagem_interna' && propria === null && !(e.canais ?? new Set()).has(String(l.conversa_interna_id))) return false
  }
  if (CADASTRO_DA_EQUIPE.has(t)) return true
  if (CUSTO_DO_ESCRITORIO.has(t) && !(perfil && gereOuAdministra(perfil))) return false
  if (TIMESHEET_DA_PESSOA.has(t)) {
    if (!perfil) return false
    if ((l.usuario_dono_id ?? l.usuario_id) === perfil.usuario_id || perfil.papel === 'administrador') return true
    const setor = typeof l.setor_id === 'string' ? l.setor_id : null
    return perfil.papel === 'gestor' && perfil.vinculos.some((v) => v.modo === 'gestao' && (!setor || v.setor === setor))
  }
  // O que é da própria pessoa (a sessão de trabalho dela, o que um integrante fez em nome dela) ela sempre vê.
  if (perfil && (l.usuario_id === perfil.usuario_id || l.usuario_dono_id === perfil.usuario_id)) return true
  const alvo = alvoDaLinha(t, l)
  // Quem foi nomeado para decidir o cartão precisa vê-lo.
  if (perfil && t === 'cartao_aprovacao' && Array.isArray(l.pode_aprovar) && l.pode_aprovar.includes(perfil.usuario_id)) return true
  const fs = ferramentasDeLeitura(t, l, alvo)
  return !fs.length || fs.some((f) => autorizar(e.ctx, f, alvo, 'ler').permitido)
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
 *  - para a pessoa do cliente, só o que a tela dela mostra de uma conta da equipe (nome e papel);
 *  - o honorário do BPO e do contratante é de quem gere o setor, e a margem é só do
 *    Administrador (09, R8; 10, 5.4): o Membro do BPO vê o caixa da empresa, nunca o que ela
 *    paga ao escritório. Quem não vê o campo também não o grava (a escrita pede gestão).
 */
export function projetarLinha(e: EscopoLeitura, t: NomeTabela, l: Linha): Linha {
  const a = e.ctx.ator
  if (a.tipo === 'sistema') return l
  if (a.tipo === 'pessoa_cliente') return t === 'usuario' ? ({ id: l.id, escritorio_id: l.escritorio_id, nome: l.nome, papel: l.papel, situacao: l.situacao, criado_em: l.criado_em, atualizado_em: l.atualizado_em, versao_linha: l.versao_linha } as Linha) : l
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

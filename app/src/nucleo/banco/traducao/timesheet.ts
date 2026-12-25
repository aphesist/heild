import type { NomeTabela, Registro } from '../../modelo/entidades'
import { ErroRegra } from '../../permissoes/autorizar'
import type { Obter, Traducao } from '../traducao'
import type { OperacaoDoModulo, TraducaoDoModulo } from './modulos'

/**
 * As chamadas que as telas do Timesheet fazem nos repositórios (BE-E7A), cada uma como a
 * ferramenta tipada e a entrada. As telas não mudam. Fora da demonstração nada do módulo
 * passa por `/v1/operacoes`: chamada sem entrada aqui é escrita que a tela perde.
 *
 * Onde a tela não pergunta o que fazer com a sobreposição (confirmar, corrigir, lote, editar,
 * parar o cronômetro, e o lançamento sem captura à vista), vai `manter`: nada se apaga, a
 * captura fica como registro no trecho coberto, e sobre hora já confirmada o servidor continua
 * recusando. O "o meu substitui a capturada" vai como `substituir_capturada`: a tela não lista
 * as manuais, e o servidor recusa em vez de apagar uma.
 *
 * O que não vai ao servidor nunca passa por feito: a ação da pessoa que não tem ferramenta é
 * recusada aqui (`ErroRegra`, antes de a tela mudar), com o que fazer. Sem chamada e sem aviso
 * ficam só o que a própria captura faz sozinha (fechar a sessão ao vivo, o item de espera): o
 * servidor deriva os dois dos sinais.
 *
 * A sessão ao vivo só existe na tela, carimbada com o "hoje" dela, que ainda não é o do relógio:
 * ajustá-la gravaria a mesma hora outra vez, em outro dia, por cima do que o servidor mede pelos
 * sinais. Até a tela usar o relógio de verdade, nenhuma ação sobre ela vai.
 *
 * O que só o laboratório da extensão grava (`sessoes.atualizar`, pulsos, itens de portal e de
 * conflito) não tem entrada: é simulação e segue por `/v1/operacoes`, aberta só na demonstração.
 */

type Dados = Record<string, unknown>

const objeto = (v: unknown): Dados => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Dados) : {})
const texto = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
/** Só os campos presentes; `null` fica onde o esquema aceita (limpar o cliente, por exemplo). */
const escolher = (d: Dados, ...campos: string[]) => Object.fromEntries(campos.filter((c) => d[c] !== undefined).map((c) => [c, d[c]]))
/** Os opcionais que o esquema não aceita nulos. */
const semNulos = (d: Dados) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined && v !== null && v !== ''))

const chamada = (ferramenta: string, entrada: Dados, mais: Partial<Traducao> = {}): Traducao[] => [{ ferramenta, entrada, provisorias: true, ...mais }]

const linha = (obter: Obter | undefined, tabela: NomeTabela, id: unknown) => obter?.(tabela, String(id)) as (Registro & Dados) | undefined

/**
 * Tempo interno, ou só com o cliente, não é de um setor: a tela preenche "Gestão" para todos, e
 * quem não é desse setor seria recusado. Sem o campo, o servidor usa o setor da própria pessoa.
 */
const setor = (d: Dados) => (!d.tarefa_id && (!d.atividade_id || String(d.atividade_id).startsWith('INT-')) ? {} : semNulos(escolher(d, 'setor_id')))

const parte = (p: unknown) => {
  const d = objeto(p)
  return { cliente_id: d.cliente_id ?? null, atividade_id: d.atividade_id ?? null, ...escolher(d, 'rotulo', 'inicio', 'fim', 'tarefa_id'), ...setor(d) }
}

const lancamento = (d: Dados) => ({
  ...escolher(d, 'cliente_id', 'atividade_id', 'tarefa_id'),
  ...(typeof d.descricao === 'string' ? { descricao: d.descricao } : {}),
  ...semNulos(escolher(d, 'rotulo', 'faturavel')),
  ...setor(d),
})

/** A escolha da tela sobre a captura; sem escolha, `manter`. */
const sobreposicaoDaTela = (v: unknown) => (v === 'substituir' ? 'substituir_capturada' : 'manter')

/** A sessão que só existe na tela (a ao vivo da captura): o servidor não a conhece pelo id. */
function soDaTela(obter: Obter | undefined, id: unknown): Dados | null {
  const l = linha(obter, 'sessao_trabalho', id)
  return l && !l.versao_linha && l.origem === 'plataforma' && l.ator_tipo === 'pessoa' ? l : null
}

const aindaMedindo = () => new ErroRegra('Esta sessão ainda está sendo medida: ajuste depois que ela fechar. Nada foi gravado.')

function exigirDoServidor(obter: Obter | undefined, id: unknown) {
  if (soDaTela(obter, id)) throw aindaMedindo()
}

/** O lançamento de um intervalo sem sessão que a pessoa classificou. */
const declarado = (d: Dados) => ({ ferramenta: 'timesheet.lancar', entrada: { ...lancamento(d), ...escolher(d, 'inicio', 'fim'), sobreposicao: 'manter' }, provisorias: true })

/* ---------- o sinal de presença (o lugar da sessão ao vivo da demonstração) ---------- */

const INTERVALO_DO_PULSO_MS = 60_000
/** O sinal diz "estou aqui agora": o que ficou na fila além disto se joga fora. */
const VALIDADE_DO_PULSO_MS = 2 * 60_000
const ultimoPulso = new Map<string, number>()

/** `módulo/aba` de onde a pessoa está (o caminho da rota, sem a busca). */
function telaAtual(): string {
  const caminho = typeof window === 'undefined' ? '' : window.location.hash.replace(/^#\/?/, '').split('?')[0]
  const partes = caminho.split('/').slice(0, 2).filter((p) => /^[a-z0-9-]+$/.test(p))
  return partes.join('/') || 'painel'
}

/** No máximo um por minuto e por pessoa. A hora é a do servidor; o que vai é o contexto do trabalho. */
function pulso(sessao: Dados): Traducao[] {
  const quem = String(sessao.usuario_dono_id ?? '')
  if (Date.now() - (ultimoPulso.get(quem) ?? 0) < INTERVALO_DO_PULSO_MS) return []
  ultimoPulso.set(quem, Date.now())
  return [{ ferramenta: 'atividade.pulso', entrada: { tela: telaAtual(), ...semNulos(escolher(sessao, 'cliente_id', 'tarefa_id', 'conversa_id')) }, silenciosa: true, vale_ms: VALIDADE_DO_PULSO_MS }]
}

/* ---------- o mapa ---------- */

/** Uma operação: o exemplo de uma chamada como a tela faz e a tradução dela. */
const op = (exemplo: unknown[], traduzir: OperacaoDoModulo['traduzir'], mais: Pick<OperacaoDoModulo, 'semEnvio' | 'semLinha' | 'cache'> = {}): OperacaoDoModulo => ({ exemplo, traduzir, ...mais })

/* Valores dos exemplos: o teste comum traduz cada um e confere no esquema da ferramenta. */
const DE = '2026-12-10T09:00:00-03:00'
const ATE = '2026-12-10T10:00:00-03:00'
const LIDO = { inicio: DE, fim: ATE }
const LIDA = { ...LIDO, cliente_id: 'c3', atividade_id: 'FIS-010', tarefa_id: null, rotulo: 'DCTFWeb', setor_id: 'fiscal' }
const TEMPO = { cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'DCTFWeb', setor_id: 'fiscal', inicio: DE, fim: ATE }

function custoHora(d: Dados): Traducao[] {
  const gastos = (Array.isArray(d.gastos) ? d.gastos : []).map((g) => escolher(objeto(g), 'nome', 'valor'))
  return chamada('custo_hora.definir', {
    ...escolher(d, 'competencia', 'modo', 'por_cargo', 'por_pacote'),
    ...(gastos.length ? { gastos } : {}),
    ...(Number(d.horas_produtivas) > 0 ? { horas_produtivas: Number(d.horas_produtivas) } : {}),
    ...(Number(d.valor) > 0 ? { valor: Number(d.valor) } : {}),
    ...(d.por_cargo && d.fatores_cargo ? { fatores_cargo: d.fatores_cargo } : {}),
    ...(d.por_pacote && Number(d.valor_bpo) > 0 ? { valor_bpo: Number(d.valor_bpo) } : {}),
  })
}

const mapaDe = (lista: unknown, chave: 'setor_id' | 'usuario_id') => (Array.isArray(lista) ? { valor: lista.map((x) => ({ core: objeto(x).core, [chave]: objeto(x)[chave] ?? null })) } : null)

function conexao(d: Dados): Traducao[] {
  const departamento = mapaDe(d.mapa_departamento, 'setor_id')
  const responsavel = mapaDe(d.mapa_responsavel, 'usuario_id')
  return chamada('core.conectar', { core: d.core, modo: d.modo, ...(departamento?.valor.length ? { mapa_departamento: departamento.valor } : {}), ...(responsavel?.valor.length ? { mapa_responsavel: responsavel.valor } : {}) })
}

/** A extensão: a pausa e a ciência vão ao servidor; o vínculo é feito pela própria extensão. */
function vinculo(patch: Dados): Traducao[] | null {
  if (!('pausada_ate' in patch)) {
    if (patch.termo_aceito_em && patch.termo_versao) return chamada('extensao.termo.aceitar', { termo_versao: patch.termo_versao })
    throw new ErroRegra('O vínculo se faz pela própria extensão (ícone dela, Vincular). Nada foi gravado.')
  }
  const rotulo = String(patch.pausa_rotulo ?? '')
  const ate = patch.pausada_ate === null ? 'retomar' : /30 min/.test(rotulo) ? '30min' : /fim do dia/.test(rotulo) ? 'fim_do_dia' : 'religar'
  return chamada('extensao.pausar', { ate })
}

export const timesheet: TraducaoDoModulo = {
  'sessoes.confirmar': op(['ss-1', { periodo: LIDA }], (a, obter) => {
    exigirDoServidor(obter, a[0])
    return chamada('timesheet.confirmar', { sessao_id: String(a[0]), ...escolher(objeto(a[1]), 'periodo'), sobreposicao: 'manter' })
  }),
  'sessoes.corrigir': op(['ss-1', [TEMPO], { periodo: LIDA }], (a, obter) => {
    exigirDoServidor(obter, a[0])
    const partes = (Array.isArray(a[1]) ? a[1] : []).map(objeto)
    return chamada('timesheet.confirmar', { sessao_id: String(a[0]), ...escolher(objeto(a[2]), 'periodo'), partes: partes.map(parte), sobreposicao: 'manter' })
  }),
  'sessoes.descartar': op(['ss-1', { motivo: 'não era trabalho', periodo: LIDA }], (a, obter) => {
    exigirDoServidor(obter, a[0])
    return chamada('timesheet.descartar', { sessao_id: String(a[0]), ...escolher(objeto(a[1]), 'periodo'), ...semNulos({ motivo: texto(objeto(a[1]).motivo) }) })
  }),
  'sessoes.contestar': op(['ss-1', { motivo: 'tempo', correcao: '09:00–09:30', correcao_dados: { inicio: DE, fim: ATE } }, { periodo: LIDA }], (a, obter) => {
    exigirDoServidor(obter, a[0])
    const c = objeto(a[1])
    const dados = objeto(c.correcao_dados)
    return chamada('timesheet.contestar', { sessao_id: String(a[0]), ...escolher(objeto(a[2]), 'periodo'), ...escolher(c, 'motivo', 'correcao'), ...(Object.keys(dados).length ? { correcao_dados: dados } : {}), ...semNulos({ nota: texto(c.nota) }) })
  }),
  'sessoes.decidirContestacao': op(['ss-1', false, 'o horário bate com os eventos'], (a) => chamada('timesheet.decidir_contestacao', { sessao_id: String(a[0]), aceita: !!a[1], ...(a[1] ? {} : semNulos({ motivo_recusa: texto(a[2]) })) })),
  'sessoes.revisarAnomalia': op(['ss-1', 'mantida'], (a, obter) => {
    // Descartar o tempo de outra pessoa exige o motivo, e ela o lê: é a própria anomalia.
    const anomalia = objeto(linha(obter, 'sessao_trabalho', a[0])?.anomalia)
    return chamada('timesheet.revisar_anomalia', { sessao_id: String(a[0]), revisao: a[1], ...escolher(objeto(a[2]), 'periodo'), ...(a[1] === 'descartada' ? { motivo: `revisão de sessão anômala: ${String(anomalia.texto ?? 'sem detalhe')}`.slice(0, 300) } : {}) })
  }),
  // Intervalo sem sessão, classificado pela pessoa: é hora declarada, um lançamento. Outra origem
  // nenhuma tela cria por aqui (só o laboratório da extensão, na demonstração): `null`.
  'sessoes.criar': op([{ origem: 'confirmacao', ...TEMPO }], (a) => {
    const d = objeto(a[0])
    return d.origem === 'confirmacao' ? [declarado(d)] : null
  }),
  'sessoes.lancarManual': op([TEMPO, {}], (a) => {
    const d = objeto(a[0])
    const escolha = objeto(a[1])
    // Do cronômetro, o início é o do servidor.
    // Substituindo, vão os ids do que a tela mostrou: outra hora confirmada no horário o servidor não apaga.
    const sobreposicao = sobreposicaoDaTela(escolha.sobreposicao)
    const vistas = sobreposicao === 'substituir_capturada' && Array.isArray(escolha.vistas) ? { capturas_vistas: escolha.vistas } : {}
    return chamada('timesheet.lancar', { ...lancamento(d), ...(escolha.cronometro ? { cronometro: true } : { ...escolher(d, 'inicio', 'fim'), sobreposicao, ...vistas }) })
  }),
  'sessoes.editarManual': op(['ss-1', TEMPO], (a, obter) => {
    const atual = linha(obter, 'sessao_trabalho', a[0])
    // A tela manda o formulário inteiro: só o que mudou vai.
    const mudou = Object.fromEntries(Object.entries(lancamentoEHoras(objeto(a[1]))).filter(([k, v]) => !atual || !igual(k, v, atual[k])))
    return Object.keys(mudou).length ? chamada('timesheet.lancamento.editar', { sessao_id: String(a[0]), ...mudou, sobreposicao: 'manter' }) : []
  }, { semEnvio: 'o formulário salvo sem mudança não grava nada' }),
  'sessoes.duplicarManual': op(['ss-1', '2026-12-11', {}], (a) => chamada('timesheet.lancamento.duplicar', { sessao_id: String(a[0]), dia: a[1], sobreposicao: sobreposicaoDaTela(objeto(a[2]).sobreposicao) })),
  'sessoes.pararCronometro': op(['ss-1', ATE, {}], (a) => chamada('timesheet.cronometro.parar', { sessao_id: String(a[0]), sobreposicao: 'manter' })),
  'sessoes.reconstruir': op(['2026-12-01', '2026-12-10'], (a) => chamada('timesheet.reconstruir', { de: a[0], ate: a[1] })),
  // Captura da demonstração (captura.tsx): no servidor, as sessões saem dos eventos e dos sinais.
  'sessoes.abrirAoVivo': op([{ usuario_dono_id: 'exemplo-abrir', cliente_id: 'c3' }], (a) => pulso(objeto(a[0])), { semEnvio: 'vai no máximo um sinal por minuto: as sessões saem dos sinais, no servidor' }),
  'sessoes.estender': op(['ss-1', ATE], (a, obter) => {
    // A mesma condição do repositório: sem ação nova não há o que enviar, e o minuto não se gasta.
    const l = linha(obter, 'sessao_trabalho', a[0])
    return l?.ao_vivo && Date.parse(String(a[1])) > Date.parse(String(l.fim)) ? pulso(l) : []
  }, { semEnvio: 'sem ação nova, ou com o sinal do minuto já mandado, não há o que enviar', cache: { 'sessao_trabalho ss-1': { id: 'ss-1', usuario_dono_id: 'exemplo-estender', ao_vivo: true, fim: DE } } }),
  'sessoes.fecharAoVivo': op(['ss-1', ATE, 'saiu'], () => [], { semEnvio: 'a sessão ao vivo só existe na tela: o servidor fecha a dele pelos sinais' }),
  'itensConfirmacao.confirmar': op(['ic-1', 'sugestao', { periodo: LIDO }], (a) =>
    chamada('timesheet.confirmar', { item_id: String(a[0]), ...(Array.isArray(a[1]) ? { partes: a[1].map(parte) } : { escolha: a[1] }), ...escolher(objeto(a[2]), 'periodo'), sobreposicao: 'manter' })),
  'itensConfirmacao.confirmarLote': op([['ic-1', 'ic-2'], { periodos: { 'ic-1': LIDO, 'ic-2': LIDO } }], (a) => {
    const periodos = objeto(objeto(a[1]).periodos)
    const ids = (Array.isArray(a[0]) ? a[0] : []).map(String)
    // A ferramenta leva até 50 por chamada.
    return Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => {
      const item_ids = ids.slice(i * 50, (i + 1) * 50)
      return { ...chamada('timesheet.confirmar_lote', { item_ids, periodos: escolher(periodos, ...item_ids), sobreposicao: 'manter' })[0], ...(ids.length > 1 ? { oque: `um lote de ${item_ids.length} ${item_ids.length === 1 ? 'item' : 'itens'}` } : {}) }
    })
  }, { semEnvio: 'lote vazio não tem o que mandar' }),
  'itensConfirmacao.marcar': op(['ic-1', true], (a) => chamada('timesheet.marcar', { item_id: String(a[0]), marcado: !!a[1] })),
  'itensConfirmacao.descartar': op(['ic-1', { periodo: LIDO }], (a) => chamada('timesheet.descartar', { item_id: String(a[0]), ...escolher(objeto(a[1]), 'periodo') })),
  'itensConfirmacao.atribuir': op(['ic-1', 'u7'], (a) => chamada('timesheet.atribuir_artefato', { item_id: String(a[0]), usuario_id: String(a[1]) })),
  'itensConfirmacao.criar': op([{ tipo: 'nao_era_esta', sessao_ref_id: 'ss-1', inicio: DE, fim: ATE }], (a, obter) => {
    const d = objeto(a[0])
    // Portal e conflito só o laboratório da extensão cria (demonstração): seguem por `/v1/operacoes`.
    if (d.tipo === 'portal' || d.tipo === 'conflito') return null
    // Os demais (a espera da captura) o servidor cria ao derivar.
    if (d.tipo !== 'nao_era_esta') return []
    // Sem uma sessão que o servidor conheça, o intervalo da tela é o da sessão ao vivo (ou do clique).
    const ref = d.sessao_ref_id ? linha(obter, 'sessao_trabalho', d.sessao_ref_id) : undefined
    if (!ref?.versao_linha) throw aindaMedindo()
    const sugestao = semNulos(escolher(objeto(d.sugestao), 'cliente_id', 'atividade_id', 'tarefa_id'))
    return chamada('timesheet.nao_era_esta', {
      sessao_id: ref.id,
      ...(Object.keys(sugestao).length ? { sugestao } : {}),
      ...semNulos({ origem_tela: texto(objeto(d.extras).s04) }),
    })
  }, {
    semEnvio: 'a espera da captura é criada pelo servidor, ao derivar as sessões',
    semLinha: true,
    cache: { 'sessao_trabalho ss-1': { id: 'ss-1', versao_linha: 1 } },
  }),

  'ausencias.criar': op([{ usuario_id: 'u7', tipo: 'ferias', inicio: '2027-01-04', fim: '2027-01-08' }, {}], (a) => chamada('ausencia.registrar', semNulos(escolher(objeto(a[0]), 'usuario_id', 'tipo', 'inicio', 'fim', 'substituto_id', 'observacao')))),
  'ausencias.arquivar': op(['au-1', { motivo: 'cancelada' }], (a) => chamada('ausencia.cancelar', { ausencia_id: String(a[0]) })),
  // Desfazer o cancelamento é registrar de novo (a cancelada fica no histórico).
  'ausencias.desarquivar': op(['au-1'], (a, obter) => {
    const d = linha(obter, 'ausencia', a[0])
    return d ? chamada('ausencia.registrar', semNulos(escolher(d, 'usuario_id', 'tipo', 'inicio', 'fim', 'substituto_id', 'observacao')), { reler: true }) : null
  }, { cache: { 'ausencia au-1': { id: 'au-1', usuario_id: 'u7', tipo: 'folga', inicio: '2027-01-04', fim: '2027-01-05' } } }),

  'custosHora.criar': op([{ competencia: '2026-12', modo: 'direto', valor: 320 }, {}], (a) => custoHora(objeto(a[0]))),
  'duracoesPadrao.atualizar': op(['dp-1', { adotada_min: 12 }, {}], (a, obter) => {
    const patch = objeto(a[1])
    const atual = linha(obter, 'duracao_padrao', a[0])
    return atual && 'adotada_min' in patch ? chamada('timesheet.configurar', { duracoes: [{ atividade_id: atual.atividade_id, adotada_min: patch.adotada_min }] }) : null
  }, { cache: { 'duracao_padrao dp-1': { id: 'dp-1', atividade_id: 'FIS-010' } } }),
  'equivalencias.atualizar': op(['eq-1', { atividade_id: 'FIS-010', situacao: 'equivalente' }], (a) => {
    const patch = objeto(a[1])
    return chamada('core.equivalencia', { equivalencia_id: String(a[0]), atividade_id: patch.atividade_id ?? null, ...(patch.situacao === 'nao_medido' ? { nao_medido: true } : {}) })
  }),
  'conectoresCore.criar': op([{ core: 'Domínio', modo: 'relatório importado' }], (a) => conexao(objeto(a[0]))),
  'conectoresCore.atualizar': op(['co-1', { mapa_departamento: [{ core: 'Fiscal', setor_id: 'fiscal' }] }], (a, obter) => {
    const patch = objeto(a[1])
    const atual = linha(obter, 'conector_core', a[0])
    if (!('modo' in patch || 'mapa_departamento' in patch || 'mapa_responsavel' in patch)) throw new ErroRegra('A leitura do core é feita pelo conector no servidor e não se dispara por aqui. Nada foi gravado.')
    if (!atual) return null
    return conexao({ core: atual.core, modo: patch.modo ?? atual.modo, mapa_departamento: patch.mapa_departamento, mapa_responsavel: patch.mapa_responsavel })
  }, { cache: { 'conector_core co-1': { id: 'co-1', core: 'Alterdata', modo: 'API ePlugin' } } }),
  'portaisExtensao.criar': op([{ portal: 'Junta', dominio: 'www.jucesponline.sp.gov.br' }], (a) => {
    const d = objeto(a[0])
    return chamada('extensao.portal.pedir', { portal: d.portal, dominio: d.dominio, motivo: texto(d.motivo) ?? 'sem motivo informado' })
  }),
  'portaisExtensao.atualizar': op(['pt-1', { situacao: 'desligado' }, {}], (a) => chamada('extensao.portal.configurar', { portal_id: String(a[0]), ...semNulos(escolher(objeto(a[1]), 'situacao', 'dominio', 'leitura', 'atividade_sugerida')) })),
  'vinculosExtensao.criar': op([{ termo_versao: '2026-11-07', termo_aceito_em: DE }, {}], (a) => vinculo(objeto(a[0]))),
  'vinculosExtensao.atualizar': op(['ve-u7', { pausada_ate: ATE, pausa_rotulo: 'por 30 min' }, {}], (a) => vinculo(objeto(a[1]))),
}

/** As horas se comparam pelo instante (o servidor devolve em UTC; a tela manda no fuso dela). */
function igual(campo: string, a: unknown, b: unknown): boolean {
  if ((campo === 'inicio' || campo === 'fim') && typeof a === 'string' && typeof b === 'string') return Date.parse(a) === Date.parse(b)
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function lancamentoEHoras(d: Dados): Dados {
  return { ...lancamento(d), ...escolher(d, 'inicio', 'fim') }
}

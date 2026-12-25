import { banco } from '../ajuda.ts'
import type { CasoDaTela } from './bancada.ts'

/** A tela do Timesheet na bancada (BE-E7A): uma chamada por operação, como a tela faz, e a linha que tem de ficar. */

const ESC = 'esc-andrade'

/** Dias passados, um por caso: nada no futuro (o servidor recusa) e nada encostado na semente. */
const dia = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
const h = (n: number, hora: string) => `${dia(n)}T${hora}:00-03:00`
const emSeteDias = () => new Date(Date.now() + 7 * 86_400_000).toISOString()

const gravar = (tabela: string, linha: Record<string, unknown>) => banco()`insert into ${banco()(tabela)} ${banco()({ escritorio_id: ESC, ...linha } as never)}`
const sessao = (id: string, n: number, mais: Record<string, unknown> = {}) => () =>
  gravar('sessao_trabalho', { id, ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', cliente_id: 'c3', setor_id: 'fiscal', atividade_id: 'FIS-010', rotulo: 'DCTFWeb', origem: 'plataforma', inicio: h(n, '09:00'), fim: h(n, '10:00'), confianca: 'automatica', pacote: 'contabil', ...mais })
const manual = { origem: 'manual', confianca: 'confirmada' }
const item = (id: string, n: number, mais: Record<string, unknown> = {}) => () =>
  gravar('item_confirmacao', { id, usuario_id: 'u7', setor_id: 'fiscal', dia: dia(n), inicio: h(n, '09:00'), fim: h(n, '10:00'), tipo: 'sessao_longa', texto: 'x', pista: 'x', sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010', minutos: 60 }, situacao: 'pendente', expira_em: emSeteDias(), ...mais })
const ausencia = (id: string, inicio: string, mais: Record<string, unknown> = {}) => () => gravar('ausencia', { id, usuario_id: 'u7', tipo: 'folga', inicio, fim: inicio, registrada_por: 'u1', ...mais })

/** O período que a tela mostra de um item de `item(id, n)` ou de uma sessão de `sessao(id, n)`. */
const lido = (n: number) => ({ inicio: h(n, '09:00'), fim: h(n, '10:00') })
/** O que ela mostra de uma sessão vai além do horário. */
const lida = (n: number) => ({ ...lido(n), cliente_id: 'c3', atividade_id: 'FIS-010', tarefa_id: null, rotulo: 'DCTFWeb', setor_id: 'fiscal' })

/** O formulário de lançamento como `lancamento.tsx` o monta. */
const formulario = (n: number, de: string, ate: string, rotulo: string) => ({ cliente_id: 'c3', atividade_id: 'FIS-010', tarefa_id: null, rotulo, setor_id: 'fiscal', inicio: h(n, de), fim: h(n, ate), descricao: '', faturavel: true })
const interna = (n: number) => ({ cliente_id: null, atividade_id: 'INT-REUNIAO', rotulo: 'Reunião interna', setor_id: 'gestao_atendimento', inicio: h(n, '09:00'), fim: h(n, '10:00') })

const caso = (operacao: string, quem: string, argumentos: unknown[], confere: CasoDaTela['confere'], mais: Partial<CasoDaTela> = {}): CasoDaTela => ({ operacao, quem, argumentos, confere, ...mais })
const naSessao = (id: string, linha: Record<string, unknown>) => [{ tabela: 'sessao_trabalho', id, linha }]
const noItem = (id: string, linha: Record<string, unknown>) => [{ tabela: 'item_confirmacao', id, linha }]

export const timesheet: CasoDaTela[] = [
  caso('sessoes.confirmar', 'u7', ['bx-conf', { periodo: lida(30) }], [{ tabela: 'sessao_trabalho', onde: { usuario_dono_id: 'u7', inicio: h(30, '09:00'), confianca: 'confirmada' }, linha: { atividade_id: 'FIS-010', cliente_id: 'c3' } }], { preparar: sessao('bx-conf', 30, { confianca: 'estimada' }) }),
  caso('sessoes.corrigir', 'u7', ['bx-corr', [interna(31)], { periodo: lida(31) }], [{ tabela: 'sessao_trabalho', onde: { usuario_dono_id: 'u7', inicio: h(31, '09:00'), confianca: 'confirmada' }, linha: { atividade_id: 'INT-REUNIAO', cliente_id: null, setor_id: 'fiscal' } }], { preparar: sessao('bx-corr', 31) }),
  caso('sessoes.descartar', 'u7', ['bx-desc', { motivo: 'não era trabalho', periodo: lida(32) }], naSessao('bx-desc', { substituida_por: 'descartada' }), { preparar: sessao('bx-desc', 32) }),
  caso('sessoes.contestar', 'u7', ['bx-cont', { motivo: 'tempo', correcao: '09:00–09:30', correcao_dados: { inicio: h(33, '09:00'), fim: h(33, '09:30') }, nota: 'saí antes' }, { periodo: lida(33) }], naSessao('bx-cont', { contestacao: { motivo: 'tempo', status: 'pendente', correcao: '09:00–09:30', nota: 'saí antes' } }), { preparar: sessao('bx-cont', 33) }),
  caso('sessoes.decidirContestacao', 'u1', ['bx-dec', false, 'o horário bate com os eventos'], naSessao('bx-dec', { contestacao: { status: 'recusada', motivo_recusa: 'o horário bate com os eventos' } }), {
    preparar: sessao('bx-dec', 34, { contestacao: { motivo: 'tempo', correcao: '09:00–09:30', status: 'pendente', em: h(34, '12:00') } }),
  }),
  caso('sessoes.revisarAnomalia', 'u1', ['bx-anom', 'mantida'], naSessao('bx-anom', { anomalia: { revisao: 'mantida' } }), { preparar: sessao('bx-anom', 35, { anomalia: { tipo: 'sessao_longa', texto: '8h seguidas' } }) }),
  caso('sessoes.criar', 'u7', [{ origem: 'confirmacao', ...formulario(36, '09:00', '09:30', 'Classificado') }], naSessao('sm-bx-classificado', { rotulo: 'Classificado', confianca: 'confirmada', usuario_dono_id: 'u7' }), { ids: [{ p: 'sm', id: 'sm-bx-classificado' }] }),
  caso('sessoes.lancarManual', 'u7', [formulario(37, '09:00', '09:30', 'Guia'), {}], naSessao('sm-bx-lancado', { rotulo: 'Guia', cliente_id: 'c3', atividade_id: 'FIS-010', origem: 'manual', faturavel: true }), { ids: [{ p: 'sm', id: 'sm-bx-lancado' }] }),
  caso('sessoes.editarManual', 'u7', ['bx-edit', { rotulo: 'Depois' }], naSessao('bx-edit', { rotulo: 'Depois', atividade_id: 'FIS-010' }), { preparar: sessao('bx-edit', 38, manual), cache: { 'sessao_trabalho bx-edit': { id: 'bx-edit', versao_linha: 1, rotulo: 'DCTFWeb' } } }),
  caso('sessoes.duplicarManual', 'u7', ['bx-dup', dia(40), {}], naSessao('sm-bx-copia', { rotulo: 'DCTFWeb', usuario_dono_id: 'u7', lancamento_de: 'bx-dup' }), { preparar: sessao('bx-dup', 39, manual), ids: [{ p: 'sm', id: 'sm-bx-copia' }] }),
  caso('sessoes.pararCronometro', 'u7', ['bx-crono', h(0, '00:00'), {}], naSessao('bx-crono', { ao_vivo: false }), {
    preparar: () => sessao('bx-crono', 0, { ...manual, inicio: new Date(Date.now() - 60 * 60_000).toISOString(), fim: new Date(Date.now() - 60 * 60_000).toISOString(), ao_vivo: true, extras: { cronometro: true } })(),
  }),
  caso('sessoes.reconstruir', 'u1', [dia(61), dia(60)], [{ tabela: 'derivacao_pendente', onde: { usuario_id: 'u7', dia: dia(60) }, linha: {} }], {
    preparar: async () => {
      await gravar('atividade_pulso', { usuario_id: 'u7', dispositivo_id: 'bancada', minuto: h(60, '09:00'), em: h(60, '09:00'), fonte: 'plataforma', tela: 'painel' })
      await banco()`delete from derivacao_pendente where escritorio_id = ${ESC} and dia = ${dia(60)}`
    },
  }),
  // O sinal de presença é um por minuto e por pessoa: cada caso usa a sua.
  caso('sessoes.abrirAoVivo', 'u7', [{ usuario_dono_id: 'u7', cliente_id: 'c3' }], [{ tabela: 'atividade_pulso', onde: { usuario_id: 'u7', tela: 'painel' }, linha: { cliente_id: 'c3', fonte: 'plataforma' } }], {
    preparar: () => banco()`delete from atividade_pulso where escritorio_id = ${ESC} and usuario_id = 'u7'`,
  }),
  caso('sessoes.estender', 'u3', ['bx-vivo', h(1, '09:01')], [{ tabela: 'atividade_pulso', onde: { usuario_id: 'u3' }, linha: { cliente_id: 'c3', fonte: 'plataforma' } }], {
    cache: { 'sessao_trabalho bx-vivo': { id: 'bx-vivo', usuario_dono_id: 'u3', cliente_id: 'c3', ao_vivo: true, fim: h(1, '09:00') } },
  }),
  caso('itensConfirmacao.confirmar', 'u7', ['bx-item-conf', 'sugestao', { periodo: lido(41) }], noItem('bx-item-conf', { situacao: 'confirmado' }), { preparar: item('bx-item-conf', 41) }),
  caso('itensConfirmacao.confirmarLote', 'u7', [['bx-item-lote'], { periodos: { 'bx-item-lote': lido(42) } }], noItem('bx-item-lote', { situacao: 'confirmado' }), { preparar: item('bx-item-lote', 42, { situacao: 'marcado' }) }),
  caso('itensConfirmacao.marcar', 'u7', ['bx-item-marca', true], noItem('bx-item-marca', { situacao: 'marcado' }), { preparar: item('bx-item-marca', 43) }),
  caso('itensConfirmacao.descartar', 'u7', ['bx-item-fora', { periodo: lido(44) }], noItem('bx-item-fora', { situacao: 'descartado' }), { preparar: item('bx-item-fora', 44) }),
  caso('itensConfirmacao.atribuir', 'u1', ['bx-item-artefato', 'u9', 'Lia'], noItem('bx-item-artefato', { atribuido_a: 'u9' }), { preparar: item('bx-item-artefato', 45, { tipo: 'artefato', usuario_id: null }) }),
  caso('itensConfirmacao.criar', 'u7', [{ tipo: 'nao_era_esta', sessao_ref_id: 'bx-naoera', inicio: h(46, '09:00'), fim: h(46, '10:00') }], [{ tabela: 'item_confirmacao', onde: { sessao_ref_id: 'bx-naoera' }, linha: { tipo: 'nao_era_esta', usuario_id: 'u7', situacao: 'pendente' } }], {
    preparar: sessao('bx-naoera', 46),
    cache: { 'sessao_trabalho bx-naoera': { id: 'bx-naoera', versao_linha: 1 } },
  }),
  caso('ausencias.criar', 'u1', [{ usuario_id: 'u7', tipo: 'ferias', inicio: '2027-05-03', fim: '2027-05-07', registrada_por: 'u1', substituto_id: null, extras: {} }, {}], [{ tabela: 'ausencia', onde: { usuario_id: 'u7', inicio: '2027-05-03', arquivado_em: null }, linha: { tipo: 'ferias', registrada_por: 'u1' } }]),
  caso(
    'ausencias.arquivar',
    'u1',
    ['bx-aus', { motivo: 'cancelada' }],
    [
      { tabela: 'ausencia', id: 'bx-aus', linha: { usuario_id: 'u7' } },
      { tabela: 'ausencia', onde: { id: 'bx-aus', arquivado_em: null }, linha: null },
    ],
    { preparar: ausencia('bx-aus', '2027-06-01') },
  ),
  caso('ausencias.desarquivar', 'u1', ['bx-aus-volta'], [{ tabela: 'ausencia', onde: { usuario_id: 'u7', inicio: '2027-06-07', arquivado_em: null }, linha: { tipo: 'folga' } }], {
    preparar: ausencia('bx-aus-volta', '2027-06-07', { arquivado_em: h(1, '09:00') }),
    cache: { 'ausencia bx-aus-volta': { id: 'bx-aus-volta', usuario_id: 'u7', tipo: 'folga', inicio: '2027-06-07', fim: '2027-06-07' } },
  }),
  caso('custosHora.criar', 'u1', [{ competencia: dia(1).slice(0, 7), modo: 'direto', gastos: [{ nome: 'Folha', valor: 0 }], horas_produtivas: 160, valor: 321, por_cargo: false, por_pacote: false, valor_bpo: 85, definido_por: 'u1' }, {}], [{ tabela: 'custo_hora', onde: { competencia: dia(1).slice(0, 7), valor: 321 }, linha: { modo: 'direto' } }]),
  caso('duracoesPadrao.atualizar', 'u1', ['dp-DP-011', { adotada_min: 13, origem: 'calibracao' }, {}], [{ tabela: 'duracao_padrao', id: 'dp-DP-011', linha: { adotada_min: 13 } }], { cache: { 'duracao_padrao dp-DP-011': { id: 'dp-DP-011', atividade_id: 'DP-011' } } }),
  caso('equivalencias.atualizar', 'u1', ['eq-ok0', { situacao: 'nao_medido' }], [{ tabela: 'equivalencia_core', id: 'eq-ok0', linha: { situacao: 'nao_medido', atividade_id: null } }]),
  caso('conectoresCore.criar', 'u1', [{ core: 'Questor', modo: 'relatório importado', status: 'importacao', mapa_departamento: [], mapa_responsavel: [] }], [{ tabela: 'conector_core', onde: { core: 'Questor' }, linha: { modo: 'relatório importado' } }]),
  // A semente já traz o conector do Contmatic.
  caso('conectoresCore.atualizar', 'u1', ['cn-contmatic', { mapa_departamento: [{ core: 'Fiscal', setor_id: 'fiscal' }], mapa_responsavel: [] }], [{ tabela: 'conector_core', id: 'cn-contmatic', linha: { mapa_departamento: [{ core: 'Fiscal', setor_id: 'fiscal' }] } }], {
    cache: { 'conector_core cn-contmatic': { id: 'cn-contmatic', core: 'Contmatic', modo: 'relatório importado' } },
  }),
  caso('portaisExtensao.criar', 'u7', [{ portal: 'Junta da bancada', dominio: 'bancada.jucesp.sp.gov.br', situacao: 'pedido', motivo: '' }], [{ tabela: 'portal_extensao', onde: { dominio: 'bancada.jucesp.sp.gov.br' }, linha: { portal: 'Junta da bancada', situacao: 'pedido', pedido_por: 'u7' } }]),
  caso('portaisExtensao.atualizar', 'u1', ['px-1', { situacao: 'desligado', versao: 2 }, {}], [{ tabela: 'portal_extensao', id: 'px-1', linha: { situacao: 'desligado' } }]),
  caso('vinculosExtensao.criar', 'u9', [{ id: 've-u9', usuario_id: 'u9', pausas: [], termo_versao: '2026-11-07', termo_aceito_em: h(1, '09:00') }, {}], [{ tabela: 'vinculo_extensao', onde: { usuario_id: 'u9' }, linha: { termo_versao: '2026-11-07' } }], {
    // A semente já traz o aceite de todos: aqui é o primeiro.
    preparar: () => banco()`delete from vinculo_extensao where escritorio_id = ${ESC} and usuario_id = 'u9'`,
  }),
  caso('vinculosExtensao.atualizar', 'u7', ['ve-u7', { pausada_ate: '2999-12-31T00:00:00-03:00', pausa_rotulo: 'até eu religar', pausas: [] }, {}], [{ tabela: 'vinculo_extensao', id: 've-u7', linha: { pausa_rotulo: 'até eu religar', pausada_ate: '9999-01-01T00:00:00.000Z' } }]),
]

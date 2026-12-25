import {
  DataEsquema,
  CompetenciaEsquema,
  IdEsquema as Id,
  dominioDePortalAceito,
  pedacosDoDominio,
  registrarFerramentaTipada,
  type Contexto,
  SetorEsquema,
  Visao,
  type CodigoErro,
  type FerramentaEscrita,
  type FerramentaLeitura,
} from '@heild/dominio'
import { z } from 'zod'

/**
 * As ferramentas tipadas do módulo (B5): esquema estrito, permissão pelo catálogo, o mesmo
 * executor. A escrita chama a operação `ts.*`; quem, quando e o dono são sempre do servidor.
 */

const Instante = z.iso.datetime({ offset: true, message: 'Instante no formato ISO 8601, com fuso (AAAA-MM-DDTHH:MM:SS-03:00).' })
const Texto = (max: number) => z.string().trim().min(1).max(max)
// As internas do catálogo (reunião, treinamento, administrativo) não têm número.
const Atividade = z.string().regex(/^([A-Z]{2,4}-\d{3}|INT-[A-Z]{3,20})$/, 'Atividade no formato XXX-000 (ou INT-NOME, as internas).')
const Paginacao = { visao: Visao, limite: z.number().int().min(1).max(100).optional(), cursor: z.string().max(400).optional() }

const escrita = <E extends z.ZodObject>(nome: string, operacao: string, descricao_modelo: string, entrada: E, erros: CodigoErro[] = ['NAO_ENCONTRADO', 'COMPETENCIA_FECHADA']): FerramentaEscrita => ({
  tipo: 'escrita',
  nome,
  versao: 1,
  descricao_modelo,
  entrada,
  erros,
  exposta_mcp: true,
  chamada: (e) => ({ operacao: `ts.${operacao}`, argumentos: [e] }),
})

const Parte = z
  .object({ cliente_id: Id.nullable(), atividade_id: Atividade.nullable(), rotulo: Texto(200), inicio: Instante, fim: Instante, setor_id: SetorEsquema.optional(), tarefa_id: Id.nullable().optional() })
  .strict()

/** O período do item como foi lido: a resposta vale para ele, e é recusada se ele mudou. */
// Da sessão vai também o que se lê dela além do horário. Os textos vão como foram lidos, sem aparar:
// servem só para comparar.
const Lido = z.string().max(1000).nullable().optional()
const PeriodoLidoNaTela = z.object({ inicio: Instante, fim: Instante.nullable(), cliente_id: Lido, atividade_id: Lido, tarefa_id: Lido, rotulo: Lido, setor_id: Lido }).strict()

const Alvo = { item_id: Id.optional(), sessao_id: Id.optional(), periodo: PeriodoLidoNaTela.optional() }

const Lancamento = {
  cliente_id: Id.nullable().optional(),
  atividade_id: Atividade.nullable().optional(),
  tarefa_id: Id.nullable().optional(),
  setor_id: SetorEsquema.optional(),
  rotulo: Texto(200).optional(),
  descricao: z.string().trim().max(500).optional(),
  faturavel: z.boolean().optional(),
}

const RECUSA_DE_DOMINIO = 'Só o endereço do portal (sem protocolo nem caminho). Banco, e-mail, mensageiro e nuvem de arquivos não entram; curinga só nos portais do plano.'

const Hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora no formato HH:MM.')

export const ferramentasDeEscrita: FerramentaEscrita[] = [
  escrita('timesheet.confirmar', 'confirmar', 'Confirma o próprio tempo: um item da lista de confirmações (item_id) ou uma sessão estimada (sessao_id). Mande `periodo` com o que você leu (do item, início e fim; da sessão, também `cliente_id`, `atividade_id`, `tarefa_id`, `rotulo` e `setor_id`): se mudou, a resposta é recusada. Com `partes`, corrige ou divide. Se cruzar tempo já registrado, diga `sobreposicao` (sobre confirmado, só substituir).', z.object({ ...Alvo, escolha: z.enum(['sugestao', 'alternativa']).optional(), partes: z.array(Parte).min(1).max(6).optional(), sobreposicao: z.enum(['manter', 'substituir']).optional() }).strict()),
  escrita('timesheet.confirmar_lote', 'confirmar_lote', 'Confirma em lote os próprios itens marcados (até 50). Em `periodos`, por item, o início e o fim lidos: o que mudou fica de fora. `sobreposicao` vale para todos, como no confirmar.', z.object({ item_ids: z.array(Id).min(1).max(50), periodos: z.record(Id, PeriodoLidoNaTela), sobreposicao: z.enum(['manter', 'substituir']).optional() }).strict()),
  escrita(
    'timesheet.nao_era_esta',
    'nao_era_esta',
    'Diz que a tarefa aberta não era a certa: o intervalo vira item de confirmação da própria pessoa, para corrigir. Informe a sessão (sessao_id) ou o intervalo.',
    z
      .object({
        sessao_id: Id.optional(),
        inicio: Instante.optional(),
        fim: Instante.optional(),
        sugestao: z.object({ cliente_id: Id.nullable().optional(), atividade_id: Atividade.nullable().optional(), tarefa_id: Id.nullable().optional() }).strict().optional(),
        origem_tela: Texto(200).optional(),
      })
      .strict(),
  ),
  escrita('timesheet.marcar', 'marcar', 'Marca (ou desmarca) um item próprio para confirmar em lote.', z.object({ item_id: Id, marcado: z.boolean() }).strict()),
  escrita('timesheet.descartar', 'descartar', 'Marca como "não era trabalho" um item de confirmação ou uma sessão própria: sai da contagem, sem apagar. Mande `periodo` com o que você leu (do item, início e fim; da sessão, também `cliente_id`, `atividade_id`, `tarefa_id`, `rotulo` e `setor_id`).', z.object({ ...Alvo, motivo: Texto(300).optional() }).strict()),
  escrita(
    'timesheet.contestar',
    'contestar',
    'Contesta uma sessão própria; quem decide é o Gestor. Mande `periodo` com o que você leu na sessão (início, fim, `cliente_id`, `atividade_id`, `tarefa_id`, `rotulo` e `setor_id`).',
    z
      .object({
        sessao_id: Id,
        periodo: PeriodoLidoNaTela.optional(),
        motivo: z.enum(['cliente', 'atividade', 'tempo', 'nao_era_trabalho']),
        correcao: Texto(500),
        correcao_dados: z.object({ cliente_id: Id.nullable().optional(), atividade_id: Atividade.nullable().optional(), rotulo: Texto(200).optional(), inicio: Instante.optional(), fim: Instante.optional() }).strict().optional(),
        nota: z.string().trim().max(500).optional(),
      })
      .strict(),
  ),
  escrita(
    'timesheet.decidir_contestacao',
    'decidir_contestacao',
    'Aceita ou recusa (com motivo) a contestação de outra pessoa. Sessão já recusada só muda aqui: aceite de novo e diga a correção em `ajuste`.',
    z
      .object({
        sessao_id: Id,
        aceita: z.boolean(),
        motivo_recusa: Texto(500).optional(),
        ajuste: z.object({ cliente_id: Id.nullable().optional(), atividade_id: Atividade.nullable().optional(), inicio: Instante.optional(), fim: Instante.optional() }).strict().refine((a) => Object.values(a).some((v) => v !== undefined), 'Diga o que muda.').optional(),
      })
      .strict(),
  ),
  escrita('timesheet.atribuir_artefato', 'atribuir_artefato', 'Diz quem fez um trabalho sem dono; a pessoa confirma.', z.object({ item_id: Id, usuario_id: Id }).strict()),
  escrita('timesheet.revisar_anomalia', 'revisar_anomalia', 'Revisa uma sessão anômala de outra pessoa: mantida, corrigida ou descartada (descartar exige `motivo` e `periodo`, a sessão como você a leu; a pessoa é avisada e pode contestar).', z.object({ sessao_id: Id, revisao: z.enum(['descartada', 'mantida', 'corrigida']), motivo: Texto(300).optional(), periodo: PeriodoLidoNaTela.optional() }).strict()),
  escrita(
    'timesheet.lancar',
    'lancar',
    'Lança o próprio tempo à mão (ou inicia o cronômetro). Se cruzar uma sessão capturada, diga `sobreposicao`: manter as duas, substituir, ou substituir_capturada (nunca apaga lançamento digitado, e recusa hora confirmada que não esteja em `capturas_vistas`). Substituindo, a resposta diz quantos minutos saem.',
    z.object({ ...Lancamento, inicio: Instante.optional(), fim: Instante.optional(), sobreposicao: z.enum(['manter', 'substituir', 'substituir_capturada']).optional(), capturas_vistas: z.array(Id).max(200).optional(), cronometro: z.boolean().optional() }).strict(),
    ['NAO_ENCONTRADO', 'COMPETENCIA_FECHADA', 'CAMPO_OBRIGATORIO'],
  ),
  escrita('timesheet.lancamento.editar', 'editar_lancamento', 'Edita um lançamento manual próprio; a versão anterior fica guardada.', z.object({ sessao_id: Id, ...Lancamento, inicio: Instante.optional(), fim: Instante.optional(), sobreposicao: z.enum(['manter', 'substituir']).optional() }).strict()),
  escrita('timesheet.lancamento.duplicar', 'duplicar_lancamento', 'Repete um lançamento manual próprio em outro dia, nas mesmas horas.', z.object({ sessao_id: Id, dia: DataEsquema, sobreposicao: z.enum(['manter', 'substituir', 'substituir_capturada']).optional(), capturas_vistas: z.array(Id).max(200).optional() }).strict()),
  escrita('timesheet.cronometro.parar', 'parar_cronometro', 'Para o próprio cronômetro (o fim é o do servidor). Se cruzar tempo já registrado, diga `sobreposicao`.', z.object({ sessao_id: Id, sobreposicao: z.enum(['manter', 'substituir']).optional() }).strict()),
  escrita(
    'ausencia.registrar',
    'registrar_ausencia',
    'Registra férias, licença, atestado, folga ou treinamento externo de alguém de um setor que você gere.',
    z.object({ usuario_id: Id, tipo: z.enum(['ferias', 'licenca', 'atestado', 'folga', 'treinamento_externo']), inicio: DataEsquema, fim: DataEsquema, substituto_id: Id.optional(), observacao: z.string().trim().max(500).optional() }).strict(),
  ),
  escrita('ausencia.cancelar', 'cancelar_ausencia', 'Cancela uma ausência registrada de alguém de um setor que você gere (fica no histórico).', z.object({ ausencia_id: Id }).strict()),
  escrita(
    'custo_hora.definir',
    'definir_custo_hora',
    'Define o custo-hora do escritório numa competência (só Administrador; dado restrito).',
    z
      .object({
        competencia: CompetenciaEsquema,
        modo: z.enum(['gastos', 'direto']),
        gastos: z.array(z.object({ nome: Texto(80), valor: z.number().min(0).max(100_000_000) }).strict()).max(40).optional(),
        horas_produtivas: z.number().positive().max(1_000_000).optional(),
        valor: z.number().positive().max(100_000).optional(),
        por_cargo: z.boolean().optional(),
        fatores_cargo: z.array(z.object({ cargo: Texto(80), fator: z.number().positive().max(100) }).strict()).max(20).optional(),
        por_pacote: z.boolean().optional(),
        valor_bpo: z.number().positive().max(100_000).optional(),
      })
      .strict(),
    ['COMPETENCIA_FECHADA', 'CAMPO_OBRIGATORIO'],
  ),
  escrita('timesheet.fechar_mes', 'fechar_mes', 'Fecha um mês que já terminou: fotografa horas, honorário, variáveis e custo-hora. Fechado não muda. Havendo sessão estimada sem confirmação ou contestação sem decisão, só fecha com `sem_estimadas` (elas ficam fora).', z.object({ competencia: CompetenciaEsquema, sem_estimadas: z.boolean().optional() }).strict(), ['COMPETENCIA_FECHADA']),
  escrita('timesheet.reconstruir', 'reconstruir', 'Deriva de novo as sessões de um período (até 62 dias) a partir dos eventos e dos sinais. Com `usuario_id`, na hora; sem, o escritório inteiro fica agendado.', z.object({ de: DataEsquema, ate: DataEsquema, usuario_id: Id.optional() }).strict()),
  escrita('timesheet.calibrar', 'calibrar', 'Recalcula a mediana medida por atividade (20 sessões ou mais, últimos 180 dias).', z.object({}).strict()),
  escrita(
    'timesheet.configurar',
    'configurar',
    'Muda a configuração do Timesheet (só Administrador).',
    z
      .object({
        inatividade_min: z.number().int().min(2).max(5).optional(),
        jornada_inicio: Hora.optional(),
        jornada_fim: Hora.optional(),
        intervalo_inicio: Hora.optional(),
        intervalo_fim: Hora.optional(),
        lista_dia_hora: Hora.optional(),
        itens_dia: z.number().int().min(1).max(20).optional(),
        teto_medido_horas: z.number().int().min(4).max(24).optional(),
        sessoes_automaticas: z.boolean().optional(),
        extensao: z.boolean().optional(),
        captura_downloads: z.boolean().optional(),
        custo_hora_so_administrador: z.boolean().optional(),
        duracoes: z.array(z.object({ atividade_id: Atividade, adotada_min: z.number().int().min(1).max(10_000).nullable() }).strict()).max(200).optional(),
      })
      .strict(),
  ),
  escrita('core.equivalencia', 'equivalencia', 'Liga um tipo de tarefa do sistema contábil a uma atividade do catálogo (ou desfaz). `nao_medido`: não é trabalho medido.', z.object({ equivalencia_id: Id, atividade_id: Atividade.nullable(), nao_medido: z.boolean().optional() }).strict()),
  escrita(
    'core.conectar',
    'conectar_core',
    'Registra a conexão com o sistema contábil (sem credencial: ela é do conector).',
    z
      .object({
        core: z.enum(['Alterdata', 'Domínio', 'Questor', 'Contmatic']),
        modo: Texto(80),
        mapa_departamento: z.array(z.object({ core: Texto(80), setor_id: SetorEsquema.nullable() }).strict()).max(60).optional(),
        mapa_responsavel: z.array(z.object({ core: Texto(120), usuario_id: Id.nullable() }).strict()).max(200).optional(),
      })
      .strict(),
  ),
  escrita(
    'extensao.portal.pedir',
    'pedir_portal',
    'Pede a inclusão de um portal na lista da extensão.',
    z.object({ portal: Texto(80), dominio: z.string().trim().toLowerCase().max(200).refine(dominioDePortalAceito, RECUSA_DE_DOMINIO), motivo: Texto(500) }).strict(),
    [],
  ),
  escrita('extensao.portal.configurar', 'configurar_portal', 'Liga, desliga ou ajusta um portal da lista (só Administrador).', z.object({ portal_id: Id, situacao: z.enum(['ativo', 'desligado']).optional(), dominio: Texto(400).refine((t) => pedacosDoDominio(t).dominios.length > 0 && pedacosDoDominio(t).dominios.every(dominioDePortalAceito), RECUSA_DE_DOMINIO).optional(), leitura: Texto(200).optional(), atividade_sugerida: z.string().trim().max(200).optional() }).strict()),
  escrita('extensao.pausar', 'pausar', 'Pausa ou retoma a extensão da própria pessoa.', z.object({ ate: z.enum(['30min', 'fim_do_dia', 'religar', 'retomar']) }).strict(), []),
  escrita('extensao.revogar', 'revogar_dispositivo', 'Revoga um dispositivo da extensão (o próprio; o Administrador revoga o de qualquer um). Sem `dispositivo_id`, todos os da própria pessoa (o "sair").', z.object({ dispositivo_id: Id.optional() }).strict(), ['NAO_ENCONTRADO']),
  // Ciência é ato da pessoa: não se oferece a modelo.
  { ...escrita('extensao.termo.aceitar', 'aceitar_termo', 'Guarda a própria ciência de como o tempo é registrado, na versão do termo que a tela mostrou. Não vincula aparelho.', z.object({ termo_versao: Texto(40) }).strict(), []), exposta_mcp: false },
  escrita('extensao.captura.consentir', 'consentir_captura', 'Aceita ou retira a própria ciência da captura de downloads, na versão do termo que a tela mostrou.', z.object({ termo_versao: Texto(40), aceita: z.boolean() }).strict(), []),
]

/* ---------- leituras ---------- */

type Linha = Record<string, unknown>

/** Quem não é Gestor nem Administrador só lê o próprio: a consulta já sai filtrada, sem varrer a tabela. */
function soOMeu(ctx: Contexto | undefined, coluna: string) {
  const a = ctx?.ator
  // O integrante lê em nome do dono: o recorte é o dele.
  const p = a?.tipo === 'pessoa' ? a.perfil : a?.tipo === 'integrante' ? a.dono : null
  if (!p || p.papel === 'administrador' || p.papel === 'gestor') return []
  return [{ coluna, op: '=' as const, valor: p.usuario_id }]
}

const Periodo = { de: Instante.optional(), ate: Instante.optional() }
const entre = (e: { de?: string; ate?: string }) => [...(e.de ? [{ coluna: 'inicio', op: '>=' as const, valor: e.de }] : []), ...(e.ate ? [{ coluna: 'inicio', op: '<=' as const, valor: e.ate }] : [])]

export const ferramentasDeLeitura: FerramentaLeitura[] = [
  {
    tipo: 'leitura',
    nome: 'timesheet.listar_sessoes',
    versao: 1,
    descricao_modelo: 'Lista sessões de trabalho do seu escopo, por período, pessoa, cliente ou setor.',
    entrada: z
      .object({ ...Periodo, usuario_id: Id.optional(), cliente_id: Id.optional(), setor_id: SetorEsquema.optional(), incluir_substituidas: z.boolean().optional(), ...Paginacao })
      .strict() as unknown as z.ZodObject,
    erros: ['CURSOR_INVALIDO'],
    exposta_mcp: true,
    tabela: 'sessao_trabalho',
    autorizar_com: 'timesheet.listar_sessoes',
    alvo: (l: Linha) => ({ setor_id: (l.setor_id as string) ?? null, cliente_id: (l.cliente_id as string) ?? null }),
    filtros: (x, ctx) => {
      const e = x as { de?: string; ate?: string; usuario_id?: string; cliente_id?: string; setor_id?: string; incluir_substituidas?: boolean }
      return [
        ...soOMeu(ctx, 'usuario_dono_id'),
        ...entre(e),
        ...(e.usuario_id ? [{ coluna: 'usuario_dono_id', op: '=' as const, valor: e.usuario_id }] : []),
        ...(e.cliente_id ? [{ coluna: 'cliente_id', op: '=' as const, valor: e.cliente_id }] : []),
        ...(e.setor_id ? [{ coluna: 'setor_id', op: '=' as const, valor: e.setor_id }] : []),
        ...(e.incluir_substituidas ? [] : [{ coluna: 'substituida_por', op: 'is_null' as const }]),
      ]
    },
    compacta: (l) => ({ id: l.id, usuario_id: l.usuario_dono_id, ator_tipo: l.ator_tipo, cliente_id: l.cliente_id ?? null, setor_id: l.setor_id, atividade_id: l.atividade_id ?? null, rotulo: l.rotulo, origem: l.origem, inicio: l.inicio, fim: l.fim, confianca: l.confianca }),
  },
  {
    tipo: 'leitura',
    nome: 'timesheet.listar_itens',
    versao: 1,
    descricao_modelo: 'Lista itens de confirmação (os próprios; o Gestor vê os dos setores que gere).',
    entrada: z.object({ usuario_id: Id.optional(), dia: DataEsquema.optional(), situacao: z.array(z.enum(['pendente', 'marcado', 'confirmado', 'descartado', 'expirado', 'atribuido'])).max(6).optional(), ...Paginacao }).strict() as unknown as z.ZodObject,
    erros: ['CURSOR_INVALIDO'],
    exposta_mcp: true,
    tabela: 'item_confirmacao',
    autorizar_com: 'timesheet.listar_sessoes',
    alvo: (l: Linha) => ({ setor_id: (l.setor_id as string) ?? null }),
    filtros: (x, ctx) => {
      const e = x as { usuario_id?: string; dia?: string; situacao?: string[] }
      return [
        ...soOMeu(ctx, 'usuario_id'),
        ...(e.usuario_id ? [{ coluna: 'usuario_id', op: '=' as const, valor: e.usuario_id }] : []),
        ...(e.dia ? [{ coluna: 'dia', op: '=' as const, valor: e.dia }] : []),
        ...(e.situacao?.length ? [{ coluna: 'situacao', op: 'in' as const, valor: e.situacao }] : []),
      ]
    },
    compacta: (l) => ({ id: l.id, usuario_id: l.usuario_id ?? null, dia: l.dia, inicio: l.inicio, fim: l.fim ?? null, tipo: l.tipo, texto: l.texto, situacao: l.situacao }),
  },
  {
    tipo: 'leitura',
    nome: 'timesheet.listar_pulsos',
    versao: 1,
    descricao_modelo: 'Lista o tempo nos portais, medido pela extensão, por dia (o próprio; o Gestor vê o da equipe que gere).',
    entrada: z.object({ usuario_id: Id.optional(), dia: DataEsquema.optional(), ...Paginacao }).strict() as unknown as z.ZodObject,
    erros: ['CURSOR_INVALIDO'],
    exposta_mcp: true,
    tabela: 'pulso_portal',
    autorizar_com: 'timesheet.listar_sessoes',
    alvo: () => ({}),
    filtros: (x, ctx) => {
      const e = x as { usuario_id?: string; dia?: string }
      return [
        ...soOMeu(ctx, 'usuario_id'),
        ...(e.usuario_id ? [{ coluna: 'usuario_id', op: '=' as const, valor: e.usuario_id }] : []),
        ...(e.dia ? [{ coluna: 'dia', op: '=' as const, valor: e.dia }] : []),
      ]
    },
    compacta: (l) => ({ id: l.id, usuario_id: l.usuario_id, dia: l.dia, portal: l.portal, cliente_id: l.cliente_id ?? null, minutos: l.minutos, primeiro: l.primeiro, ultimo: l.ultimo }),
  },
]

for (const f of [...ferramentasDeEscrita, ...ferramentasDeLeitura]) registrarFerramentaTipada(f)

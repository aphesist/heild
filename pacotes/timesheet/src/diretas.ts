import { autorizar, DataEsquema, ErroPermissao, ErroRegra, IdEsquema as Id, SetorEsquema, CompetenciaEsquema, type Contexto } from '@heild/dominio'
import { z } from 'zod'
import type { Tx } from './base.ts'
import { buscarClientes, contarBusca, configuracaoDaExtensao, contextoAtualDaPessoa, receberPulsos, receberSinal, type Dispositivo, type PulsoExtensao } from './extensao.ts'
import { exportar, relatorioCobertura, relatorioIntegrantes, relatorioRentabilidade } from './relatorios.ts'

/**
 * Ferramentas diretas: sinais de presença e relatórios. Não são efeito de negócio (não geram
 * evento) nem lista de uma tabela só, por isso não passam pelo executor nem pela leitura
 * genérica; a permissão é a mesma `autorizar` e a RLS vale igual.
 */

export interface SessaoDireta {
  ctx: Contexto
  /** Só na sessão da extensão. */
  dispositivo?: Dispositivo
}

export interface FerramentaDireta {
  nome: string
  versao: number
  tipo: 'leitura' | 'escrita'
  descricao_modelo: string
  entrada: z.ZodType
  /** Ferramenta do catálogo com que o pedido é autorizado. */
  autorizar_com: string
  exposta_mcp: boolean
  /** Tabela para o registro de quem leu o quê. */
  tabela?: string
  executar: (tx: Tx, sessao: SessaoDireta, entrada: never) => Promise<unknown>
}

function exigir(s: SessaoDireta, ferramenta: string, nivel?: 'ler') {
  const d = autorizar(s.ctx, ferramenta, {}, nivel)
  if (!d.permitido) throw new ErroPermissao(ferramenta, d.motivo)
}

function pessoa(s: SessaoDireta): string {
  if (s.ctx.ator.tipo !== 'pessoa') throw new ErroRegra('Só uma pessoa da equipe tem tempo próprio.')
  return s.ctx.ator.perfil.usuario_id
}

const Instante = z.iso.datetime({ offset: true, message: 'Instante no formato ISO 8601, com fuso.' })
const Pagina = { limite: z.number().int().min(1).max(100).optional(), cursor: z.string().max(400).optional() }
const Periodo = { de: DataEsquema, ate: DataEsquema }

const Pulso = z
  .object({
    em: Instante,
    portal: z.string().trim().min(1).max(80),
    cnpj_detectado: z.string().trim().max(20).nullable().optional(),
    inscricao_detectada: z.string().trim().max(30).nullable().optional(),
    metodo_deteccao: z.enum(['url', 'titulo', 'identificacao', 'nenhum']),
  })
  .strict()

/**
 * O corpo do pulso (EXTENSAO.md): um pulso, ou o que ficou no buffer (`pulsos`). Esquema
 * fechado: não há campo para URL, título, conteúdo ou qualquer outra coisa.
 */
const EntradaPulso = z
  .object({
    versao_extensao: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/).optional(),
    usuario_id: Id.optional(),
    sessao_auth_id: z.string().max(200).optional(),
    em: Instante.optional(),
    portal: Pulso.shape.portal.optional(),
    cnpj_detectado: Pulso.shape.cnpj_detectado,
    inscricao_detectada: Pulso.shape.inscricao_detectada,
    metodo_deteccao: Pulso.shape.metodo_deteccao.optional(),
    // O item fora do esquema é recusado sozinho, na própria resposta.
    pulsos: z.array(z.union([Pulso, z.unknown()])).min(1).max(60).optional(),
  })
  .strict()
  .refine((e) => !!e.pulsos !== !!(e.em && e.portal && e.metodo_deteccao), { message: 'Mande um pulso (em, portal, metodo_deteccao) ou a lista `pulsos`.' })

function d<E extends z.ZodType>(f: Omit<FerramentaDireta, 'versao' | 'entrada' | 'executar' | 'exposta_mcp'> & { entrada: E; exposta_mcp?: boolean; executar: (tx: Tx, s: SessaoDireta, e: z.output<E>) => Promise<unknown> }): FerramentaDireta {
  return { versao: 1, exposta_mcp: true, ...f } as unknown as FerramentaDireta
}

export const ferramentasDiretas: FerramentaDireta[] = [
  d({
    nome: 'extensao.vincular',
    tipo: 'escrita',
    descricao_modelo: 'Vincula a extensão: com a sessão da pessoa, gera o código de 60 s; com o código, devolve o token do dispositivo.',
    autorizar_com: 'extensao.vincular',
    exposta_mcp: false,
    entrada: z
      .object({ termo_versao: z.string().max(40).optional(), navegador: z.enum(['chrome', 'edge']).optional(), codigo: z.string().max(100).optional(), nome: z.string().max(80).optional(), versao_extensao: z.string().max(20).optional() })
      .strict(),
    // Atendida pela rota própria (servidor/src/timesheet.ts): é o único caminho sem sessão.
    executar: async () => {
      throw new ErroRegra('Use a rota do vínculo.')
    },
  }),
  d({
    nome: 'extensao.renovar',
    tipo: 'escrita',
    descricao_modelo: 'Troca o token de renovação por um token de acesso novo e um token de renovação novo (sem sessão).',
    autorizar_com: 'extensao.pulso',
    exposta_mcp: false,
    entrada: z.object({ renovacao: z.string().min(20).max(100), versao_extensao: z.string().max(20).optional() }).strict(),
    // Como o vínculo: rota própria (servidor/src/timesheet.ts).
    executar: async () => {
      throw new ErroRegra('Use a rota da renovação.')
    },
  }),
  d({
    nome: 'extensao.desvincular',
    tipo: 'escrita',
    descricao_modelo: 'A extensão desliga o próprio dispositivo (só com o token do dispositivo; repetir não muda nada).',
    autorizar_com: 'extensao.pulso',
    exposta_mcp: false,
    entrada: z.object({ versao_extensao: z.string().max(20).optional() }).strict(),
    executar: async () => {
      throw new ErroRegra('Use a rota de desvincular.')
    },
  }),
  d({
    nome: 'atividade.pulso',
    tipo: 'escrita',
    descricao_modelo: 'Sinal de presença das telas em que o tempo conta (a plataforma manda no máximo um por minuto, com ação nos últimos 60 s).',
    autorizar_com: 'timesheet.registrar',
    exposta_mcp: false,
    entrada: z.object({ tela: z.string().regex(/^[a-z0-9-]+(\/[a-z0-9-]+)?$/, 'Tela no formato módulo/aba.').max(80), cliente_id: Id.optional(), tarefa_id: Id.optional(), conversa_id: Id.optional() }).strict(),
    executar: async (tx, s, e) => {
      exigir(s, 'timesheet.registrar')
      return receberSinal(tx, s.ctx, pessoa(s), e)
    },
  }),
  d({
    nome: 'extensao.pulso',
    tipo: 'escrita',
    descricao_modelo: 'Pulso de atividade da extensão de navegador (só com o token do dispositivo).',
    autorizar_com: 'extensao.pulso',
    exposta_mcp: false,
    entrada: EntradaPulso,
    executar: async (tx, s, e) => {
      exigir(s, 'extensao.pulso')
      if (!s.dispositivo) throw new ErroPermissao('extensao.pulso', 'O pulso só vale com o token do dispositivo vinculado.')
      // O dono do pulso é o do token; um usuario_id diferente no corpo é recusado.
      if (e.usuario_id && e.usuario_id !== s.dispositivo.usuario_id) throw new ErroPermissao('extensao.pulso', 'O pulso é de outra pessoa.')
      const brutos: unknown[] = e.pulsos ?? [{ em: e.em!, portal: e.portal!, cnpj_detectado: e.cnpj_detectado, inscricao_detectada: e.inscricao_detectada, metodo_deteccao: e.metodo_deteccao! }]
      const pulsos = brutos.map((x): PulsoExtensao | null => Pulso.safeParse(x).data ?? null)
      return receberPulsos(tx, s.dispositivo, s.ctx, pulsos)
    },
  }),
  d({
    nome: 'extensao.configuracao',
    tipo: 'leitura',
    descricao_modelo: 'A lista versionada de portais e os ajustes que a extensão usa.',
    autorizar_com: 'extensao.pulso',
    exposta_mcp: false,
    entrada: z.object({ versao_extensao: z.string().max(20).optional() }).strict(),
    executar: async (tx, s) => {
      exigir(s, 'extensao.pulso')
      return configuracaoDaExtensao(tx, pessoa(s))
    },
  }),
  d({
    nome: 'timesheet.contexto_atual',
    tipo: 'leitura',
    descricao_modelo: 'A tarefa e o cliente em que a própria pessoa está agora.',
    autorizar_com: 'timesheet.listar_sessoes',
    entrada: z.object({ versao_extensao: z.string().max(20).optional() }).strict(),
    executar: async (tx, s) => {
      exigir(s, 'timesheet.listar_sessoes', 'ler')
      return contextoAtualDaPessoa(tx, s.ctx, pessoa(s))
    },
  }),
  d({
    nome: 'extensao.clientes',
    tipo: 'leitura',
    descricao_modelo: 'A extensão procura um cliente da carteira da pessoa para guardar um arquivo baixado (só com o token do dispositivo e a captura valendo).',
    autorizar_com: 'extensao.pulso',
    exposta_mcp: false,
    tabela: 'cliente',
    entrada: z.object({ versao_extensao: z.string().max(20).optional(), busca: z.string().trim().min(3, 'Escreva ao menos 3 caracteres.').max(80) }).strict(),
    executar: async (tx, s, e) => {
      exigir(s, 'extensao.pulso')
      if (!s.dispositivo) throw new ErroPermissao('extensao.clientes', 'A busca é da extensão, com o token do dispositivo.')
      await contarBusca(tx, pessoa(s))
      return buscarClientes(tx, s.ctx, e.busca)
    },
  }),
  d({
    nome: 'extensao.dispositivos',
    tipo: 'leitura',
    descricao_modelo: 'Os dispositivos da extensão (os próprios; o Administrador vê os de todos).',
    autorizar_com: 'extensao.vincular',
    exposta_mcp: false,
    entrada: z.object({ usuario_id: Id.optional(), ...Pagina }).strict(),
    executar: async (tx, s, e) => {
      exigir(s, 'extensao.vincular')
      const eu = pessoa(s)
      const admin = s.ctx.ator.tipo === 'pessoa' && s.ctx.ator.perfil.papel === 'administrador'
      if (e.usuario_id && e.usuario_id !== eu && !admin) throw new ErroPermissao('extensao.vincular', 'Você vê só os seus dispositivos.')
      const dono = e.usuario_id ?? (admin ? null : eu)
      const limite = e.limite ?? 20
      const linhas = await tx`
        select id, usuario_id, nome, navegador, versao_extensao, criado_em, ultimo_uso, revogado_em from extensao_dispositivo
        where id > ${e.cursor ?? ''} ${dono ? tx`and usuario_id = ${dono}` : tx``}
        order by id limit ${limite + 1}`
      return { linhas: linhas.slice(0, limite), cursor: linhas.length > limite ? String(linhas[limite - 1].id) : null }
    },
  }),
  d({
    nome: 'timesheet.relatorio.cobertura',
    tipo: 'leitura',
    descricao_modelo: 'Horas por pessoa num período de até 31 dias: registradas, automáticas, estimadas, sem classificação, ausências e cobertura.',
    autorizar_com: 'timesheet.listar_sessoes',
    tabela: 'sessao_trabalho',
    entrada: z.object({ ...Periodo, setor_id: SetorEsquema.optional(), usuario_id: Id.optional(), ...Pagina }).strict(),
    executar: (tx, s, e) => relatorioCobertura(tx, s.ctx, e),
  }),
  d({
    nome: 'timesheet.relatorio.rentabilidade',
    tipo: 'leitura',
    descricao_modelo: 'Rentabilidade por cliente ou por setor numa competência (Administrador, ou Gestor que gere Gestão ou Financeiro).',
    autorizar_com: 'timesheet.listar_sessoes',
    tabela: 'sessao_trabalho',
    entrada: z.object({ competencia: CompetenciaEsquema, agrupar: z.enum(['cliente', 'setor']).optional(), pacote: z.enum(['todos', 'contabil', 'bpo']).optional(), so_medidas: z.boolean().optional(), ...Pagina }).strict(),
    executar: (tx, s, e) => relatorioRentabilidade(tx, s.ctx, e),
  }),
  d({
    nome: 'timesheet.relatorio.integrantes',
    tipo: 'leitura',
    descricao_modelo: 'O que os integrantes de IA fizeram num período: sessões, clientes, tempo de máquina e horas poupadas.',
    autorizar_com: 'timesheet.listar_sessoes',
    tabela: 'sessao_trabalho',
    entrada: z.object({ ...Periodo, ...Pagina }).strict(),
    executar: (tx, s, e) => relatorioIntegrantes(tx, s.ctx, e),
  }),
  ...(['timesheet.exportar_proprio', 'timesheet.exportar'] as const).map((nome) =>
    d({
      nome,
      tipo: 'leitura',
      descricao_modelo: nome === 'timesheet.exportar' ? 'Exporta as sessões dos setores que você gere (o Administrador, todas), em páginas de até 500.' : 'Exporta as próprias sessões, em páginas de até 500.',
      autorizar_com: nome,
      tabela: 'sessao_trabalho',
      entrada: z.object({ ...Periodo, usuario_id: Id.optional(), limite: z.number().int().min(1).max(500).optional(), cursor: z.string().max(400).optional() }).strict(),
      executar: (tx, s, e) => exportar(tx, s.ctx, e, nome === 'timesheet.exportar_proprio'),
    }),
  ),
]

export const ferramentaDireta = (nome: string): FerramentaDireta | undefined => ferramentasDiretas.find((f) => f.nome === nome)

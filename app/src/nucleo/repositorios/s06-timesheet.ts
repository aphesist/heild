// S06 · Timesheet: regras das sessões de trabalho e da confirmação assistida (05; Fundações 5.4).
import { diaDe, duracaoMin, hm, minHora, minutosDeFora, textoDoResto } from '@/dados/timesheet-tempo'
import { bancoAtual } from '../banco'
import type { ConfiancaSessao, ContestacaoSessao, Escritorio, Id, ItemConfirmacao, SessaoTrabalho } from '../modelo/entidades'
import { ErroRegra } from '../permissoes/autorizar'
import { idDoAtor, nomeDoAtor, type Contexto } from '../permissoes/perfil'
import { contextoAtual } from './contexto'
import { agora, novoId, registrarEvento, Repositorio, type OpcoesEscrita } from './repositorio'

/** Configuração do módulo (05, ad. 16), guardada em `escritorio.configuracao.timesheet`. */
export interface ConfigTimesheet {
  itens_dia: number
  fechamento: string
  jornada_inicio: string
  jornada_fim: string
  /** Intervalo de almoço: não vira "sem classificação". */
  intervalo_inicio: string
  intervalo_fim: string
  equipe_apos_semanas: number
  extensao: boolean
  artefatos: boolean
  benchmark: boolean
  /** Valor-hora de cobrança (Jurídico; distinto do custo-hora; Gestor vê). */
  valor_hora_cobranca: number
  /** Meta de cobertura automática (05, 11.1). */
  meta_cobertura: number
  /** S06b: tempo padrão do que é feito por fora (ligação, guia no portal...); preenche a duração no lançamento manual. */
  tempos_padrao: TempoPadrao[]
}

export interface TempoPadrao {
  id: string
  nome: string
  atividade_id?: string | null
  minutos: number
}

export const temposPadraoIniciais: TempoPadrao[] = [
  { id: 'tp-ligacao', nome: 'Ligação com cliente', atividade_id: 'GES-033', minutos: 10 },
  { id: 'tp-guia', nome: 'Emissão de guia no portal', atividade_id: 'FIS-010', minutos: 15 },
  { id: 'tp-email', nome: 'E-mail ao cliente', atividade_id: 'GES-027', minutos: 5 },
  { id: 'tp-documento', nome: 'Conferência de documento do cliente', atividade_id: 'GES-026', minutos: 10 },
  { id: 'tp-reuniao', nome: 'Reunião com cliente', atividade_id: 'GES-045', minutos: 30 },
  { id: 'tp-certidao', nome: 'Certidão emitida no portal', atividade_id: 'FIS-006', minutos: 10 },
]

export const configPadraoTimesheet: ConfigTimesheet = { itens_dia: 8, fechamento: '18:00', jornada_inicio: '08:00', jornada_fim: '18:00', intervalo_inicio: '12:00', intervalo_fim: '13:00', equipe_apos_semanas: 2, extensao: true, artefatos: true, benchmark: false, valor_hora_cobranca: 450, meta_cobertura: 80, tempos_padrao: temposPadraoIniciais }

export function configTimesheet(e?: Escritorio | null): ConfigTimesheet {
  return { ...configPadraoTimesheet, ...((e?.configuracao?.timesheet as Partial<ConfigTimesheet> | undefined) ?? {}) }
}

/** Fora da jornada (GES-053): marca, nunca alerta por ocorrência. */
export function foraDaJornada(inicio: string, fim: string, cfg: ConfigTimesheet) {
  const ini = minHora(hm(inicio))
  const f = minHora(hm(fim))
  return ini < minHora(cfg.jornada_inicio) || f > minHora(cfg.jornada_fim) || ini > f
}

const usuarioDoCtx = (ctx: Contexto) => (ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : null)

function exigirDono(dono: Id | null | undefined, ctx: Contexto, oque: string) {
  if (ctx.ator.tipo === 'sistema') return
  const u = usuarioDoCtx(ctx)
  if (!u || u !== dono) throw new ErroRegra(`Só a própria pessoa pode ${oque}. O Gestor decide contestações; não mexe no tempo de outra pessoa.`)
}

const rotMotivo: Record<ContestacaoSessao['motivo'], string> = { cliente: 'cliente errado', atividade: 'atividade errada', tempo: 'tempo errado', nao_era_trabalho: 'não era trabalho' }
export const rotuloMotivoContestacao = (m: ContestacaoSessao['motivo']) => rotMotivo[m]

export type Parte = { cliente_id?: Id | null; atividade_id?: string | null; rotulo: string; inicio: string; fim: string; setor_id?: Id; tarefa_id?: Id | null }

export class RepositorioSessoes extends Repositorio<'sessao_trabalho'> {
  /** Captura: abre a sessão da tarefa ou da tela aberta (só depois de 60 s com ação; H2). */
  abrirAoVivo(dados: Omit<SessaoTrabalho, 'id' | 'escritorio_id' | 'criado_em' | 'atualizado_em' | 'ao_vivo'>, op: OpcoesEscrita = {}): SessaoTrabalho {
    return this.criar({ ...dados, ao_vivo: true }, { ...op, ferramenta: 'timesheet.registrar', texto: op.texto ?? `Tempo contando: ${dados.atividade_id ? `${dados.atividade_id} ` : ''}${dados.rotulo}` })
  }

  /** O fim avança enquanto há ação (sem evento: é o relógio, não uma decisão). */
  estender(id: Id, fim: string) {
    const s = this.obter(id)
    if (!s || !s.ao_vivo || Date.parse(fim) <= Date.parse(s.fim)) return
    bancoAtual().transacao((tx) => tx.gravar('sessao_trabalho', { ...s, fim, atualizado_em: agora() }))
  }

  /** Encerra a sessão ao vivo no último evento (troca de tarefa, espera, conclusão). */
  fecharAoVivo(id: Id, fim: string, motivo: string, cfg: ConfigTimesheet) {
    const s = this.obter(id)
    if (!s || !s.ao_vivo) return
    const f = Date.parse(fim) > Date.parse(s.inicio) ? fim : s.fim
    this.atualizar(id, { fim: f, ao_vivo: false, fora_da_jornada: foraDaJornada(s.inicio, f, cfg) }, { ferramenta: 'timesheet.registrar', texto: `Sessão encerrada (${motivo}): ${s.atividade_id ?? ''} ${s.rotulo}, ${hm(s.inicio)}–${hm(f)}` })
  }

  /** Confirmar o estimado em um clique (05, 5.2): sessão nova confirmada; a original fica com `substituida_por` (H7). */
  confirmar(id: Id, op: OpcoesEscrita & { periodo?: PeriodoLido } = {}): SessaoTrabalho {
    const s = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    exigirDono(s.usuario_dono_id, ctx, 'confirmar o próprio tempo')
    if (s.substituida_por) throw new ErroRegra('Esta sessão já foi substituída.')
    exigirSessaoLida(s, op.periodo)
    return this.substituir(s, [{ cliente_id: s.cliente_id, atividade_id: s.atividade_id, rotulo: s.rotulo, inicio: s.inicio, fim: s.fim, setor_id: s.setor_id, tarefa_id: s.tarefa_id }], 'confirmou', ctx, 'timesheet.confirmar')[0]
  }

  /** Corrigir ou dividir (05, 5.2): partes novas confirmadas substituem a original. */
  corrigir(id: Id, partes: Parte[], op: OpcoesEscrita & { periodo?: PeriodoLido } = {}): SessaoTrabalho[] {
    const s = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    exigirDono(s.usuario_dono_id, ctx, 'corrigir o próprio tempo')
    exigirSessaoLida(s, op.periodo)
    if (!partes.length) throw new ErroRegra('Informe ao menos uma parte.')
    for (const p of partes) if (Date.parse(p.fim) <= Date.parse(p.inicio)) throw new ErroRegra('O fim precisa ser depois do início.')
    return this.substituir(s, partes, partes.length > 1 ? 'dividiu' : 'corrigiu', ctx, 'timesheet.confirmar')
  }

  /** Sessões novas a partir de partes; a original fica substituída pela primeira. */
  substituir(s: SessaoTrabalho, partes: Parte[], verbo: string, ctx: Contexto, ferramenta: string): SessaoTrabalho[] {
    const quando = agora()
    const novas: SessaoTrabalho[] = partes.map((p) => ({
      id: novoId('ss'),
      escritorio_id: bancoAtual().escritorioId ?? '',
      criado_em: quando,
      atualizado_em: quando,
      ator_tipo: 'pessoa',
      ator_id: s.ator_id,
      usuario_dono_id: s.usuario_dono_id,
      cliente_id: p.cliente_id ?? null,
      setor_id: p.setor_id ?? s.setor_id,
      atividade_id: p.atividade_id ?? null,
      rotulo: p.rotulo,
      tarefa_id: p.tarefa_id ?? (p.cliente_id === s.cliente_id ? s.tarefa_id : null),
      conversa_id: s.conversa_id ?? null,
      origem: 'confirmacao',
      inicio: p.inicio,
      fim: p.fim,
      confianca: 'confirmada',
      evidencias: [...s.evidencias, `${verbo} por ${nomeDoAtor(ctx.ator)} em ${diaDe(quando)} (substitui a sessão ${hm(s.inicio)}–${hm(s.fim)})`],
      pacote: s.pacote,
      fora_da_jornada: s.fora_da_jornada,
    }))
    this.autorizar(ferramenta, s, {})
    if (novas.length) fecharPerguntas(s.id, { situacao: 'confirmado', resultado: 'confirmado pela sessão', sessao_id: novas[0]!.id })
    bancoAtual().transacao((tx) => {
      novas.forEach((n) => tx.gravar('sessao_trabalho', n))
      tx.gravar('sessao_trabalho', { ...s, substituida_por: novas[0]?.id ?? 'descartada', ao_vivo: false, atualizado_em: quando })
      registrarEvento(tx, ctx, { nome: `sessao_trabalho.${verbo === 'confirmou' ? 'confirmar' : 'corrigir'}`, ferramenta, resultado_ref: s.id, cliente_id: s.cliente_id ?? null, setor_id: s.setor_id, texto: `${nomeDoAtor(ctx.ator)} ${verbo} a sessão ${hm(s.inicio)}–${hm(s.fim)} · ${s.rotulo}` })
    })
    return novas
  }

  /** Descarta (não era trabalho): a original fica com `substituida_por = descartada` e sai da contagem. */
  descartar(id: Id, op: OpcoesEscrita & { motivo?: string; periodo?: PeriodoLido } = {}) {
    const s = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    exigirSessaoLida(s, op.periodo)
    fecharPerguntas(id, DESCARTADA)
    return this.atualizar(id, { substituida_por: 'descartada', ao_vivo: false }, { ...op, ctx, ferramenta: op.ferramenta ?? 'timesheet.confirmar', texto: `${nomeDoAtor(ctx.ator)} descartou a sessão ${hm(s.inicio)}–${hm(s.fim)} · ${s.rotulo}${op.motivo ? ` (${op.motivo})` : ''}` })
  }

  /** Contestar (Membro; 05, 8.2): motivo em lista, nota opcional; o Gestor decide. */
  contestar(id: Id, c: Pick<ContestacaoSessao, 'motivo' | 'correcao' | 'correcao_dados' | 'nota'>, op: OpcoesEscrita & { periodo?: PeriodoLido } = {}): SessaoTrabalho {
    const s = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    exigirDono(s.usuario_dono_id, ctx, 'contestar o próprio tempo')
    if (s.ator_tipo !== 'pessoa') throw new ErroRegra('Sessão de integrante não se contesta: revise o cartão do integrante.')
    if (s.contestacao?.status === 'pendente') throw new ErroRegra('Esta sessão já está contestada e aguarda o Gestor.')
    if (s.substituida_por) throw new ErroRegra('Esta sessão já foi substituída.')
    // Sobre o cronômetro rodando não há horário: o Gestor aceitaria zero minutos.
    exigirCronometroParado(s)
    exigirSessaoLida(s, op.periodo)
    const contestacao: ContestacaoSessao = { ...c, por: idDoAtor(ctx.ator) ?? '', em: agora(), status: 'pendente', confianca_antes: s.confianca }
    return this.atualizar(id, { contestacao, confianca: 'contestada' }, { ...op, ctx, ferramenta: 'timesheet.contestar', texto: `${nomeDoAtor(ctx.ator)} contestou a sessão ${hm(s.inicio)}–${hm(s.fim)} · ${s.rotulo}: ${rotMotivo[c.motivo]}` })
  }

  /** Gestor decide (05, 8.3): aceitar vira confirmada com a correção; recusar volta ao que era, com motivo. */
  decidirContestacao(id: Id, aceita: boolean, motivoRecusa = '', op: OpcoesEscrita = {}): SessaoTrabalho {
    const s = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    const c = s.contestacao
    if (!c || c.status !== 'pendente') throw new ErroRegra('Esta contestação já foi decidida.')
    if (usuarioDoCtx(ctx) === s.usuario_dono_id) throw new ErroRegra('Quem contestou não decide a própria contestação: outro Gestor ou o Administrador decide.')
    if (!aceita && !motivoRecusa.trim()) throw new ErroRegra('Recusar exige o motivo.')
    this.autorizar('timesheet.decidir_contestacao', s, op)
    const decisao: ContestacaoSessao = { ...c, status: aceita ? 'aceita' : 'recusada', decidido_por: idDoAtor(ctx.ator), decidido_por_nome: nomeDoAtor(ctx.ator), decidido_em: agora(), motivo_recusa: aceita ? undefined : motivoRecusa }
    // Recusada, a sessão fica como está e só o Gestor a muda: a pergunta sobre ela fecha, com o porquê.
    if (!aceita) fecharPerguntas(id, { situacao: 'confirmado', resultado: `mantido pela gestão: ${motivoRecusa.trim()}`, sessao_id: id })
    if (!aceita) return this.atualizar(id, { contestacao: decisao, confianca: c.confianca_antes }, { ...op, ctx, ferramenta: 'timesheet.decidir_contestacao', texto: `${nomeDoAtor(ctx.ator)} recusou a contestação de ${s.rotulo} (${hm(s.inicio)}–${hm(s.fim)}): ${motivoRecusa}` })
    const d = c.correcao_dados ?? {}
    const atual = this.atualizar(id, { contestacao: decisao }, { ...op, ctx, ferramenta: 'timesheet.decidir_contestacao', texto: `${nomeDoAtor(ctx.ator)} aceitou a contestação de ${s.rotulo} (${hm(s.inicio)}–${hm(s.fim)}): ${rotMotivo[c.motivo]}` })
    if (c.motivo === 'nao_era_trabalho') {
      bancoAtual().transacao((tx) => tx.gravar('sessao_trabalho', { ...atual, substituida_por: 'descartada', atualizado_em: agora() }))
      fecharPerguntas(id, DESCARTADA)
      return this.obter(id)!
    }
    const parte: Parte = { cliente_id: d.cliente_id !== undefined ? d.cliente_id : s.cliente_id, atividade_id: d.atividade_id !== undefined ? d.atividade_id : s.atividade_id, rotulo: d.rotulo ?? s.rotulo, inicio: d.inicio ?? s.inicio, fim: d.fim ?? s.fim, setor_id: s.setor_id }
    this.substituir(atual, [parte], 'corrigiu (contestação aceita)', { ...ctx, ator: ctx.ator }, 'timesheet.decidir_contestacao')
    return this.obter(id)!
  }

  /** Revisar sessão anômala (05, 11.3): corrigir (abre a correção na tela), descartar ou manter. */
  revisarAnomalia(id: Id, revisao: 'descartada' | 'mantida' | 'corrigida', op: OpcoesEscrita & { periodo?: PeriodoLido } = {}) {
    const s = this.exigir(id)
    if (!s.anomalia) throw new ErroRegra('Esta sessão não tem anomalia.')
    if (revisao === 'corrigida') exigirCorrigivel(s)
    // Descartar tira tempo: vale para o que quem decidiu viu.
    if (revisao === 'descartada') exigirSessaoLida(s, op.periodo)
    const ctx = op.ctx ?? contextoAtual()
    const anomalia = { ...s.anomalia, revisada_em: agora(), revisao }
    if (revisao === 'descartada') fecharPerguntas(id, DESCARTADA)
    return this.atualizar(id, { anomalia, ...(revisao === 'descartada' ? { substituida_por: 'descartada' } : {}) }, { ...op, ctx, ferramenta: 'timesheet.revisar_anomalia', texto: `${nomeDoAtor(ctx.ator)} revisou a sessão anômala de ${s.rotulo} (${hm(s.inicio)}–${hm(s.fim)}): ${revisao}` })
  }
  /* ---------- S06b · Lançamento manual (fonte "manual", ao lado da captura) ---------- */

  /** Sessões automáticas (não manuais) da pessoa que cruzam o intervalo. */
  sobrepostas(usuarioId: Id, inicio: string, fim: string, ignorar?: Id) {
    return this.listar((s) => s.ator_tipo === 'pessoa' && s.usuario_dono_id === usuarioId && !s.substituida_por && s.id !== ignorar && s.origem !== 'manual' && Date.parse(s.inicio) < Date.parse(fim) && Date.parse(s.fim) > Date.parse(inicio))
  }

  /**
   * Lança tempo à mão. Sobreposição com sessão capturada exige escolha: `manter` (as duas ficam,
   * o lançamento leva a marca), `substituir` (a capturada fica substituída pelo lançamento).
   */
  lancarManual(d: { cliente_id?: Id | null; atividade_id?: string | null; rotulo: string; tarefa_id?: Id | null; setor_id: Id; inicio: string; fim: string; descricao?: string; faturavel: boolean; pacote?: SessaoTrabalho['pacote']; lancamento_de?: Id | null }, op: OpcoesEscrita & { sobreposicao?: 'manter' | 'substituir'; /** As capturas que a tela mostrou ao perguntar (o servidor confere). */ vistas?: Id[]; cfg?: ConfigTimesheet; cronometro?: boolean } = {}): SessaoTrabalho {
    const ctx = op.ctx ?? contextoAtual()
    const u = usuarioDoCtx(ctx)
    if (!u) throw new ErroRegra('Só uma pessoa lança tempo.')
    if (!op.cronometro && Date.parse(d.fim) <= Date.parse(d.inicio)) throw new ErroRegra('O fim precisa ser depois do início.')
    if (!d.cliente_id && !d.atividade_id) throw new ErroRegra('Escolha o cliente ou a atividade (ou uma atividade interna).')
    const cruzam = op.cronometro ? [] : this.sobrepostas(u, d.inicio, d.fim)
    if (cruzam.length && !op.sobreposicao) throw new ErroRegra(`Cruza ${cruzam.length === 1 ? 'uma sessão capturada' : `${cruzam.length} sessões capturadas`} (${cruzam.map((c) => `${hm(c.inicio)}–${hm(c.fim)} ${c.rotulo}`).join('; ')}): escolha manter as duas ou substituir.`)
    const quando = agora()
    const linha: SessaoTrabalho = {
      id: novoId('sm'),
      escritorio_id: bancoAtual().escritorioId ?? '',
      criado_em: quando,
      atualizado_em: quando,
      ator_tipo: 'pessoa',
      ator_id: u,
      usuario_dono_id: u,
      cliente_id: d.cliente_id ?? null,
      setor_id: d.setor_id,
      atividade_id: d.atividade_id ?? null,
      rotulo: d.rotulo,
      tarefa_id: d.tarefa_id ?? null,
      origem: 'manual',
      inicio: d.inicio,
      fim: d.fim,
      confianca: 'confirmada',
      evidencias: [`lançado à mão por ${nomeDoAtor(ctx.ator)}${d.lancamento_de ? ' (duplicado de outro lançamento)' : ''}`, ...(cruzam.length ? [`cruza ${cruzam.map((c) => `${hm(c.inicio)}–${hm(c.fim)} ${c.rotulo} (${c.origem})`).join('; ')}: ${op.sobreposicao === 'substituir' ? 'substituiu a capturada' : 'as duas ficaram'}`] : [])],
      pacote: d.pacote ?? (/^(FIN|BPO)-/.test(d.atividade_id ?? '') ? 'bpo' : 'contabil'),
      fora_da_jornada: op.cfg && !op.cronometro ? foraDaJornada(d.inicio, d.fim, op.cfg) : false,
      descricao: d.descricao?.trim() || null,
      faturavel: d.faturavel,
      lancamento_de: d.lancamento_de ?? null,
      versoes: [],
      ao_vivo: op.cronometro ? true : undefined,
      extras: { ...(op.cronometro ? { cronometro: true } : {}), ...(cruzam.length && op.sobreposicao === 'manter' ? { sobreposta_a: cruzam.map((c) => c.id) } : {}) },
    }
    this.autorizar('timesheet.lancar', linha, op)
    bancoAtual().transacao((tx) => {
      tx.gravar('sessao_trabalho', linha)
      if (op.sobreposicao === 'substituir') cruzam.forEach((c) => tx.gravar('sessao_trabalho', { ...c, substituida_por: linha.id, ao_vivo: false, atualizado_em: quando }))
      registrarEvento(tx, ctx, { nome: 'sessao_trabalho.lancar_manual', ferramenta: 'timesheet.lancar', resultado_ref: linha.id, cliente_id: linha.cliente_id ?? null, setor_id: linha.setor_id, visivel_na_linha_do_tempo: false, texto: `${nomeDoAtor(ctx.ator)} ${op.cronometro ? 'iniciou o cronômetro' : 'lançou à mão'}: ${linha.atividade_id ?? ''} ${linha.rotulo}${op.cronometro ? '' : `, ${hm(linha.inicio)}–${hm(linha.fim)}`}` })
    })
    return linha
  }

  /** Editar um lançamento manual: a versão anterior fica guardada em `versoes` (nada se apaga). */
  editarManual(id: Id, patch: Partial<Pick<SessaoTrabalho, 'cliente_id' | 'atividade_id' | 'rotulo' | 'tarefa_id' | 'setor_id' | 'inicio' | 'fim' | 'descricao' | 'faturavel'>>, op: OpcoesEscrita = {}): SessaoTrabalho {
    const s = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    if (s.origem !== 'manual') throw new ErroRegra('Só lançamento manual se edita assim; sessão capturada se corrige ou contesta.')
    exigirDono(s.usuario_dono_id, ctx, 'editar o próprio lançamento')
    if (s.substituida_por) throw new ErroRegra('Este lançamento foi descartado ou substituído.')
    const inicio = patch.inicio ?? s.inicio
    const fim = patch.fim ?? s.fim
    if (Date.parse(fim) <= Date.parse(inicio)) throw new ErroRegra('O fim precisa ser depois do início.')
    const antes = { cliente_id: s.cliente_id, atividade_id: s.atividade_id, rotulo: s.rotulo, tarefa_id: s.tarefa_id, inicio: s.inicio, fim: s.fim, descricao: s.descricao, faturavel: s.faturavel }
    const versoes = [...(s.versoes ?? []), { em: agora(), por: idDoAtor(ctx.ator) ?? '', por_nome: nomeDoAtor(ctx.ator), antes }]
    aposentarPerguntasDaEdicao(s, patch)
    return this.atualizar(id, { ...patch, versoes }, { ...op, ctx, ferramenta: 'timesheet.lancar', texto: `${nomeDoAtor(ctx.ator)} editou o lançamento ${hm(s.inicio)}–${hm(s.fim)} · ${s.rotulo} (versão ${versoes.length + 1})` })
  }

  /** Duplicar (para outro dia, mesmo horário) ou lançar de novo o de ontem. */
  duplicarManual(id: Id, dia: string, op: OpcoesEscrita & { sobreposicao?: 'manter' | 'substituir'; cfg?: ConfigTimesheet } = {}): SessaoTrabalho {
    const s = this.exigir(id)
    if (s.origem !== 'manual') throw new ErroRegra('Só lançamento manual se duplica.')
    const troca = (iso: string) => `${dia}T${hm(iso)}:00-03:00`
    return this.lancarManual({ cliente_id: s.cliente_id, atividade_id: s.atividade_id, rotulo: s.rotulo, tarefa_id: s.tarefa_id, setor_id: s.setor_id, inicio: troca(s.inicio), fim: troca(s.fim), descricao: s.descricao ?? undefined, faturavel: !!s.faturavel, pacote: s.pacote, lancamento_de: s.id }, op)
  }

  /** Para o cronômetro: o fim é agora (ou o informado). */
  pararCronometro(id: Id, fim: string, cfg?: ConfigTimesheet, op: OpcoesEscrita = {}) {
    const s = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    exigirDono(s.usuario_dono_id, ctx, 'parar o próprio cronômetro')
    if (!s.extras?.cronometro || !s.ao_vivo) throw new ErroRegra('Este cronômetro já parou.')
    const f = Date.parse(fim) - Date.parse(s.inicio) < 60000 ? new Date(Date.parse(s.inicio) + 60000).toISOString() : fim
    return this.atualizar(id, { fim: f, ao_vivo: false, fora_da_jornada: cfg ? foraDaJornada(s.inicio, f, cfg) : false, extras: { ...s.extras, cronometro: false } }, { ...op, ctx, ferramenta: 'timesheet.lancar', texto: `${nomeDoAtor(ctx.ator)} parou o cronômetro: ${s.rotulo}, ${hm(s.inicio)}–${hm(f)}` })
  }

  /**
   * Reconstruir período (`timesheet.reconstruir`; Fundações 5.4 e 05, 11.4): relê o período e
   * refaz o que é derivado: fecha sessões ao vivo esquecidas, remarca fora da jornada, detecta
   * anomalias (longa, sobreposta) e expira itens vencidos. Confirmadas não mudam. Determinístico.
   */
  reconstruir(de: string, ate: string, cfg: ConfigTimesheet, hoje: string, op: OpcoesEscrita = {}) {
    const ctx = op.ctx ?? contextoAtual()
    this.autorizar('timesheet.reconstruir', {}, op)
    const doPeriodo = this.listar((s) => !s.substituida_por && diaDe(s.inicio) >= de && diaDe(s.inicio) <= ate)
    const quando = agora()
    const mudou: SessaoTrabalho[] = []
    let anomalias = 0
    let fechadas = 0
    for (const s of doPeriodo) {
      let n = { ...s }
      if (n.ao_vivo && !n.extras?.cronometro && Date.now() - Date.parse(n.atualizado_em) > 10 * 60000) {
        n = { ...n, ao_vivo: false }
        fechadas++
      }
      if (n.ator_tipo === 'pessoa') {
        const fora = foraDaJornada(n.inicio, n.fim, cfg)
        if (!!n.fora_da_jornada !== fora) n = { ...n, fora_da_jornada: fora }
        if (!n.anomalia && duracaoMin(n) > 6 * 60) {
          n = { ...n, anomalia: { tipo: 'sessao_longa', texto: `${Math.round(duracaoMin(n) / 60)}h seguidas na mesma sessão` } }
          anomalias++
        }
        if (!n.anomalia) {
          const outra = doPeriodo.find((o) => o.id !== n.id && o.ator_tipo === 'pessoa' && o.usuario_dono_id === n.usuario_dono_id && o.cliente_id !== n.cliente_id && Date.parse(o.inicio) < Date.parse(n.fim) && Date.parse(o.fim) > Date.parse(n.inicio) && duracaoMin(o) < duracaoMin(n))
          if (outra) {
            n = { ...n, anomalia: { tipo: 'sobreposta', texto: `Sobreposta a ${outra.rotulo} (${hm(outra.inicio)}–${hm(outra.fim)}), de outro cliente` } }
            anomalias++
          }
        }
      }
      if (JSON.stringify(n) !== JSON.stringify(s)) mudou.push({ ...n, atualizado_em: quando })
    }
    const vencidos = bancoAtual().ler('item_confirmacao').filter((i) => (i.situacao === 'pendente' || i.situacao === 'marcado') && i.dia >= de && i.dia <= ate && i.expira_em.slice(0, 10) < hoje)
    bancoAtual().transacao((tx) => {
      mudou.forEach((m) => tx.gravar('sessao_trabalho', m))
      vencidos.forEach((i) => tx.gravar('item_confirmacao', { ...i, situacao: 'expirado', atualizado_em: quando }))
      registrarEvento(tx, ctx, { nome: 'timesheet.reconstruir', ferramenta: 'timesheet.reconstruir', texto: `${nomeDoAtor(ctx.ator)} reconstruiu o Timesheet de ${de} a ${ate}: ${doPeriodo.length} sessões relidas, ${mudou.length} ajustadas` })
    })
    return { relidas: doPeriodo.length, ajustadas: mudou.length, anomalias, fechadas, expirados: vencidos.length }
  }
}

/** A sessão se resolveu: o que ainda perguntava sobre ela fecha junto, sem mexer em hora. */
function fecharPerguntas(sessaoId: Id, patch: Pick<ItemConfirmacao, 'situacao' | 'resultado' | 'sessao_id'>, menos?: Id) {
  const presas = bancoAtual().ler('item_confirmacao').filter((i) => i.sessao_ref_id === sessaoId && i.id !== menos && (i.situacao === 'pendente' || i.situacao === 'marcado'))
  if (presas.length) bancoAtual().transacao((tx) => presas.forEach((i) => tx.gravar('item_confirmacao', { ...i, ...patch, atualizado_em: agora() })))
}

const DESCARTADA = { situacao: 'descartado', resultado: 'descartado na sessão', sessao_id: null } as const

const semRegistro = (tipo: ItemConfirmacao['tipo']) => tipo === 'buraco' || tipo === 'sem_pista'

/**
 * Sobre cronômetro rodando não se abre pergunta: o horário dele só existe quando ele para, e o item
 * sairia calado nessa hora.
 */
export function exigirCronometroParado(s: Pick<SessaoTrabalho, 'ao_vivo' | 'extras'>) {
  if (s.ao_vivo && s.extras?.cronometro) throw new ErroRegra('O cronômetro ainda conta: só se pergunta sobre ele depois que parar.')
}

/**
 * Pedir correção abre um item para a própria pessoa. Na sessão que só o Gestor muda (contestação
 * recusada) ele não se confirmaria nem se descartaria: a correção sai pela decisão da contestação.
 */
export function exigirCorrigivel(s: SessaoTrabalho) {
  exigirCronometroParado(s)
  const c = s.contestacao as { status?: string; so_gestor?: boolean } | null | undefined
  if (s.ator_tipo === 'pessoa' && (c?.status === 'recusada' || c?.so_gestor))
    throw new ErroRegra('A contestação desta sessão foi recusada: só o Gestor muda. Para corrigir, aceite a contestação de novo e diga a correção.')
}

/**
 * O que se lê de uma sessão além do horário. Se qualquer um muda, por edição ou por derivação, a
 * resposta dada sobre a leitura antiga não vale. (Descrição e faturável seguem na sessão que nasce.)
 */
const CAMPOS_LIDOS = { cliente_id: 'cliente', atividade_id: 'atividade', tarefa_id: 'tarefa', rotulo: 'rótulo', setor_id: 'setor' } as const
type CampoLido = keyof typeof CAMPOS_LIDOS
type LidosDaSessao = Partial<Record<CampoLido, string | null>>
const nomesDosCampos = Object.keys(CAMPOS_LIDOS) as CampoLido[]
const camposDe = (s: LidosDaSessao): LidosDaSessao => Object.fromEntries(nomesDosCampos.map((c) => [c, s[c] ?? null]))
const mudaram = (s: LidosDaSessao, lido: LidosDaSessao) => nomesDosCampos.filter((c) => (s[c] ?? null) !== (lido[c] ?? null)).map((c) => CAMPOS_LIDOS[c])

/** O que a pessoa leu, e é o que a resposta dela leva: de um item, o período; de uma sessão, também o resto. */
export interface PeriodoLido extends LidosDaSessao {
  inicio: string
  fim: string | null
}
export const periodoDe = (i: Pick<ItemConfirmacao, 'inicio' | 'fim'>): PeriodoLido => ({ inicio: i.inicio, fim: i.fim ?? null })
export const periodoDaSessao = (s: Pick<SessaoTrabalho, 'inicio' | 'fim' | CampoLido>): PeriodoLido => ({ inicio: s.inicio, fim: s.fim, ...camposDe(s) })

const mesmoInstante = (a: string | null, b: string | null) => (a && b ? Date.parse(a) === Date.parse(b) : !a && !b)

/**
 * Quanto o fim da sessão capturada, ou da que segue contando, pode andar entre a leitura e a
 * resposta: menos que os 10 minutos a partir dos quais se pergunta (05). O início não tem folga (só
 * muda com sinal atrasado, e a pessoa precisa ver), e o lançamento encerrado, que só muda quando ela
 * o edita, também não.
 */
export const FOLGA_DA_SESSAO_MS = 5 * 60_000
export function sessaoAndou(s: Pick<SessaoTrabalho, 'inicio' | 'fim' | 'origem' | 'ao_vivo'>, lido: PeriodoLido): boolean {
  const folga = (s.origem as string) === 'manual' && !s.ao_vivo ? 0 : FOLGA_DA_SESSAO_MS
  return !lido.fim || !mesmoInstante(s.inicio, lido.inicio) || Math.abs(Date.parse(s.fim) - Date.parse(lido.fim)) > folga
}

/** Quem responde pela própria sessão, ou tira tempo dela, diz o que leu: a decisão vale para isso. */
export function exigirSessaoLida(s: SessaoTrabalho, lido: PeriodoLido | undefined) {
  if (!lido || nomesDosCampos.some((c) => lido[c] === undefined)) throw new ErroRegra('Diga a sessão como você a leu (início, fim, cliente, atividade, tarefa, rótulo e setor): a resposta vale para o que foi lido.')
  if (sessaoAndou(s, lido)) throw new ErroRegra('O horário da sessão mudou: veja a sessão de novo.')
  const mudou = mudaram(s, lido)
  if (mudou.length) throw new ErroRegra(`A sessão mudou (${mudou.join(', ')}): veja a sessão de novo.`)
}

/** O resultado de um item que saiu sem resposta, e sem ter vencido: não conta como prazo. */
export const LANCAMENTO_EDITADO = 'o lançamento foi editado'
export const saiuSemResposta = (resultado: unknown) => resultado === 'recalculado' || resultado === LANCAMENTO_EDITADO

/**
 * A edição que troca o que se lê de um lançamento aposenta a pergunta aberta sobre ele: respondida
 * depois, ela desfaria a troca. Quando o horário também muda, fica com a regra do horário (a resposta
 * é recusada e a derivação volta a perguntar o trecho que sobrou).
 */
export function aposentarPerguntasDaEdicao(s: SessaoTrabalho, patch: Partial<Pick<SessaoTrabalho, CampoLido | 'inicio' | 'fim'>>) {
  const trocou = nomesDosCampos.some((c) => patch[c] !== undefined && (patch[c] ?? null) !== (s[c] ?? null))
  if (!trocou || !mesmoInstante(patch.inicio ?? s.inicio, s.inicio) || !mesmoInstante(patch.fim ?? s.fim, s.fim)) return
  fecharPerguntas(s.id, { situacao: 'expirado', resultado: LANCAMENTO_EDITADO, sessao_id: null })
}

/**
 * A resposta vale para o que foi lido (a mesma regra dos cartões): se o período do item mudou desde a
 * leitura, ela é recusada. O item ligado a uma sessão alcança a sessão inteira: a que saiu do horário
 * perguntado se responde nela.
 */
export function exigirPeriodoLido(i: ItemConfirmacao, lido: PeriodoLido | undefined) {
  if (!lido) throw new ErroRegra('Diga o período que você leu no item (início e fim): a resposta vale para o que foi lido.')
  if (!mesmoInstante(lido.inicio, i.inicio) || !mesmoInstante(lido.fim, i.fim ?? null)) throw new ErroRegra('O período mudou: veja a pergunta de novo.')
  if (!i.sessao_ref_id || !i.fim) return
  const ref = bancoAtual().obter('sessao_trabalho', i.sessao_ref_id)
  if (!ref || ref.substituida_por) return
  if (sessaoAndou(ref, { inicio: i.inicio, fim: i.fim })) throw new ErroRegra('O período mudou: veja a pergunta de novo. A sessão dela mudou de horário: responda na própria sessão.')
  // Confirmar pela sugestão grava o que se guardou quando a pergunta nasceu: não basta a tela estar em dia.
  const perguntada = i.extras?.sessao_perguntada as LidosDaSessao | undefined
  const mudou = perguntada ? mudaram(ref, perguntada) : []
  if (mudou.length) throw new ErroRegra(`A sessão desta pergunta mudou (${mudou.join(', ')}): responda na própria sessão.`)
}

/** Há pergunta aberta da mesma pessoa sobre algum minuto deste item. */
function temPerguntaNova(i: ItemConfirmacao) {
  const faixa = (o: ItemConfirmacao) => [Date.parse(o.inicio), o.fim ? Date.parse(o.fim) : Date.parse(o.inicio) + (o.sugestao?.minutos ?? 15) * 60_000] as const
  const [de, ate] = faixa(i)
  return bancoAtual()
    .ler('item_confirmacao')
    .some((o) => o.id !== i.id && o.usuario_id === i.usuario_id && (o.situacao === 'pendente' || o.situacao === 'marcado') && faixa(o)[0] < ate && de < faixa(o)[1])
}

/** Só a pergunta aberta se responde; a recusa diz o que já valeu. Fora da classe: não é operação do repositório. */
export function exigirItemAberto(i: ItemConfirmacao) {
  if (i.situacao === 'pendente' || i.situacao === 'marcado') return
  // "7 dias" só quando foi o prazo: o que a derivação trocou por outra pergunta diz isso.
  if (i.situacao === 'expirado' && i.resultado === LANCAMENTO_EDITADO) throw new ErroRegra('O lançamento foi editado: esta pergunta saiu da lista.')
  const porPrazo = i.resultado !== 'recalculado' && Date.parse(i.expira_em) <= Date.parse(agora())
  const valeu: Partial<Record<ItemConfirmacao['situacao'], string>> = {
    expirado: porPrazo ? 'Este item venceu: passaram os 7 dias.' : `O período foi recalculado: ${temPerguntaNova(i) ? 'veja a pergunta nova' : 'esta pergunta saiu da lista'}.`,
    confirmado: 'Este item já foi confirmado: o tempo segue contando.',
    descartado: 'Este item já saiu como “não era trabalho”.',
  }
  throw new ErroRegra(valeu[i.situacao] ?? 'Este item não está aberto.')
}

export class RepositorioItensConfirmacao extends Repositorio<'item_confirmacao'> {
  /** A pergunta sobre uma sessão guarda como ela estava: é com isso que a resposta se compara. */
  override criar(dados: Parameters<Repositorio<'item_confirmacao'>['criar']>[0], op: OpcoesEscrita = {}): ItemConfirmacao {
    const s = dados.sessao_ref_id ? bancoAtual().obter('sessao_trabalho', dados.sessao_ref_id) : undefined
    return super.criar(s ? { ...dados, extras: { ...dados.extras, sessao_perguntada: camposDe(s) } } : dados, op)
  }

  /** Marcar para o lote é clique de tela: sem evento. */
  marcar(id: Id, marcado: boolean) {
    const i = this.obter(id)
    if (!i || (i.situacao !== 'pendente' && i.situacao !== 'marcado')) return
    exigirDono(i.usuario_id, contextoAtual(), 'marcar os próprios itens')
    bancoAtual().transacao((tx) => tx.gravar('item_confirmacao', { ...i, situacao: marcado ? 'marcado' : 'pendente', atualizado_em: agora() }))
  }

  /** Confirma com a sugestão, com a alternativa ou com as partes corrigidas; cria as sessões confirmadas. */
  confirmar(id: Id, escolha: 'sugestao' | 'alternativa' | Parte[], op: OpcoesEscrita & { lote?: boolean; periodo?: PeriodoLido } = {}): ItemConfirmacao {
    const i = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    exigirDono(i.usuario_id, ctx, 'confirmar o próprio tempo')
    exigirItemAberto(i)
    exigirPeriodoLido(i, op.periodo)
    const ref = i.sessao_ref_id ? bancoAtual().obter('sessao_trabalho', i.sessao_ref_id) : undefined
    const fim = i.fim ?? new Date(Date.parse(i.inicio) + (i.sugestao?.minutos ?? 15) * 60000).toISOString()
    const base = { inicio: ref?.inicio ?? i.inicio, fim: ref?.fim ?? fim, setor_id: i.setor_id ?? ref?.setor_id ?? 'gestao_atendimento', tarefa_id: i.sugestao?.tarefa_id ?? null }
    const partes: Parte[] =
      escolha === 'sugestao'
        ? [{ ...base, cliente_id: i.sugestao?.cliente_id ?? null, atividade_id: i.sugestao?.atividade_id ?? null, rotulo: i.sugestao?.rotulo ?? 'confirmado' }]
        : escolha === 'alternativa'
          ? [{ ...base, cliente_id: i.alternativa_cliente_id ?? null, atividade_id: i.sugestao?.atividade_id ?? null, rotulo: i.sugestao?.rotulo ?? 'confirmado', tarefa_id: null }]
          : escolha.map((p) => ({ setor_id: base.setor_id, ...p }))
    if (!partes.every((p) => p.cliente_id || p.atividade_id)) throw new ErroRegra('Escolha o cliente ou a atividade (ou "interno").')
    const repoS = sessoesDoBanco()
    let sessaoId: Id | null = null
    if (ref && !ref.substituida_por) {
      sessaoId = repoS.substituir(ref, partes, 'confirmou', ctx, 'timesheet.confirmar')[0]?.id ?? null
    } else {
      const quando = agora()
      const novas: SessaoTrabalho[] = partes.map((p) => ({
        id: novoId('ss'),
        escritorio_id: bancoAtual().escritorioId ?? '',
        criado_em: quando,
        atualizado_em: quando,
        ator_tipo: 'pessoa',
        ator_id: i.usuario_id ?? '',
        usuario_dono_id: i.usuario_id ?? '',
        cliente_id: p.cliente_id ?? null,
        setor_id: p.setor_id ?? base.setor_id,
        atividade_id: p.atividade_id ?? null,
        rotulo: p.rotulo,
        tarefa_id: p.tarefa_id ?? null,
        origem: 'confirmacao',
        inicio: p.inicio,
        fim: p.fim,
        confianca: 'confirmada',
        evidencias: [`item de confirmação: ${i.texto}`, `pista: ${i.pista}`],
        pacote: /^(FIN|BPO)-/.test(p.atividade_id ?? '') ? 'bpo' : 'contabil',
      }))
      bancoAtual().transacao((tx) => novas.forEach((n) => tx.gravar('sessao_trabalho', n)))
      sessaoId = novas[0]?.id ?? null
    }
    let resultado = partes.map((p) => `${p.atividade_id ? `${p.atividade_id} ` : ''}${p.rotulo}`).join(' · ')
    // "Sem registro" confirmado só em parte: a pessoa respondeu pelo intervalo que viu, e o resto fica escrito.
    const fora = semRegistro(i.tipo) && i.fim ? minutosDeFora({ inicio: i.inicio, fim: i.fim }, partes) : 0
    if (fora) resultado += ` · ${textoDoResto(fora)}`
    return this.atualizar(id, { situacao: 'confirmado', resultado, sessao_id: sessaoId }, { ...op, ctx, ferramenta: op.lote ? 'timesheet.confirmar_lote' : 'timesheet.confirmar', texto: `${nomeDoAtor(ctx.ator)} confirmou ${hm(i.inicio)}${i.fim ? `–${hm(i.fim)}` : ''}: ${resultado}` })
  }

  /** "Confirmar tudo marcado" (`timesheet.confirmar_lote`). */
  confirmarLote(ids: Id[], op: OpcoesEscrita & { periodos?: Record<Id, PeriodoLido> } = {}) {
    const feitos: ItemConfirmacao[] = []
    let recusa: ErroRegra | undefined
    for (const id of ids) {
      const i = this.obter(id)
      if (!i || !(i.sugestao?.cliente_id || i.sugestao?.atividade_id)) continue
      // Um item recusado não segura os outros: como no servidor, fica de fora.
      try {
        feitos.push(this.confirmar(id, 'sugestao', { ...op, lote: true, periodo: op.periodos?.[id] }))
      } catch (e) {
        if (!(e instanceof ErroRegra)) throw e
        recusa = e
      }
    }
    if (recusa && !feitos.length) throw recusa
    return feitos
  }

  /** "Não era trabalho": sai da contagem, sem explicação. */
  descartar(id: Id, op: OpcoesEscrita & { periodo?: PeriodoLido } = {}) {
    const i = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    exigirDono(i.usuario_id, ctx, 'descartar o próprio tempo')
    exigirItemAberto(i)
    exigirPeriodoLido(i, op.periodo)
    if (i.sessao_ref_id) {
      const ref = bancoAtual().obter('sessao_trabalho', i.sessao_ref_id)
      // Hora confirmada só sai por correção ou contestação, com registro: o descarte de item nunca a apaga.
      if (ref && !ref.substituida_por && (ref.confianca === 'confirmada' || ref.confianca === 'contestada')) throw new ErroRegra('Este tempo já está confirmado: para mudar, corrija o item ou conteste a sessão.')
      // Trocada pela confirmação da pessoa, vale quem ficou no lugar. Trocada por lançamento ou
      // recálculo, o item continua podendo ser descartado: é o que o app manda fazer.
      let atual = ref
      while (atual?.substituida_por && !atual.cortada_por_sessao_id) atual = bancoAtual().obter('sessao_trabalho', atual.substituida_por)
      if (atual && atual !== ref && !atual.substituida_por && atual.origem === 'confirmacao') throw new ErroRegra('O tempo deste item já foi confirmado na sessão e segue contando.')
      if (ref && !ref.substituida_por) {
        bancoAtual().transacao((tx) => tx.gravar('sessao_trabalho', { ...ref, substituida_por: 'descartada', atualizado_em: agora() }))
        fecharPerguntas(ref.id, DESCARTADA, i.id)
      }
    }
    return this.atualizar(id, { situacao: 'descartado', resultado: 'não era trabalho' }, { ...op, ctx, ferramenta: 'timesheet.confirmar', texto: `${nomeDoAtor(ctx.ator)} marcou ${hm(i.inicio)} como "não era trabalho"` })
  }

  /** Arquivo sem pessoa: o Gestor atribui e a pessoa recebe "foi você?" (05, 5.1, regra 5). */
  atribuir(id: Id, usuarioId: Id, nome: string, op: OpcoesEscrita = {}) {
    const i = this.exigir(id)
    const ctx = op.ctx ?? contextoAtual()
    if (i.usuario_id) throw new ErroRegra('Este arquivo já tem pessoa.')
    return this.atualizar(id, { usuario_id: usuarioId, atribuido_a: usuarioId, situacao: 'pendente', texto: `Foi você? ${i.texto}`, pista: `atribuído por ${nomeDoAtor(ctx.ator)}` }, { ...op, ctx, ferramenta: 'timesheet.atribuir_artefato', texto: `${nomeDoAtor(ctx.ator)} atribuiu "${i.texto}" a ${nome}` })
  }
}

let fabricaSessoes: () => RepositorioSessoes = () => {
  throw new Error('repositório de sessões não registrado')
}
export const registrarRepoSessoes = (f: () => RepositorioSessoes) => (fabricaSessoes = f)
const sessoesDoBanco = () => fabricaSessoes()

/** Item novo de "não era esta" (03, ad. 22; S04-A52): a tarefa aberta por engano vira correção. */
export function itemNaoEraEsta(s: SessaoTrabalho): Omit<ItemConfirmacao, 'id' | 'escritorio_id' | 'criado_em' | 'atualizado_em'> {
  exigirCronometroParado(s)
  return {
    usuario_id: s.usuario_dono_id,
    setor_id: s.setor_id,
    dia: diaDe(s.inicio),
    inicio: s.inicio,
    fim: s.fim,
    tipo: 'nao_era_esta',
    texto: `"Não era esta": ${s.atividade_id ?? ''} ${s.rotulo} aberta por engano`,
    pista: `${duracaoMin(s)} min na tarefa errada`,
    sugestao: null,
    sessao_ref_id: s.id,
    situacao: 'pendente',
    expira_em: new Date(Date.parse(s.inicio) + 7 * 86400000).toISOString(),
  }
}

export type { ConfiancaSessao }

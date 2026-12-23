import { diaLocal, instante, somarDias } from './tempo.ts'

/**
 * Derivação das sessões (05, seções 3 e 5; Fundações 5.4): uma varredura, em ordem de tempo,
 * dos pontos de atividade de UMA pessoa. É uma função pura: os mesmos pontos dão sempre as
 * mesmas sessões.
 *
 * - `tarefa.iniciar` abre a tarefa; concluir, enviar para revisão, aguardar e cancelar fecham;
 *   abrir outra tarefa fecha a anterior.
 * - Vale o mais específico: tarefa, depois cliente. Atividade de outro cliente corta a sessão.
 * - Duas varreduras, e a decisão é por trecho, não pelo dia. Medido (automático): onde há sinal
 *   de presença, com a folga de inatividade (o intervalo maior encerra no último sinal).
 *   Estimado: o que os eventos dão sozinhos, de um ao outro, até 6 h, fora do almoço e fora do
 *   que foi medido (proposta da BE-E7A). O sinal só acrescenta precisão: um pulso isolado, de
 *   outro portal ou atrasado nunca apaga hora estimada.
 * - Pulso que chegou atrasado nunca mede: o que só ele sustenta é estimado. Medido tem teto
 *   diário; o que passa vira estimado, com anomalia.
 * - Portal com identificador que não se resolve (cliente fora do recorte) vale como outro
 *   cliente: a sessão aberta termina ali. A página seguinte do mesmo portal, sem identificador,
 *   continua sendo dele, até vir um cliente resolvido, um sinal da plataforma ou uma pausa.
 * - A extensão estende a sessão aberta, nunca cria: trabalho em portal sem tarefa aberta vira
 *   trecho de portal, candidato a confirmação.
 * - Virada de dia parte a sessão em duas; menos de 60 s é descartado.
 */

export interface Contexto {
  cliente_id: string | null
  tarefa_id: string | null
  conversa_id: string | null
  setor_id: string | null
  atividade_id: string | null
  rotulo: string
}

export interface Ponto extends Contexto {
  /** Instante (ms). */
  t: number
  /** Desempate de instantes iguais (ordem da cadeia). */
  ordem: number
  /** `inicio` e `fim` de tarefa; `atividade` (evento); `sinal` (presença na plataforma); `extensao`. */
  tipo: 'inicio' | 'fim' | 'atividade' | 'sinal' | 'extensao'
  portal?: string | null
  /** O portal mostrou um identificador que não é de cliente do recorte da pessoa. */
  alheio?: boolean
  /** O pulso chegou muito depois de acontecer: não serve de medida. */
  atrasado?: boolean
  evidencia: string
}

export interface Trecho extends Contexto {
  inicio: number
  fim: number
  /** O trecho tem sinal de presença: a duração foi medida (automática), não estimada. */
  medido: boolean
  /** Passou do teto diário de tempo medido. */
  acimaDoTeto?: boolean
  evidencias: string[]
}

export interface TrechoPortal {
  inicio: number
  fim: number
  portal: string
  cliente_id: string | null
  alheio?: boolean
}

export interface Derivado {
  trechos: Trecho[]
  portais: TrechoPortal[]
  /** Tarefa iniciada e encerrada sem sinal nem evento por mais de 6 h: a pessoa confirma. */
  longas: Trecho[]
}

export interface Regras {
  fuso: string
  inatividadeMs: number
  /** O almoço do escritório ('HH:mm'): não se estima hora nele. */
  almoco?: { inicio: string; fim: string }
  /** Tempo medido que um dia aceita por pessoa. */
  tetoMedidoMs?: number
}

export const SEM_SINAL_MS = 6 * 3600_000
export const MINIMO_MS = 60_000
/** Sobra estimada menor que isto, depois de tirar o medido, é pausa (05, 5.3: intervalo mínimo). */
export const SOBRA_MINIMA_MS = 10 * 60_000
/** Cinco minutos sem pulso fecham o trecho de portal (05, 3.4). */
export const PORTAL_PAUSA_MS = 5 * 60_000
/** Abaixo disto o trecho de portal não vira item: a lista do dia é curta (proposta). */
export const PORTAL_MINIMO_MS = 5 * 60_000
const MAX_EVIDENCIAS = 12

const chaveDe = (c: Contexto) => c.tarefa_id ?? (c.conversa_id ? `v:${c.conversa_id}` : `c:${c.cliente_id}`)

const contexto = (p: Contexto): Contexto => ({ cliente_id: p.cliente_id, tarefa_id: p.tarefa_id, conversa_id: p.conversa_id, setor_id: p.setor_id, atividade_id: p.atividade_id, rotulo: p.rotulo })

const eSinal = (p: Ponto) => p.tipo === 'sinal' || p.tipo === 'extensao'

/** Uma passada em ordem de tempo: o intervalo maior que `teto` encerra a sessão no último ponto. */
function varrer(ordenados: Ponto[], teto: number, tarefaInicial: Contexto | null): Derivado {
  const brutos: Trecho[] = []
  const longas: Trecho[] = []
  const portais: TrechoPortal[] = []
  let tarefa: Contexto | null = tarefaInicial
  let seg: (Trecho & { chave: string }) | null = null

  const fechar = () => {
    if (seg) {
      const { chave: _c, ...t } = seg
      void _c
      brutos.push(t)
    }
    seg = null
  }
  const portal = (p: Ponto) => {
    const ultimo = portais.at(-1)
    if (ultimo && ultimo.portal === p.portal && ultimo.cliente_id === p.cliente_id && !!ultimo.alheio === !!p.alheio && p.t - ultimo.fim <= PORTAL_PAUSA_MS) ultimo.fim = p.t
    else portais.push({ inicio: p.t, fim: p.t, portal: p.portal ?? 'portal', cliente_id: p.cliente_id, alheio: p.alheio })
  }

  for (const p of ordenados) {
    const medido = eSinal(p)
    if (seg && p.t - seg.fim > teto) {
      if (p.tipo === 'fim' && seg.tarefa_id === p.tarefa_id) longas.push({ ...contexto(seg), inicio: seg.inicio, fim: p.t, medido: false, evidencias: [...seg.evidencias, p.evidencia] })
      fechar()
    }

    let ctx: Contexto | null
    if (p.tipo === 'inicio') {
      tarefa = contexto(p)
      ctx = tarefa
    } else if (p.tipo === 'fim') {
      // Encerrar outra tarefa (um clique atrasado no quadro) não interrompe a que está aberta.
      ctx = seg && tarefa && tarefa.tarefa_id !== p.tarefa_id && seg.tarefa_id !== p.tarefa_id ? contexto(seg) : contexto(p)
    } else if (p.tipo === 'extensao') {
      // Só estende: a tarefa aberta (se o cliente não for outro) ou a sessão do mesmo cliente.
      const mesmo = (c: Contexto | null) => !!c && !p.alheio && (!p.cliente_id || p.cliente_id === c.cliente_id)
      ctx = mesmo(tarefa) ? tarefa : mesmo(seg) ? contexto(seg!) : null
      if (!ctx?.tarefa_id) portal(p)
      if (!ctx) {
        // Trabalho em portal de outro cliente: a sessão aberta termina aqui.
        if (seg) {
          seg.fim = p.t
          fechar()
        }
        continue
      }
    } else if (p.tarefa_id) {
      ctx = contexto(p)
    } else if (p.cliente_id) {
      ctx = tarefa && tarefa.cliente_id === p.cliente_id ? tarefa : contexto(p)
    } else {
      // Sem cliente nem tarefa: é presença, mantém o que estava aberto.
      ctx = seg ? contexto(seg) : tarefa
    }
    if (!ctx) continue

    const chave = chaveDe(ctx)
    if (seg && seg.chave !== chave) {
      // Trocou de trabalho dentro da folga: o anterior vai até aqui.
      seg.fim = p.t
      fechar()
    }
    if (!seg) seg = { ...ctx, chave, inicio: p.t, fim: p.t, medido, evidencias: [p.evidencia] }
    else {
      seg.fim = p.t
      seg.medido ||= medido
      seg.conversa_id ??= ctx.conversa_id
      if (seg.evidencias.length < MAX_EVIDENCIAS && !seg.evidencias.includes(p.evidencia)) seg.evidencias.push(p.evidencia)
    }

    if (p.tipo === 'fim') {
      if (seg.tarefa_id === p.tarefa_id) fechar()
      if (tarefa?.tarefa_id === p.tarefa_id) tarefa = null
    }
  }
  fechar()

  return { trechos: brutos, portais: portais.filter((p) => p.fim - p.inicio >= PORTAL_MINIMO_MS), longas }
}

/** O almoço de cada dia que o intervalo toca. */
function almocos(t: { inicio: number; fim: number }, regras: Regras): { inicio: number; fim: number }[] {
  const a = regras.almoco
  if (!a) return []
  const dias = [...new Set([diaLocal(t.inicio, regras.fuso), diaLocal(t.fim, regras.fuso)])]
  return dias.map((d) => ({ inicio: instante(d, a.inicio, regras.fuso), fim: instante(d, a.fim, regras.fuso) }))
}

/** O medido de cada dia até o teto; o excedente vira estimado, para a pessoa confirmar. */
function comTeto(trechos: Trecho[], teto: number, fuso: string): Trecho[] {
  const soma = new Map<string, number>()
  return trechos.flatMap((t) => {
    if (!t.medido) return [t]
    const dia = diaLocal(t.inicio, fuso)
    const antes = soma.get(dia) ?? 0
    soma.set(dia, antes + t.fim - t.inicio)
    if (antes + t.fim - t.inicio <= teto) return [t]
    const corte = t.inicio + Math.max(0, teto - antes)
    const resto = { ...t, inicio: corte, medido: false, acimaDoTeto: true, evidencias: [...t.evidencias, 'acima do teto diário de tempo medido'] }
    return corte > t.inicio ? [{ ...t, fim: corte }, resto] : [resto]
  })
}

/** O portal de outro cliente não muda de dono só porque a página seguinte não mostra o número. */
function herdarAlheio(ordenados: Ponto[]): Ponto[] {
  /** Portal → o último pulso dele que foi alheio. */
  const abertos = new Map<string, number>()
  return ordenados.map((p) => {
    if (p.tipo !== 'extensao') {
      abertos.clear()
      return p
    }
    const portal = p.portal ?? 'portal'
    if (p.cliente_id && !p.alheio) {
      abertos.delete(portal)
      return p
    }
    const desde = abertos.get(portal)
    if (!p.alheio && (desde === undefined || p.t - desde > PORTAL_PAUSA_MS)) return p
    abertos.set(portal, p.t)
    return p.alheio ? p : { ...p, alheio: true }
  })
}

export function derivarTrechos(pontos: Ponto[], regras: Regras, tarefaInicial: Contexto | null = null): Derivado {
  const ordenados = herdarAlheio([...pontos].sort((a, b) => a.t - b.t || a.ordem - b.ordem || a.evidencia.localeCompare(b.evidencia)))
  const aTempo = ordenados.filter((p) => !p.atrasado)
  const comSinais = varrer(aTempo, regras.inatividadeMs, tarefaInicial)
  const tudo = aTempo.length === ordenados.length ? comSinais : varrer(ordenados, regras.inatividadeMs, tarefaInicial)
  const medidos = comSinais.trechos.filter((t) => t.medido && t.fim - t.inicio >= MINIMO_MS)
  const soEventos = varrer(ordenados.filter((p) => !eSinal(p)), SEM_SINAL_MS, tarefaInicial)

  const estimados = soEventos.trechos.flatMap((t) => {
    // Portal de outro cliente, visto pelo pulso, também não é tempo deste trecho.
    const outros = tudo.portais.filter((p) => p.alheio || (p.cliente_id && p.cliente_id !== t.cliente_id))
    const sobras = subtrair({ ...t, medido: false }, [...medidos, ...outros, ...almocos(t, regras)])
    const recortado = sobras.length !== 1 || sobras[0].inicio !== t.inicio || sobras[0].fim !== t.fim
    return recortado ? sobras.filter((x) => x.fim - x.inicio >= SOBRA_MINIMA_MS) : sobras
  })

  // O que só o sinal atrasado sustenta entra como estimado.
  const tardios =
    tudo === comSinais ? [] : tudo.trechos.filter((t) => t.medido).flatMap((t) => subtrair({ ...t, medido: false }, [...medidos, ...estimados])).filter((t) => t.fim - t.inicio >= MINIMO_MS)

  const trechos = [...medidos, ...estimados, ...tardios].sort((a, b) => a.inicio - b.inicio || a.fim - b.fim)
  const porDia = trechos.flatMap((t) => partirNaVirada(t, regras.fuso))
  return {
    trechos: comTeto(porDia, regras.tetoMedidoMs ?? Number.POSITIVE_INFINITY, regras.fuso).filter((t) => t.fim - t.inicio >= MINIMO_MS),
    portais: tudo.portais,
    // Se houve sinal na tarefa, a duração está medida: não se pergunta quanto foi.
    longas: soEventos.longas.filter((l) => !medidos.some((m) => m.tarefa_id === l.tarefa_id && m.inicio < l.fim && m.fim > l.inicio)),
  }
}

/** Sessão que atravessa a meia-noite do escritório vira uma por dia. */
export function partirNaVirada(t: Trecho, fuso: string): Trecho[] {
  const r: Trecho[] = []
  let inicio = t.inicio
  for (let i = 0; i < 3; i++) {
    const virada = instante(somarDias(diaLocal(inicio, fuso), 1), '00:00', fuso)
    if (t.fim <= virada) break
    r.push({ ...t, inicio, fim: virada })
    inicio = virada
  }
  r.push({ ...t, inicio, fim: t.fim })
  return r
}

/** Tira de `t` os intervalos já decididos pela pessoa (confirmados, corrigidos, descartados). */
export function subtrair<T extends { inicio: number; fim: number }>(t: T, congelados: { inicio: number; fim: number }[]): T[] {
  let pedacos = [t]
  for (const c of congelados) {
    pedacos = pedacos.flatMap((p) => {
      if (c.fim <= p.inicio || c.inicio >= p.fim) return [p]
      const r: T[] = []
      if (c.inicio > p.inicio) r.push({ ...p, fim: c.inicio })
      if (c.fim < p.fim) r.push({ ...p, inicio: c.fim })
      return r
    })
  }
  return pedacos.filter((p) => p.fim - p.inicio >= MINIMO_MS)
}

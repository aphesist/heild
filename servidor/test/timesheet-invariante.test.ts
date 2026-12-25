import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { derivar, sinais } from './timesheet-ajuda.ts'

/**
 * O invariante das perguntas, conferido minuto a minuto depois de cada derivação: o tempo de um dia
 * que já passou está contado em uma sessão, ou foi respondido pela pessoa (confirmado ou "não era
 * trabalho"), ou está debaixo de exatamente uma pergunta aberta. Vencer por recálculo não é resposta.
 *
 * O esperado sai do roteiro sorteado: cada passo declara o item e a sessão que a pessoa respondeu, e
 * calcula antes se a resposta entra ou é recusada (as regras estão abaixo, escritas de novo, sem as
 * do servidor). Status diferente do calculado é falha, nos passos individuais e no lote; só o que
 * entrou conta como respondido. Pergunta que se fecha fora disso é falha. Do banco vêm as horas
 * gravadas e o que a tela mostraria; o que já foi perguntado só torna o modelo mais exigente (o teto
 * do dia deixa de desculpar).
 *
 * As rodadas do padrão acusam os defeitos que já passaram por aqui, cada um em várias delas: fechar
 * pergunta sem conferir a sessão; recalculado que não solta a chave; confirmado em parte que fecha o
 * intervalo inteiro também fora do "sem registro"; resto de item que não é portal barrado pelo teto;
 * resposta sem conferir o período lido ou o horário lido da sessão; e resposta que alcança a sessão
 * ainda contando. Quem mudar o sorteio confere de novo, repondo cada um.
 *
 * A semente é fixa. Para repetir uma falha: `SEMENTE_INVARIANTE=<n> RODADAS_INVARIANTE=1`.
 */

const limiteAntes = vi.hoisted(() => {
  const antes = process.env.HEILD_LIMITE_EQUIPE
  process.env.HEILD_LIMITE_EQUIPE = '1000000'
  return antes
})

const ESC = 'esc-andrade'
const PESSOA = 'u9'
const DIAS = ['2026-11-03', '2026-11-04']
// O relógio da derivação vai injetado: os dias acima já passaram para ele, com os sinais inteiros.
const AGORA = Date.parse('2026-11-16T12:00:00-03:00')
const SEMENTE = Number(process.env.SEMENTE_INVARIANTE ?? 20261224)
const RODADAS = Number(process.env.RODADAS_INVARIANTE ?? 60)
const PASSOS = 14
const SUGESTAO = { cliente_id: 'c5', atividade_id: 'FIS-002' }
const MINIMO = 10
const JORNADA: [number, number][] = [
  [8 * 60, 12 * 60],
  [13 * 60, 18 * 60],
]

const app = api()
let adm: string
let pessoa: string

const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
const iso = (dia: string, min: number) => `${dia}T${hm(min)}:00-03:00`
const minutoDe = (dia: string, quando: unknown) => Math.round((Date.parse(String(quando)) - Date.parse(iso(dia, 0))) / 60_000)

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  pessoa = await entrar(app, { escritorio_id: ESC, usuario_id: PESSOA })
})

/** Este arquivo tem banco só dele: o que a semente tiver nestes dias e na véspera sai. */
async function limpar() {
  await banco().begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    const de = '2026-11-02T00:00:00-03:00'
    const ate = iso(DIAS.at(-1)!, 23 * 60 + 59)
    await tx`delete from item_confirmacao where usuario_id = ${PESSOA} and dia in ${tx(DIAS)}`
    await tx`delete from sessao_trabalho where usuario_dono_id = ${PESSOA} and inicio >= ${de} and inicio <= ${ate}`
    await tx`delete from atividade_pulso where usuario_id = ${PESSOA} and em >= ${de} and em <= ${ate}`
    await tx`delete from pulso_portal where usuario_id = ${PESSOA} and dia in ${tx(DIAS)}`
    await tx`delete from evento where ator_id = ${PESSOA} and criado_em >= ${de} and criado_em <= ${ate}`
  })
}

afterAll(async () => {
  if (limiteAntes === undefined) delete process.env.HEILD_LIMITE_EQUIPE
  else process.env.HEILD_LIMITE_EQUIPE = limiteAntes
  await app.close()
})

interface Trecho {
  dia: string
  de: number
  ate: number
}
interface Sessao extends Trecho {
  id: string
  origem: string
  confianca: string
  substituida_por: string | null
  cortada: boolean
  aoVivo: boolean
  contestada: boolean
  pendente: boolean
  /** Contestação recusada, ou ajuste do Gestor depois dela: só o Gestor muda. */
  soGestor: boolean
  cliente: string | null
  atividade: string | null
  /** A sessão como a tela a leu (horário, cliente e atividade): vai na resposta. */
  periodo: { inicio: string; fim: string; cliente_id: string | null; atividade_id: string | null }
}
interface Item extends Trecho {
  id: string
  tipo: string
  situacao: string
  ref: string | null
  /** O período como a tela o leu: vai na resposta. */
  periodo: { inicio: string; fim: string | null }
  minutos: number | null
  sugerido: boolean
  recalculadoComChave: boolean
}

async function foto() {
  const s = await banco()`
    select id, origem, confianca, substituida_por, inicio, fim, cliente_id, atividade_id, cortada_por_sessao_id is not null as cortada, coalesce(ao_vivo, false) as ao_vivo,
      contestacao is not null as contestada, coalesce(contestacao->>'status' = 'pendente', false) as pendente,
      coalesce(contestacao->>'status' = 'recusada' or contestacao->>'so_gestor' = 'true', false) as so_gestor, to_char(inicio at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as dia
    from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = ${PESSOA} and (inicio at time zone 'America/Sao_Paulo')::date in ${banco()(DIAS)} order by inicio, id`
  const i = await banco()`
    select id, tipo, situacao, sessao_ref_id, dia::text as dia, inicio, fim, sugestao, resultado, chave_derivacao from item_confirmacao
    where escritorio_id = ${ESC} and usuario_id = ${PESSOA} and dia in ${banco()(DIAS)} order by inicio, id`
  return {
    sessoes: s.map((x): Sessao => ({ id: String(x.id), origem: String(x.origem), confianca: String(x.confianca), substituida_por: (x.substituida_por as string) ?? null, cortada: !!x.cortada, aoVivo: !!x.ao_vivo, contestada: !!x.contestada, pendente: !!x.pendente, soGestor: !!x.so_gestor, cliente: (x.cliente_id as string) ?? null, atividade: (x.atividade_id as string) ?? null, periodo: { inicio: new Date(x.inicio as string).toISOString(), fim: new Date(x.fim as string).toISOString(), cliente_id: (x.cliente_id as string) ?? null, atividade_id: (x.atividade_id as string) ?? null }, dia: String(x.dia), de: minutoDe(String(x.dia), x.inicio), ate: minutoDe(String(x.dia), x.fim) })),
    itens: i.map((x): Item => {
      const sug = x.sugestao as { minutos?: number; cliente_id?: string | null; atividade_id?: string | null } | null
      const de = minutoDe(String(x.dia), x.inicio)
      return {
        id: String(x.id),
        tipo: String(x.tipo),
        situacao: String(x.situacao),
        ref: (x.sessao_ref_id as string) ?? null,
        dia: String(x.dia),
        de,
        ate: x.fim ? minutoDe(String(x.dia), x.fim) : de + Number(sug?.minutos ?? 15),
        periodo: { inicio: new Date(x.inicio as string).toISOString(), fim: x.fim ? new Date(x.fim as string).toISOString() : null },
        minutos: sug?.minutos ?? null,
        sugerido: !!(sug?.cliente_id || sug?.atividade_id),
        recalculadoComChave: x.resultado === 'recalculado' && x.chave_derivacao !== null,
      }
    }),
  }
}
type Foto = Awaited<ReturnType<typeof foto>>

const aberta = (i: Item) => i.situacao === 'pendente' || i.situacao === 'marcado'
const semSessao = (i: Item) => i.tipo === 'buraco' || i.tipo === 'sem_pista' || i.tipo === 'portal'
const viva = (s: Sessao) => !s.substituida_por
const confirmada = (s: Sessao) => viva(s) && (s.confianca === 'confirmada' || s.confianca === 'contestada')
const minutos = (lista: Trecho[], dia: string) => {
  const m = new Set<number>()
  for (const t of lista) if (t.dia === dia) for (let x = t.de; x < t.ate; x++) m.add(x)
  return m
}
const cruza = (a: Trecho, b: Trecho) => a.dia === b.dia && a.de < b.ate && b.de < a.ate
/**
 * O fim da sessão capturada, ou da que segue contando, anda até 5 minutos sem invalidar a leitura; o
 * início, nada; o lançamento encerrado, nada.
 */
const FOLGA = 5
const andou = (s: Sessao, lido: Trecho) => {
  const folga = s.origem === 'manual' && !s.aoVivo ? 0 : FOLGA
  return s.de !== lido.de || Math.abs(s.ate - lido.ate) > folga
}
/** O cliente ou a atividade já não são os que a pessoa leu. */
const outroDono = (s: Sessao, lido: Sessao) => s.cliente !== lido.cliente || s.atividade !== lido.atividade
const sessaoDe = (f: Foto, i: Item) => (i.ref ? f.sessoes.find((s) => s.id === i.ref) : undefined)
/** A resposta pelo item alcança a sessão dele: a que mudou de horário a recusa. */
const andouDoItem = (f: Foto, i: Item) => {
  const s = sessaoDe(f, i)
  return !!s && viva(s) && andou(s, i)
}
const comOGestor = (s: Sessao) => s.pendente || s.soGestor
/** O que conta como tempo da pessoa (a estimativa ainda não). */
const contado = (s: Sessao) => s.confianca !== 'estimada' || s.origem === 'manual' || s.pendente
const cruzando = (f: Foto, t: Trecho, fora?: string) => f.sessoes.filter((s) => viva(s) && s.id !== fora && contado(s) && cruza(s, t))
/** Com "manter as duas" só a captura não confirmada se deixa cobrir. */
const travaOHorario = (s: Sessao) => comOGestor(s) || s.origem === 'manual' || s.confianca === 'confirmada' || s.confianca === 'contestada'

type Desfecho = 200 | 422

/** Confirmar o item com a sugestão (sem `parte`) ou com a parte pedida, mantendo as duas. */
function confirmaItem(f: Foto, i: Item, parte?: Trecho): Desfecho {
  const s = sessaoDe(f, i)
  if (s && (!viva(s) || andou(s, i) || comOGestor(s))) return 422
  if (!parte && !i.sugerido) return 422
  let gravado = parte ?? { dia: i.dia, de: s?.de ?? i.de, ate: s?.ate ?? i.ate }
  // Intervalo maior que o sugerido (sessão longa): entram só os minutos sugeridos.
  if (!parte && i.minutos && gravado.ate - gravado.de > i.minutos + 1) gravado = { ...gravado, ate: gravado.de + i.minutos }
  return cruzando(f, gravado, s?.id).some(travaOHorario) ? 422 : 200
}

function descartaItem(f: Foto, i: Item): Desfecho {
  const s = sessaoDe(f, i)
  if (s && comOGestor(s)) return 422
  if (s && viva(s) && (andou(s, i) || s.confianca === 'confirmada' || s.confianca === 'contestada')) return 422
  // Trocada pela confirmação da pessoa, o tempo segue contando na que ficou no lugar.
  let atual = s
  while (atual && !viva(atual) && !atual.cortada) atual = f.sessoes.find((x) => x.id === atual!.substituida_por)
  return atual && atual !== s && viva(atual) && atual.origem === 'confirmacao' ? 422 : 200
}

/** A resposta pela própria sessão, com o que foi lido nela. */
function respondeSessao(f: Foto, s: Sessao, lido: Sessao, como: 'descartar' | 'confirmar' | 'contestar', parte?: Trecho): Desfecho {
  if (comOGestor(s) || andou(s, lido) || outroDono(s, lido)) return 422
  if (como === 'contestar') return s.confianca === 'estimada' && s.origem !== 'manual' ? 422 : 200
  if (como === 'descartar') return 200
  // Sem escolha de sobreposição: nada que conte pode estar no horário.
  return cruzando(f, parte ?? s, s.id).length ? 422 : 200
}

/** Item que a sugestão confirma sem sobra para julgamento: nem a sessão dele nem o horário impedem. */
const respondivel = (f: Foto, i: Item) =>
  aberta(i) && i.sugerido && !andouDoItem(f, i) &&
  (!i.ref || f.sessoes.some((s) => s.id === i.ref && viva(s) && !confirmada(s) && !s.contestada)) &&
  !f.sessoes.some((s) => viva(s) && (confirmada(s) || s.contestada) && cruza(s, i))
const contadas = (f: Foto) => DIAS.flatMap((d) => [...minutos(f.sessoes.filter(confirmada), d)].map((m) => `${d} ${m}`))

/** O que o modelo lembra: o que a pessoa respondeu, o que venceu no prazo e o que já foi perguntado. */
interface Memoria {
  respondidos: Trecho[]
  vencidos: Trecho[]
  perguntados: Set<string>
}

/** O que o passo sorteado respondeu: estes itens, e os itens destas sessões. Nada além disso se fecha. */
interface Resposta {
  itens: Set<string>
  sessoes: Set<string>
}
const nada = (): Resposta => ({ itens: new Set(), sessoes: new Set() })

/** Só se fecha o item respondido ou o da sessão respondida; a derivação não fecha nenhum. */
function conferirFechados(antes: Foto, depois: Foto, r: Resposta, onde: string) {
  for (const i of depois.itens) {
    const era = antes.itens.find((x) => x.id === i.id)
    if (!era || !aberta(era) || (i.situacao !== 'confirmado' && i.situacao !== 'descartado')) continue
    expect(r.itens.has(i.id) || (!!i.ref && r.sessoes.has(i.ref)), `${onde}: fechou o que a pessoa não respondeu (${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)} → ${i.situacao})`).toBe(true)
  }
}

function conferir(m: Memoria, f: Foto, teto: number, onde: string, derivados: string[]) {
  expect(f.itens.filter((i) => i.recalculadoComChave), `${onde}: recalculado segurando a chave`).toEqual([])
  for (const dia of derivados) {
    const perguntas = f.itens.filter((i) => i.dia === dia && aberta(i) && semSessao(i))
    const sob = new Map<number, Item>()
    for (const p of perguntas)
      for (let x = p.de; x < p.ate; x++) {
        const outra = sob.get(x)
        expect(outra, `${onde} ${dia} ${hm(x)}: duas perguntas abertas (${outra?.tipo} ${hm(outra?.de ?? 0)}-${hm(outra?.ate ?? 0)} e ${p.tipo} ${hm(p.de)}-${hm(p.ate)})`).toBeUndefined()
        sob.set(x, p)
      }
    const contado = minutos(f.sessoes.filter(viva), dia)
    const dela = minutos(f.sessoes.filter((s) => viva(s) && (s.origem === 'manual' || confirmada(s))), dia)
    const respondido = minutos(m.respondidos, dia)
    const vencido = minutos(m.vencidos, dia)
    // Outro item aberto (tarefa errada, sessão longa) também é pergunta sobre os minutos dele; o de um
    // lançamento que mudou de horário não pode sobrar aberto no horário antigo.
    const emOutra = minutos(f.itens.filter((i) => aberta(i) && !semSessao(i)), dia)
    for (const i of f.itens.filter((x) => x.dia === dia && aberta(x) && x.ref)) {
      const ref = f.sessoes.find((s) => s.id === i.ref && viva(s) && s.origem === 'manual')
      if (ref) expect([ref.de, ref.ate], `${onde} ${dia}: pergunta no horário antigo de um lançamento (${i.tipo} ${hm(i.de)}-${hm(i.ate)})`).toEqual([i.de, i.ate])
    }
    for (const [x, p] of sob) {
      expect(respondido.has(x), `${onde} ${dia} ${hm(x)}: respondido voltou a ser perguntado (${p.tipo} ${hm(p.de)}-${hm(p.ate)})`).toBe(false)
      expect(vencido.has(x), `${onde} ${dia} ${hm(x)}: o que venceu no prazo voltou (${p.tipo})`).toBe(false)
      expect(dela.has(x), `${onde} ${dia} ${hm(x)}: pergunta sobre hora que a pessoa gravou (${p.tipo} ${hm(p.de)}-${hm(p.ate)})`).toBe(false)
      // O portal de um cliente durante a sessão de outro é pergunta legítima; "sem registro" nunca.
      if (p.tipo !== 'portal') expect(contado.has(x), `${onde} ${dia} ${hm(x)}: "sem registro" sobre tempo que conta`).toBe(false)
    }
    // Dia em que nunca houve nada não se pergunta.
    const houve = f.sessoes.some((s) => s.dia === dia && (viva(s) || (s.substituida_por === 'descartada' && s.origem !== 'manual'))) || f.itens.some((i) => i.dia === dia && i.tipo === 'buraco')
    if (!houve) continue
    const abertasNoDia = f.itens.filter((i) => i.dia === dia && aberta(i)).length
    for (const [ini, fim] of JORNADA) {
      let livre: number[] = []
      for (let x = ini; x <= fim; x++) {
        const orfao = x < fim && !contado.has(x) && !respondido.has(x) && !vencido.has(x) && !emOutra.has(x) && sob.get(x)?.tipo !== 'portal'
        if (orfao) {
          livre.push(x)
          continue
        }
        // Menos de 10 minutos seguidos não se pergunta (05); o teto só vale para pergunta nova.
        if (livre.length >= MINIMO) {
          const sem = livre.filter((y) => !sob.has(y))
          if (sem.length) {
            const jaPerguntado = sem.some((y) => m.perguntados.has(`${dia} ${y}`))
            expect(!jaPerguntado && abertasNoDia >= teto, `${onde} ${dia} ${hm(sem[0])}-${hm(sem.at(-1)! + 1)}: sem sessão, sem resposta e sem pergunta (já perguntado: ${jaPerguntado}; abertas no dia: ${abertasNoDia})`).toBe(true)
          }
        } else {
          // A sobra que a regra dos 10 minutos solta deixa de contar como já perguntada: junto de um
          // trecho novo, ela é pergunta nova, e o teto vale.
          for (const y of livre) m.perguntados.delete(`${dia} ${y}`)
        }
        livre = []
      }
    }
    for (const x of sob.keys()) m.perguntados.add(`${dia} ${x}`)
    // O que uma sessão cobriu deixa de ser "resto": se ela sair, é pergunta nova, e o teto vale.
    for (const x of contado) m.perguntados.delete(`${dia} ${x}`)
  }
}

function sorteio(semente: number) {
  let a = semente >>> 0
  const num = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const ate = (n: number) => Math.floor(num() * n)
  return { ate, um: <T>(l: T[]) => l[ate(l.length)], sim: (p: number) => num() < p }
}

const feitos = new Map<string, number>()
const contar = (nome: string) => void feitos.set(nome, (feitos.get(nome) ?? 0) + 1)

async function rodada(semente: number) {
  await limpar()
  const r = sorteio(semente)
  // Teto apertado em boa parte das rodadas: é com o dia cheio que um resto some.
  const teto = [1, 3, 8][semente % 3]!
  expect((await ferramenta(app, adm, 'timesheet.configurar', { itens_dia: teto })).status).toBe(200)
  const m: Memoria = { respondidos: [], vencidos: [], perguntados: new Set() }
  const trilha: string[] = []

  /** Um intervalo de 5 em 5 minutos, entre 07:30 e 18:30. */
  const faixa = (): Trecho => {
    const de = 7 * 60 + 30 + 5 * r.ate(120)
    return { dia: r.um(DIAS), de, ate: Math.min(de + 5 * (1 + r.ate(18)), 18 * 60 + 30) }
  }
  const parte = (t: Trecho) => ({ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'Apuração', inicio: iso(t.dia, t.de), fim: iso(t.dia, t.ate) })
  /** Um pedaço do intervalo (ou ele todo). */
  const pedaco = (t: Trecho): Trecho => {
    if (r.sim(0.5) || t.ate - t.de < 10) return t
    const de = t.de + 5 * r.ate(Math.floor((t.ate - t.de) / 5))
    return { dia: t.dia, de, ate: Math.min(t.ate, de + 5 * (1 + r.ate(12))) }
  }
  const usar = async (token: string, nome: string, corpo: Record<string, unknown>) => {
    const res = await ferramenta(app, token, nome, corpo)
    expect(res.status, `semente ${semente}: ${nome} ${JSON.stringify(corpo)} → ${JSON.stringify(res.corpo)}`).toBeLessThan(500)
    if (res.status === 200) feitos.set(nome, (feitos.get(nome) ?? 0) + 1)
    return res.status
  }

  /** "Sem registro" respondido vale pelo intervalo inteiro; com pista, vale o que virou sessão, e o resto já foi perguntado. */
  const respondeuItem = (resp: Resposta, i: Item) => {
    resp.itens.add(i.id)
    if (i.ref) resp.sessoes.add(i.ref)
    if (i.tipo === 'buraco' || i.tipo === 'sem_pista') m.respondidos.push(i)
    else for (let x = i.de; x < i.ate; x++) m.perguntados.add(`${i.dia} ${x}`)
  }
  const descartouItem = (resp: Resposta, f: Foto, i: Item) => {
    resp.itens.add(i.id)
    if (i.ref) resp.sessoes.add(i.ref)
    m.respondidos.push(i)
    // Pelo item sai a sessão inteira, com os minutos que ela andou dentro da folga.
    const s = sessaoDe(f, i)
    if (s && viva(s) && s.origem !== 'manual') m.respondidos.push(s)
  }
  /** "Não era trabalho" na sessão: vale por ela e pelas perguntas sobre ela. Lançamento apagado não é resposta. */
  const descartouSessao = (resp: Resposta, f: Foto, x: Sessao) => {
    resp.sessoes.add(x.id)
    if (x.origem !== 'manual') m.respondidos.push(x)
    m.respondidos.push(...f.itens.filter((i) => aberta(i) && i.ref === x.id))
  }
  /** O status que o roteiro calculou é o que o servidor tem de dar. */
  const exigirDesfecho = (status: number, esperado: Desfecho, oque: string) =>
    expect(status, `semente ${semente}: ${oque} devia ${esperado === 200 ? 'entrar' : 'ser recusada'}\n${trilha.join('\n')}`).toBe(esperado)
  /** Responde o item e confere o desfecho; o que entrou fica no modelo. */
  const noItem = async (f: Foto, resp: Resposta, i: Item, como: 'confirmar' | 'descartar', corpo: Record<string, unknown>, parte?: Trecho) => {
    const esperado = como === 'descartar' ? descartaItem(f, i) : confirmaItem(f, i, parte)
    const status = await usar(pessoa, `timesheet.${como}`, { item_id: i.id, periodo: i.periodo, ...corpo })
    exigirDesfecho(status, esperado, `${como} ${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)}`)
    if (esperado === 200) {
      if (como === 'descartar') descartouItem(resp, f, i)
      else respondeuItem(resp, i)
    } else if (andouDoItem(f, i)) contar('recusa de sessão que andou')
    return status
  }
  /** Responde pela sessão com o que foi `lido` nela (agora, ou antes) e confere o desfecho. */
  const naSessao = async (f: Foto, resp: Resposta, x: Sessao, lido: Sessao, como: 'descartar' | 'confirmar' | 'contestar', corpo: Record<string, unknown> = {}, parte?: Trecho) => {
    const esperado = respondeSessao(f, x, lido, como, parte)
    const status = await usar(pessoa, `timesheet.${como}`, { sessao_id: x.id, periodo: lido.periodo, ...corpo })
    exigirDesfecho(status, esperado, `${como} a sessão ${x.dia} ${hm(x.de)}-${hm(x.ate)}, lida ${hm(lido.de)}-${hm(lido.ate)}`)
    if (esperado === 200) {
      if (como === 'descartar') descartouSessao(resp, f, x)
      else if (como === 'confirmar') resp.sessoes.add(x.id)
      contar(`pela sessão: ${como}`)
    } else if (andou(x, lido)) {
      contar('recusa de horário que andou')
      if (x.de !== lido.de) contar('recusa de início que andou')
      else if (Math.abs(x.ate - lido.ate) === FOLGA + 1) contar('recusa a 6 minutos no fim')
    } else if (outroDono(x, lido)) contar('recusa de cliente ou atividade que mudou')
    return status
  }
  /** Um horário sem sessão nenhuma, de `de5` a `ate5` blocos de 5 minutos. */
  const vago = (f: Foto, de5: number, ate5: number): Trecho | undefined => {
    for (let n = 0; n < 12; n++) {
      const de = 8 * 60 + 5 * r.ate(108)
      const t = { dia: r.um(DIAS), de, ate: Math.min(de + 5 * (de5 + r.ate(ate5 - de5 + 1)), 18 * 60) }
      if (t.ate - t.de >= MINIMO && !f.sessoes.some((s) => viva(s) && cruza(s, t))) return t
    }
  }
  const criarSessao = async (t: Trecho, confianca: string) => {
    const id = `ss-inv-${semente}-${++criadas}`
    await banco()`
      insert into sessao_trabalho (escritorio_id, id, ator_tipo, ator_id, usuario_dono_id, setor_id, cliente_id, rotulo, origem, inicio, fim, confianca)
      values (${ESC}, ${id}, 'pessoa', ${PESSOA}, ${PESSOA}, 'fiscal', 'c5', 'teste', 'plataforma', ${iso(t.dia, t.de)}, ${iso(t.dia, t.ate)}, ${confianca})`
    return id
  }
  let criadas = 0
  /** Cria itens de portal com cliente (têm sugestão) até haver `quantos` alvos, e devolve o que a tela mostra. */
  const comSugestao = async (quantos: number) => {
    let f = await foto()
    // Alvos que caibam juntos num lote: sem dois sobre o mesmo minuto.
    const alvos = () => f.itens.filter((i) => respondivel(f, i)).reduce<Item[]>((l, i) => (l.some((o) => cruza(o, i)) ? l : [...l, i]), [])
    for (let n = 0; n < 4 && alvos().length < quantos; n++) {
      const t = vago(f, 6, 12)
      if (!t) break
      await sinais(ESC, PESSOA, iso(t.dia, t.de), iso(t.dia, t.ate - 1), { fonte: 'extensao', tela: null, portal: r.um(['eCAC', 'SEFAZ']), cliente_id: 'c5', metodo: 'url' })
      await derivar(ESC, PESSOA, DIAS[0]!, DIAS.at(-1)!, AGORA)
      f = await foto()
      // Também é derivação: o invariante vale depois dela, e o que ela solta o modelo tem de saber.
      conferir(m, f, teto, `semente ${semente}, ao preparar o alvo\n${trilha.join('\n')}\n`, DIAS)
    }
    return f
  }
  /** O que a tela já mostrou, para quem responde sem atualizar. */
  const vistos: Item[] = []

  const passos: [string, number, (f: Foto, resp: Resposta) => Promise<string | null>][] = [
    [
      'sessao',
      4,
      async (f) => {
        const t = faixa()
        if (f.sessoes.some((s) => viva(s) && s.dia === t.dia && s.de < t.ate && t.de < s.ate)) return null
        await criarSessao(t, r.sim(0.3) ? 'estimada' : 'automatica')
        return `${t.dia} ${hm(t.de)}-${hm(t.ate)}`
      },
    ],
    [
      'pulsos',
      3,
      async () => {
        const t = faixa()
        const portal = r.sim(0.5) ? { fonte: 'extensao', tela: null, portal: r.um(['eCAC', 'SEFAZ']), cliente_id: r.sim(0.5) ? 'c5' : null, metodo: 'url' } : {}
        await sinais(ESC, PESSOA, iso(t.dia, t.de), iso(t.dia, t.ate - 1), { ...portal, ...(r.sim(0.5) ? { naHora: true } : {}) })
        return `${t.dia} ${hm(t.de)}-${hm(t.ate)} ${'portal' in portal ? portal.portal : 'presença'}`
      },
    ],
    [
      // Uma tarde no portal: é o item com pista que depois se confirma em parte.
      'portal',
      3,
      async () => {
        const t = faixa()
        t.ate = Math.min(t.de + 5 * (6 + r.ate(18)), 18 * 60 + 30)
        const portal = r.um(['eCAC', 'SEFAZ'])
        await sinais(ESC, PESSOA, iso(t.dia, t.de), iso(t.dia, t.ate - 1), { fonte: 'extensao', tela: null, portal, cliente_id: r.sim(0.5) ? 'c5' : null, metodo: 'url' })
        return `${t.dia} ${hm(t.de)}-${hm(t.ate)} ${portal}`
      },
    ],
    [
      'confirmar parte com pista',
      4,
      async (f, resp) => {
        const i = r.um(f.itens.filter((x) => aberta(x) && x.tipo !== 'buraco' && x.ate - x.de >= 20))
        if (!i) return null
        // Dez minutos no começo, no meio ou no fim.
        const de = r.um([i.de, i.de + 5 * Math.floor((i.ate - i.de - 10) / 10), i.ate - 10])
        const t = { dia: i.dia, de, ate: de + 10 }
        const s = await noItem(f, resp, i, 'confirmar', { partes: [parte(t)], sobreposicao: 'manter' }, t)
        if (s === 200 && i.tipo === 'portal') contar('portal em parte')
        return `${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)} em ${hm(t.de)}-${hm(t.ate)} → ${s}`
      },
    ],
    [
      'lancar',
      2,
      async () => {
        const t = faixa()
        const s = await usar(pessoa, 'timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: iso(t.dia, t.de), fim: iso(t.dia, t.ate) })
        return `${t.dia} ${hm(t.de)}-${hm(t.ate)} → ${s}`
      },
    ],
    [
      'confirmar item',
      3,
      async (f, resp) => {
        const i = r.um(f.itens.filter(aberta))
        if (!i) return null
        const t = pedaco(i)
        const porSugestao = i.sugerido && r.sim(0.4)
        const s = await noItem(f, resp, i, 'confirmar', { sobreposicao: 'manter', ...(porSugestao ? {} : { partes: [parte(t)] }) }, porSugestao ? undefined : t)
        if (s === 200 && !porSugestao) contar('item em partes')
        return `${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)} ${porSugestao ? 'pela sugestão' : `em ${hm(t.de)}-${hm(t.ate)}`} → ${s}`
      },
    ],
    [
      'marcar',
      1,
      async (f) => {
        const i = r.um(f.itens.filter(aberta))
        if (!i) return null
        const s = await usar(pessoa, 'timesheet.marcar', { item_id: i.id, marcado: true })
        return `${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)} → ${s}`
      },
    ],
    [
      'pela sugestão',
      2,
      async (_, resp) => {
        const f = await comSugestao(1)
        const i = r.um(f.itens.filter((x) => respondivel(f, x)))
        if (!i) return null
        const s = await usar(pessoa, 'timesheet.confirmar', { item_id: i.id, periodo: i.periodo, sobreposicao: 'manter' })
        expect(s, `semente ${semente}: a sugestão de ${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)} foi recusada`).toBe(200)
        respondeuItem(resp, i)
        contar('pela sugestão')
        return `${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)}`
      },
    ],
    [
      'lote',
      2,
      async (_, resp) => {
        const f = await comSugestao(3)
        // Só entram itens de desfecho conhecido: o que a sugestão confirma, o da sessão que cresceu
        // e o de sessão já resolvida (estes dois ficam de fora). Sem dois sobre o mesmo minuto.
        const resolvida = (i: Item) => !!i.ref && !f.sessoes.some((x) => x.id === i.ref && viva(x))
        const escolhidos: Item[] = []
        for (const i of f.itens.filter((x) => aberta(x) && x.sugerido && (respondivel(f, x) || andouDoItem(f, x) || resolvida(x))))
          if (!escolhidos.some((o) => cruza(o, i)) && (i.situacao === 'marcado' || r.sim(0.8))) escolhidos.push(i)
        if (!escolhidos.length) return null
        // Alguns a tela leu antes de o item crescer.
        const velhos = new Set(escolhidos.filter(() => r.sim(0.2)).map((i) => i.id))
        const lido = (i: Item) => (velhos.has(i.id) ? { ...i.periodo, fim: new Date(Date.parse(i.periodo.fim ?? i.periodo.inicio) - 300_000).toISOString() } : i.periodo)
        const res = await ferramenta(app, pessoa, 'timesheet.confirmar_lote', { item_ids: escolhidos.map((i) => i.id), periodos: Object.fromEntries(escolhidos.map((i) => [i.id, lido(i)])), sobreposicao: 'manter' })
        expect(res.status, `semente ${semente}: lote → ${JSON.stringify(res.corpo)}`).toBe(200)
        feitos.set('timesheet.confirmar_lote', (feitos.get('timesheet.confirmar_lote') ?? 0) + 1)
        const entram = escolhidos.filter((i) => !velhos.has(i.id) && !andouDoItem(f, i) && !resolvida(i))
        expect([...(res.corpo.dados.confirmados as string[])].sort(), `semente ${semente}: o lote confirmou outra coisa (${JSON.stringify(res.corpo.dados)})`).toEqual(entram.map((i) => i.id).sort())
        for (const i of entram) respondeuItem(resp, i)
        // O item de sessão já resolvida é encerrado sem confirmar.
        for (const i of escolhidos.filter(resolvida)) resp.itens.add(i.id)
        if (entram.length >= 2) contar('lote de 2 ou mais')
        if (velhos.size) contar('lote com leitura velha')
        for (const i of escolhidos.filter((x) => andouDoItem(f, x))) if (!velhos.has(i.id)) contar('recusa de sessão que andou')
        return `${escolhidos.map((i) => `${i.tipo} ${i.dia.slice(8)} ${hm(i.de)}-${hm(i.ate)}${velhos.has(i.id) ? ' (velho)' : ''}`).join(', ')} → ${entram.length}`
      },
    ],
    [
      'descartar item',
      3,
      async (f, resp) => {
        const i = r.um(f.itens.filter(aberta))
        if (!i) return null
        const antes = contadas(f)
        const s = await noItem(f, resp, i, 'descartar', {})
        const depois = new Set(contadas(await foto()))
        expect(antes.filter((x) => !depois.has(x)), `semente ${semente}: descartar item apagou hora confirmada`).toEqual([])
        return `${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)} → ${s}`
      },
    ],
    [
      'tela velha',
      3,
      async (f, resp) => {
        // O item como a tela o mostrava antes, respondido agora.
        const abertos = vistos.filter((v) => f.itens.some((i) => i.id === v.id && aberta(i)))
        // Quase sempre uma leitura que já não vale, quando há: é a recusa que se quer ver.
        const velhos = abertos.filter((v) => f.itens.some((i) => i.id === v.id && (i.periodo.inicio !== v.periodo.inicio || i.periodo.fim !== v.periodo.fim)))
        const lido = r.um(velhos.length && r.sim(0.8) ? velhos : abertos)
        if (!lido) return null
        const agora = f.itens.find((i) => i.id === lido.id)!
        const mudou = lido.periodo.inicio !== agora.periodo.inicio || lido.periodo.fim !== agora.periodo.fim
        const descarte = r.sim(0.5)
        const como = descarte ? 'descartar' : 'confirmar'
        const corpo = descarte ? {} : { partes: [parte(lido)], sobreposicao: 'manter' }
        let s: number
        if (mudou) {
          s = await usar(pessoa, `timesheet.${como}`, { item_id: lido.id, periodo: lido.periodo, ...corpo })
          exigirDesfecho(s, 422, `resposta de tela velha (lido ${hm(lido.de)}-${hm(lido.ate)}, agora ${hm(agora.de)}-${hm(agora.ate)})`)
          contar('recusa de tela velha')
        } else s = await noItem(f, resp, agora, como, corpo, descarte ? undefined : lido)
        return `${lido.tipo} ${lido.dia} lido ${hm(lido.de)}-${hm(lido.ate)}, agora ${hm(agora.de)}-${hm(agora.ate)}, ${descarte ? 'descartar' : 'confirmar'} → ${s}`
      },
    ],
    [
      'corrigir sessão',
      2,
      async (f, resp) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        const t = r.sim(0.5) ? x : pedaco(x)
        const inteira = r.sim(0.5)
        const s = await naSessao(f, resp, x, x, 'confirmar', inteira ? {} : { partes: [parte(t)] }, inteira ? undefined : t)
        return `${x.dia} ${hm(x.de)}-${hm(x.ate)} → ${s}`
      },
    ],
    [
      'descartar sessão',
      2,
      async (f, resp) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        const s = await naSessao(f, resp, x, x, 'descartar')
        return `${x.origem} ${x.dia} ${hm(x.de)}-${hm(x.ate)} → ${s}`
      },
    ],
    [
      // A capturada segue contando entre a leitura e a resposta dada pela própria sessão; às vezes um
      // sinal atrasado puxa o começo para trás.
      'sessão andou',
      4,
      async (antes, resp) => {
        const lido = r.um(antes.sessoes.filter((x) => viva(x) && x.origem !== 'manual' && !comOGestor(x)))
        if (!lido) return null
        const vizinhas = antes.sessoes.filter((x) => viva(x) && x.dia === lido.dia && x.id !== lido.id)
        const teto = Math.min(18 * 60 + 30, ...vizinhas.filter((x) => x.de >= lido.ate).map((x) => x.de))
        const piso = Math.max(7 * 60, ...vizinhas.filter((x) => x.ate <= lido.de).map((x) => x.ate))
        const atrasado = r.sim(0.25)
        const de = atrasado ? Math.max(piso, lido.de - r.um([1, 4, 5])) : lido.de
        const ate = atrasado ? lido.ate : Math.min(teto, lido.ate + r.um([4, 5, 6, 5 * (2 + r.ate(11))]))
        if (de === lido.de && ate <= lido.ate) return null
        await banco()`update sessao_trabalho set inicio = ${iso(lido.dia, de)}, fim = ${iso(lido.dia, ate)}, ao_vivo = true where id = ${lido.id}`
        const f = await foto()
        const x = f.sessoes.find((s) => s.id === lido.id)!
        const como = r.um(['descartar', 'confirmar', 'contestar'] as const)
        const s = await naSessao(f, resp, x, lido, como, como === 'contestar' ? { motivo: 'tempo', correcao: 'teste' } : {})
        if (s === 200 && ate - lido.ate >= FOLGA - 1) contar('aceita com folga')
        return `${x.dia} ${hm(lido.de)}-${hm(lido.ate)} agora ${hm(de)}-${hm(ate)}, ${como} → ${s}`
      },
    ],
    [
      // Lançamento perguntado, trocado, e respondido por quem ainda não viu a troca: nada a desfaz.
      'troca do lançamento perguntado',
      3,
      async (antes, resp) => {
        const t = vago(antes, 6, 12)
        if (!t) return null
        exigirDesfecho(await usar(pessoa, 'timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: iso(t.dia, t.de), fim: iso(t.dia, t.ate) }), 200, 'o lançamento num horário vago')
        const lido = (await foto()).sessoes.find((y) => viva(y) && y.origem === 'manual' && y.dia === t.dia && y.de === t.de)!
        exigirDesfecho(await usar(pessoa, 'timesheet.nao_era_esta', { sessao_id: lido.id, sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010' } }), 200, '"não era esta" no lançamento')
        const i = (await foto()).itens.find((y) => aberta(y) && y.ref === lido.id)!
        const muda = r.um(['cliente', 'atividade', 'cliente e horário', 'descrição'] as const)
        const troca = {
          cliente: { cliente_id: 'c1' },
          atividade: { atividade_id: 'FIS-001' },
          'cliente e horário': { cliente_id: 'c1', fim: iso(t.dia, t.ate - 5), sobreposicao: 'manter' },
          descrição: { descricao: 'com a ata' },
        }[muda]
        exigirDesfecho(await usar(pessoa, 'timesheet.lancamento.editar', { sessao_id: lido.id, ...troca }), 200, `a edição (${muda})`)
        const g = await foto()
        const agora = g.itens.find((y) => y.id === i.id)!
        const novo = g.sessoes.find((y) => y.id === lido.id)!
        // Só a troca de dono aposenta a pergunta na hora: a de horário fica com a regra dele.
        const aposentada = muda === 'cliente' || muda === 'atividade'
        expect(aberta(agora), `semente ${semente}: a pergunta depois de editar ${muda}\n${trilha.join('\n')}`).toBe(!aposentada)
        if (aposentada) contar('pergunta aposentada pela edição')

        const como = r.um(['confirmar', 'descartar', 'lote'] as const)
        let s: number | string
        if (muda === 'descrição') s = await noItem(g, resp, agora, como === 'descartar' ? 'descartar' : 'confirmar', como === 'descartar' ? {} : { sobreposicao: 'manter' })
        else if (como === 'lote') {
          const res = await ferramenta(app, pessoa, 'timesheet.confirmar_lote', { item_ids: [i.id], periodos: { [i.id]: i.periodo }, sobreposicao: 'manter' })
          expect(res.corpo.dados?.confirmados ?? [], `semente ${semente}: o lote confirmou a pergunta antiga (${muda})\n${trilha.join('\n')}`).toEqual([])
          s = res.status
          contar('resposta antiga depois da troca')
        } else {
          s = await usar(pessoa, `timesheet.${como}`, { item_id: i.id, periodo: i.periodo, ...(como === 'confirmar' ? { sobreposicao: 'manter' } : {}) })
          exigirDesfecho(s as number, 422, `${como} a pergunta antiga depois de editar ${muda}`)
          contar('resposta antiga depois da troca')
        }
        // Pela sessão, com a leitura de antes, também não (a descrição não conta como troca).
        if (muda !== 'descrição' && r.sim(0.6)) {
          const pela = r.um(['descartar', 'confirmar', 'contestar'] as const)
          await naSessao(g, resp, novo, lido, pela, pela === 'contestar' ? { motivo: 'tempo', correcao: 'teste' } : {})
        }
        return `${t.dia} ${hm(t.de)}-${hm(t.ate)}, editou ${muda}, ${como} → ${s}`
      },
    ],
    [
      'não era esta',
      1,
      async (f) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        const s = await usar(pessoa, 'timesheet.nao_era_esta', { sessao_id: x.id, ...(r.sim(0.5) ? { sugestao: SUGESTAO } : {}) })
        return `${x.dia} ${hm(x.de)}-${hm(x.ate)} → ${s}`
      },
    ],
    [
      // Uma tarefa errada comprida, corrigida só no começo: o resto é pergunta que já existia.
      'tarefa errada em parte',
      3,
      async (f, resp) => {
        const t = vago(f, 12, 36)
        if (!t) return null
        const id = await criarSessao(t, 'automatica')
        exigirDesfecho(await usar(pessoa, 'timesheet.nao_era_esta', { sessao_id: id }), 200, '"não era esta" em sessão nova')
        const depois = await foto()
        const i = depois.itens.find((x) => x.ref === id)!
        const p = { dia: i.dia, de: i.de, ate: i.de + 10 }
        const s = await noItem(depois, resp, i, 'confirmar', { partes: [parte(p)], sobreposicao: 'manter' }, p)
        return `${i.dia} ${hm(i.de)}-${hm(i.ate)} em ${hm(p.de)}-${hm(p.ate)} → ${s}`
      },
    ],
    [
      // "Não era esta" numa sessão que segue contando: a resposta pelo item chega depois de ela andar.
      'sessão segue contando',
      2,
      async (f, resp) => {
        const t = vago(f, 4, 12)
        if (!t) return null
        const id = await criarSessao(t, 'automatica')
        exigirDesfecho(await usar(pessoa, 'timesheet.nao_era_esta', { sessao_id: id, sugestao: SUGESTAO }), 200, '"não era esta" em sessão nova')
        const depois = f.sessoes.filter((x) => viva(x) && x.dia === t.dia && x.de >= t.ate).map((x) => x.de)
        const ate = Math.min(t.ate + r.um([4, 5, 6, 5 * (2 + r.ate(23))]), 18 * 60 + 30, ...depois)
        if (ate <= t.ate) return null
        await banco()`update sessao_trabalho set fim = ${iso(t.dia, ate)}, ao_vivo = true where id = ${id}`
        const g = await foto()
        const i = g.itens.find((x) => x.ref === id)!
        const como = r.sim(0.6) ? 'descartar' : 'confirmar'
        const s = await noItem(g, resp, i, como, como === 'descartar' ? {} : { sobreposicao: 'manter' })
        return `${i.dia} ${hm(i.de)}-${hm(i.ate)}, sessão até ${hm(ate)}, ${como} → ${s}`
      },
    ],
    [
      'contestar',
      2,
      async (f, resp) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        const motivo = r.um(['tempo', 'nao_era_trabalho'])
        const s = await naSessao(f, resp, x, x, 'contestar', { motivo, correcao: 'teste' })
        const aceita = r.sim(0.5)
        const d = s === 200 ? await usar(adm, 'timesheet.decidir_contestacao', { sessao_id: x.id, aceita, motivo_recusa: aceita ? undefined : 'fica como está' }) : null
        // Recusar e aceitar "não era trabalho" sempre entram; aceitar o resto pode esbarrar em hora já confirmada.
        if (d !== null && (!aceita || motivo === 'nao_era_trabalho')) exigirDesfecho(d, 200, 'a decisão do Gestor')
        if (d === 200) {
          if (aceita && motivo === 'nao_era_trabalho') descartouSessao(resp, f, x)
          else resp.sessoes.add(x.id)
        }
        return `${x.dia} ${hm(x.de)}-${hm(x.ate)} → ${s} ${aceita ? 'aceita' : 'recusada'} ${d}`
      },
    ],
    [
      'editar lançamento',
      2,
      async (antes, resp) => {
        let f = antes
        if (!f.sessoes.some((y) => viva(y) && y.origem === 'manual')) {
          const novo = vago(f, 4, 12)
          if (!novo) return null
          await usar(pessoa, 'timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: iso(novo.dia, novo.de), fim: iso(novo.dia, novo.ate) })
          f = await foto()
        }
        const x = r.um(f.sessoes.filter((y) => viva(y) && y.origem === 'manual'))
        if (!x) return null
        // Às vezes um ajuste de 5 minutos: no lançamento ele já invalida a leitura.
        const t = r.sim(0.4) && x.ate - x.de > 5 ? { dia: x.dia, de: x.de, ate: x.ate + (r.sim(0.5) ? 5 : -5) } : { ...faixa(), dia: x.dia }
        const s = await usar(pessoa, 'timesheet.lancamento.editar', { sessao_id: x.id, inicio: iso(t.dia, t.de), fim: iso(t.dia, t.ate), sobreposicao: 'manter' })
        if (s === 200) contar('lançamento editado')
        // Uma tela que ainda mostra o horário de antes responde pela sessão.
        if (s === 200 && r.sim(0.6)) {
          const g = await foto()
          const novo = g.sessoes.find((y) => y.id === x.id && viva(y))
          if (novo) await naSessao(g, resp, novo, x, r.um(['descartar', 'confirmar'] as const))
        }
        return `${x.dia} ${hm(x.de)}-${hm(x.ate)} para ${hm(t.de)}-${hm(t.ate)} → ${s}`
      },
    ],
    [
      'revisar anomalia',
      2,
      async (f, resp) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        await banco()`update sessao_trabalho set anomalia = ${banco().json({ tipo: 'sessao_longa', texto: 'teste' })} where id = ${x.id}`
        const revisao = r.um(['descartada', 'mantida', 'corrigida'])
        const s = await usar(adm, 'timesheet.revisar_anomalia', { sessao_id: x.id, revisao, motivo: 'teste' })
        if (revisao !== 'corrigida') exigirDesfecho(s, 200, `revisar anomalia (${revisao})`)
        if (s === 200 && revisao === 'descartada') descartouSessao(resp, f, x)
        return `${x.dia} ${hm(x.de)}-${hm(x.ate)} ${revisao} → ${s}`
      },
    ],
    [
      'prazo',
      1,
      async (f) => {
        const i = r.um(f.itens.filter(aberta))
        if (!i) return null
        await banco()`update item_confirmacao set situacao = 'expirado', expira_em = ${new Date(AGORA - 86_400_000 * 30).toISOString()} where id = ${i.id}`
        m.vencidos.push(i)
        return `${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)}`
      },
    ],
  ]
  const sacola = passos.flatMap(([nome, peso, f]) => Array.from({ length: peso }, () => [nome, f] as const))

  for (let p = 0; p < PASSOS; p++) {
    const [nome, passo] = r.um(sacola)
    const antes = await foto()
    const resposta = nada()
    const feito = await passo(antes, resposta)
    if (feito === null) continue
    trilha.push(`${p} ${nome}: ${feito}`)
    const respondida = await foto()
    conferirFechados(antes, respondida, resposta, `semente ${semente}, passo ${p}\n${trilha.join('\n')}\n`)
    // Às vezes várias coisas chegam antes da derivação; no fim, sempre se deriva.
    if (r.sim(0.3) && p < PASSOS - 1) continue
    // Às vezes um dia só; no último passo, os dois.
    const dias = p < PASSOS - 1 && r.sim(0.25) ? [r.um(DIAS)] : DIAS
    const horas = contadas(await foto())
    const semDerivar = await foto()
    await derivar(ESC, PESSOA, dias[0]!, dias.at(-1)!, AGORA)
    if (r.sim(0.2)) await derivar(ESC, PESSOA, dias[0]!, dias.at(-1)!, AGORA)
    const depois = await foto()
    trilha.push(`  derivou ${dias.map((d) => d.slice(8)).join(' e ')}: ${depois.itens.filter(aberta).map((i) => `${i.dia.slice(8)} ${i.tipo} ${hm(i.de)}-${hm(i.ate)}`).join(' | ')}`)
    const onde = `semente ${semente}, passo ${p}\n${trilha.join('\n')}\n`
    expect(contadas(depois), `${onde}: a derivação mudou hora confirmada`).toEqual(horas)
    conferirFechados(semDerivar, depois, nada(), onde)
    vistos.push(...depois.itens.filter(aberta))
    // Um dia derivado sem o outro: o que o outro mostra ainda é o de antes.
    conferir(m, depois, teto, onde, dias)
  }
}

describe('o invariante das perguntas, em ordens sorteadas', () => {
  it(
    `${RODADAS} rodadas a partir da semente ${SEMENTE}`,
    async () => {
      for (let i = 0; i < RODADAS; i++) await rodada(SEMENTE + i)
      // O sorteio passou por cada caminho (sem isso o teste poderia não testar nada).
      if (RODADAS < 30) return
      for (const nome of ['lancar', 'confirmar', 'confirmar_lote', 'marcar', 'descartar', 'contestar', 'decidir_contestacao', 'nao_era_esta', 'lancamento.editar', 'revisar_anomalia']) expect(feitos.get(`timesheet.${nome}`) ?? 0, nome).toBeGreaterThan(0)
      // Passo que só colhe recusa não testa nada: o que os defeitos abaixo atravessam precisa ter sido aceito.
      // Os mínimos valem para 60 rodadas (perto da metade do que o sorteio dá hoje) e acompanham o número delas.
      const minimos = { 'item em partes': 15, 'portal em parte': 6, 'recusa de tela velha': 7, 'recusa de sessão que andou': 20, 'pela sugestão': 14, 'lote de 2 ou mais': 7, 'lote com leitura velha': 4, 'lançamento editado': 17, 'pela sessão: confirmar': 12, 'pela sessão: descartar': 12, 'pela sessão: contestar': 9, 'recusa de horário que andou': 12, 'aceita com folga': 8, 'recusa de início que andou': 10, 'recusa a 6 minutos no fim': 3, 'pergunta aposentada pela edição': 10, 'resposta antiga depois da troca': 16, 'recusa de cliente ou atividade que mudou': 6 }
      for (const [nome, minimo] of Object.entries(minimos)) expect(feitos.get(nome) ?? 0, nome).toBeGreaterThanOrEqual(Math.floor((minimo * Math.min(RODADAS, 600)) / 60))
    },
    Math.max(600_000, RODADAS * 2_000),
  )
})

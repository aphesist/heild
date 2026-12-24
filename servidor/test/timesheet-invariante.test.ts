import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { derivar, sinais } from './timesheet-ajuda.ts'

/**
 * O invariante das perguntas, conferido minuto a minuto depois de cada derivação: o tempo de um dia
 * que já passou está contado em uma sessão, ou foi respondido pela pessoa (confirmado ou "não era
 * trabalho"), ou está debaixo de exatamente uma pergunta aberta. Vencer por recálculo não é resposta.
 *
 * A ordem de chegada é sorteada (sessões, pulsos atrasados, portal, lançamentos, confirmações,
 * correções, descartes de item e de sessão, contestações, prazo, derivações repetidas). O modelo não
 * usa nada do código da derivação: olha o banco antes e depois de cada passo.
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
  ref: boolean
}
interface Item extends Trecho {
  id: string
  tipo: string
  situacao: string
  ref: string | null
}

async function foto() {
  const s = await banco()`
    select id, origem, confianca, substituida_por, inicio, fim, to_char(inicio at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as dia
    from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = ${PESSOA} and (inicio at time zone 'America/Sao_Paulo')::date in ${banco()(DIAS)} order by inicio, id`
  const i = await banco()`
    select id, tipo, situacao, sessao_ref_id, dia::text as dia, inicio, fim, sugestao from item_confirmacao
    where escritorio_id = ${ESC} and usuario_id = ${PESSOA} and dia in ${banco()(DIAS)} order by inicio, id`
  return {
    sessoes: s.map((x): Sessao => ({ id: String(x.id), origem: String(x.origem), confianca: String(x.confianca), substituida_por: (x.substituida_por as string) ?? null, ref: false, dia: String(x.dia), de: minutoDe(String(x.dia), x.inicio), ate: minutoDe(String(x.dia), x.fim) })),
    itens: i.map((x): Item => ({ id: String(x.id), tipo: String(x.tipo), situacao: String(x.situacao), ref: (x.sessao_ref_id as string) ?? null, dia: String(x.dia), de: minutoDe(String(x.dia), x.inicio), ate: x.fim ? minutoDe(String(x.dia), x.fim) : minutoDe(String(x.dia), x.inicio) + Number((x.sugestao as { minutos?: number } | null)?.minutos ?? 15) })),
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
const contadas = (f: Foto) => DIAS.flatMap((d) => [...minutos(f.sessoes.filter(confirmada), d)].map((m) => `${d} ${m}`))

/** O que o modelo lembra: o que a pessoa respondeu, o que venceu no prazo e o que já foi perguntado. */
interface Memoria {
  respondidos: Trecho[]
  vencidos: Trecho[]
  perguntados: Set<string>
}

/** Uma resposta é o que um passo da pessoa mudou: item que saiu de aberto, sessão que ela descartou. */
function anotar(m: Memoria, antes: Foto, depois: Foto) {
  for (const i of depois.itens) {
    const era = antes.itens.find((x) => x.id === i.id)
    if (era && aberta(era) && (i.situacao === 'confirmado' || i.situacao === 'descartado')) m.respondidos.push(era)
  }
  for (const s of depois.sessoes) {
    const era = antes.sessoes.find((x) => x.id === s.id)
    if (era && viva(era) && s.substituida_por === 'descartada' && s.origem !== 'manual') m.respondidos.push(era)
  }
}

function conferir(m: Memoria, f: Foto, teto: number, onde: string) {
  for (const dia of DIAS) {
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
        const orfao = x < fim && !contado.has(x) && !respondido.has(x) && !vencido.has(x) && sob.get(x)?.tipo !== 'portal'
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

async function rodada(semente: number) {
  await limpar()
  const r = sorteio(semente)
  const teto = semente % 3 === 0 ? 3 : 8
  expect((await ferramenta(app, adm, 'timesheet.configurar', { itens_dia: teto })).status).toBe(200)
  const m: Memoria = { respondidos: [], vencidos: [], perguntados: new Set() }
  const trilha: string[] = []

  /** Um intervalo de 5 em 5 minutos, entre 07:30 e 18:30. */
  const faixa = (): Trecho => {
    const de = 7 * 60 + 30 + 5 * r.ate(120)
    return { dia: r.um(DIAS), de, ate: Math.min(de + 5 * (1 + r.ate(18)), 18 * 60 + 30) }
  }
  const parte = (t: Trecho) => ({ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'Apuração', inicio: iso(t.dia, t.de), fim: iso(t.dia, t.ate), setor_id: 'fiscal' })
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

  const passos: [string, number, (f: Foto) => Promise<string | null>][] = [
    [
      'sessao',
      4,
      async (f) => {
        const t = faixa()
        if (f.sessoes.some((s) => viva(s) && s.dia === t.dia && s.de < t.ate && t.de < s.ate)) return null
        await banco()`
          insert into sessao_trabalho (escritorio_id, id, ator_tipo, ator_id, usuario_dono_id, setor_id, cliente_id, rotulo, origem, inicio, fim, confianca)
          values (${ESC}, ${`ss-inv-${semente}-${trilha.length}`}, 'pessoa', ${PESSOA}, ${PESSOA}, 'fiscal', 'c5', 'teste', 'plataforma', ${iso(t.dia, t.de)}, ${iso(t.dia, t.ate)}, ${r.sim(0.3) ? 'estimada' : 'automatica'})`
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
      async (f) => {
        const i = r.um(f.itens.filter(aberta))
        if (!i) return null
        const t = pedaco(i)
        const s = await usar(pessoa, 'timesheet.confirmar', { item_id: i.id, partes: [parte(t)] })
        return `${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)} em ${hm(t.de)}-${hm(t.ate)} → ${s}`
      },
    ],
    [
      'descartar item',
      3,
      async (f) => {
        const i = r.um(f.itens.filter(aberta))
        if (!i) return null
        const antes = contadas(f)
        const s = await usar(pessoa, 'timesheet.descartar', { item_id: i.id })
        const depois = new Set(contadas(await foto()))
        expect(antes.filter((x) => !depois.has(x)), `semente ${semente}: descartar item apagou hora confirmada`).toEqual([])
        return `${i.tipo} ${i.dia} ${hm(i.de)}-${hm(i.ate)} → ${s}`
      },
    ],
    [
      'corrigir sessão',
      2,
      async (f) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        const t = r.sim(0.5) ? x : pedaco(x)
        const s = await usar(pessoa, 'timesheet.confirmar', r.sim(0.5) ? { sessao_id: x.id } : { sessao_id: x.id, partes: [parte(t)] })
        return `${x.dia} ${hm(x.de)}-${hm(x.ate)} → ${s}`
      },
    ],
    [
      'descartar sessão',
      2,
      async (f) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        const s = await usar(pessoa, 'timesheet.descartar', { sessao_id: x.id })
        return `${x.origem} ${x.dia} ${hm(x.de)}-${hm(x.ate)} → ${s}`
      },
    ],
    [
      'não era esta',
      1,
      async (f) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        const s = await usar(pessoa, 'timesheet.nao_era_esta', { sessao_id: x.id })
        return `${x.dia} ${hm(x.de)}-${hm(x.ate)} → ${s}`
      },
    ],
    [
      'contestar',
      2,
      async (f) => {
        const x = r.um(f.sessoes.filter(viva))
        if (!x) return null
        const s = await usar(pessoa, 'timesheet.contestar', { sessao_id: x.id, motivo: r.um(['tempo', 'nao_era_trabalho']), correcao: 'teste' })
        const aceita = r.sim(0.5)
        const d = s === 200 ? await usar(adm, 'timesheet.decidir_contestacao', { sessao_id: x.id, aceita, motivo_recusa: aceita ? undefined : 'fica como está' }) : null
        return `${x.dia} ${hm(x.de)}-${hm(x.ate)} → ${s} ${aceita ? 'aceita' : 'recusada'} ${d}`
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
    const feito = await passo(antes)
    if (feito === null) continue
    trilha.push(`${p} ${nome}: ${feito}`)
    anotar(m, antes, await foto())
    // Às vezes várias coisas chegam antes da derivação; no fim, sempre se deriva.
    if (r.sim(0.3) && p < PASSOS - 1) continue
    const horas = contadas(await foto())
    await derivar(ESC, PESSOA, DIAS[0], DIAS.at(-1)!, AGORA)
    if (r.sim(0.2)) await derivar(ESC, PESSOA, DIAS[0], DIAS.at(-1)!, AGORA)
    const depois = await foto()
    trilha.push(`  derivou: ${depois.itens.filter(aberta).map((i) => `${i.dia.slice(8)} ${i.tipo} ${hm(i.de)}-${hm(i.ate)}`).join(' | ')}`)
    const onde = `semente ${semente}, passo ${p}\n${trilha.join('\n')}\n`
    expect(contadas(depois), `${onde}: a derivação mudou hora confirmada`).toEqual(horas)
    conferir(m, depois, teto, onde)
  }
}

describe('o invariante das perguntas, em ordens sorteadas', () => {
  it(
    `${RODADAS} rodadas a partir da semente ${SEMENTE}`,
    async () => {
      for (let i = 0; i < RODADAS; i++) await rodada(SEMENTE + i)
      // O sorteio passou por cada caminho (sem isso o teste poderia não testar nada).
      if (RODADAS >= 30) for (const nome of ['lancar', 'confirmar', 'descartar', 'contestar', 'decidir_contestacao', 'nao_era_esta']) expect(feitos.get(`timesheet.${nome}`) ?? 0, nome).toBeGreaterThan(0)
    },
    Math.max(600_000, RODADAS * 2_000),
  )
})

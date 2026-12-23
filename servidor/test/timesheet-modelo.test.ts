import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { derivar, sinais } from './timesheet-ajuda.ts'

/**
 * Sequências sorteadas de lançar, editar (e mover), descartar, confirmar, contestar, decidir (com
 * `ajuste`), parar cronômetro e derivar, conferidas passo a passo contra um modelo de quartos de
 * hora. O modelo só conhece as regras de quem conta: não usa nada do código do servidor.
 *
 * A semente é fixa. Para repetir uma falha: `SEMENTE_MODELO=<n> RODADAS_MODELO=1`.
 */

// Milhares de chamadas em um minuto, de uma pessoa só: o limite por minuto não é o assunto daqui.
const limiteAntes = vi.hoisted(() => {
  const antes = process.env.HEILD_LIMITE_EQUIPE
  process.env.HEILD_LIMITE_EQUIPE = '1000000'
  return antes
})

const ESC = 'esc-andrade'
const DONO = 'u7'
const QUARTOS = 28 // das 0h às 7h
const QUARTO = 15 * 60_000
const SEMENTE = Number(process.env.SEMENTE_MODELO ?? 20261223)
const RODADAS = Number(process.env.RODADAS_MODELO ?? 200)
const PASSOS = 9

const app = api()
let adm: string
let rafael: string
let dia: string
let zero: number
/** A ponta da cadeia de eventos antes destes testes (pode ainda não haver cadeia): os daqui saem no fim. */
let elo: { seq: string; hash: Buffer } | undefined

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: DONO })
  ;[elo] = await banco()<{ seq: string; hash: Buffer }[]>`select seq, hash from cadeia_evento where escritorio_id = ${ESC}`
  // Um dia recente em que a pessoa não tem nada: tudo o que houver nele é daqui.
  const hoje = new Date()
  for (let atras = 9; atras < 40; atras++) {
    const d = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate() - atras)).toISOString().slice(0, 10)
    const de = Date.parse(`${d}T00:00:00-03:00`)
    const [n] = await banco()`select count(*)::int as n from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = ${DONO} and inicio >= ${new Date(de - 86_400_000).toISOString()} and inicio < ${new Date(de + 86_400_000).toISOString()}`
    if (n.n === 0) {
      dia = d
      zero = de
      break
    }
  }
  expect(dia).toBeTruthy()
})

/** Sem sobras: os outros arquivos dividem o banco. */
async function limpar() {
  const de = new Date(zero - 86_400_000).toISOString()
  const ate = new Date(zero + 86_400_000).toISOString()
  await banco().begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    await tx`delete from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = ${DONO} and inicio >= ${de} and inicio < ${ate}`
    await tx`delete from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = ${DONO} and origem = 'manual' and ao_vivo`
    await tx`delete from item_confirmacao where escritorio_id = ${ESC} and usuario_id = ${DONO} and dia = ${dia}`
    await tx`delete from atividade_pulso where escritorio_id = ${ESC} and usuario_id = ${DONO} and em >= ${de} and em < ${ate}`
    await tx`delete from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = ${DONO}`
  })
}

afterAll(async () => {
  vi.useRealTimers()
  if (zero) await limpar()
  // Um arquivo por vez: o que veio depois da ponta é daqui. A cadeia volta inteira e verificável.
  await banco().begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    await tx`delete from evento where escritorio_id = ${ESC} and seq > ${elo?.seq ?? 0}`
    if (elo) await tx`update cadeia_evento set seq = ${elo.seq}, hash = ${elo.hash} where escritorio_id = ${ESC}`
    else await tx`delete from cadeia_evento where escritorio_id = ${ESC}`
  })
  if (limiteAntes === undefined) delete process.env.HEILD_LIMITE_EQUIPE
  else process.env.HEILD_LIMITE_EQUIPE = limiteAntes
  await app.close()
})

function sorteio(semente: number) {
  let a = semente >>> 0
  const proximo = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const inteiro = (de: number, ate: number) => de + Math.floor(proximo() * (ate - de + 1))
  const um = <T>(lista: readonly T[]) => lista[inteiro(0, lista.length - 1)]
  return { inteiro, um }
}
type Sorteio = ReturnType<typeof sorteio>

const hora = (q: number) => new Date(zero + q * QUARTO).toISOString()
const faixa = (de: number, ate: number) => Array.from({ length: ate - de }, (_, i) => de + i)

interface Viva {
  id: string
  quartos: number[]
  confianca: string
  origem: string
  status: string | null
  motivo: string | null
  pedido: { inicio?: string; fim?: string } | null
}

/** O que está debaixo do que conta em cada quarto: captura coberta, ou o trecho que era do cronômetro. */
type Camada = 'capturada' | { cronometro: string }

interface Modelo {
  contam: Set<number>
  pilha: Camada[][]
  /** De que cronômetro é o que conta em cada quarto. */
  marca: (string | null)[]
  cronometros: Map<string, { de: number; ate: number; teve: boolean }>
}

async function ler(): Promise<Viva[]> {
  const linhas = await banco()`select id, inicio, fim, confianca, origem, contestacao from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = ${DONO} and substituida_por is null and inicio >= ${hora(0)} and inicio < ${hora(QUARTOS)} order by inicio, id`
  return linhas.map((s) => {
    const de = (Date.parse(s.inicio as string) - zero) / QUARTO
    const ate = (Date.parse(s.fim as string) - zero) / QUARTO
    expect([Number.isInteger(de), Number.isInteger(ate)], `${String(s.inicio)}–${String(s.fim)}`).toEqual([true, true])
    const c = s.contestacao as { status?: string; motivo?: string; correcao_dados?: Viva['pedido'] } | null
    return { id: String(s.id), quartos: faixa(de, ate), confianca: String(s.confianca), origem: String(s.origem), status: c?.status ?? null, motivo: c?.motivo ?? null, pedido: c?.correcao_dados ?? null }
  })
}

const contados = (vivas: Viva[]) => vivas.filter((v) => v.confianca !== 'estimada').flatMap((v) => v.quartos).sort((a, b) => a - b)
const ordenado = (s: Set<number>) => [...s].sort((a, b) => a - b)
const intocavel = (v: Viva) => v.status === 'pendente' || v.status === 'recusada'
const capturada = (v: Viva) => v.origem !== 'manual' && v.origem !== 'confirmacao' && v.confianca !== 'confirmada'

/**
 * Uma escrita que deu certo, no modelo: `novos` passam a contar; `antigos` deixam de contar o que
 * ficou fora de `novos`; quem cruza é trocado inteiro ("substituir") ou fica por baixo ("manter").
 */
function aplicar(m: Modelo, x: { novos?: number[]; antigos?: number[]; cruzam?: Viva[]; escolha?: string; cronometro?: string | null }) {
  const novos = new Set(x.novos ?? [])
  const soltos = new Set((x.antigos ?? []).filter((q) => !novos.has(q)))
  for (const c of x.cruzam ?? []) {
    if (x.escolha === 'substituir') c.quartos.filter((q) => !novos.has(q)).forEach((q) => soltos.add(q))
    else {
      expect(capturada(c), `só captura fica por baixo (${c.origem}, ${c.confianca})`).toBe(true)
      c.quartos.filter((q) => novos.has(q)).forEach((q) => m.pilha[q].push('capturada'))
    }
  }
  for (const q of soltos) {
    m.contam.delete(q)
    m.marca[q] = null
  }
  for (const q of novos) {
    m.contam.add(q)
    m.marca[q] = x.cronometro ?? null
  }
  // O cronômetro cujo último pedaço saiu não volta mais.
  for (const [id, k] of m.cronometros) {
    const vivo = m.marca.slice(k.de, k.ate).includes(id)
    if (vivo) k.teve = true
    else if (k.teve) m.pilha.forEach((p, q) => (m.pilha[q] = p.filter((c) => c === 'capturada' || c.cronometro !== id)))
  }
  for (const q of soltos) {
    const volta = m.pilha[q].pop()
    if (!volta) continue
    m.contam.add(q)
    if (volta !== 'capturada') {
      m.marca[q] = volta.cronometro
      m.cronometros.get(volta.cronometro)!.teve = true
    }
  }
}

/** Sorteia um passo, executa e, se deu certo, leva ao modelo. Devolve o que fez, para a mensagem de falha. */
async function passo(s: Sorteio, m: Modelo, vivas: Viva[]): Promise<string> {
  const intervalo = () => {
    const de = s.inteiro(0, QUARTOS - 1)
    return [de, Math.min(QUARTOS, de + s.inteiro(1, 8))] as const
  }
  const escolha = () => s.um([undefined, 'manter', 'substituir', 'substituir', 'manter'])
  const chamar = async (token: string, nome: string, corpo: Record<string, unknown>) => {
    const r = await ferramenta(app, token, nome, corpo)
    // Recusa por regra é normal numa sequência sorteada; conflito ou erro interno, nunca.
    expect([200, 400, 403, 404, 422], `${nome} ${JSON.stringify(corpo)} → ${JSON.stringify(r.corpo)}`).toContain(r.status)
    return r.status === 200 ? r : null
  }
  const relato = (nome: string, r: unknown, corpo: unknown) => `${nome} ${JSON.stringify(corpo)} ${r ? 'ok' : 'recusado'}`
  const cruzam = (novos: number[], menos?: string) => vivas.filter((v) => v.id !== menos && v.quartos.some((q) => novos.includes(q)))

  const pendentes = vivas.filter((v) => v.status === 'pendente')
  const recusadas = vivas.filter((v) => v.status === 'recusada')
  const manuais = vivas.filter((v) => !capturada(v))
  const capturadas = vivas.filter((v) => capturada(v) && !v.status)
  const semDisputa = vivas.filter((v) => !v.status)
  const doCronometro = vivas.filter((v) => v.quartos.some((q) => m.marca[q]))

  const opcoes = ['lancar', 'lancar', 'cronometro', 'derivar']
  if (vivas.length) opcoes.push('descartar', 'descartar')
  if (manuais.length) opcoes.push('editar', 'editar')
  if (capturadas.length) opcoes.push('confirmar')
  if (semDisputa.length) opcoes.push('contestar', 'contestar')
  if (pendentes.length) opcoes.push('decidir', 'decidir', 'decidir', 'cronometro', 'cronometro')
  if (recusadas.length) opcoes.push('ajustar')
  if (doCronometro.length) opcoes.push('descartar_cronometro', 'descartar_cronometro', 'mexer_cronometro')
  const op = s.um(opcoes)

  if (op === 'lancar') {
    const [de, ate] = intervalo()
    const corpo = { cliente_id: s.um(['c3', 'c5']), inicio: hora(de), fim: hora(ate), sobreposicao: escolha() }
    const r = await chamar(rafael, 'timesheet.lancar', corpo)
    const novos = faixa(de, ate)
    if (r) aplicar(m, { novos, cruzam: cruzam(novos), escolha: corpo.sobreposicao })
    return relato(op, r, { de, ate, escolha: corpo.sobreposicao })
  }
  if (op === 'editar' || op === 'mexer_cronometro') {
    const v = s.um(op === 'editar' ? manuais : doCronometro)
    const [de, ate] = intervalo()
    const so_cliente = s.inteiro(0, 3) === 0
    const corpo = { sessao_id: v.id, ...(so_cliente ? { cliente_id: s.um(['c3', 'c5']) } : { inicio: hora(de), fim: hora(ate) }), sobreposicao: escolha() }
    const r = await chamar(rafael, 'timesheet.lancamento.editar', corpo)
    const novos = so_cliente ? v.quartos : faixa(de, ate)
    if (r) aplicar(m, { novos, antigos: v.quartos, cruzam: cruzam(novos, v.id), escolha: corpo.sobreposicao, cronometro: m.marca[v.quartos[0]] })
    return relato(op, r, { quartos: [v.quartos[0], v.quartos.at(-1)! + 1], para: so_cliente ? 'cliente' : [de, ate], escolha: corpo.sobreposicao })
  }
  if (op === 'descartar' || op === 'descartar_cronometro') {
    const v = s.um(op === 'descartar' ? vivas : doCronometro)
    const r = await chamar(rafael, 'timesheet.descartar', { sessao_id: v.id })
    if (r) aplicar(m, { antigos: v.quartos })
    return relato(op, r, { quartos: [v.quartos[0], v.quartos.at(-1)! + 1] })
  }
  if (op === 'confirmar') {
    const v = s.um(capturadas)
    const r = await chamar(rafael, 'timesheet.confirmar', { sessao_id: v.id })
    return relato(op, r, { quartos: [v.quartos[0], v.quartos.at(-1)! + 1] })
  }
  if (op === 'contestar') {
    const v = s.um(semDisputa)
    const motivo = s.um(['nao_era_trabalho', 'nao_era_trabalho', 'tempo'])
    // O pedido de horário encolhe ou estica em um ou dois quartos.
    const de = Math.max(0, v.quartos[0] + s.um([-1, 0, 0, 1]))
    const ate = Math.min(QUARTOS, v.quartos.at(-1)! + 1 + s.um([-1, 0, 1, 2]))
    const corpo = { sessao_id: v.id, motivo, correcao: 'não foi assim', ...(motivo === 'tempo' && ate > de ? { correcao_dados: { inicio: hora(de), fim: hora(ate) } } : {}) }
    const r = await chamar(rafael, 'timesheet.contestar', corpo)
    return relato(op, r, { quartos: [v.quartos[0], v.quartos.at(-1)! + 1], motivo, pedido: corpo.correcao_dados ? [de, ate] : null })
  }
  if (op === 'decidir') {
    const v = s.um(pendentes)
    const aceita = s.inteiro(0, 2) > 0
    const r = await chamar(adm, 'timesheet.decidir_contestacao', { sessao_id: v.id, aceita, motivo_recusa: aceita ? undefined : 'os sinais mostram' })
    if (r && aceita) {
      if (v.motivo === 'nao_era_trabalho') aplicar(m, { antigos: v.quartos })
      else {
        const q = (t: string | undefined, padrao: number) => (t ? (Date.parse(t) - zero) / QUARTO : padrao)
        const novos = faixa(q(v.pedido?.inicio, v.quartos[0]), q(v.pedido?.fim, v.quartos.at(-1)! + 1))
        expect(cruzam(novos, v.id), 'aceitar não passa por cima de outro tempo').toEqual([])
        aplicar(m, { novos, antigos: v.quartos, cronometro: m.marca[v.quartos[0]] })
      }
    }
    return relato(op, r, { quartos: [v.quartos[0], v.quartos.at(-1)! + 1], aceita })
  }
  if (op === 'ajustar') {
    const v = s.um(recusadas)
    const [de, ate] = intervalo()
    const so_cliente = s.inteiro(0, 2) === 0
    const ajuste = so_cliente ? { cliente_id: s.um(['c3', 'c5']) } : { inicio: hora(de), fim: hora(ate) }
    const r = await chamar(adm, 'timesheet.decidir_contestacao', { sessao_id: v.id, aceita: true, ajuste })
    const novos = so_cliente ? v.quartos : faixa(de, ate)
    if (r) {
      expect(cruzam(novos, v.id), 'o ajuste não passa por cima de outro tempo').toEqual([])
      aplicar(m, { novos, antigos: v.quartos, cronometro: m.marca[v.quartos[0]] })
    }
    return relato(op, r, { quartos: [v.quartos[0], v.quartos.at(-1)! + 1], para: so_cliente ? 'cliente' : [de, ate] })
  }
  if (op === 'derivar') {
    await derivar(ESC, DONO, dia, dia)
    return 'derivar'
  }
  // Cronômetro: ligado agora, com o começo levado para o dia do teste, e parado com o relógio nele.
  // Metade das vezes por cima de uma disputa, para o trecho dela ficar anotado.
  const alvo = pendentes.length && s.inteiro(0, 1) ? s.um(pendentes) : null
  const de = alvo ? Math.max(0, alvo.quartos[0] - s.inteiro(0, 3)) : s.inteiro(0, QUARTOS - 2)
  const ate = alvo ? Math.min(QUARTOS, alvo.quartos.at(-1)! + 1 + s.inteiro(0, 3)) : Math.min(QUARTOS, de + s.inteiro(1, 10))
  const ligado = await chamar(rafael, 'timesheet.lancar', { cliente_id: 'c5', cronometro: true })
  if (!ligado) return 'cronômetro recusado'
  const id = ligado.corpo.linhas.sessao_trabalho[0].id as string
  await banco()`update sessao_trabalho set inicio = ${hora(de)}, fim = ${hora(de)} where escritorio_id = ${ESC} and id = ${id}`
  const sobreposicao = escolha()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(zero + ate * QUARTO)
  let r: Awaited<ReturnType<typeof chamar>>
  try {
    r = await chamar(rafael, 'timesheet.cronometro.parar', { sessao_id: id, sobreposicao })
  } finally {
    vi.useRealTimers()
  }
  if (!r) await banco()`delete from sessao_trabalho where escritorio_id = ${ESC} and id = ${id}`
  else {
    // A ordem das camadas é a do relógio: o corte feito com o relógio falso volta para a hora de verdade.
    const falso = new Date(zero + ate * QUARTO).toISOString()
    await banco()`update sessao_trabalho set extras = jsonb_set(extras, '{cortes}',
        (select jsonb_agg(case when c ->> 'em' = ${falso} then jsonb_set(c, '{em}', to_jsonb(${new Date().toISOString()}::text)) else c end) from jsonb_array_elements(extras -> 'cortes') c))
      where escritorio_id = ${ESC} and usuario_dono_id = ${DONO} and extras -> 'cortes' @> ${banco().json([{ em: falso }])}`
    const disputados = new Set(vivas.filter(intocavel).flatMap((v) => v.quartos))
    const novos = faixa(de, ate).filter((q) => !disputados.has(q))
    faixa(de, ate).filter((q) => disputados.has(q)).forEach((q) => m.pilha[q].push({ cronometro: id }))
    m.cronometros.set(id, { de, ate, teve: false })
    aplicar(m, { novos, cruzam: cruzam(novos), escolha: sobreposicao, cronometro: id })
  }
  return relato('cronômetro', r, { de, ate, escolha: sobreposicao })
}

describe('o tempo que conta, contra um modelo de quartos de hora', () => {
  it(
    `${RODADAS} sequências sorteadas`,
    async () => {
      let feitos = 0
      for (let rodada = 0; rodada < RODADAS; rodada++) {
        const semente = SEMENTE + rodada
        const s = sorteio(semente)
        const passos: string[] = []
        try {
          await limpar()
          // Uma ou duas capturas, vindas de sinais de verdade (a derivação as refaz do mesmo jeito).
          const primeira = s.inteiro(0, 6)
          const blocos = [[primeira, primeira + s.inteiro(4, 10)]]
          if (s.inteiro(0, 1)) {
            const de = blocos[0][1] + s.inteiro(3, 5)
            blocos.push([de, Math.min(QUARTOS, de + s.inteiro(2, 8))])
          }
          // Um sinal a cada dois minutos e um no fim, para a captura terminar no quarto exato.
          for (const [de, ate] of blocos)
            for (const [a, b] of [[de, ate], [ate, ate]]) await sinais(ESC, DONO, hora(a), hora(b), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
          await derivar(ESC, DONO, dia, dia)
          const inicio = blocos.flatMap(([de, ate]) => faixa(de, ate))
          const m: Modelo = { contam: new Set(inicio), pilha: Array.from({ length: QUARTOS }, () => []), marca: Array(QUARTOS).fill(null), cronometros: new Map() }
          let vivas = await ler()
          expect(contados(vivas), 'a captura do começo').toEqual(inicio)
          for (let i = 0; i < PASSOS; i++) {
            passos.push(await passo(s, m, vivas))
            vivas = await ler()
            // A lista (com repetidos) contra o conjunto: o total do dia e a falta de sobreposição juntos.
            expect(contados(vivas)).toEqual(ordenado(m.contam))
            feitos++
          }
        } catch (erro) {
          throw new Error(`SEMENTE_MODELO=${semente} RODADAS_MODELO=1\n${passos.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n${(erro as Error).message}`, { cause: erro })
        }
      }
      expect(feitos).toBe(RODADAS * PASSOS)
    },
    600_000,
  )
})

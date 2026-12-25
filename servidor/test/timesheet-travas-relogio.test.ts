import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HOJE_TS } from '@heild/dominio'
import { derivarPendentes, limparTimesheet, travarPessoa } from '@heild/timesheet'
import { api, banco, entrar, ferramenta, operacao, type Chamada } from './ajuda.ts'
import { doLote, sinais } from './timesheet-ajuda.ts'
import { noEscritorio, sqlApi, type Tx } from '../src/banco/pg.ts'
import { gravarEventos } from '../src/executor/cadeia.ts'

/**
 * Uma ordem de travas só (BE-E7A): mês em fechamento, pessoa, linhas dela, cadeia do escritório e,
 * no commit, a marca do dia. A derivação do relógio pega a marca antes das linhas, sob a trava da
 * pessoa. Aqui o relógio de verdade roda contra quem escreve, nas duas ordens, sem 40P01.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string // u1, Administrador
let rafael: string // u7, fiscal

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
})
afterAll(() => app.close())

// Perto de hoje: dia antigo demais não se deriva.
const FUSO = 'America/Sao_Paulo'
const diaDe = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(ms)
const DIA = diaDe(Date.now() - 3 * 86_400_000)
const h = (hora: string) => `${DIA}T${hora}:00-03:00`
const ok = (r: { status: number; corpo: unknown }) => expect(r.status, JSON.stringify(r.corpo)).toBe(200)

/** Cada chamada usa uma faixa própria de 10 minutos, para não cruzar as outras. */
let faixa = 0
const proximaFaixa = () => {
  const m = 12 * 60 + 15 * faixa++
  const hhmm = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
  return { inicio: h(hhmm(m)), fim: h(hhmm(m + 10)) }
}

const esperando = async (quantos: number): Promise<string[]> => {
  let w: { locktype: string }[] = []
  for (let i = 0; i < 200 && w.length < quantos; i++) {
    w = await banco()`
      select l.locktype from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where not l.granted and a.datname = current_database() order by l.waitstart`
    if (w.length < quantos) await new Promise((r) => setTimeout(r, 25))
  }
  return w.map((x) => (x.locktype === 'advisory' ? 'pessoa' : 'outra'))
}

/** Uma transação de fora segura uma trava até `soltar()`, para parar alguém no meio do caminho. */
async function segurar(travar: (tx: Tx) => PromiseLike<unknown>) {
  let soltar!: () => void
  let pronta!: () => void
  const livre = new Promise<void>((r) => (soltar = r))
  const ficou = new Promise<void>((r) => (pronta = r))
  const fim = banco().begin(async (tx) => {
    await travar(tx as unknown as Tx)
    pronta()
    await livre
  })
  await ficou
  return async () => {
    soltar()
    await fim
  }
}

/** A fila fica só com a pessoa do caso: o relógio atende uma de cada vez, e entrar já marca o dia. */
async function marcar(usuarioId: string, dia = DIA) {
  await banco()`delete from derivacao_pendente where escritorio_id = ${ESC}`
  await banco()`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, ${usuarioId}, ${dia})`
}
const comoSistema = <T>(fazer: (tx: Tx) => Promise<T>) => noEscritorio(sqlApi(), { sub: 'sistema:timesheet', escritorio_id: ESC }, fazer)
const relogio = () => derivarPendentes((_esc, fazer) => comoSistema(fazer), ESC)

async function itens(quantos: number) {
  const ids: string[] = []
  for (let i = 0; i < quantos; i++) {
    const { inicio, fim } = proximaFaixa()
    const id = `ic-relogio-${faixa}`
    await banco()`insert into item_confirmacao ${banco()({ escritorio_id: ESC, id, usuario_id: 'u7', setor_id: 'fiscal', dia: DIA, inicio, fim, tipo: 'buraco', texto: 'Intervalo sem registro', pista: 'teste', sugestao: banco().json({ cliente_id: 'c3', atividade_id: 'FIS-010', tarefa_id: null }), situacao: 'marcado', expira_em: new Date(Date.now() + 7 * 86_400_000).toISOString() } as never)}`
    ids.push(id)
  }
  return ids
}
const confirmados = async (ids: string[]) => (await banco()`select count(*)::int as n from item_confirmacao where id in ${banco()(ids)} and situacao = 'confirmado'`)[0].n

/** O que escreve: devolve o pedido (para disparar) e a conferência do que ficou gravado. */
const escritas: [string, () => Promise<{ pedir: () => Promise<Chamada>; conferir: () => Promise<void> }>][] = [
  [
    'confirmação em lote (timesheet.confirmar_lote)',
    async () => {
      const ids = await itens(2)
      const lote = await doLote(ids)
      return { pedir: () => ferramenta(app, rafael, 'timesheet.confirmar_lote', lote), conferir: async () => expect(await confirmados(ids)).toBe(2) }
    },
  ],
  [
    'confirmação em lote pela operação genérica (itensConfirmacao.confirmarLote)',
    async () => {
      const ids = await itens(2)
      const { periodos } = await doLote(ids)
      return { pedir: () => operacao(app, rafael, { tipo: 'operacao', operacao: 'itensConfirmacao.confirmarLote', argumentos: [ids, { periodos }], ids: [] }), conferir: async () => expect(await confirmados(ids)).toBe(2) }
    },
  ],
  [
    'lançamento manual (timesheet.lancar)',
    async () => {
      const faixaDele = proximaFaixa()
      return {
        pedir: () => ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c3', atividade_id: 'FIS-010', ...faixaDele }),
        conferir: async () => expect((await banco()`select count(*)::int as n from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and origem = 'manual' and inicio = ${faixaDele.inicio}`)[0].n).toBe(1),
      }
    },
  ],
]

describe('o relógio contra quem escreve, nas duas ordens', () => {
  beforeAll(async () => {
    // Trabalho medido no dia: a derivação tem sessão para gravar e linhas para travar.
    await sinais(ESC, 'u7', h('05:00'), h('05:40'), { naHora: true, tela: 'painel/tarefas' })
  })

  it.each(escritas)('o relógio começa primeiro: %s', async (_nome, preparar) => {
    const escrita = await preparar()
    await marcar('u7')
    // O relógio para na leitura dos sinais, já com a pessoa e a marca do dia.
    const soltar = await segurar((tx) => tx`lock table atividade_pulso in access exclusive mode`)
    const derivacao = relogio()
    await esperando(1)
    const pedido = escrita.pedir()
    const espera = await esperando(2)
    await soltar()
    await derivacao
    ok(await pedido)
    expect(espera).toContain('pessoa')
    await escrita.conferir()
  })

  it.each(escritas)('a escrita começa primeiro: %s', async (_nome, preparar) => {
    const escrita = await preparar()
    await marcar('u7')
    // A escrita para na cadeia, já com tudo o que ela trava nas linhas dela.
    const soltar = await segurar((tx) => tx`select 1 from cadeia_evento where escritorio_id = ${ESC} for update`)
    const pedido = escrita.pedir()
    await esperando(1)
    const derivacao = relogio()
    const espera = await esperando(2)
    await soltar()
    ok(await pedido)
    await derivacao
    expect(espera).toContain('pessoa')
    await escrita.conferir()
  })
})

/** Quem grava um evento qualquer da pessoa: trava a cadeia e o gatilho do evento marca o dia. */
async function comEventoNoMeio(usuarioId: string, pedir: () => Promise<Chamada>) {
  let pedido!: Promise<Chamada>
  await noEscritorio(sqlApi(), { sub: usuarioId, escritorio_id: ESC }, async (tx) => {
    await tx`select 1 from cadeia_evento where escritorio_id = ${ESC} for update`
    pedido = pedir()
    await esperando(1)
    const linha = { id: `ev-travas-${++faixa}`, criado_em: h('08:00'), atualizado_em: h('08:00'), ator_tipo: 'pessoa', ator_id: usuarioId, usuario_dono_id: usuarioId, nome: 'tarefa.iniciar', ferramenta: 'tarefa.iniciar', nivel: 'executar', resultado: 'ok', origem: 'tela', texto: 'teste', visivel_na_linha_do_tempo: false }
    await gravarEventos(tx, ESC, [linha as never], { sessao_auth_id: null, idempotencia_chave: null }, { manterHora: true })
  })
  return pedido
}

describe('a marca do dia contra a cadeia do escritório', () => {
  it('lançamento manual enquanto outra ação da pessoa grava o evento dela', async () => {
    ok(await comEventoNoMeio('u7', () => ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c3', atividade_id: 'FIS-010', ...proximaFaixa() })))
  })

  it('reconstrução do escritório enquanto outra ação de uma pessoa grava o evento dela', async () => {
    await sinais(ESC, 'u3', h('05:00'), h('05:20'), { naHora: true, tela: 'painel/tarefas' })
    ok(await comEventoNoMeio('u3', () => ferramenta(app, adm, 'timesheet.reconstruir', { de: DIA, ate: DIA })))
  })
})

/** Uma escrita já com a pessoa e uma linha; a outra ponta é disparada e depois pede a segunda linha. */
async function comAPessoaEscrevendo<T>(usuarioId: string, primeira: (tx: Tx) => PromiseLike<unknown>, segunda: (tx: Tx) => PromiseLike<unknown>, outraPonta: () => Promise<T>) {
  let promessa!: Promise<T>
  let espera: string[] = []
  await noEscritorio(sqlApi(), { sub: usuarioId, escritorio_id: ESC }, async (tx) => {
    await travarPessoa(tx, usuarioId)
    await primeira(tx)
    promessa = outraPonta()
    promessa.catch(() => {})
    espera = await esperando(1)
    await segunda(tx)
  })
  return { espera, resultado: await promessa }
}

describe('a marca do dia que não entra no commit', () => {
  it('desfaz a escrita inteira, e a pessoa lê que é para tentar de novo', async () => {
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC}`
    const faixaDele = proximaFaixa()
    const gravadas = async () => (await banco()`select count(*)::int as n from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and inicio = ${faixaDele.inicio}`)[0].n
    const pedir = () => ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c3', atividade_id: 'FIS-010', ...faixaDele })
    // Outra transação segura a mesma marca sem fechar: o commit espera por ela até o prazo da trava.
    const soltar = await segurar((tx) => tx`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, 'u7', ${DIA})`)
    const recusada = await pedir()
    await soltar()
    expect([recusada.status, recusada.corpo.codigo], JSON.stringify(recusada.corpo)).toEqual([503, 'SERVICO_INDISPONIVEL'])
    expect(recusada.corpo.mensagem).toContain('tente de novo')
    expect(await gravadas()).toBe(0)
    ok(await pedir())
    expect(await gravadas()).toBe(1)
  })
})

describe('quem mexe em linhas de várias pessoas também trava a pessoa antes', () => {
  it('a limpeza do relógio, ao vencer itens', async () => {
    for (const [id, de, ate] of [['ic-vence-1', '06:00', '06:10'], ['ic-vence-2', '06:10', '06:20']])
      await banco()`insert into item_confirmacao ${banco()({ escritorio_id: ESC, id, usuario_id: 'u7', setor_id: 'fiscal', dia: DIA, inicio: h(de), fim: h(ate), tipo: 'buraco', texto: 'Intervalo', pista: 'teste', situacao: 'pendente', expira_em: new Date(Date.parse(`${HOJE_TS}T00:00:00Z`) - 86_400_000).toISOString() } as never)}`
    const travar = (id: string) => (tx: Tx) => tx`select id from item_confirmacao where id = ${id} for update`
    const r = await comAPessoaEscrevendo('u7', travar('ic-vence-2'), travar('ic-vence-1'), () => comoSistema((tx) => limparTimesheet(tx)))
    expect(r.espera).toContain('pessoa')
    expect(r.resultado.expirados).toBeGreaterThanOrEqual(2)
  })

  it('o fechamento do mês, ao encerrar o cronômetro de conta desativada', async () => {
    const mesPassado = diaDe(Date.parse(`${diaDe(Date.now()).slice(0, 7)}-01T12:00:00-03:00`) - 86_400_000)
    await banco()`insert into sessao_trabalho ${banco()({ escritorio_id: ESC, id: 'ss-esquecida', ator_tipo: 'pessoa', ator_id: 'u9', usuario_dono_id: 'u9', setor_id: 'fiscal', rotulo: 'Cronômetro esquecido', origem: 'manual', inicio: `${mesPassado}T10:00:00-03:00`, fim: `${mesPassado}T10:01:00-03:00`, confianca: 'confirmada', pacote: 'contabil', ao_vivo: true } as never)}`
    await banco()`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u9'`
    const r = await comAPessoaEscrevendo(
      'u9',
      (tx) => tx`select id from sessao_trabalho where id = 'ss-esquecida' for update`,
      (tx) => tx`update sessao_trabalho set rotulo = 'Cronômetro revisto' where id = 'ss-esquecida'`,
      () => ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: mesPassado.slice(0, 7), sem_estimadas: true }),
    )
    expect(r.espera).toContain('pessoa')
    expect([200, 422]).toContain(r.resultado.status)
  })

  it('o sinal de presença, que marca o dia', async () => {
    const r = await comAPessoaEscrevendo('u7', (tx) => tx`select 1`, (tx) => tx`select 1`, () => ferramenta(app, rafael, 'atividade.pulso', { tela: 'painel/tarefas' }, { chave: null }))
    expect(r.espera).toContain('pessoa')
    ok(r.resultado)
  })
})

/** Os dois que travam várias pessoas, marcas e a cadeia: sem 40P01 nas duas ordens. */
describe('a reconstrução do escritório contra quem também trava várias pessoas', () => {
  const mes = diaDe(Date.parse(`${diaDe(Date.now()).slice(0, 7)}-01T12:00:00-03:00`) - 86_400_000).slice(0, 7)
  const DIA_DO_MES = `${mes}-15`
  const VESPERA = diaDe(Date.now() - 4 * 86_400_000)
  const em = (dia: string, hora: string) => `${dia}T${hora}:00-03:00`
  const reabrir = () => banco()`delete from fechamento_timesheet where escritorio_id = ${ESC}`
  const reconstruir = (de: string, ate: string) => ferramenta(app, adm, 'timesheet.reconstruir', { de, ate })
  const fechar = () => ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: mes, sem_estimadas: true })
  const segurarCadeia = () => segurar((tx) => tx`select 1 from cadeia_evento where escritorio_id = ${ESC} for update`)

  describe('o fechamento do mês', () => {
    beforeAll(async () => {
      await sinais(ESC, 'u3', em(DIA_DO_MES, '09:00'), em(DIA_DO_MES, '09:20'), { naHora: true, tela: 'painel/tarefas' })
    })

    it('o fechamento começa primeiro', async () => {
      await reabrir()
      await marcar('u3', DIA_DO_MES)
      // O fechamento para na trava da competência, já sem as marcas do mês.
      const soltar = await segurar((tx) => tx`select pg_advisory_xact_lock(hashtextextended(${`timesheet:competencia:${ESC}:${mes}`}, 0))`)
      const fechamento = fechar()
      await esperando(1)
      const reconstrucao = reconstruir(DIA_DO_MES, DIA_DO_MES)
      await esperando(2)
      await soltar()
      ok(await fechamento)
      ok(await reconstrucao)
    })

    it('a reconstrução começa primeiro', async () => {
      await reabrir()
      await marcar('u3', DIA_DO_MES)
      const soltar = await segurarCadeia()
      const reconstrucao = reconstruir(DIA_DO_MES, DIA_DO_MES)
      await esperando(1)
      const fechamento = fechar()
      await esperando(2)
      await soltar()
      ok(await reconstrucao)
      ok(await fechamento)
    })
  })

  describe('o relógio que refaz a véspera', () => {
    beforeAll(async () => {
      await sinais(ESC, 'u7', em(VESPERA, '09:00'), em(VESPERA, '09:20'), { naHora: true, tela: 'painel/tarefas' })
      await sinais(ESC, 'u7', h('09:00'), h('09:20'), { naHora: true, tela: 'painel/tarefas' })
    })

    /** Sessão derivada sem sinal que a sustente: o relógio a substitui, e isso marca a véspera no commit. */
    async function sobra(id: string, hora: string) {
      await reabrir()
      await banco()`insert into sessao_trabalho ${banco()({ escritorio_id: ESC, id, ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', setor_id: 'fiscal', rotulo: 'Sobra', origem: 'plataforma', derivacao: 'eventos', inicio: em(VESPERA, `${hora}:00`), fim: em(VESPERA, `${hora}:10`), confianca: 'automatica', pacote: 'contabil' } as never)}`
      await marcar('u7')
    }
    const substituida = async (id: string) => (await banco()`select substituida_por from sessao_trabalho where escritorio_id = ${ESC} and id = ${id}`)[0].substituida_por

    it('o relógio começa primeiro', async () => {
      await sobra('ss-sobra-1', '15')
      const soltar = await segurar((tx) => tx`select id from sessao_trabalho where escritorio_id = ${ESC} and id = 'ss-sobra-1' for update`)
      const derivacao = relogio()
      await esperando(1)
      const reconstrucao = reconstruir(VESPERA, DIA)
      await esperando(2)
      await soltar()
      await derivacao
      ok(await reconstrucao)
      expect(await substituida('ss-sobra-1')).toBe('recalculada')
    })

    it('a reconstrução começa primeiro', async () => {
      await sobra('ss-sobra-2', '17')
      const soltar = await segurarCadeia()
      const reconstrucao = reconstruir(VESPERA, DIA)
      await esperando(1)
      const derivacao = relogio()
      await esperando(2)
      await soltar()
      ok(await reconstrucao)
      await derivacao
      expect(await substituida('ss-sobra-2')).toBe('recalculada')
    })
  })
})

/** Restaurar a demonstração reescreve o escritório: trava as pessoas e os integrantes antes. Vai por último. */
describe('restaurar a demonstração contra o relógio', () => {
  const restaurar = async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${adm}` } })
    return { status: r.statusCode, corpo: r.json() as unknown }
  }
  async function umIntegrante(): Promise<string> {
    const linhas: { id: string }[] = await banco()`select id from integrante where escritorio_id = ${ESC} order by id limit 1`
    return `integrante:${linhas[0]!.id}`
  }

  /** A restauração para ao excluir o escritório, já com todas as travas (sem elas, ela desiste em vez de esperar). */
  async function pausandoNaExclusao(fazer: (soltar: () => Promise<void>) => Promise<void>) {
    await banco().unsafe(`create function teste_pausa() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(hashtextextended('teste:pausa', 0)); return old; end $$;
      create trigger teste_pausa before delete on escritorio for each row execute function teste_pausa()`)
    try {
      await fazer(await segurar((tx) => tx`select pg_advisory_xact_lock(hashtextextended('teste:pausa', 0))`))
    } finally {
      await banco().unsafe('drop function teste_pausa() cascade')
    }
  }

  it.each([
    ['uma pessoa', async (): Promise<string> => 'u7', 'atividade_pulso'],
    ['um integrante', umIntegrante, 'execucao'],
  ] as const)('o relógio começa primeiro, derivando %s', async (_nome, quem, tabela) => {
    await marcar(await quem())
    // O relógio para na leitura, já com a trava e a marca do dia.
    const soltar = await segurar((tx) => tx`lock table ${tx(tabela)} in access exclusive mode`)
    const derivacao = relogio()
    await esperando(1)
    const pedido = restaurar()
    const espera = await esperando(2)
    await soltar()
    await derivacao
    ok(await pedido)
    expect(espera).toContain('pessoa')
  })

  it('a restauração começa primeiro', async () => {
    await marcar('u7')
    await pausandoNaExclusao(async (soltar) => {
      const pedido = restaurar()
      await esperando(1)
      const derivacao = relogio()
      const espera = await esperando(2)
      await soltar()
      ok(await pedido)
      await derivacao
      // As duas esperas são por trava consultiva: a restauração na pausa, o relógio na pessoa.
      expect(espera).toEqual(['pessoa', 'pessoa'])
    })
  })
})

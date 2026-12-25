import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { adaptadorApi, instalarCapturaApi } from '../../app/src/nucleo/banco/api'
import { timesheet } from '../../app/src/nucleo/banco/traducao/timesheet'
import { soltarSeParou } from '../../app/src/telas/timesheet/captura-linha'
import { config } from '../src/config.ts'
import { esquecerTokens } from '../src/auth/sessao.ts'
import { resumirRetorno } from '../src/executor/executor.ts'
import { api, banco } from './ajuda.ts'
import { doLote, periodoDoItem, periodoDaSessao } from './timesheet-ajuda.ts'

/**
 * Cada chamada do tradutor enviada como a tela a manda: a captura e a fila do próprio adaptador
 * (o mesmo corpo, com `heild_tela`), contra o servidor fora da demonstração, com a porta genérica
 * fechada, conferindo a linha gravada. Só os repositórios são de mentira: marcam a escrita.
 */

const ESC = 'esc-andrade'
const app = api()
const antes = { url: config.supabaseUrl, jwks: config.supabaseJwksUrl, demo: config.demonstracao, fechada: config.portaGenericaFechada }
let emissor: Server
let base = ''
let chave: CryptoKey

const jwt = (usuario: string) =>
  new SignJWT({ role: 'authenticated', aal: 'aal2', session_id: randomUUID(), app_metadata: { escritorio_id: ESC, tipo: 'equipe', usuario_id: usuario } })
    .setProtectedHeader({ alg: 'ES256', kid: 'chave-1' })
    .setSubject(randomUUID())
    .setIssuer(`${base}/auth/v1`)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('30m')
    .sign(chave)

/* ---------- a tela: o adaptador de verdade, com o `fetch` apontado para a API de teste ---------- */

const guardados = new Map<string, string>()
const enviados: string[] = []
let semRede = false
let quem = 'u7'
const cache = new Map<string, Record<string, unknown>>()
let gerar: ((prefixo: string) => string) | null = null
let ultimoId = ''
let ultimaResposta = ''

const local = {
  adaptador: adaptadorApi({ url: 'https://api.heild.test' }),
  escritorioId: ESC,
  estado: 'pronto',
  aoTransacao: undefined as undefined | ((m: unknown[]) => void),
  obter: (tabela: string, id: string) => cache.get(`${tabela} ${id}`),
  ler: () => [],
  aplicarDoServidor: () => {},
  recarregarDe: () => {},
}

const TABELA: Record<string, string> = { sessoes: 'sessao_trabalho', itensConfirmacao: 'item_confirmacao', ausencias: 'ausencia', custosHora: 'custo_hora', duracoesPadrao: 'duracao_padrao', equivalencias: 'equivalencia_core', conectoresCore: 'conector_core', portaisExtensao: 'portal_extensao', vinculosExtensao: 'vinculo_extensao' }
const CRIAM = /criar|lancarManual|abrirAoVivo|duplicarManual/
const feitas = new Set<string>()

type Repo = Record<string, (...a: unknown[]) => unknown>
const repos: Record<string, Repo> = {}
for (const operacao of Object.keys(timesheet)) {
  const [nome, metodo] = operacao.split('.')
  repos[nome] ??= Object.assign(Object.create({}), { regras: {}, listar: () => [] })
  Object.getPrototypeOf(repos[nome])[metodo] = (...a: unknown[]) => {
    ultimoId = CRIAM.test(metodo) ? gerar!('sm') : String(a[0])
    local.aoTransacao!([{ tabela: TABELA[nome], linha: { id: ultimoId } }])
  }
}

instalarCapturaApi({
  repos,
  banco: local as never,
  definirGeradorId: (g) => (gerar = g),
  novoIdPadrao: (p) => `${p}-${randomUUID()}`,
  contextoAtual: () => ({ ator: { tipo: 'pessoa', perfil: { usuario_id: quem } } }) as never,
})

const enviar = () => local.adaptador.persistir(ESC, {} as never, {} as never)

/** A pessoa age na tela: a chamada de repositório e a fila saindo. Recusa do servidor vira erro. */
async function tela(usuario: string, operacao: string, ...args: unknown[]) {
  quem = usuario
  // Como a tela: a resposta a um item leva o período que ela está mostrando.
  if (operacao === 'itensConfirmacao.confirmar') args.push({ periodo: await periodoDoItem(String(args[0])) })
  if (operacao === 'itensConfirmacao.descartar') args.push({ periodo: await periodoDoItem(String(args[0])) })
  if (operacao === 'itensConfirmacao.confirmarLote') args.push({ periodos: (await doLote(args[0] as string[])).periodos })
  // E a resposta pela sessão, o horário que ela mostra.
  if (['sessoes.confirmar', 'sessoes.corrigir', 'sessoes.contestar'].includes(operacao)) args.push({ periodo: await periodoDaSessao(String(args[0])) })
  if (operacao === 'sessoes.descartar') args[1] = { ...(args[1] as object), periodo: await periodoDaSessao(String(args[0])) }
  const [nome, metodo] = operacao.split('.')
  feitas.add(operacao)
  repos[nome][metodo](...args)
  const id = ultimoId
  await enviar()
  return id
}

/** A linha como a sincronização a deixa no cache (para o que o tradutor lê antes de traduzir). */
async function carregar(tabela: string, id: string) {
  const [r] = await banco()`select to_jsonb(t) as j from ${banco()(tabela)} t where escritorio_id = ${ESC} and id = ${id}`
  cache.set(`${tabela} ${id}`, r.j as Record<string, unknown>)
  return r.j as Record<string, unknown>
}

beforeAll(async () => {
  const par = await generateKeyPair('ES256')
  chave = par.privateKey
  const publica: JWK = { ...(await exportJWK(par.publicKey)), kid: 'chave-1', alg: 'ES256', use: 'sig' }
  emissor = createServer((_, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [publica] })))
  await new Promise<void>((ok) => emissor.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(emissor.address() as { port: number }).port}`
  Object.assign(config, { supabaseUrl: base, supabaseJwksUrl: null, demonstracao: false, portaGenericaFechada: true })
  esquecerTokens()

  const fetchDeVerdade = globalThis.fetch
  vi.stubGlobal('window', {
    location: { hash: '#/timesheet/meu-tempo?dia=hoje' },
    // O servidor roda o mesmo banco da tela no mesmo processo, e ele pergunta se há `window`.
    addEventListener: () => {},
    localStorage: { getItem: (k: string) => guardados.get(k) ?? null, setItem: (k: string, v: string) => void guardados.set(k, v), removeItem: (k: string) => void guardados.delete(k) },
    setInterval: () => 0,
  })
  vi.stubGlobal('fetch', async (url: string, o: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string }) => {
    const u = new URL(url)
    // O emissor de chaves do teste é de verdade.
    if (u.hostname === '127.0.0.1') return fetchDeVerdade(url, o as never)
    if (u.pathname === '/v1/eventos/fluxo') return new Promise<Response>(() => {})
    if (u.pathname === '/v1/auth/demonstracao') return new Response(JSON.stringify({ token: await jwt(String(JSON.parse(o.body!).usuario_id ?? 'u1')) }))
    if (semRede) throw new TypeError('sem rede')
    if (o.method === 'POST') enviados.push(u.pathname)
    const r = await app.inject({ method: o.method, url: u.pathname + u.search, headers: o.headers, payload: o.body })
    if (o.method === 'POST') ultimaResposta = r.body
    return new Response(r.body, { status: r.statusCode })
  })
  ;(local.adaptador as unknown as { definirLeitor(q: () => unknown): void }).definirLeitor(() => ({ tipo: 'pessoa', usuario_id: quem }))
})
afterAll(async () => {
  vi.unstubAllGlobals()
  Object.assign(config, { supabaseUrl: antes.url, supabaseJwksUrl: antes.jwks, demonstracao: antes.demo, portaGenericaFechada: antes.fechada })
  await app.close()
  await new Promise((ok) => emissor.close(ok))
})

/* ---------- o que a tela manda ---------- */

/** Dias passados, um por cenário: nada no futuro e nada encostado na semente. */
const dia = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
const h = (n: number, hora: string) => `${dia(n)}T${hora}:00-03:00`
const hora = (v: unknown) => new Date(String(v)).getTime()

/** O formulário de lançamento inteiro, como `lancamento.tsx` o monta: interna e só-cliente saem com "Gestão". */
const formulario = (n: number, de: string, ate: string, mais: Record<string, unknown> = {}) => ({ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'DCTFWeb', tarefa_id: null, setor_id: 'fiscal', inicio: h(n, de), fim: h(n, ate), descricao: '', faturavel: true, ...mais })
const interna = { cliente_id: null, atividade_id: 'INT-REUNIAO', rotulo: 'Reunião interna', setor_id: 'gestao_atendimento', faturavel: false }

const sessao = async (id: string, n: number, de: string, ate: string, mais: Record<string, unknown> = {}) => {
  await banco()`insert into sessao_trabalho ${banco()({ escritorio_id: ESC, id, ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', cliente_id: 'c3', setor_id: 'fiscal', atividade_id: 'FIS-010', rotulo: 'DCTFWeb', origem: 'plataforma', inicio: h(n, de), fim: h(n, ate), confianca: 'automatica', pacote: 'contabil', ...mais } as never)}`
  await carregar('sessao_trabalho', id)
}
const item = async (id: string, n: number, mais: Record<string, unknown> = {}) => {
  await banco()`insert into item_confirmacao ${banco()({ escritorio_id: ESC, id, usuario_id: 'u7', setor_id: 'fiscal', dia: dia(n), inicio: h(n, '09:00'), fim: h(n, '10:00'), tipo: 'sessao_longa', texto: 'x', pista: 'x', sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010', minutos: 60 }, situacao: 'marcado', expira_em: new Date(Date.now() + 7 * 86_400_000).toISOString(), ...mais } as never)}`
}
const linha = async (tabela: string, id: string) => (await banco()`select * from ${banco()(tabela)} where escritorio_id = ${ESC} and id = ${id}`)[0]
const vivas = (n: number) => banco()`select * from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and substituida_por is null and inicio >= ${h(n, '00:00')} and inicio <= ${h(n, '23:59')} order by inicio`
const pulsos = async (usuario: string) => Number((await banco()`select count(*)::int as n from atividade_pulso where escritorio_id = ${ESC} and usuario_id = ${usuario}`)[0].n)

/* ---------- presença ---------- */

describe('o sinal de presença sai da tela e fica gravado', () => {
  const aoVivo = (id: string, usuario: string, fim: string) => cache.set(`sessao_trabalho ${id}`, { id, usuario_dono_id: usuario, cliente_id: 'c3', ao_vivo: true, origem: 'plataforma', ator_tipo: 'pessoa', fim })

  it('abre e grava com o contexto; um por minuto para cada pessoa; o minuto não se gasta sem ação nova', async () => {
    const t0 = h(1, '09:00')
    await tela('u7', 'sessoes.abrirAoVivo', { usuario_dono_id: 'u7', cliente_id: 'c3', tarefa_id: null, conversa_id: null })
    expect(await pulsos('u7')).toBe(1)
    const [p] = await banco()`select tela, cliente_id, fonte from atividade_pulso where escritorio_id = ${ESC} and usuario_id = 'u7'`
    expect(p).toMatchObject({ tela: 'timesheet/meu-tempo', cliente_id: 'c3', fonte: 'plataforma' })

    // Outra pessoa no mesmo navegador não herda o intervalo; e o tique sem ação nova não o gasta.
    aoVivo('vivo-u9', 'u9', t0)
    const ate = enviados.length
    await tela('u9', 'sessoes.estender', 'vivo-u9', t0)
    expect(enviados.length).toBe(ate)
    await tela('u9', 'sessoes.estender', 'vivo-u9', h(1, '09:01'))
    expect(await pulsos('u9')).toBe(1)
    await tela('u9', 'sessoes.estender', 'vivo-u9', h(1, '09:02'))
    expect(enviados.filter((x) => x.endsWith('/atividade.pulso'))).toHaveLength(2)
    await tela('u7', 'sessoes.fecharAoVivo', 'vivo-u9', t0, 'saiu')
    expect(enviados.filter((x) => x.endsWith('/atividade.pulso'))).toHaveLength(2)
  })

  it('a linha que deixou de contar (substituída, ou levada pela releitura) é solta, para a captura abrir outra', () => {
    const presa = () => ({ inicio: 1, ultima: 5, linhaId: 'vivo' as string | null })
    for (const linha of [{ ao_vivo: false }, undefined]) {
      const p = presa()
      soltarSeParou(p, linha)
      expect(p).toEqual({ inicio: 5, ultima: 5, linhaId: null })
    }
    const viva = presa()
    soltarSeParou(viva, { ao_vivo: true })
    expect(viva).toEqual(presa())
  })

  it('sem rede, o sinal que venceu na fila é jogado fora em vez de chegar com a hora errada', async () => {
    aoVivo('vivo-u3', 'u3', h(1, '09:00'))
    semRede = true
    await expect(tela('u3', 'sessoes.estender', 'vivo-u3', h(1, '09:01'))).rejects.toThrow(/Sem resposta/)
    semRede = false
    const agora = Date.now()
    const relogio = vi.spyOn(Date, 'now').mockReturnValue(agora + 3 * 60_000)
    const ate = enviados.length
    await enviar()
    relogio.mockRestore()
    expect(enviados.length).toBe(ate)
    expect(await pulsos('u3')).toBe(0)
    expect([...guardados.values()]).toEqual([])
  })
})

/* ---------- lançamento ---------- */

describe('lançamento à mão', () => {
  it('interno e só com o cliente entram para quem não é da Gestão, no setor da própria pessoa', async () => {
    const id = await tela('u7', 'sessoes.lancarManual', formulario(2, '09:00', '09:30', interna), {})
    expect(await linha('sessao_trabalho', id)).toMatchObject({ atividade_id: 'INT-REUNIAO', setor_id: 'fiscal', cliente_id: null, faturavel: false, confianca: 'confirmada' })

    const so = await tela('u7', 'sessoes.lancarManual', formulario(2, '10:00', '10:30', { atividade_id: null, rotulo: '', setor_id: 'gestao_atendimento' }), {})
    expect(await linha('sessao_trabalho', so)).toMatchObject({ cliente_id: 'c3', setor_id: 'fiscal', faturavel: true })

    await carregar('sessao_trabalho', id)
    await tela('u7', 'sessoes.editarManual', id, formulario(2, '09:00', '09:45', interna))
    expect(hora((await linha('sessao_trabalho', id)).fim)).toBe(hora(h(2, '09:45')))

    await tela('u7', 'sessoes.criar', { origem: 'confirmacao', ...formulario(2, '11:00', '11:30', interna), confianca: 'confirmada' })
    const classificada = (await vivas(2)).find((s) => hora(s.inicio) === hora(h(2, '11:00')))
    expect(classificada).toMatchObject({ atividade_id: 'INT-REUNIAO', setor_id: 'fiscal' })
  })

  it('o meu substitui a capturada; sem escolha, fica marcado; hora digitada que a tela não mostrou não se apaga', async () => {
    await sessao('ss-envio-cap', 3, '10:00', '11:00')
    const meu = await tela('u7', 'sessoes.lancarManual', formulario(3, '10:00', '11:00'), { sobreposicao: 'substituir' })
    expect(await linha('sessao_trabalho', 'ss-envio-cap')).toMatchObject({ substituida_por: meu })

    // A captura que o cache ainda não tinha: a tela não perguntou, e o lançamento não se perde.
    await sessao('ss-envio-oculta', 3, '13:00', '14:00')
    const sem = await tela('u7', 'sessoes.lancarManual', formulario(3, '13:00', '13:30'), {})
    expect(await linha('sessao_trabalho', sem)).toMatchObject({ substituida_por: null })
    expect((await linha('sessao_trabalho', 'ss-envio-oculta')).substituida_por).not.toBe('descartada')

    await sessao('ss-envio-cap2', 3, '16:00', '17:00')
    const antes = await tela('u7', 'sessoes.lancarManual', formulario(3, '15:00', '16:00'), {})
    await expect(tela('u7', 'sessoes.lancarManual', formulario(3, '15:50', '16:30'), { sobreposicao: 'substituir' })).rejects.toThrow(/há lançamento seu/)
    expect(await linha('sessao_trabalho', antes)).toMatchObject({ substituida_por: null })
    expect(await linha('sessao_trabalho', 'ss-envio-cap2')).toMatchObject({ substituida_por: null })

    await sessao('ss-envio-dia4', 4, '10:00', '11:00')
    await tela('u7', 'sessoes.duplicarManual', meu, dia(4), { sobreposicao: 'substituir' })
    expect((await linha('sessao_trabalho', 'ss-envio-dia4')).substituida_por).toBeTruthy()
  })

  it('o cronômetro inicia e para; a reconstrução é pedida', async () => {
    const id = await tela('u3', 'sessoes.lancarManual', formulario(0, '00:00', '00:00', { setor_id: 'fiscal' }), { cronometro: true })
    expect(await linha('sessao_trabalho', id)).toMatchObject({ ao_vivo: true, usuario_dono_id: 'u3' })
    await tela('u3', 'sessoes.pararCronometro', id, h(0, '00:00'))
    expect(await linha('sessao_trabalho', id)).toMatchObject({ ao_vivo: false })
    await tela('u1', 'sessoes.reconstruir', dia(2), dia(1))
    expect(enviados.at(-1)).toBeTruthy()
    expect(enviados).toContain('/v1/ferramentas/timesheet.reconstruir')
  })
})

/* ---------- decisões sobre o tempo ---------- */

describe('confirmar, corrigir, contestar e descartar', () => {
  it('confirmar o estimado não passa por cima de hora confirmada', async () => {
    await sessao('ss-envio-est', 5, '09:00', '10:00', { confianca: 'estimada' })
    await tela('u7', 'sessoes.confirmar', 'ss-envio-est')
    expect((await linha('sessao_trabalho', 'ss-envio-est')).substituida_por).toBeTruthy()

    await sessao('ss-envio-est2', 5, '13:00', '14:00', { confianca: 'estimada' })
    await sessao('ss-envio-conf', 5, '13:30', '14:30', { confianca: 'confirmada', origem: 'confirmacao' })
    await expect(tela('u7', 'sessoes.confirmar', 'ss-envio-est2')).rejects.toThrow(/hora confirmada/)
    expect(await linha('sessao_trabalho', 'ss-envio-conf')).toMatchObject({ substituida_por: null })
  })

  it('corrigir para interno, sem cliente, grava a parte como a tela a montou', async () => {
    await sessao('ss-envio-corr', 6, '09:00', '10:00')
    await tela('u7', 'sessoes.corrigir', 'ss-envio-corr', [{ cliente_id: null, atividade_id: 'INT-REUNIAO', rotulo: 'Reunião interna', inicio: h(6, '09:00'), fim: h(6, '10:00'), setor_id: 'gestao_atendimento' }])
    expect(await vivas(6)).toEqual([expect.objectContaining({ atividade_id: 'INT-REUNIAO', cliente_id: null, setor_id: 'fiscal', confianca: 'confirmada' })])
  })

  it('a ao vivo, que só existe na tela: nenhuma ação sobre ela vai, e a pessoa lê por quê', async () => {
    cache.set('sessao_trabalho ss-so-da-tela', { id: 'ss-so-da-tela', origem: 'plataforma', ator_tipo: 'pessoa', usuario_dono_id: 'u7', ao_vivo: true })
    const ate = enviados.length
    const partes = [{ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'DCTFWeb', inicio: h(7, '09:00'), fim: h(7, '09:40'), setor_id: 'fiscal' }]
    const trecho = { tipo: 'nao_era_esta', inicio: h(7, '09:00'), fim: h(7, '09:40') }
    for (const [operacao, ...args] of [
      ['sessoes.corrigir', 'ss-so-da-tela', partes],
      ['sessoes.confirmar', 'ss-so-da-tela'],
      ['sessoes.contestar', 'ss-so-da-tela', { motivo: 'tempo', correcao: 'x' }],
      ['sessoes.descartar', 'ss-so-da-tela', {}],
      ['itensConfirmacao.criar', { ...trecho, sessao_ref_id: 'ss-so-da-tela' }],
      // O pedido que vem da ficha da tarefa sem sessão achada: o intervalo seria o do relógio da tela.
      ['itensConfirmacao.criar', { ...trecho, sessao_ref_id: null }],
    ] as [string, ...unknown[]][])
      await expect(tela('u7', operacao, ...args), operacao).rejects.toThrow(/ainda está sendo medida/)
    expect(enviados.length).toBe(ate)
    expect(await vivas(7)).toEqual([])
  })

  it('a contestação leva os dados; recusada e aceita ficam como o Gestor decidiu; o que foi decidido não vira "não era esta"', async () => {
    await sessao('ss-envio-ct1', 8, '09:00', '10:00')
    await sessao('ss-envio-ct2', 8, '11:00', '12:00')
    const dados = (de: string, ate: string) => ({ motivo: 'tempo', correcao: `${de}–${ate}`, correcao_dados: { inicio: h(8, de), fim: h(8, ate) }, nota: 'saí antes' })
    await tela('u7', 'sessoes.contestar', 'ss-envio-ct1', dados('09:00', '09:30'))
    await tela('u7', 'sessoes.contestar', 'ss-envio-ct2', dados('11:00', '11:15'))
    const pendente = (await linha('sessao_trabalho', 'ss-envio-ct1')).contestacao as Record<string, unknown>
    expect(pendente).toMatchObject({ motivo: 'tempo', status: 'pendente', nota: 'saí antes' })
    expect(hora((pendente.correcao_dados as { fim: string }).fim)).toBe(hora(h(8, '09:30')))

    await tela('u1', 'sessoes.decidirContestacao', 'ss-envio-ct1', false, 'o horário bate com os eventos')
    expect((await linha('sessao_trabalho', 'ss-envio-ct1')).contestacao).toMatchObject({ status: 'recusada', motivo_recusa: 'o horário bate com os eventos' })
    await tela('u1', 'sessoes.decidirContestacao', 'ss-envio-ct2', true, '')
    expect((await linha('sessao_trabalho', 'ss-envio-ct2')).substituida_por).toBeTruthy()

    for (const id of ['ss-envio-ct1', 'ss-envio-ct2']) {
      cache.set(`sessao_trabalho ${id}`, { ...(await carregar('sessao_trabalho', id)), versao_linha: 9 })
      await expect(tela('u7', 'itensConfirmacao.criar', { tipo: 'nao_era_esta', sessao_ref_id: id, inicio: h(8, '09:00'), fim: h(8, '10:00') })).rejects.toThrow(/recusou/)
    }
    expect(await banco()`select 1 from item_confirmacao where escritorio_id = ${ESC} and sessao_ref_id in ('ss-envio-ct1', 'ss-envio-ct2') and tipo = 'nao_era_esta'`).toHaveLength(0)
  })

  it('descartar e revisar a anomalia', async () => {
    await sessao('ss-envio-desc', 9, '09:00', '10:00')
    await tela('u7', 'sessoes.descartar', 'ss-envio-desc', { motivo: 'não era trabalho' })
    expect(await linha('sessao_trabalho', 'ss-envio-desc')).toMatchObject({ substituida_por: 'descartada' })
    await sessao('ss-envio-anom', 9, '11:00', '19:00', { anomalia: { tipo: 'sessao_longa', texto: '8h seguidas' } })
    await tela('u1', 'sessoes.revisarAnomalia', 'ss-envio-anom', 'mantida')
    expect((await linha('sessao_trabalho', 'ss-envio-anom')).anomalia).toMatchObject({ revisao: 'mantida' })
  })
})

/* ---------- confirmações ---------- */

describe('a lista de confirmações', () => {
  it('confirmar pela sugestão, pela alternativa e em partes; marcar, descartar e atribuir', async () => {
    await item('ic-envio-1', 10, { situacao: 'pendente' })
    await item('ic-envio-2', 11, { situacao: 'pendente', alternativa_cliente_id: 'c5' })
    await item('ic-envio-3', 12, { situacao: 'pendente' })
    await tela('u7', 'itensConfirmacao.confirmar', 'ic-envio-1', 'sugestao')
    await tela('u7', 'itensConfirmacao.confirmar', 'ic-envio-2', 'alternativa')
    await tela('u7', 'itensConfirmacao.confirmar', 'ic-envio-3', [{ cliente_id: null, atividade_id: 'INT-REUNIAO', rotulo: 'Reunião interna', inicio: h(12, '09:00'), fim: h(12, '10:00'), setor_id: 'gestao_atendimento' }])
    expect(await vivas(10)).toEqual([expect.objectContaining({ cliente_id: 'c3' })])
    expect(await vivas(11)).toEqual([expect.objectContaining({ cliente_id: 'c5' })])
    expect(await vivas(12)).toEqual([expect.objectContaining({ atividade_id: 'INT-REUNIAO', setor_id: 'fiscal' })])

    await item('ic-envio-4', 13, { situacao: 'pendente' })
    await tela('u7', 'itensConfirmacao.marcar', 'ic-envio-4', true)
    expect(await linha('item_confirmacao', 'ic-envio-4')).toMatchObject({ situacao: 'marcado' })
    await tela('u7', 'itensConfirmacao.descartar', 'ic-envio-4')
    expect(await linha('item_confirmacao', 'ic-envio-4')).toMatchObject({ situacao: 'descartado' })
    await item('ic-envio-5', 13, { situacao: 'pendente', tipo: 'artefato', usuario_id: null })
    await tela('u1', 'itensConfirmacao.atribuir', 'ic-envio-5', 'u9', 'Lia')
    expect(await linha('item_confirmacao', 'ic-envio-5')).toMatchObject({ atribuido_a: 'u9' })
  })

  it('no lote, só se encerra o resolvido por inteiro; o mês fechado não derruba os outros', async () => {
    // Medida 09:00–12:00 no c3; "não era esta, era c5"; depois 10:00–10:30 lançado por cima, mantendo as duas.
    await sessao('ss-envio-lote', 14, '09:00', '12:00')
    cache.set('sessao_trabalho ss-envio-lote', { ...(await carregar('sessao_trabalho', 'ss-envio-lote')), versao_linha: 9 })
    await tela('u7', 'itensConfirmacao.criar', { tipo: 'nao_era_esta', sessao_ref_id: 'ss-envio-lote', inicio: h(14, '09:00'), fim: h(14, '12:00'), sugestao: { cliente_id: 'c5', atividade_id: 'FIS-010', minutos: 180 } })
    const [pedido] = await banco()`select id from item_confirmacao where escritorio_id = ${ESC} and sessao_ref_id = 'ss-envio-lote'`
    await tela('u7', 'sessoes.lancarManual', formulario(14, '10:00', '10:30', { cliente_id: 'c1' }), { sobreposicao: 'manter' })

    const [fechado] = await banco()`select competencia from fechamento_timesheet where escritorio_id = ${ESC} order by competencia desc limit 1`
    await item('ic-envio-fechado', 15, { dia: `${fechado.competencia}-10` })
    await item('ic-envio-bom', 15)
    await sessao('ss-envio-velha', 16, '09:00', '10:00', { substituida_por: 'descartada' })
    await item('ic-envio-velho', 16, { sessao_ref_id: 'ss-envio-velha' })
    await sessao('ss-envio-recalc', 17, '09:00', '10:00', { substituida_por: 'recalculada' })
    await item('ic-envio-recalc', 17, { sessao_ref_id: 'ss-envio-recalc' })

    await expect(tela('u7', 'itensConfirmacao.confirmarLote', ['ic-envio-fechado', String(pedido.id), 'ic-envio-bom', 'ic-envio-velho', 'ic-envio-recalc'])).rejects.toThrow(/3 não entraram(?=.*mês deste item já está fechado)(?=.*segue sem decisão)/)
    expect(await linha('item_confirmacao', 'ic-envio-bom')).toMatchObject({ situacao: 'confirmado' })
    expect(await linha('item_confirmacao', String(pedido.id))).toMatchObject({ situacao: 'marcado' })
    expect(await linha('item_confirmacao', 'ic-envio-fechado')).toMatchObject({ situacao: 'marcado' })
    expect(await linha('item_confirmacao', 'ic-envio-recalc')).toMatchObject({ situacao: 'marcado' })
    expect(await linha('item_confirmacao', 'ic-envio-velho')).toMatchObject({ situacao: 'descartado' })
  })
})

/* ---------- lote com muitos pulados ---------- */

describe('o que o lote pulou chega à pessoa, por mais itens e por mais longo que seja o motivo', () => {
  // A u9, em dias só destes testes: nenhum outro cenário por baixo.
  const aviso = (ids: string[]) =>
    tela('u9', 'itensConfirmacao.confirmarLote', ids).then(
      () => null,
      (e: { paraPessoa?: string; fica?: boolean }) => e,
    )
  const daU9 = { usuario_id: 'u9' }
  const varios = async (quantos: number, n: number, mais: (i: number) => Record<string, unknown>) => {
    // Do tamanho dos ids de verdade, que é o que enche a resposta.
    const ids = Array.from({ length: quantos }, () => `ic-${randomUUID()}`)
    for (const [i, id] of ids.entries()) await item(id, n, { ...daU9, ...mais(i) })
    return ids
  }
  /** Dez minutos a cada quarto de hora: dentro do lote, um item vê o que o anterior gravou. */
  const lado = (n: number) => (i: number) => {
    const as = (m: number) => h(n, `${String(5 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15 + m).padStart(2, '0')}`)
    return { inicio: as(0), fim: as(10), sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010', minutos: 10 } }
  }

  it.each([
    [12, 5],
    [25, 9],
    [50, 10],
  ])('%i de um mês fechado, num lote de 50', async (quantos, n) => {
    const [fechado] = await banco()`select competencia from fechamento_timesheet where escritorio_id = ${ESC} order by competencia desc limit 1`
    const ids = [...(await varios(50 - quantos, n, lado(n))), ...(await varios(quantos, n, () => ({ dia: `${fechado.competencia}-10` })))]
    const e = await aviso(ids)
    expect(e?.paraPessoa).toBe(`Não foi gravado: O mês deste item já está fechado: o que foi fechado não muda. Foram ${quantos}.`)
    expect(e?.fica).toBe(true)
    const [{ feitos }] = await banco()`select count(*)::int as feitos from item_confirmacao where escritorio_id = ${ESC} and id in ${banco()(ids)} and situacao = 'confirmado'`
    expect(feitos).toBe(50 - quantos)
  }, 60_000)

  it('25 por cima de hora confirmada, que é o motivo mais longo', async () => {
    await sessao('ss-conf-25', 11, '09:00', '10:00', { ator_id: 'u9', usuario_dono_id: 'u9', confianca: 'confirmada', origem: 'confirmacao' })
    const e = await aviso(await varios(25, 11, () => ({})))
    expect(e?.paraPessoa).toMatch(/hora confirmada.*25/)
  }, 60_000)

  it('o que não existe mais e o que não tem sugestão também são ditos, cada um com o seu motivo', async () => {
    await item('ic-sem-sugestao', 13, { ...daU9, sugestao: null })
    await item('ic-com-sugestao', 13, daU9)
    const e = await aviso(['ic-com-sugestao', 'ic-sem-sugestao', 'ic-que-sumiu'])
    expect(e?.paraPessoa).toMatch(/não tem sugestão de cliente nem de atividade(?=.*não está mais à espera de confirmação)/)
    expect(await linha('item_confirmacao', 'ic-com-sugestao')).toMatchObject({ situacao: 'confirmado' })
  })

  it('50 que entram não viram aviso, mesmo com a resposta cortada', async () => {
    expect(await aviso(await varios(50, 14, lado(14)))).toBeNull()
    expect(JSON.parse(ultimaResposta).dados).toEqual({ cortado: true, recusados: [], motivos: {} })
  }, 60_000)
})

describe('o retorno grande demais nunca some calado', () => {
  it('diz que foi cortado, e o que foi pulado vai sempre: a lista até o teto, e a conta do resto', () => {
    expect(resumirRetorno({ linhas: 'x'.repeat(3000) })).toEqual({ cortado: true })
    expect(resumirRetorno(Array.from({ length: 900 }, (_, i) => i))).toEqual({ cortado: true })
    const motivo = 'Um motivo comprido. '.repeat(100)
    const r = resumirRetorno({ confirmados: Array.from({ length: 300 }, (_, i) => `ss-${i}`), recusados: [{ item_id: 'ja', motivo: 'Já resolvido.', encerrado: true }, ...Array.from({ length: 300 }, (_, i) => ({ item_id: `ic-${i}`, motivo }))] }) as Record<string, never>
    expect(r).toMatchObject({ cortado: true, recusados_a_mais: 200, motivos: { m1: motivo.slice(0, 500) } })
    expect(r.recusados).toHaveLength(100)
    expect(JSON.stringify(r).length).toBeLessThan(6000)
  })
  it('o pequeno segue inteiro, e o de uma linha só, com o id e o que foi pulado', () => {
    expect(resumirRetorno({ a: 1 })).toEqual({ a: 1 })
    expect(resumirRetorno({ id: 'x', nome: 'y' })).toEqual({ id: 'x' })
    expect(resumirRetorno({ id: 'x', recusados: [{ item_id: 'i', motivo: 'Não.' }] })).toEqual({ id: 'x', recusados: [{ item_id: 'i', codigo: 'm1' }], motivos: { m1: 'Não.' } })
    expect(resumirRetorno(undefined)).toBeNull()
  })
})

/* ---------- sobre hora já confirmada ---------- */

describe('onde a tela não pergunta, vai "manter": hora confirmada no caminho não se apaga', () => {
  const confirmada = (id: string, n: number, mais: Record<string, unknown> = {}) => sessao(id, n, '09:30', '10:30', { confianca: 'confirmada', origem: 'confirmacao', ...mais })
  const intacta = async (id: string) => expect(await linha('sessao_trabalho', id), id).toMatchObject({ substituida_por: null, cortada_por_sessao_id: null })
  const parte = (n: number) => ({ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'DCTFWeb', inicio: h(n, '09:00'), fim: h(n, '10:00'), setor_id: 'fiscal' })

  it('corrigir', async () => {
    await sessao('ss-sobre-corr', 20, '09:00', '10:00', { confianca: 'estimada' })
    await confirmada('ss-conf-corr', 20)
    await expect(tela('u7', 'sessoes.corrigir', 'ss-sobre-corr', [parte(20)])).rejects.toThrow(/hora confirmada/)
    await intacta('ss-conf-corr')
  })

  it('confirmar um item, sozinho e em lote', async () => {
    await item('ic-sobre-um', 21, { situacao: 'pendente' })
    await confirmada('ss-conf-um', 21)
    await expect(tela('u7', 'itensConfirmacao.confirmar', 'ic-sobre-um', 'sugestao')).rejects.toThrow(/hora confirmada/)
    await intacta('ss-conf-um')

    await item('ic-sobre-lote', 22)
    await confirmada('ss-conf-lote', 22)
    await expect(tela('u7', 'itensConfirmacao.confirmarLote', ['ic-sobre-lote'])).rejects.toThrow(/não entraram.*hora confirmada/)
    await intacta('ss-conf-lote')
    expect(await linha('item_confirmacao', 'ic-sobre-lote')).toMatchObject({ situacao: 'marcado' })
  })

  it('parar o cronômetro', async () => {
    const id = await tela('u7', 'sessoes.lancarManual', formulario(0, '00:00', '00:00'), { cronometro: true })
    const ha = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    await banco()`update sessao_trabalho set inicio = ${ha(120)}, fim = ${ha(120)} where escritorio_id = ${ESC} and id = ${id}`
    await confirmada('ss-conf-crono', 0, { inicio: ha(90), fim: ha(60) })
    await expect(tela('u7', 'sessoes.pararCronometro', id, ha(0))).rejects.toThrow(/hora confirmada/)
    await intacta('ss-conf-crono')
    expect(await linha('sessao_trabalho', id)).toMatchObject({ ao_vivo: true })
    await banco()`delete from sessao_trabalho where escritorio_id = ${ESC} and id in (${id}, 'ss-conf-crono')`
  })

  it('classificar um intervalo', async () => {
    await confirmada('ss-conf-intervalo', 23)
    await expect(tela('u7', 'sessoes.criar', { origem: 'confirmacao', ...formulario(23, '09:00', '10:00'), confianca: 'confirmada' })).rejects.toThrow(/hora confirmada/)
    await intacta('ss-conf-intervalo')
  })

  it('o meu substitui só as confirmadas que a tela mostrou', async () => {
    await confirmada('ss-conf-vista', 24)
    const meu = () => formulario(24, '09:30', '10:30', { cliente_id: 'c1' })
    for (const op of [{ sobreposicao: 'substituir' }, { sobreposicao: 'substituir', vistas: [] }]) await expect(tela('u7', 'sessoes.lancarManual', meu(), op)).rejects.toThrow(/a tela não mostrou/)
    await intacta('ss-conf-vista')
    const id = await tela('u7', 'sessoes.lancarManual', meu(), { sobreposicao: 'substituir', vistas: ['ss-conf-vista'] })
    expect(await linha('sessao_trabalho', 'ss-conf-vista')).toMatchObject({ substituida_por: id })
  })

  it('substituir parte da captura diz quanto sai, e o item dela não passa por confirmado', async () => {
    // Medida 09:00–12:00 no c3, marcada "era c5"; depois só 30 minutos lançados, no lugar da captura inteira.
    await sessao('ss-sobre-parte', 25, '09:00', '12:00')
    cache.set('sessao_trabalho ss-sobre-parte', { ...(await carregar('sessao_trabalho', 'ss-sobre-parte')), versao_linha: 9 })
    await tela('u7', 'itensConfirmacao.criar', { tipo: 'nao_era_esta', sessao_ref_id: 'ss-sobre-parte', sugestao: { cliente_id: 'c5', atividade_id: 'FIS-010', minutos: 180 } })
    const [pedido] = await banco()`select id from item_confirmacao where escritorio_id = ${ESC} and sessao_ref_id = 'ss-sobre-parte'`

    const id = await tela('u7', 'sessoes.lancarManual', formulario(25, '10:00', '10:30', { cliente_id: 'c1' }), { sobreposicao: 'substituir', vistas: ['ss-sobre-parte'] })
    expect(JSON.parse(ultimaResposta).dados).toEqual({ sessao_id: id, minutos_que_saem: 180, minutos_que_entram: 30 })

    await expect(tela('u7', 'itensConfirmacao.confirmarLote', [String(pedido.id)])).rejects.toThrow(/substituído por um lançamento/)
    expect(await linha('item_confirmacao', String(pedido.id))).toMatchObject({ situacao: 'marcado' })
    await tela('u7', 'itensConfirmacao.descartar', String(pedido.id))
    expect(await linha('item_confirmacao', String(pedido.id))).toMatchObject({ situacao: 'descartado' })
  })

  it('o lançamento leva a tarefa e a descrição que a pessoa pôs', async () => {
    const [t] = await banco()`select id, setor_id, atividade_id from tarefa where escritorio_id = ${ESC} and cliente_id = 'c3' and setor_id = 'fiscal' and arquivado_em is null order by id limit 1`
    const id = await tela('u7', 'sessoes.lancarManual', formulario(26, '09:00', '09:30', { tarefa_id: t.id, setor_id: t.setor_id, atividade_id: t.atividade_id, descricao: 'Conferência fora do sistema' }), {})
    expect(await linha('sessao_trabalho', id)).toMatchObject({ tarefa_id: t.id, descricao: 'Conferência fora do sistema' })
  })
})

/* ---------- cadastros e extensão ---------- */

describe('ausência, custo-hora, configuração e extensão', () => {
  it('ausência: registrar, cancelar e desfazer', async () => {
    const de = '2027-03-01'
    await tela('u1', 'ausencias.criar', { usuario_id: 'u7', tipo: 'ferias', inicio: de, fim: '2027-03-05', registrada_por: 'u1', substituto_id: null, extras: {} }, {})
    const [a] = await banco()`select id from ausencia where escritorio_id = ${ESC} and usuario_id = 'u7' and inicio = ${de}`
    await carregar('ausencia', String(a.id))
    await tela('u1', 'ausencias.arquivar', String(a.id), { motivo: 'cancelada' })
    expect((await linha('ausencia', String(a.id))).arquivado_em).toBeTruthy()
    await tela('u1', 'ausencias.desarquivar', String(a.id))
    expect(await banco()`select 1 from ausencia where escritorio_id = ${ESC} and usuario_id = 'u7' and inicio = ${de} and arquivado_em is null`).toHaveLength(1)
  })

  it('custo-hora, tempo padrão, equivalência e conector', async () => {
    const competencia = dia(1).slice(0, 7)
    await tela('u1', 'custosHora.criar', { competencia, modo: 'direto', gastos: [{ nome: 'Folha', valor: 0 }], horas_produtivas: 160, valor: 321, por_cargo: false, por_pacote: false, valor_bpo: 85, definido_por: 'u1' }, {})
    expect(await banco()`select 1 from custo_hora where escritorio_id = ${ESC} and competencia = ${competencia} and valor = 321`).toHaveLength(1)

    const [{ id: dp }] = await banco()`select id from duracao_padrao where escritorio_id = ${ESC} order by id limit 1`
    await carregar('duracao_padrao', String(dp))
    await tela('u1', 'duracoesPadrao.atualizar', String(dp), { adotada_min: 13, origem: 'calibracao' })
    expect(await linha('duracao_padrao', String(dp))).toMatchObject({ adotada_min: 13 })

    const [{ id: eq }] = await banco()`select id from equivalencia_core where escritorio_id = ${ESC} order by id limit 1`
    await tela('u1', 'equivalencias.atualizar', String(eq), { situacao: 'nao_medido' })
    expect(await linha('equivalencia_core', String(eq))).toMatchObject({ situacao: 'nao_medido' })

    await tela('u1', 'conectoresCore.criar', { core: 'Questor', modo: 'relatório importado', status: 'importacao', mapa_departamento: [], mapa_responsavel: [] })
    const [conector] = await banco()`select id from conector_core where escritorio_id = ${ESC} and core = 'Questor'`
    await carregar('conector_core', String(conector.id))
    await tela('u1', 'conectoresCore.atualizar', String(conector.id), { mapa_departamento: [{ core: 'Fiscal', setor_id: 'fiscal' }], mapa_responsavel: [] })
    expect((await linha('conector_core', String(conector.id))).mapa_departamento).toEqual([{ core: 'Fiscal', setor_id: 'fiscal' }])
    // "Ler agora" não tem como ir: a pessoa lê isso, e nada muda.
    await expect(tela('u1', 'conectoresCore.atualizar', String(conector.id), { ultima_leitura: h(1, '09:00'), detalhe: 'x' })).rejects.toThrow(/Nada foi gravado/)
  })

  it('portal: pedir e desligar', async () => {
    await tela('u7', 'portaisExtensao.criar', { portal: 'Junta do envio', dominio: 'www.jucesponline.sp.gov.br', situacao: 'pedido', motivo: '' })
    const [p] = await banco()`select id from portal_extensao where escritorio_id = ${ESC} and portal = 'Junta do envio'`
    await tela('u1', 'portaisExtensao.atualizar', String(p.id), { situacao: 'desligado', versao: 2 })
    expect(await linha('portal_extensao', String(p.id))).toMatchObject({ situacao: 'desligado' })
  })

  it('a ciência e a pausa ficam guardadas; o vínculo simulado não passa por feito', async () => {
    // A semente já traz o aceite de todos: aqui é o primeiro.
    await banco()`delete from vinculo_extensao where escritorio_id = ${ESC} and usuario_id = 'u9'`
    await tela('u9', 'vinculosExtensao.criar', { id: 've-u9', usuario_id: 'u9', pausas: [], termo_versao: '2026-11-07', termo_aceito_em: h(1, '09:00') })
    const vinculo = async () => (await banco()`select * from vinculo_extensao where escritorio_id = ${ESC} and usuario_id = 'u9'`)[0]
    expect(await vinculo()).toMatchObject({ termo_versao: '2026-11-07' })
    expect((await vinculo()).termo_aceito_em).toBeTruthy()

    const id = String((await vinculo()).id)
    await tela('u9', 'vinculosExtensao.atualizar', id, { pausada_ate: h(0, '23:00'), pausa_rotulo: 'por 30 min', pausas: [] })
    expect((await vinculo()).pausada_ate).toBeTruthy()
    // O rótulo gravado é o que a tela escreve: senão, na releitura, "pausada por 30 min" muda de texto.
    expect((await vinculo()).pausa_rotulo).toBe('por 30 min')
    await tela('u9', 'vinculosExtensao.atualizar', id, { pausada_ate: null, pausa_rotulo: null })
    expect((await vinculo()).pausada_ate).toBeNull()

    await tela('u9', 'vinculosExtensao.atualizar', id, { pausada_ate: '2999-12-31T00:00:00-03:00', pausa_rotulo: 'até eu religar', pausas: [] })
    expect(new Date(String((await vinculo()).pausada_ate)).getUTCFullYear()).toBe(9999)
    expect((await vinculo()).pausa_rotulo).toBe('até eu religar')

    // Aceitar de novo a mesma versão guarda a data do primeiro aceite, e a repetição fica no histórico.
    const primeiro = hora((await vinculo()).termo_aceito_em)
    await new Promise((ok) => setTimeout(ok, 15))
    await tela('u9', 'vinculosExtensao.atualizar', id, { termo_versao: '2026-11-07', termo_aceito_em: h(0, '09:00') })
    expect(hora((await vinculo()).termo_aceito_em)).toBe(primeiro)
    expect(await banco()`select 1 from evento where escritorio_id = ${ESC} and texto like '%repetiu o aceite do termo%'`).toHaveLength(1)

    await expect(tela('u9', 'vinculosExtensao.atualizar', id, { navegador: 'chrome', vinculada_em: h(1, '09:00') })).rejects.toThrow(/pela própria extensão/)
  })

  it('não sobrou chamada do tradutor sem envio', () => {
    expect(Object.keys(timesheet).filter((o) => !feitas.has(o))).toEqual([])
  })
})

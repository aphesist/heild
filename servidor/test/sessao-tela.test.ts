import path from 'node:path'
import { setMaxListeners } from 'node:events'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdaptadorApi } from '../../app/src/nucleo/banco/api'
import type { Banco } from '../../app/src/nucleo/banco/banco'

/**
 * A resposta que chega depois da troca de pessoa, apesar do cancelamento. No navegador o `fetch` cancelado não entrega
 * nada, e o roteiro de tela só prova isso. Aqui o `fetch` é de mentira e ignora o sinal: o que sobra são as guardas de
 * número de sessão do adaptador, uma porta de cada vez. Nenhuma pode pôr na memória, na tela ou na rede algo de quem
 * saiu.
 */

const ESC = 'esc-1'
type AtorComando = ReturnType<Parameters<AdaptadorApi['definirLeitor']>[0]>
type Pedido = { caminho: string; quem: string; corpo: Record<string, unknown>; chave?: string }
type Resposta = { status?: number; json?: unknown; corpo?: ReadableStream }

/** Como o do navegador: as chaves são propriedades enumeráveis (o adaptador as lista), e os métodos não. */
const armazem = () =>
  Object.create({
    getItem(this: Record<string, string>, k: string) {
      return Object.hasOwn(this, k) ? this[k] : null
    },
    setItem(this: Record<string, string>, k: string, v: string) {
      this[k] = String(v)
    },
    removeItem(this: Record<string, string>, k: string) {
      delete this[k]
    },
    clear(this: Record<string, string>) {
      for (const k of Object.keys(this)) delete this[k]
    },
  }) as Storage
const janela = new EventTarget()
setMaxListeners(0, janela)
const documento = new EventTarget()
const local = armazem()
const daAba = armazem()

let pedidos: Pedido[] = []
/** O que segurar: os pedidos de quem saiu que casam com isto só são respondidos em `soltar`. */
let segurar: ((p: Pedido) => Resposta | null) | null = null
let presos: (() => void)[] = []
let versao = 100
const credenciais: string[] = []

const linha = (id: string, mais: Record<string, unknown> = {}) => ({ id, escritorio_id: ESC, criado_em: '2026-11-01T10:00:00.000Z', atualizado_em: '2026-11-01T10:00:00.000Z', versao_linha: ++versao, ...mais })
/** O que mais o servidor de mentira tem, além do básico. */
let doServidor: Record<string, unknown[]> = {}
const escritorioDe = (quem: string) => ({
  versao: ++versao,
  acesso: `acesso-${quem}`,
  tabelas: {
    escritorio: [linha(ESC, { nome: 'Escritório' })],
    usuario: ['u1', 'u2'].map((id) => linha(id, { nome: id, situacao: 'ativo', papel: 'administrador' })),
    tarefa: [linha(`tarefa-de-${quem}`, { titulo: `só de ${quem}` })],
    ...doServidor,
  },
})
/** As chaves dos pedidos que o servidor gravou, e as que a tela encerrou. */
const chavesGravadas = new Set<string>()
const chavesEncerradas = new Set<string>()
const responder = (p: Pedido): Resposta => {
  if (p.caminho === '/v1/pedidos/encerrar') {
    const chave = String(p.corpo.chave)
    if (!chavesGravadas.has(chave)) chavesEncerradas.add(chave)
    return { json: { resultado: 'ok', dados: { gravado: chavesGravadas.has(chave) } } }
  }
  if (p.chave && chavesEncerradas.has(p.chave)) return { status: 409, json: { codigo: 'CHAVE_REUSADA', mensagem: 'chave encerrada' } }
  if (p.chave) chavesGravadas.add(p.chave)
  if (p.caminho === '/v1/auth/demonstracao') {
    const token = `credencial-${String(p.corpo.usuario_id ?? 'escritorio')}-${credenciais.length}`
    credenciais.push(token)
    return { json: { token } }
  }
  if (p.caminho === '/v1/sincronizar') return { json: escritorioDe(p.quem) }
  if (p.caminho === '/v1/eventos/fluxo') return { corpo: new ReadableStream({ start() {} }) }
  if (p.caminho.endsWith('.listar') || p.caminho.includes('.listar_')) return { json: { dados: { linhas: [], proximo_cursor: null } } }
  return { json: { resultado: 'ok', dados: {} } }
}
const fetchSurdo = (url: string, o: { headers?: Record<string, string>; body?: string }) =>
  new Promise<Response>((ok) => {
    const u = new URL(url)
    const corpo = o.body ? (JSON.parse(o.body) as Record<string, unknown>) : {}
    const quem = /credencial-(\w+)-/.exec(o.headers?.authorization ?? '')?.[1] ?? (typeof corpo.usuario_id === 'string' ? corpo.usuario_id : '')
    const p: Pedido = { caminho: u.pathname, quem, corpo, chave: o.headers?.['idempotency-key'] }
    pedidos.push(p)
    const presa = segurar?.(p) ?? null
    const entregar = () => {
      const r = presa ?? responder(p)
      ok(new Response(r.corpo ?? JSON.stringify(r.json ?? {}), { status: r.status ?? 200 }))
    }
    if (presa) presos.push(entregar)
    else entregar()
  })

let banco: Banco
let api: AdaptadorApi
let naTela: AtorComando
const ate = async (serve: () => boolean, ms = 4000) => {
  for (const fim = Date.now() + ms; Date.now() < fim; await new Promise((r) => setTimeout(r, 10))) if (serve()) return true
  return serve()
}
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ids = (t: 'tarefa' | 'evento') => (banco.ler(t) as { id: string }[]).map((l) => l.id)
const entrar = (id: string) => {
  daAba.setItem('heild:sessao', id)
  daAba.setItem('heild:sessao-escritorio', ESC)
  naTela = { tipo: 'pessoa', usuario_id: id }
  api.quemEstaNaTela()
}
const guardado = () => JSON.stringify(local)

beforeAll(() => {
  vi.stubGlobal('localStorage', local)
  vi.stubGlobal('sessionStorage', daAba)
  vi.stubGlobal('window', {
    location: { hash: '' },
    localStorage: local,
    sessionStorage: daAba,
    addEventListener: janela.addEventListener.bind(janela),
    removeEventListener: janela.removeEventListener.bind(janela),
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
  })
  vi.stubGlobal('document', documento)
  vi.stubGlobal('fetch', fetchSurdo)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

beforeEach(async () => {
  // Os módulos guardam a aba e a sessão: cada caso começa com os seus.
  vi.resetModules()
  local.clear()
  daAba.clear()
  pedidos = []
  presos = []
  segurar = null
  doServidor = {}
  chavesGravadas.clear()
  chavesEncerradas.clear()
  const { Banco } = await import('../../app/src/nucleo/banco/banco')
  const { adaptadorApi } = await import('../../app/src/nucleo/banco/api')
  api = adaptadorApi({ url: 'https://api.heild.test' })
  banco = new Banco(api)
  ;(api as AdaptadorApi & { ligar(b: Banco): void }).ligar(banco)
  daAba.setItem('heild:sessao', 'u1')
  daAba.setItem('heild:sessao-escritorio', ESC)
  naTela = { tipo: 'pessoa', usuario_id: 'u1' }
  api.definirLeitor(() => naTela)
  await banco.abrir(ESC, () => {
    throw new Error('O servidor tem o escritório: a semente não entra.')
  })
  expect(ids('tarefa')).toEqual(['tarefa-de-u1'])
  await ate(() => pedidos.some((p) => p.caminho === '/v1/eventos/fluxo'))
  await pausa(250)
})
afterEach(() => {
  presos.forEach((f) => f())
})

/** Troca de pessoa com o pedido preso, e só então entrega a resposta que ele teria. */
async function entregarDepoisDaTroca() {
  expect(await ate(() => presos.length > 0), 'o pedido de quem saiu ficou preso').toBe(true)
  const eram = presos.length
  entrar('u2')
  // A fila presa não segura a leitura de quem entrou além do prazo dela.
  expect(await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando, 9000), 'quem entrou está na tela').toBe(true)
  pedidos = []
  segurar = null
  presos.splice(0, eram).forEach((f) => f())
  await pausa(500)
}
const nadaDeQuemSaiu = () => {
  expect(JSON.stringify(banco.exportar())).not.toMatch(/de-u1|so-de-u1/)
  expect(pedidos.filter((p) => p.quem === 'u1')).toEqual([])
  expect(ids('tarefa')).toEqual(['tarefa-de-u2'])
}
const comLinha = (tabela = 'tarefa') => ({ json: { resultado: 'ok', dados: {}, linhas: { [tabela]: [linha('so-de-u1', { titulo: 'só de u1' })] } } })

describe('a resposta de quem saiu chega apesar do cancelamento', () => {
  it('sem troca nenhuma, a mesma resposta entra: o teste mede as guardas, e não um formato errado', async () => {
    segurar = (p) => (p.caminho.endsWith('mensagem_interna.enviar') || p.caminho.endsWith('aprovacao.decidir') ? comLinha() : null)
    for (const porta of ['fila', 'ferramenta']) {
      await banco.recarregarDe({ ...banco.exportar(), tarefa: [] })
      if (porta === 'fila') api.enfileirar(ESC, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { corpo: 'x' }, ids: [] }, naTela)
      const feito = porta === 'fila' ? api.persistir(ESC, [], banco.exportar()) : api.chamarFerramenta('aprovacao.decidir', {}, { escreve: true })
      await ate(() => presos.length > 0)
      presos.splice(0).forEach((f) => f())
      await feito
      expect(ids('tarefa'), porta).toEqual(['so-de-u1'])
    }
  })

  it('leitura inteira', async () => {
    // Quem saiu ainda estava sendo lido: a primeira leitura dele é que volta.
    entrar('u2')
    await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando)
    segurar = (p) => (p.caminho === '/v1/sincronizar' && p.quem === 'u1' ? { json: escritorioDe('u1') } : null)
    entrar('u1')
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
  })

  it('delta', async () => {
    segurar = (p) => (p.caminho === '/v1/sincronizar' && p.quem === 'u1' ? { json: { ...escritorioDe('u1'), tabelas: { tarefa: [linha('so-de-u1')] } } } : null)
    await api.chamarFerramenta('tarefa.obter', {}, { escreve: true })
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
  })

  it('consulta de histórico', async () => {
    segurar = (p) => (p.caminho.endsWith('evento.listar') && p.quem === 'u1' ? { json: { dados: { linhas: [linha('so-de-u1')], proximo_cursor: null } } } : null)
    const voltou = vi.fn()
    api.consultar('evento.listar', { visao: 'tela' }).then(voltou, voltou)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(ids('evento')).toEqual([])
    expect(voltou).not.toHaveBeenCalled()
  })

  it('ferramenta que só lê', async () => {
    segurar = (p) => (p.caminho.endsWith('assistente.obter') ? comLinha() : null)
    const voltou = vi.fn()
    api.chamarFerramenta('assistente.obter', {}).then(voltou, voltou)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(voltou).not.toHaveBeenCalled()
  })

  it('ferramenta que escreve e deu certo', async () => {
    segurar = (p) => (p.caminho.endsWith('aprovacao.decidir') ? comLinha() : null)
    const voltou = vi.fn()
    api.chamarFerramenta('aprovacao.decidir', { cartao_id: 'c' }, { escreve: true, oque: 'o cartão' }).then(voltou, voltou)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(voltou).not.toHaveBeenCalled()
  }, 15_000)

  it('ferramenta que escreve e foi recusada: o aviso espera quem pediu', async () => {
    segurar = (p) => (p.caminho.endsWith('aprovacao.decidir') ? { status: 403, json: { codigo: 'SEM_PERMISSAO', mensagem: 'Só o gestor decide.' } } : null)
    const voltou = vi.fn()
    const avisos = vi.fn()
    api.chamarFerramenta('aprovacao.decidir', { cartao_id: 'c' }, { escreve: true, oque: 'o cartão' }).then(voltou, voltou)
    banco.aoErro(avisos)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(voltou).not.toHaveBeenCalled()
    expect(avisos.mock.calls.flat().join(' ')).not.toContain('gestor')
    expect(guardado()).toContain('Só o gestor decide.')
  }, 15_000)

  it('escrita da fila que deu certo', async () => {
    segurar = (p) => (p.caminho.endsWith('mensagem_interna.enviar') ? comLinha() : null)
    api.enfileirar(ESC, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { corpo: 'só de u1' }, ids: [] }, naTela)
    void api.persistir(ESC, [], banco.exportar()).catch(() => undefined)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    // Uma vez só: a que voltou não sai de novo, nem com a credencial de quem entrou.
    expect(pedidos.filter((p) => p.caminho.endsWith('mensagem_interna.enviar'))).toEqual([])
  }, 15_000)

  it('escrita da fila recusada: quem entrou não lê', async () => {
    segurar = (p) => (p.caminho.endsWith('mensagem_interna.enviar') ? { status: 403, json: { codigo: 'SEM_PERMISSAO', mensagem: 'Este canal é só de leitura.' } } : null)
    const avisos = vi.fn()
    banco.aoErro(avisos)
    api.enfileirar(ESC, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { corpo: 'só de u1' }, ids: [] }, naTela)
    const persistiu = vi.fn()
    void api.persistir(ESC, [], banco.exportar()).then(persistiu, avisos)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(avisos.mock.calls.flat().map(String).join(' ')).not.toContain('leitura')
    expect(guardado()).toContain('Este canal é só de leitura.')
  }, 15_000)

  it('credencial: o pedido que esperava por ela não sai', async () => {
    // A credencial venceu, e a nova demora mais do que a pessoa fica na tela.
    let venceu = false
    segurar = (p) => {
      if (p.caminho.endsWith('tarefa.obter') && !venceu) {
        venceu = true
        return null
      }
      return p.caminho === '/v1/auth/demonstracao' && p.quem === 'u1' ? { json: { token: 'credencial-u1-tarde' } } : null
    }
    const original = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, o: never) => (url.endsWith('tarefa.obter') && !venceu ? ((venceu = true), Promise.resolve(new Response(JSON.stringify({ codigo: 'SEM_SESSAO' }), { status: 401 }))) : original(url, o)))
    try {
      const voltou = vi.fn()
      api.chamarFerramenta('tarefa.obter', { id: 'so-de-u1' }).then(voltou, voltou)
      await entregarDepoisDaTroca()
      nadaDeQuemSaiu()
      expect(pedidos.filter((p) => p.caminho.endsWith('tarefa.obter'))).toEqual([])
      expect(voltou).not.toHaveBeenCalled()
    } finally {
      vi.stubGlobal('fetch', original)
    }
  })

  it('conta desativada: a recusa de quem saiu não tira quem entrou', async () => {
    segurar = (p) => (p.caminho.endsWith('tarefa.obter') ? { status: 403, json: { codigo: 'CONTA_INATIVA', mensagem: 'A conta não está ativa.' } } : null)
    const perdeu = vi.fn()
    api.aoPerderConta(perdeu)
    void api.chamarFerramenta('tarefa.obter', {}).catch(() => undefined)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(perdeu).not.toHaveBeenCalled()
  })

  it.each(['leitura inteira', 'delta'])('%s recusada: a sessão que caiu era de quem saiu', async (qual) => {
    if (qual === 'leitura inteira') {
      entrar('u2')
      await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando)
    }
    const perdeu = vi.fn()
    api.aoPerderConta(perdeu)
    segurar = (p) => (p.caminho === '/v1/sincronizar' && p.quem === 'u1' ? { status: 403, json: { codigo: 'CONTA_SEM_VINCULO', mensagem: 'Sem vínculo.' } } : null)
    if (qual === 'leitura inteira') entrar('u1')
    else await api.chamarFerramenta('tarefa.obter', {}, { escreve: true })
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(perdeu).not.toHaveBeenCalled()
    expect(banco.trocando).toBe(false)
  })

  it('a chamada que esperava a fila não sai depois da troca', async () => {
    segurar = (p) => (p.caminho.endsWith('mensagem_interna.enviar') ? { json: { resultado: 'ok', dados: {} } } : null)
    api.enfileirar(ESC, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { corpo: 'na frente' }, ids: [] }, naTela)
    const voltou = vi.fn()
    api.chamarFerramenta('aprovacao.decidir', { cartao_id: 'c' }, { escreve: true, oque: 'o cartão' }).then(voltou, voltou)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(pedidos.filter((p) => p.caminho.endsWith('aprovacao.decidir'))).toEqual([])
    expect(voltou).not.toHaveBeenCalled()
    expect(guardado()).toContain('o cartão')
  }, 15_000)

  it('fluxo de eventos: o aviso de quem saiu não pede nada', async () => {
    // A troca de ida e volta abre um fluxo novo de u1, que o teste comanda.
    entrar('u2')
    await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando)
    let fluxo: ReadableStreamDefaultController<Uint8Array> | null = null
    const original = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, o: { headers?: Record<string, string> }) =>
      url.endsWith('/v1/eventos/fluxo') && /credencial-u1-/.test(o.headers?.authorization ?? '') && !fluxo ? Promise.resolve(new Response(new ReadableStream({ start: (c) => void (fluxo = c) }), { status: 200 })) : original(url, o as never),
    )
    try {
      entrar('u1')
      expect(await ate(() => fluxo !== null && ids('tarefa').includes('tarefa-de-u1') && !banco.trocando)).toBe(true)
      const consultas = vi.fn()
      api.aoMudarConsulta(consultas)
      const diz = (t: string) => fluxo!.enqueue(new TextEncoder().encode(t))
      diz('event: mudanca\ndata: {"tabela":"evento","ids":["e"],"versao":1}\n\n')
      expect(await ate(() => consultas.mock.calls.length === 1), 'com u1 na tela, o aviso chega').toBe(true)
      entrar('u2')
      expect(await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando)).toBe(true)
      await pausa(400)
      pedidos = []
      diz('event: mudanca\ndata: {"tabela":"evento","ids":["e"],"versao":2}\n\nevent: mudanca\ndata: {"tabela":"tarefa","ids":["t"],"versao":3}\n\nevent: acesso\ndata: {}\n\n')
      await pausa(500)
      expect(consultas).toHaveBeenCalledTimes(1)
      expect(pedidos).toEqual([])
      nadaDeQuemSaiu()
    } finally {
      vi.stubGlobal('fetch', original)
    }
  }, 15_000)

  it('fluxo de eventos: não liga com a credencial que chegou tarde', async () => {
    entrar('u2')
    await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando)
    segurar = (p) => (p.caminho === '/v1/auth/demonstracao' && p.quem === 'u1' ? { json: { token: 'credencial-u1-tarde' } } : null)
    entrar('u1')
    api.consultar('evento.listar', {}).catch(() => undefined)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
  }, 15_000)
})

/** Outra aba deste navegador, em que a mesma pessoa clica em "Sair". */
const sairEmOutraAba = (id = 'u1') => local.setItem('heild:saiu', JSON.stringify({ [`${ESC}|${id}`]: { em: Date.now() + 1000 } }))
/** A credencial de agora venceu: o próximo pedido leva 401, e a nova demora mais do que a pessoa fica na tela. */
function credencialVencida(caminho: RegExp) {
  const original = globalThis.fetch
  let venceu = false
  segurar = (p) => (p.caminho === '/v1/auth/demonstracao' && p.quem === 'u1' ? { json: { token: 'credencial-u1-tarde' } } : null)
  vi.stubGlobal('fetch', (url: string, o: never) => (!venceu && caminho.test(url) ? ((venceu = true), Promise.resolve(new Response(JSON.stringify({ codigo: 'SEM_SESSAO' }), { status: 401 }))) : original(url, o)))
  return () => vi.stubGlobal('fetch', original)
}

describe('nada sai com a credencial de quem saiu, espere o pedido o que esperar', () => {
  const enviar = () => {
    api.enfileirar(ESC, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { corpo: 'na frente' }, ids: [] }, naTela)
    void api.persistir(ESC, [], banco.exportar()).catch(() => undefined)
  }
  const portas: [string, RegExp, () => unknown][] = [
    ['delta', /sincronizar/, () => api.chamarFerramenta('tarefa.obter', {}, { escreve: true })],
    ['consulta', /evento\.listar/, () => api.consultar('evento.listar', {})],
    ['ferramenta que lê', /tarefa\.obter/, () => api.chamarFerramenta('tarefa.obter', {})],
    ['ferramenta que lê, com a pessoa dita', /extensao\.configuracao/, () => api.chamarFerramenta('extensao.configuracao', {}, { usuarioId: 'u1' })],
    ['ferramenta que escreve', /assistente\.pedir/, () => api.chamarFerramenta('assistente.pedir', {}, { escreve: true })],
    ['vincular a extensão', /extensao\.vincular/, () => api.chamarFerramenta('extensao.vincular', {}, { escreve: true, usuarioId: 'u1' })],
    ['revogar a extensão', /extensao\.revogar/, () => api.chamarFerramenta('extensao.revogar', {}, { escreve: true, foraDaFila: true, usuarioId: 'u1' })],
    ['escrita da fila', /mensagem_interna\.enviar/, enviar],
  ]
  it.each(portas)('renovação da credencial: %s', async (_nome, caminho, chamar) => {
    const desfazer = credencialVencida(caminho)
    try {
      const voltou = vi.fn()
      void Promise.resolve(chamar()).then(voltou, () => undefined)
      await entregarDepoisDaTroca()
      nadaDeQuemSaiu()
      expect(pedidos.filter((p) => caminho.test(p.caminho) && p.quem !== 'u2')).toEqual([])
    } finally {
      desfazer()
    }
  }, 15_000)

  it.each(portas.filter(([, , f]) => f !== enviar).slice(4, 6))('a fila presa na frente: %s', async (_nome, caminho, chamar) => {
    segurar = (p) => (p.caminho.endsWith('mensagem_interna.enviar') ? { json: { resultado: 'ok', dados: {} } } : null)
    enviar()
    const voltou = vi.fn()
    void Promise.resolve(chamar()).then(voltou, voltou)
    const todos: Pedido[] = pedidos
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect([...todos, ...pedidos].filter((p) => caminho.test(p.caminho))).toEqual([])
    // O código do vínculo não chega a quem o entregaria à extensão.
    expect(voltou).not.toHaveBeenCalled()
  }, 15_000)

  it('vincular a extensão que nasce depois da troca, em nome de quem saiu', async () => {
    entrar('u2')
    await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando)
    pedidos = []
    await expect(api.chamarFerramenta('extensao.vincular', {}, { escreve: true, usuarioId: 'u1' })).rejects.toThrow('acabou')
    await pausa(100)
    expect(pedidos.filter((p) => p.quem === 'u1' || p.caminho.includes('extensao'))).toEqual([])
  })

  it('a resposta do vínculo que chega depois da troca não entrega o código', async () => {
    segurar = (p) => (p.caminho.endsWith('extensao.vincular') ? { json: { resultado: 'ok', dados: { codigo: 'c-1' } } } : null)
    const voltou = vi.fn()
    api.chamarFerramenta('extensao.vincular', {}, { escreve: true, usuarioId: 'u1' }).then(voltou, voltou)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
    expect(voltou).not.toHaveBeenCalled()
  }, 15_000)

  it('cinco falhas do servidor: a pergunta se ele está de pé não vai com a credencial de quem saiu', async () => {
    api.enfileirar(ESC, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { corpo: 'x' }, ids: [] }, naTela)
    const chave = Object.keys(local).find((k) => k.startsWith('heild:fila-api:'))!
    local.setItem(chave, JSON.stringify((JSON.parse(local.getItem(chave)!) as object[]).map((x) => ({ ...x, falhas: 4 }))))
    segurar = (p) => (p.caminho.endsWith('mensagem_interna.enviar') ? { status: 503, json: { codigo: 'ERRO_INTERNO', mensagem: 'Falhou.' } } : null)
    void api.persistir(ESC, [], banco.exportar()).catch(() => undefined)
    await entregarDepoisDaTroca()
    nadaDeQuemSaiu()
  }, 15_000)

  it('restaurar a demonstração: a sessão acaba enquanto o histórico vem', async () => {
    segurar = (p) => (p.caminho.endsWith('evento.listar') && p.quem === 'u1' ? { json: { dados: { linhas: [linha('so-de-u1')] } } } : null)
    const original = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, o: never) => (url.endsWith('/demonstracao/restaurar') ? Promise.resolve(new Response(JSON.stringify(escritorioDe('u1')))) : original(url, o)))
    // Restaurando, a tela sai: quem age é o sistema, com a conta guardada.
    naTela = { tipo: 'sistema' }
    try {
      const feito = banco.restaurar(() => ({}) as never)
      expect(await ate(() => presos.length > 0)).toBe(true)
      sairEmOutraAba()
      pedidos = []
      segurar = null
      presos.splice(0).forEach((f) => f())
      await feito
      await pausa(300)
      expect(banco.estado).toBe('pronto')
      expect(pedidos.filter((p) => p.quem === 'u1')).toEqual([])
      expect(JSON.stringify(banco.exportar())).not.toMatch(/de-u1/)
      expect(daAba.getItem('heild:sessao')).toBeNull()
    } finally {
      vi.stubGlobal('fetch', original)
    }
  }, 15_000)

  it('aceitar o convite: a credencial que chega depois da troca não fica com ninguém', async () => {
    segurar = (p) => (p.caminho.endsWith('/primeiro-acesso') ? { json: { token: 'credencial-u1-convite' } } : null)
    const voltou = vi.fn()
    const falhou = vi.fn()
    api.primeiroAcessoDemonstracao(ESC, 'u9', 'Nova').then(voltou, falhou)
    await entregarDepoisDaTroca()
    expect(voltou).not.toHaveBeenCalled()
    expect(falhou).toHaveBeenCalled()
  }, 15_000)
})

describe('a pessoa saiu por outra aba', () => {
  /** A aba recarregou: outro banco, com a conta guardada, e ainda sem tela. */
  const recarregada = async () => {
    vi.resetModules()
    const { Banco } = await import('../../app/src/nucleo/banco/banco')
    const { adaptadorApi } = await import('../../app/src/nucleo/banco/api')
    api = adaptadorApi({ url: 'https://api.heild.test' })
    banco = new Banco(api)
    ;(api as AdaptadorApi & { ligar(b: Banco): void }).ligar(banco)
    naTela = { tipo: 'sistema' }
    api.definirLeitor(() => naTela)
    pedidos = []
  }
  const semSemente = () => {
    throw new Error('sem semente')
  }

  it('com esta em erro: "Tentar de novo" abre a entrada, e não lê nada como quem saiu', async () => {
    const original = globalThis.fetch
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('sem rede')))
    try {
      await recarregada()
      await banco.abrir(ESC, semSemente)
      expect(banco.estado).toBe('erro')
      sairEmOutraAba()
    } finally {
      vi.stubGlobal('fetch', original)
    }
    await banco.abrir(ESC, semSemente)
    expect(banco.estado).toBe('pronto')
    expect(api.naEntrada()).toBe(true)
    expect(pedidos.filter((p) => p.quem === 'u1')).toEqual([])
    expect(ids('tarefa')).toEqual([])
    const { contaGuardada } = await import('../../app/src/nucleo/sessao-guardada')
    expect(contaGuardada()).toBeNull()
  })

  it.each(['a leitura', 'o histórico', 'a credencial'])('com esta ainda abrindo, esperando %s: nada mais vai, e abre a entrada', async (oque) => {
    await recarregada()
    const caminho = { 'a leitura': '/v1/sincronizar', 'o histórico': 'evento.listar', 'a credencial': '/v1/auth/demonstracao' }[oque]!
    segurar = (p) => (p.quem === 'u1' && p.caminho.endsWith(caminho) ? (oque === 'a credencial' ? { json: { token: 'credencial-u1-tarde' } } : responder(p)) : null)
    const aberto = banco.abrir(ESC, semSemente)
    expect(await ate(() => presos.length > 0)).toBe(true)
    sairEmOutraAba()
    pedidos = []
    segurar = null
    presos.splice(0).forEach((f) => f())
    await aberto
    // Na última resposta, quem encerra é a tela ao montar: ela confere antes de saber quem é.
    const { concluirSaida, contaGuardada } = await import('../../app/src/nucleo/sessao-guardada')
    concluirSaida()
    api.quemEstaNaTela()
    await ate(() => !banco.trocando)
    expect(contaGuardada()).toBeNull()
    expect(pedidos.filter((p) => p.quem === 'u1')).toEqual([])
    expect(ids('tarefa').filter((id) => id.includes('u1'))).toEqual([])
    expect(api.naEntrada()).toBe(true)
  })

  it('ao abrir: a saída feita com esta fechada, e a que ela mesma deixou no meio', async () => {
    const abrir = async () => {
      vi.resetModules()
      return import('../../app/src/nucleo/sessao-guardada')
    }
    daAba.setItem('heild:sessao-desde', '1000')
    expect((await abrir()).contaGuardada()?.conta).toBe('u1')
    local.setItem('heild:saiu', JSON.stringify({ [`${ESC}|u1`]: { em: 2000, motivo: 'Caiu.' }, [`${ESC}|u2`]: { em: 9e15 } }))
    const m = await abrir()
    expect(m.contaGuardada()).toBeNull()
    expect(m.motivoAoAbrir).toBe('Caiu.')
    // Quem entra de novo está dentro; e a troca pedida antes de recarregar se completa.
    m.guardarConta('u1', ESC)
    expect((await abrir()).contaGuardada()?.conta).toBe('u1')
    ;(await abrir()).pedirSaida('u3', ESC)
    expect((await abrir()).contaGuardada()?.conta).toBe('u3')
  })

  it('o ouvinte: confere já, no aviso e ao voltar; o aviso de outra chave não conta', async () => {
    const { ouvirSaida, saiuPorOutraAba } = await import('../../app/src/nucleo/sessao-guardada')
    const viu = vi.fn()
    const parar = ouvirSaida(() => viu(!!saiuPorOutraAba()))
    expect(viu.mock.calls).toEqual([[false]])
    const aviso = (key: string) => janela.dispatchEvent(Object.assign(new Event('storage'), { key }))
    aviso('outra')
    expect(viu).toHaveBeenCalledTimes(1)
    sairEmOutraAba()
    aviso('heild:saiu')
    janela.dispatchEvent(new Event('pageshow'))
    documento.dispatchEvent(new Event('visibilitychange'))
    expect(viu.mock.calls).toEqual([[false], [true], [true], [true]])
    parar()
    aviso('heild:saiu')
    expect(viu).toHaveBeenCalledTimes(4)
    // Quem monta depois do aviso não o recebe: a conferida na chegada é que o vê.
    const depois = vi.fn()
    ouvirSaida(() => depois(!!saiuPorOutraAba()))()
    expect(depois.mock.calls).toEqual([[true]])
  })
})

it('a pessoa sai por outra aba enquanto o escritório abre, na última página do histórico: a memória da entrada não recebe o que era dela', async () => {
  // Enquanto abre não há tela para ouvir a saída: quem a descobre é o primeiro pedido depois da página, o do fluxo.
  const ultima = pedidos.filter((p) => p.caminho.includes('.listar')).at(-1)!.caminho
  daAba.setItem('heild:sessao-desde', String(Date.now() - 1000))
  segurar = (p) => (p.caminho === ultima && p.quem === 'u1' ? { json: { dados: { linhas: [], proximo_cursor: null } } } : null)
  vi.resetModules()
  const { Banco } = await import('../../app/src/nucleo/banco/banco')
  const { adaptadorApi } = await import('../../app/src/nucleo/banco/api')
  const daAbertura = adaptadorApi({ url: 'https://api.heild.test' })
  const novo = new Banco(daAbertura)
  ;(daAbertura as AdaptadorApi & { ligar(b: Banco): void }).ligar(novo)
  daAbertura.definirLeitor(() => naTela)
  // O que o banco teve na memória em algum instante, e não só no fim: a leitura da entrada viria por cima.
  const vistas: string[] = []
  novo.assinar(() => void vistas.push(JSON.stringify(novo.exportar())))
  const aberta = novo.abrir(ESC, () => {
    throw new Error('sem semente')
  })
  expect(await ate(() => presos.length > 0), 'a última página está presa').toBe(true)
  local.setItem('heild:saiu', JSON.stringify({ [`${ESC}|u1`]: { em: Date.now() } }))
  naTela = { tipo: 'sistema' }
  segurar = null
  presos.splice(0).forEach((f) => f())
  await aberta
  await pausa(500)
  expect(vistas.length).toBeGreaterThan(0)
  expect(vistas.filter((v) => v.includes('de-u1'))).toEqual([])
}, 15_000)

describe('decisão de cartão não vai depois', () => {
  const cartao = (id: string, mais: Record<string, unknown> = {}) => linha(id, { ferramenta: 'das.enviar', argumentos: {}, resumo_humano: 'Enviar o DAS à Padaria', pedido_por_tipo: 'integrante', pode_aprovar: [], status: 'pendente', ...mais })
  /** Os repositórios de verdade sobre o adaptador de verdade, como na tela. */
  let repos: typeof import('../../app/src/nucleo/repositorios').repos
  let definirContexto: typeof import('../../app/src/nucleo/repositorios').definirContexto
  const pessoa = (id: string) => definirContexto({ ator: { tipo: 'pessoa', perfil: { usuario_id: id, nome: id, escritorio_id: ESC, papel: 'administrador', situacao: 'ativo', vinculos: [], excecoes: [], carteira: [], carteira_ligada: false, modulos: ['painel', 'agentes', 'crm', 'financeiro', 'timesheet'] } }, origem: 'tela' } as never)
  const decisoes = () => pedidos.filter((p) => p.caminho.endsWith('aprovacao.decidir') || (p.caminho === '/v1/operacoes' && JSON.stringify(p.corpo).includes('cartoes.decidir')))
  const escritas = () => pedidos.filter((p) => p.caminho === '/v1/operacoes' || /tela\.lembrar|aprovacao\.decidir/.test(p.caminho))
  const passar = (id: string) => {
    daAba.setItem('heild:sessao', id)
    pessoa(id)
    api.quemEstaNaTela()
  }

  beforeEach(async () => {
    vi.stubEnv('VITE_HEILD_BANCO', 'api')
    vi.stubEnv('VITE_HEILD_API_URL', 'https://api.heild.test')
    vi.resetModules()
    ;({ banco } = await import('../../app/src/nucleo/banco'))
    api = banco.adaptador as AdaptadorApi
    ;({ repos, definirContexto } = await import('../../app/src/nucleo/repositorios'))
    pessoa('u1')
    await banco.abrir(ESC, () => {
      throw new Error('sem semente')
    })
    banco.aplicarDoServidor([{ tabela: 'cartao_aprovacao', linha: cartao('ct-1') as never }])
    await pausa(250)
    pedidos = []
  })
  afterEach(() => vi.unstubAllEnvs())

  /** O cartão que o servidor conhece e o que só a tela simula: os dois caminhos da fila. E o que a tela faz por causa da decisão. */
  const decidir = () => {
    repos.cartoes.decidir('ct-1', 'aprovado')
    repos.telas.lembrar('efeito', 'feito')
    repos.cartoes.decidir('k-9', 'recusado', { criarSeFaltar: { resumo_humano: 'Cobrar a Oficina' } })
  }

  it('com o servidor de pé, vai na hora, com o efeito atrás', async () => {
    decidir()
    expect(await ate(() => decisoes().length === 2)).toBe(true)
    expect(escritas()).toHaveLength(3)
    await ate(() => !guardado().includes('aprovacao.decidir'))
    expect(guardado()).not.toContain('não foi enviada')
  })

  it('no app do cliente aberto pelo sistema, a decisão vai na hora; presa quando a sessão acaba, não vai depois', async () => {
    const { comoAtor } = await import('../../app/src/nucleo/repositorios')
    const doCliente = (id: string) => comoAtor({ ator: { tipo: 'pessoa_cliente', cliente_id: 'c2', nome: 'João Batista' }, origem: 'app' } as never, () => api.enfileirar(ESC, { tipo: 'operacao', operacao: 'bpo.lotes.aprovar', argumentos: [id, 'João Batista', [], 'app'], ids: [] }, { tipo: 'pessoa_cliente', cliente_id: 'c2', nome: 'João Batista' }, undefined, { oque: `o lote ${id}` }))
    const lotes = () => pedidos.filter((p) => JSON.stringify(p.corpo).includes('bpo.lotes.aprovar'))
    doCliente('l-1')
    void api.persistir(ESC, [], banco.exportar()).catch(() => undefined)
    expect(await ate(() => lotes().length === 1)).toBe(true)
    await ate(() => !guardado().includes('l-1'))
    segurar = (p) => (p.caminho.endsWith('tela.lembrar') ? { json: { resultado: 'ok', dados: {} } } : null)
    repos.telas.lembrar('na-frente', 1)
    doCliente('l-2')
    expect(await ate(() => presos.length > 0)).toBe(true)
    passar('u2')
    segurar = null
    presos.splice(0).forEach((f) => f())
    await pausa(500)
    passar('u1')
    await pausa(1200)
    expect(lotes()).toHaveLength(1)
    expect(guardado()).toMatch(/a sua decisão sobre o lote l-2 não foi enviada/)
  }, 15_000)

  it('presa atrás de outra escrita, a pessoa sai: vira aviso para ela, e não vai nem quando ela volta', async () => {
    segurar = (p) => (p.caminho.endsWith('tela.lembrar') ? { json: { resultado: 'ok', dados: {} } } : null)
    repos.telas.lembrar('na-frente', 1)
    decidir()
    expect(await ate(() => presos.length > 0)).toBe(true)
    passar('u2')
    segurar = null
    presos.splice(0).forEach((f) => f())
    await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando, 9000)
    const avisos = vi.fn()
    banco.aoErro(avisos)
    await pausa(300)
    expect(decisoes()).toEqual([])
    expect(guardado()).toContain('a sua decisão sobre o cartão “Enviar o DAS à Padaria” não foi enviada')
    expect(avisos.mock.calls.flat().join(' ')).not.toContain('decisão')
    pedidos = []
    passar('u1')
    expect(await ate(() => avisos.mock.calls.flat().join(' ').includes('Veja o cartão e decida de novo'), 9000), 'quem decidiu lê').toBe(true)
    expect(avisos.mock.calls.flat().join(' ')).toMatch(/Padaria.*Oficina/)
    await pausa(300)
    expect(decisoes()).toEqual([])
    expect(pedidos.filter((p) => JSON.stringify(p.corpo).includes('efeito'))).toEqual([])
  }, 25_000)

  it('sem resposta do servidor: a pessoa lê que pode ter ido, e ela não é repetida', async () => {
    const original = globalThis.fetch
    const tentou = vi.fn()
    vi.stubGlobal('fetch', (url: string, o: never) => (/aprovacao\.decidir|operacoes/.test(url) ? (tentou(url), Promise.reject(new TypeError('caiu'))) : original(url, o)))
    const avisos = vi.fn()
    banco.aoErro(avisos)
    try {
      decidir()
      expect(await ate(() => avisos.mock.calls.length > 0)).toBe(true)
      const dito = avisos.mock.calls.flat().join(' ')
      expect(dito).toMatch(/Não foi gravado: a sua decisão sobre o cartão “Cobrar a Oficina” não foi enviada/)
      expect(dito).toMatch(/Pode ter sido gravado ou não: a resposta sobre a sua decisão não chegou \(o cartão “Enviar o DAS à Padaria”\)/)
    } finally {
      vi.stubGlobal('fetch', original)
    }
    expect(tentou).toHaveBeenCalledTimes(1)
    // A próxima tentativa da fila leva o resto, e nenhuma decisão.
    await pausa(2500)
    expect(escritas()).toEqual([])
  }, 15_000)

  describe('o servidor gravou a decisão e a resposta se perdeu', () => {
    const efeitos = () => pedidos.filter((p) => JSON.stringify(p.corpo).includes('efeito-')).map((p) => `${p.quem} ${/efeito-\w+/.exec(JSON.stringify(p.corpo))![0]}`)
    /** A rede cai na volta da decisão. `gravou`: foi este pedido que decidiu. `ficou`: como o cartão está no servidor. */
    const perderAResposta = (gravou: boolean, ficou: Record<string, unknown> | null) => {
      const original = globalThis.fetch
      vi.stubGlobal('fetch', async (url: string, o: { headers: Record<string, string>; body?: string }) => {
        const r = await original(url, o as never)
        if (!/aprovacao\.decidir/.test(url) && !(o.body ?? '').includes('cartoes.decidir')) return r
        if (!gravou) chavesGravadas.delete(o.headers['idempotency-key'])
        if (ficou) doServidor = { cartao_aprovacao: [cartao((ficou.id as string) ?? 'ct-1', ficou)] }
        throw new TypeError('caiu na volta')
      })
      return () => void vi.stubGlobal('fetch', original)
    }
    const DELA = { status: 'aprovado', decidido_por: 'u1', decidido_em: '2026-11-01T10:00:00.000Z', extras: { decidido_por_nome: 'u1' } }
    const DE_OUTRA = { ...DELA, decidido_por: 'u2', extras: { decidido_por_nome: 'João Lima' } }
    const CARTAO = 'o cartão “Enviar o DAS à Padaria”'
    const decidirComEfeito = () => {
      repos.cartoes.decidir('ct-1', 'aprovado')
      repos.telas.lembrar('efeito-a', 'feito')
    }
    afterEach(() => void vi.stubGlobal('fetch', fetchSurdo))
    /** A tentativa que falhou já acabou, e o que a decisão fez está à espera do cartão. */
    const emDuvida = () => ate(() => guardado().includes('duvida'))

    it.each([
      ['foi este pedido que decidiu: o efeito vai, uma vez, e a decisão não se repete', true, DELA, ['u1 efeito-a'], /^$/],
      ['não chegou a gravar, e o cartão continua pendente: o efeito não vai, e ela decide de novo', false, null, [], /Não foi gravado: a sua decisão sobre o cartão “Enviar o DAS à Padaria”, e nada do que ela faria foi feito\. Veja o cartão e decida de novo/],
      ['outra pessoa decidiu antes: o efeito não vai, e ela lê o nome', false, DE_OUTRA, [], /João Lima já tinha aprovado o cartão “Enviar o DAS à Padaria”\. A sua decisão não valeu/],
      ['outra pessoa recusou antes', false, { ...DE_OUTRA, status: 'recusado' }, [], /João Lima já tinha recusado o cartão/],
      ['ela mesma aprovou em outra aba, com outra chave: o cartão é igual, e o efeito daqui não vai', false, DELA, [], /Você já tinha aprovado o cartão/],
    ])('%s', async (_, gravou, ficou, vao, le) => {
      const avisos = vi.fn()
      const voltar = perderAResposta(gravou, ficou)
      decidirComEfeito()
      expect(await emDuvida()).toBe(true)
      expect(api.estadoDoCartao('ct-1')).toBe('conferindo')
      voltar()
      expect(await ate(() => !guardado().includes('duvida'), 9000)).toBe(true)
      banco.aoErro(avisos)
      await pausa(500)
      expect(efeitos()).toEqual(vao)
      expect(decisoes()).toHaveLength(1)
      expect(guardado()).not.toContain('efeito-a')
      expect(api.estadoDoCartao('ct-1')).toBeNull()
      // A última palavra é o que valeu, e não "pode ter sido gravado ou não".
      expect(avisos.mock.calls.map((c) => c[0]).join(' ')).toMatch(le)
      expect(avisos.mock.calls.flat().join(' ')).not.toContain('Pode ter sido')
    }, 20_000)

    it('ela já tinha lido que a resposta não chegou: lê depois que valeu, e isso não é um erro', async () => {
      const avisos = vi.fn((_m: string, _f: boolean, mostrado?: () => void) => mostrado?.())
      banco.aoErro(avisos as never)
      const voltar = perderAResposta(true, DELA)
      decidirComEfeito()
      expect(await ate(() => avisos.mock.calls.some((c) => /Pode ter sido gravado ou não: a resposta sobre a sua decisão não chegou/.test(c[0])))).toBe(true)
      voltar()
      expect(await ate(() => avisos.mock.calls.some((c) => c[0].includes(`Foi gravado: a sua decisão sobre ${CARTAO}`)), 9000)).toBe(true)
      // E o aviso novo diz de qual dúvida é a resposta: a tela tira o "pode ter sido gravado ou não".
      const [duvida, resposta] = (avisos.mock.calls as unknown as [string, boolean, unknown, { certo: boolean; duvidas?: string[]; resolve?: string[] }][]).map((c) => c[3])
      expect([duvida.certo, resposta.certo]).toEqual([false, true])
      expect(duvida.duvidas).toHaveLength(1)
      expect(resposta.resolve).toEqual(duvida.duvidas)
      expect(await ate(() => efeitos().length > 0)).toBe(true)
      expect(efeitos()).toEqual(['u1 efeito-a'])
      expect(await ate(() => !guardado().includes('decisão'))).toBe(true)
    }, 20_000)

    it('sem efeito nenhum, a dúvida também se resolve sozinha', async () => {
      const voltar = perderAResposta(false, DE_OUTRA)
      repos.cartoes.decidir('ct-1', 'aprovado')
      expect(await emDuvida()).toBe(true)
      const avisos = vi.fn()
      banco.aoErro(avisos)
      voltar()
      expect(await ate(() => /João Lima já tinha aprovado/.test(avisos.mock.calls.flat().join(' ')), 9000)).toBe(true)
      expect(api.estadoDoCartao('ct-1')).toBeNull()
    }, 20_000)

    it('o pedido ainda está gravando: a tela não decide nada antes de ele acabar', async () => {
      const voltar = perderAResposta(true, DELA)
      decidirComEfeito()
      expect(await emDuvida()).toBe(true)
      voltar()
      const original = globalThis.fetch
      let vezes = 0
      vi.stubGlobal('fetch', (url: string, o: never) => (url.endsWith('/v1/pedidos/encerrar') && ++vezes === 1 ? Promise.resolve(new Response(JSON.stringify({ codigo: 'PEDIDO_EM_ANDAMENTO', mensagem: 'x' }), { status: 409 })) : original(url, o)))
      expect(await ate(() => vezes === 1, 9000)).toBe(true)
      await pausa(300)
      expect([api.estadoDoCartao('ct-1'), efeitos()]).toEqual(['conferindo', []])
      expect(await ate(() => efeitos().length > 0, 12_000)).toBe(true)
      expect(efeitos()).toEqual(['u1 efeito-a'])
    }, 30_000)

    it('o cartão que só a tela tinha: o mesmo', async () => {
      const voltar = perderAResposta(true, { id: 'k-9', ...DELA, status: 'recusado' })
      repos.cartoes.decidir('k-9', 'recusado', { criarSeFaltar: { resumo_humano: 'Cobrar a Oficina' } })
      repos.telas.lembrar('efeito-k', 'feito')
      expect(await emDuvida()).toBe(true)
      voltar()
      expect(await ate(() => efeitos().length > 0, 9000)).toBe(true)
      expect(efeitos()).toEqual(['u1 efeito-k'])
      expect(decisoes()).toHaveLength(1)
    }, 20_000)

    it('ela sai na dúvida e outra entra: nada vai pela outra, e na volta o efeito vai por ela', async () => {
      const voltar = perderAResposta(true, DELA)
      decidirComEfeito()
      expect(await emDuvida()).toBe(true)
      passar('u2')
      voltar()
      await pausa(2500)
      expect(efeitos()).toEqual([])
      passar('u1')
      expect(await ate(() => efeitos().length > 0, 9000)).toBe(true)
      await pausa(300)
      expect(efeitos()).toEqual(['u1 efeito-a'])
      expect(decisoes()).toHaveLength(1)
    }, 25_000)

    it('a sessão acaba com a decisão no caminho: o efeito também espera o cartão', async () => {
      segurar = (p) => (p.caminho.endsWith('aprovacao.decidir') ? (chavesGravadas.add(p.chave!), { json: { resultado: 'ok', dados: {} } }) : null)
      decidirComEfeito()
      expect(await ate(() => presos.length > 0)).toBe(true)
      doServidor = { cartao_aprovacao: [cartao('ct-1', DELA)] }
      passar('u2')
      segurar = null
      presos.splice(0).forEach((f) => f())
      await pausa(1500)
      expect(efeitos()).toEqual([])
      passar('u1')
      expect(await ate(() => efeitos().length > 0, 9000)).toBe(true)
      expect(efeitos()).toEqual(['u1 efeito-a'])
      expect(decisoes()).toHaveLength(1)
    }, 25_000)

    it('a aba fecha na dúvida: a próxima confere o cartão e leva o efeito', async () => {
      const voltar = perderAResposta(true, DELA)
      const nossa = Object.keys(local).find((k) => k.startsWith('heild:fila-api:'))
      decidirComEfeito()
      expect(await emDuvida()).toBe(true)
      const chave = nossa ?? Object.keys(local).find((k) => k.startsWith('heild:fila-api:') && local[k].includes('duvida'))!
      const fila = local.getItem(chave)!
      local.removeItem(chave)
      voltar()
      local.setItem('heild:fila-api:esc-1:fechada', fila)
      repos.telas.lembrar('outra', 1)
      expect(await ate(() => efeitos().length > 0, 9000)).toBe(true)
      await pausa(300)
      expect(efeitos()).toEqual(['u1 efeito-a'])
      expect(decisoes()).toHaveLength(1)
    }, 20_000)

    it.each([
      [true, ['u1 efeito-tarde']],
      [false, []],
    ])('o efeito que só fica pronto na dúvida segue a decisão (gravou: %s)', async (gravou, vao) => {
      const { efeitoDaDecisao } = await import('../../app/src/nucleo/continuar')
      const voltar = perderAResposta(gravou, gravou ? DELA : null)
      let chegou = () => {}
      const servico = new Promise<void>((ok) => (chegou = ok))
      repos.cartoes.decidir('ct-1', 'aprovado')
      void servico.then(efeitoDaDecisao(() => repos.telas.lembrar('efeito-tarde', 'x')))
      expect(await ate(() => guardado().includes('sua decisão'))).toBe(true)
      chegou()
      await pausa(100)
      voltar()
      expect(await ate(() => !guardado().includes('duvida'), 9000)).toBe(true)
      await pausa(1500)
      expect(efeitos()).toEqual(vao)
    }, 20_000)
  })

  it('o efeito que esperava um serviço não sai pela conta de quem entrou', async () => {
    const { efeitoDaDecisao } = await import('../../app/src/nucleo/continuar')
    let chegou = () => {}
    const servico = new Promise<void>((ok) => (chegou = ok))
    repos.cartoes.decidir('ct-1', 'aprovado')
    void servico.then(efeitoDaDecisao(() => repos.telas.lembrar('efeito-servico', 'x')))
    expect(await ate(() => decisoes().length === 1 && !guardado().includes('aprovacao.decidir'))).toBe(true)
    passar('u2')
    chegou()
    await pausa(500)
    expect(pedidos.filter((p) => JSON.stringify(p.corpo).includes('efeito-servico'))).toEqual([])
  })

  it('o efeito de uma decisão não roda na sessão seguinte, seja qual for a promessa que o esperava', async () => {
    const { comecarDecisao, efeitoDaDecisao, encerrarContinuacoes } = await import('../../app/src/nucleo/continuar')
    const rodou: string[] = []
    comecarDecisao({ chave: 'k' } as never)
    const efeito = efeitoDaDecisao((qual: string) => void rodou.push(qual))
    efeito('na sessão dela')
    encerrarContinuacoes()
    efeito('na seguinte')
    expect(rodou).toEqual(['na sessão dela'])
  })

  describe('a decisão valeu, e um efeito dela ainda espera um serviço', () => {
    const naFila = (casa: string) => Object.keys(local).find((k) => k.startsWith('heild:fila-api:') && local[k].includes(casa))
    const PARCELA = /A parcela da cobrança FAT-\S+ não foi criada\. A sua decisão valeu, mas a página ou a sessão acabou antes desta parte/
    const parcelas = () => pedidos.filter((p) => JSON.stringify(p.corpo).includes('parcelas.criar')).map((p) => p.quem)
    /** Aprova a cobrança avulsa: ela é criada já, e a parcela só quando o provedor responde. */
    const aprovarCobranca = async () => {
      const { decidirCartaoFin } = (await import(/* @vite-ignore */ path.resolve(import.meta.dirname, '../../app/src/telas/financeiro/cartoes.ts'))) as { decidirCartaoFin: (id: string, d: 'aprovar', ctx: never) => void }
      doServidor = {
        contrato_honorarios: [linha('ch-1', { cliente_id: 'c1', numero: 'CT-1', versao: 1, situacao: 'ativo' })],
        servico_avulso: [linha('av-1', { cliente_id: 'c1', descricao: 'Certidão', valor: 100, situacao: 'a_faturar', origem: 'pedido' })],
        cartao_aprovacao: [cartao('s07-em', { argumentos: { tipo: 'emitir_avulsa', cliente_id: 'c1', avulsos: ['av-1'], despesas: [], vencimento: '2026-12-10' } })],
      }
      banco.aplicarDoServidor(Object.entries(doServidor).flatMap(([tabela, ls]) => ls.map((l) => ({ tabela, linha: l }))) as never)
      const loja = { decidir: (id: string) => repos.cartoes.decidir(id, 'aprovado'), toast: () => {}, toastErro: (m: string) => { throw new Error(m) } }
      decidirCartaoFin('s07-em', 'aprovar', { loja, usuario: { nome: 'u1', papel: 'administrador' }, permissoes: { gere: [] } } as never)
      expect(api.estadoDoCartao('s07-em')).toBe('enviando')
      expect(await ate(() => pedidos.some((p) => JSON.stringify(p.corpo).includes('cobrancas.criar')) && !guardado().includes('aprovacao.decidir'), 3000)).toBe(true)
      expect(naFila('"espera":'), 'o provedor ainda não respondeu').toBeTruthy()
      expect(api.estadoDoCartao('s07-em')).toBe('falta')
      expect(api.efeitosPorConcluir()).toEqual([expect.stringMatching(/^a parcela da cobrança FAT-/)])
    }

    it('com ela na tela, a parcela vai, e o cartão deixa de dizer que falta', async () => {
      const avisos = vi.fn()
      banco.aoErro(avisos)
      await aprovarCobranca()
      expect(await ate(() => parcelas().length > 0, 9000)).toBe(true)
      expect(await ate(() => api.estadoDoCartao('s07-em') === null)).toBe(true)
      expect(naFila('espera')).toBeUndefined()
      expect(avisos).not.toHaveBeenCalled()
    }, 20_000)

    it('ela toca em "Sair": a saída espera a resposta, e a parcela vai antes', async () => {
      await aprovarCobranca()
      expect(api.faltaEnviar()).toBeGreaterThan(0)
      await api.escoar()
      expect(parcelas()).toEqual(['u1'])
      expect(api.faltaEnviar()).toBe(0)
    }, 20_000)

    it('a sessão acaba sem esperar: nada vai pela outra, e na volta ela lê o que faltou', async () => {
      await aprovarCobranca()
      const avisos = vi.fn()
      banco.aoErro(avisos)
      passar('u2')
      await pausa(3000)
      expect(avisos.mock.calls.flat().join(' ')).not.toMatch(/parcela da cobrança/)
      passar('u1')
      expect(await ate(() => PARCELA.test(avisos.mock.calls.flat().join(' ')), 9000)).toBe(true)
      expect(parcelas()).toEqual([])
      // E o aviso leva à cobrança, onde ela refaz.
      const [, , mostrado, mais] = avisos.mock.calls.find((c) => PARCELA.test(c[0]))! as [string, boolean, () => void, { destino: unknown }]
      expect(mais.destino).toMatchObject({ modulo: 'financeiro', aba: 'cobranca', fatura: expect.any(String) })
      mostrado()
      expect(guardado()).not.toContain('parcela da cobrança')
    }, 25_000)

    it('a página fecha: a próxima diz o que faltou', async () => {
      await aprovarCobranca()
      const chave = naFila('"espera":')!
      const fila = (JSON.parse(local.getItem(chave)!) as { espera?: unknown }[]).filter((x) => x.espera)
      local.setItem('heild:fila-api:esc-1:fechada', JSON.stringify(fila.map((x) => ({ ...x, chave: 'k-da-fechada', sessao: 'fechada 1', decidida: 'fechada 1' }))))
      const avisos = vi.fn()
      banco.aoErro(avisos)
      repos.telas.lembrar('outra', 1)
      expect(await ate(() => PARCELA.test(avisos.mock.calls.flat().join(' ')), 9000)).toBe(true)
    }, 20_000)

    it('a decisão foi recusada: não sobra aviso de que faltou uma parte', async () => {
      const voltar = recusando((corpo) => corpo.includes('s07-em'))
      const avisos = vi.fn()
      banco.aoErro(avisos)
      try {
        const { faltaDaDecisao } = await import('../../app/src/nucleo/continuar')
        banco.aplicarDoServidor([{ tabela: 'cartao_aprovacao', linha: cartao('s07-em') as never }])
        repos.cartoes.decidir('s07-em', 'aprovado')
        faltaDaDecisao({ nome: 'a parcela', semEle: 'não foi criada', destino: { modulo: 'financeiro' } })
        expect(await ate(() => avisos.mock.calls.length > 0)).toBe(true)
        passar('u2')
        await pausa(500)
        expect(guardado()).not.toContain('a parcela')
      } finally {
        voltar()
      }
    }, 20_000)
  })

  it('a que a página anterior deixou não vai com a nova', async () => {
    const outra = 'heild:fila-api:esc-1:fechada'
    local.setItem(outra, JSON.stringify([{ escritorio: ESC, chave: 'k-1', ator: { tipo: 'pessoa', usuario_id: 'u1' }, sessao: 'fechada 3', feita_em: Date.now(), oque: 'o cartão “Enviar o DAS à Padaria”', comando: { tipo: 'ferramenta', ferramenta: 'aprovacao.decidir', entrada: { cartao_id: 'ct-1', decisao: 'aprovado' }, ids: [] } }]))
    repos.telas.lembrar('outra', 1)
    expect(await ate(() => local.getItem(outra) === null && guardado().includes('não foi enviada'))).toBe(true)
    await pausa(200)
    expect(decisoes()).toEqual([])
  })

  /** Um lote de cartões que só a tela tem: cada decisão seguida do que a tela faz por causa dela. */
  const recusando = (qual: (corpo: string) => boolean) => {
    const original = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, o: { body?: string }) => (/aprovacao\.decidir|cartao\.atualizar|operacoes/.test(url) && qual(o.body ?? '') ? Promise.resolve(new Response(JSON.stringify({ codigo: 'JA_DECIDIDO', mensagem: 'Outra pessoa já decidiu.' }), { status: 409 })) : original(url, o as never)))
    return () => void vi.stubGlobal('fetch', original)
  }
  const efeitosMandados = () => pedidos.filter((p) => p.caminho.endsWith('tela.lembrar')).map((p) => /efeito-k\d/.exec(JSON.stringify(p.corpo))?.[0]).filter(Boolean)

  it.each([
    [2, 1],
    [2, 2],
    [3, 1],
    [3, 2],
    [3, 3],
    [3, 0],
  ])('lote de %i com o %iº recusado: cada efeito segue a sua decisão', async (quantos, recusado) => {
    const lote = Array.from({ length: quantos }, (_, i) => `k${i + 1}`)
    const voltar = recusando((corpo) => corpo.includes(`"k${recusado}"`) && corpo.includes('cartoes.decidir'))
    const avisos = vi.fn()
    banco.aoErro(avisos)
    try {
      for (const id of lote) {
        repos.cartoes.decidir(id, 'aprovado', { criarSeFaltar: { resumo_humano: `Cartão ${id}` } })
        repos.telas.lembrar(`efeito-${id}`, 'feito')
      }
      const valem = lote.filter((id) => id !== `k${recusado}`).map((id) => `efeito-${id}`)
      expect(await ate(() => efeitosMandados().length >= valem.length)).toBe(true)
      await pausa(300)
      expect(efeitosMandados()).toEqual(valem)
      if (recusado) expect(avisos.mock.calls.flat().join(' ')).toContain('Outra pessoa já decidiu')
    } finally {
      voltar()
    }
  })

  it('o que a decisão deixou para depois não acontece se ela não valeu, nem quando a rede volta', async () => {
    const { adiar, efeitoDaDecisao } = await import('../../app/src/nucleo/continuar')
    let chegou = () => {}
    const servico = new Promise<void>((ok) => (chegou = ok))
    const rodou: string[] = []
    const decidirCom = (id: string) => {
      repos.cartoes.decidir(id, 'aprovado', { criarSeFaltar: { resumo_humano: id } })
      adiar(() => (rodou.push(`tempo ${id}`), repos.telas.lembrar(`efeito-${id}`, 'tempo')), 400)
      void servico.then(efeitoDaDecisao(() => (rodou.push(`serviço ${id}`), repos.telas.lembrar(`efeito-${id}`, 'serviço'))))
    }
    const voltar = recusando((corpo) => corpo.includes('"k1"'))
    decidirCom('k1')
    decidirCom('k2')
    expect(await ate(() => guardado().includes('JA_DECIDIDO') || !guardado().includes('cartoes.decidir'))).toBe(true)
    await pausa(150)
    voltar()
    chegou()
    await pausa(1200)
    // O relógio da tela anda (é ele que fecha um aviso), mas o que ele grava não vai. O serviço nem chama.
    expect(rodou.sort()).toEqual(['serviço k2', 'tempo k1', 'tempo k2'])
    expect(efeitosMandados()).toEqual(['efeito-k2', 'efeito-k2'])
    // E a escrita que não tem a ver com decisão nenhuma continua indo.
    repos.telas.lembrar('efeito-k9', 'outra')
    expect(await ate(() => efeitosMandados().includes('efeito-k9'))).toBe(true)
  }, 15_000)

  it('no Financeiro, sem rede: "Cliente aceitou no app" e a assinatura do aditivo não vão quando ela volta', async () => {
    // Telas não entram na conferência de tipos do servidor: o caminho só se sabe ao rodar.
    const { decidirCartaoFin } = (await import(/* @vite-ignore */ path.resolve(import.meta.dirname, '../../app/src/telas/financeiro/cartoes.ts'))) as { decidirCartaoFin: (id: string, d: 'aprovar', ctx: never) => void }
    doServidor = {
      servico_avulso: [linha('av-1', { cliente_id: 'c1', descricao: 'Certidão', valor: 100, situacao: 'proposto', origem: 'pedido' })],
      contrato_honorarios: [linha('ch-1', { cliente_id: 'c1', numero: 'CT-1', versao: 1, situacao: 'ativo' })],
      cartao_aprovacao: [cartao('s07-av', { argumentos: { tipo: 'propor_avulso', avulso_id: 'av-1' } }), cartao('s07-ad', { argumentos: { tipo: 'aditivo_assinatura', contrato_id: 'ch-1', resumo: 'Faixa' } })],
    }
    banco.aplicarDoServidor(Object.entries(doServidor).flatMap(([tabela, ls]) => ls.map((l) => ({ tabela, linha: l }))) as never)
    const loja = { decidir: (id: string) => repos.cartoes.decidir(id, 'aprovado'), toast: () => {}, toastErro: (m: string) => { throw new Error(m) } }
    const ctx = { loja, usuario: { nome: 'u1', papel: 'administrador' }, permissoes: { gere: [] } } as never
    const original = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, o: never) => (/ferramentas|operacoes/.test(url) ? Promise.reject(new TypeError('caiu')) : original(url, o)))
    try {
      decidirCartaoFin('s07-av', 'aprovar', ctx)
      decidirCartaoFin('s07-ad', 'aprovar', ctx)
      expect(await ate(() => guardado().includes('sua decisão'))).toBe(true)
      // Os dois efeitos vêm 5 s e 6 s depois, ainda sem rede. Ela volta em seguida.
      await pausa(8000)
    } finally {
      vi.stubGlobal('fetch', original)
    }
    repos.telas.lembrar('efeito-k9', 'a fila anda')
    expect(await ate(() => efeitosMandados().includes('efeito-k9'), 9000)).toBe(true)
    await pausa(500)
    expect(pedidos.filter((p) => /av-1|aceitou|assinado|adit/i.test(JSON.stringify(p.corpo) + p.caminho)).map((p) => p.caminho)).toEqual([])
  }, 25_000)

  it('resposta do Timesheet que esperou a rede leva o período que a pessoa leu; se a sessão cresceu, ela lê qual item não foi, e por quê', async () => {
    const DE = '2026-11-20T13:00:00.000Z'
    const item = (fim: string) => linha('ic-1', { usuario_id: 'u1', tipo: 'buraco', inicio: DE, fim, situacao: 'pendente', expira_em: '2099-01-01T00:00:00.000Z', setor_id: 'fiscal', texto: 'Das 10h às 10h30, sem registro', sugestao: { rotulo: 'Reunião', atividade_id: 'at-1', minutos: 30 } })
    banco.aplicarDoServidor([{ tabela: 'item_confirmacao', linha: item('2026-11-20T13:30:00.000Z') as never }])
    const original = globalThis.fetch
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('caiu')))
    const avisos = vi.fn()
    banco.aoErro(avisos)
    repos.itensConfirmacao.confirmar('ic-1', 'sugestao', { periodo: { inicio: DE, fim: '2026-11-20T13:30:00.000Z' } })
    await pausa(300)
    // A sessão seguiu contando no servidor enquanto a resposta esperava a rede.
    doServidor = { item_confirmacao: [item('2026-11-20T14:10:00.000Z')] }
    segurar = (p) => (p.caminho.endsWith('timesheet.confirmar') ? { status: 422, json: { codigo: 'REGRA_DE_NEGOCIO', mensagem: 'O período mudou: veja a pergunta de novo.' } } : null)
    presos = []
    vi.stubGlobal('fetch', original)
    const soltar = setInterval(() => presos.splice(0).forEach((f) => f()), 20)
    try {
      expect(await ate(() => pedidos.some((p) => p.caminho.endsWith('timesheet.confirmar')), 9000)).toBe(true)
      expect((pedidos.find((p) => p.caminho.endsWith('timesheet.confirmar'))!.corpo as { periodo: unknown }).periodo).toEqual({ inicio: DE, fim: '2026-11-20T13:30:00.000Z' })
      expect(await ate(() => /mudou/.test(avisos.mock.calls.flat().join(' ')))).toBe(true)
      expect(avisos.mock.calls.flat().map(String).join(' | ')).toMatch(/Não foi gravado: O período mudou: veja a pergunta de novo\. Era o item Das 10h às 10h30, sem registro\./)
    } finally {
      clearInterval(soltar)
    }
  }, 20_000)

  describe('correção de cartão', () => {
    const corrigir = (valor: number) => repos.cartoes.atualizar('ct-1', { argumentos: { valor }, extras: { assinatura_argumentos: `v${valor}` } })
    const valorNaTela = () => (repos.cartoes.obter('ct-1')!.argumentos as { valor: number }).valor
    const correcoes = () => pedidos.filter((p) => p.caminho.endsWith('cartao.atualizar'))
    beforeEach(() => banco.aplicarDoServidor([{ tabela: 'cartao_aprovacao', linha: cartao('ct-1', { argumentos: { valor: 100 } }) as never }]))

    it('com o servidor de pé, vai na hora, e a decisão atrás', async () => {
      corrigir(80)
      repos.cartoes.decidir('ct-1', 'editado_e_aprovado')
      expect(await ate(() => correcoes().length === 1 && decisoes().length === 1)).toBe(true)
      await pausa(200)
      expect(guardado()).not.toMatch(/não foi enviada/)
    })

    it('sem rede, não vai depois: a pessoa lê, e o cartão volta na hora ao que valia, mesmo corrigido duas vezes', async () => {
      const original = globalThis.fetch
      vi.stubGlobal('fetch', () => Promise.reject(new TypeError('caiu')))
      const avisos = vi.fn()
      banco.aoErro(avisos)
      try {
        corrigir(80)
        corrigir(70)
        expect(valorNaTela()).toBe(70)
        expect(await ate(() => valorNaTela() === 100)).toBe(true)
        expect(await ate(() => avisos.mock.calls.length > 0)).toBe(true)
        expect(avisos.mock.calls.flat().join(' ')).toMatch(/correção/)
      } finally {
        vi.stubGlobal('fetch', original)
      }
      await pausa(2500)
      expect(correcoes()).toEqual([])
    }, 15_000)

    it('recusada, a decisão que vinha atrás dela não vai: aprovaria o cartão sem a correção', async () => {
      const voltar = recusando((corpo) => corpo.includes('"campos"'))
      const avisos = vi.fn()
      banco.aoErro(avisos)
      try {
        corrigir(80)
        repos.cartoes.decidir('ct-1', 'editado_e_aprovado')
        repos.telas.lembrar('efeito-k1', 'feito')
        expect(await ate(() => avisos.mock.calls.length > 0)).toBe(true)
        await pausa(300)
        expect(decisoes()).toEqual([])
        expect(efeitosMandados()).toEqual([])
        expect(avisos.mock.calls.flat().join(' ')).toMatch(/a sua decisão sobre o cartão “Enviar o DAS à Padaria” não foi enviada/)
      } finally {
        voltar()
      }
    })

    it.each([
      ['gravou', true, 80, /Foi gravado: a sua correção/],
      ['não gravou', false, 100, /Não foi gravado: a sua correção/],
    ])('a resposta se perdeu (%s): o cartão não aceita decisão até mostrar o que o servidor tem', async (_, gravou, vale, le) => {
      const original = globalThis.fetch
      let leitura: (() => void) | null = null
      let prender = false
      vi.stubGlobal('fetch', async (url: string, o: { headers: Record<string, string> }) => {
        // O servidor acaba de gravar entre a releitura da tela e a pergunta: só a leitura de depois dela traz o que vale.
        if (url.endsWith('/v1/pedidos/encerrar')) {
          doServidor = { cartao_aprovacao: [cartao('ct-1', { argumentos: { valor: vale } })] }
          prender = true
        }
        // A pergunta já foi respondida, e a leitura do cartão ainda não chegou.
        if (prender && url.includes('classes=1,2')) await new Promise<void>((ok) => (leitura = ok))
        const r = await original(url, o as never)
        if (!url.includes('cartao.atualizar')) return r
        if (!gravou) chavesGravadas.delete(o.headers['idempotency-key'])
        throw new TypeError('caiu na volta')
      })
      const avisos = vi.fn((_m: string, _f: boolean, mostrado?: () => void) => mostrado?.())
      banco.aoErro(avisos as never)
      const decidirAgora = () => repos.cartoes.decidir('ct-1', 'aprovado')
      try {
        doServidor = { cartao_aprovacao: [cartao('ct-1', { argumentos: { valor: 100 } })] }
        corrigir(80)
        expect(await ate(() => api.estadoDoCartao('ct-1') === 'corrigindo' && valorNaTela() === 100)).toBe(true)
        let aoSoltar: number | null = null
        const parar = api.aoMudarFila(() => {
          if (aoSoltar === null && api.estadoDoCartao('ct-1') === null) aoSoltar = valorNaTela()
        })
        expect(decidirAgora).toThrow(/ainda não respondeu sobre este cartão/)
        expect(await ate(() => !!leitura, 9000)).toBe(true)
        expect(valorNaTela()).toBe(100)
        // O servidor já disse se gravou, mas a tela ainda não mostra: o botão espera a leitura.
        expect(decidirAgora).toThrow(/ainda não respondeu sobre este cartão/)
        prender = false
        leitura!()
        expect(await ate(() => api.estadoDoCartao('ct-1') === null, 9000)).toBe(true)
        parar()
        expect(aoSoltar, 'o que a tela mostra no instante em que os botões voltam').toBe(vale)
        expect(decisoes()).toEqual([])
        decidirAgora()
        expect(await ate(() => decisoes().length === 1)).toBe(true)
        expect(correcoes()).toHaveLength(1)
        expect(avisos.mock.calls.map((c) => c[0]).join(' ')).toMatch(le)
      } finally {
        vi.stubGlobal('fetch', original)
      }
    }, 25_000)

    it('a pessoa sai com a correção presa: não vai nem quando ela volta', async () => {
      segurar = (p) => (p.caminho.endsWith('tela.lembrar') ? { json: { resultado: 'ok', dados: {} } } : null)
      repos.telas.lembrar('na-frente', 1)
      corrigir(80)
      expect(await ate(() => presos.length > 0)).toBe(true)
      passar('u2')
      segurar = null
      presos.splice(0).forEach((f) => f())
      await pausa(500)
      passar('u1')
      await pausa(1200)
      expect(correcoes()).toEqual([])
    }, 15_000)
  })

  describe('o efeito guardado de uma decisão que valeu', () => {
    const conta = (mais: Record<string, unknown> = {}) => linha('cp-1', { titular_tipo: 'escritorio', fornecedor: 'Energia', vencimento: '2026-12-20', competencia: '2026-12', origem: 'manual', categoria: 'outros', situacao: 'aguardando_aprovacao', valor: 100, ...mais })
    const agendar = () => repos.contasPagar.atualizar('cp-1', { situacao: 'agendada' }, { texto: 'agendou Energia' })
    /** O que a tela mandou para a conta a pagar: a mudança e a versão que ela disse ter visto. */
    const daConta = () =>
      pedidos
        .filter((p) => JSON.stringify(p.corpo).includes('"cp-1"') && !p.caminho.endsWith('aprovacao.decidir'))
        .map((p) => ((p.corpo.vistas ?? (p.corpo.heild_tela as { vistas?: unknown } | undefined)?.vistas) as Record<string, Record<string, number>> | undefined)?.conta_pagar?.['cp-1'] ?? null)
    const responderA = (qual: (corpo: string) => Response | null) => {
      const original = globalThis.fetch
      vi.stubGlobal('fetch', async (url: string, o: { body?: string }) => {
        const r = await original(url, o as never)
        return (o.body?.includes('"cp-1"') && qual(o.body)) || r
      })
    }
    afterEach(() => void vi.stubGlobal('fetch', fetchSurdo))
    let vista = 0
    beforeEach(() => {
      const l = conta()
      vista = l.versao_linha
      banco.aplicarDoServidor([{ tabela: 'conta_pagar', linha: l as never }])
    })

    it('leva a versão que a decisão viu, mesmo que a linha mude antes de ele sair; o que não é efeito não leva', async () => {
      const { efeitoDaDecisao } = await import('../../app/src/nucleo/continuar')
      repos.cartoes.decidir('ct-1', 'aprovado')
      const depois = efeitoDaDecisao(agendar)
      // Outra pessoa paga a conta, e a leitura traz a mudança dela à tela antes de o efeito ficar pronto.
      banco.aplicarDoServidor([{ tabela: 'conta_pagar', linha: conta({ situacao: 'paga' }) as never }])
      depois()
      expect(await ate(() => daConta().length === 1)).toBe(true)
      expect(daConta()).toEqual([vista])
      await pausa(50)
      agendar()
      expect(await ate(() => daConta().length === 2)).toBe(true)
      expect(daConta()[1]).toBeNull()
    })

    it('dois efeitos na mesma linha: o segundo parte de onde o primeiro a deixou', async () => {
      responderA((corpo) => new Response(JSON.stringify({ resultado: 'ok', dados: {}, linhas: { conta_pagar: [{ ...conta({ situacao: 'agendada' }), versao_linha: corpo.includes('de novo') ? 9002 : 9001 }] } }), { status: 200 }))
      repos.cartoes.decidir('ct-1', 'aprovado')
      agendar()
      repos.contasPagar.atualizar('cp-1', { alerta: 'de novo' }, { texto: 'de novo' })
      expect(await ate(() => daConta().length === 2)).toBe(true)
      expect(daConta()).toEqual([vista, 9001])
    })

    it('outra pessoa mudou a linha: quem decidiu lê quem foi, o que fez e o que não foi feito', async () => {
      responderA(() => new Response(JSON.stringify({ codigo: 'VERSAO_DESATUALIZADA', mensagem: 'mudou', detalhes: { tabela: 'conta_pagar', id: 'cp-1', quem: 'João Lima', fez: 'João Lima pagou Energia' } }), { status: 409 }))
      const avisos = vi.fn()
      banco.aoErro(avisos)
      repos.cartoes.decidir('ct-1', 'aprovado')
      agendar()
      expect(await ate(() => avisos.mock.calls.length > 0)).toBe(true)
      const dito = avisos.mock.calls.flat().join(' ')
      expect(dito).toMatch(/João Lima já tinha mudado .*Energia.*\(“João Lima pagou Energia”\)/)
      expect(dito).toMatch(/a sua decisão sobre o cartão “Enviar o DAS à Padaria” faria ali não foi feito\. A decisão valeu/)
      await pausa(300)
      expect(daConta()).toHaveLength(1)
    })

    it.each([
      ['23 horas depois, ainda vai', 23, true],
      ['25 horas depois, não vai, e o aviso diz de que cartão era', 25, false],
    ])('%s', async (_, horas, vai) => {
      const original = globalThis.fetch
      vi.stubGlobal('fetch', (url: string, o: { body?: string }) => (o.body?.includes('"cp-1"') ? Promise.reject(new TypeError('caiu')) : original(url, o as never)))
      repos.cartoes.decidir('ct-1', 'aprovado')
      agendar()
      expect(await ate(() => decisoes().length === 1 && !guardado().includes('aprovacao.decidir') && guardado().includes('cp-1'))).toBe(true)
      await pausa(300)
      pedidos = []
      const avisos = vi.fn()
      banco.aoErro(avisos)
      const agora = Date.now()
      const relogio = vi.spyOn(Date, 'now').mockImplementation(() => agora + horas * 3_600_000)
      try {
        vi.stubGlobal('fetch', original)
        repos.telas.lembrar('a-fila-anda', 1)
        if (vai) {
          for (let i = 0; i < 500 && !daConta().length; i++) await pausa(10)
          expect(daConta()).toEqual([vista])
        } else {
          for (let i = 0; i < 800 && !/24 horas/.test(avisos.mock.calls.flat().join(' ')); i++) await pausa(10)
          expect(daConta()).toEqual([])
          expect(avisos.mock.calls.flat().join(' ')).toMatch(/era efeito da sua decisão de \d\d\/\d\d sobre o cartão “Enviar o DAS à Padaria”, passou de 24 horas/)
          expect(avisos.mock.calls.flat().join(' ')).toContain('Energia')
        }
      } finally {
        relogio.mockRestore()
      }
    }, 20_000)

    it('"Apagar agora" na entrada: o aviso diz o que faltava enviar, pelo nome', async () => {
      const original = globalThis.fetch
      vi.stubGlobal('fetch', (url: string, o: { body?: string }) => (o.body?.includes('"cp-1"') ? Promise.reject(new TypeError('caiu')) : original(url, o as never)))
      repos.cartoes.decidir('ct-1', 'aprovado')
      agendar()
      expect(await ate(() => decisoes().length === 1 && !guardado().includes('aprovacao.decidir'))).toBe(true)
      await pausa(300)
      await api.apagarGuardadas()
      expect(guardado()).toMatch(/Energia.*faltava enviar isto de decisões suas, e foi apagado nesta máquina/)
      expect(guardado()).not.toContain('agendada')
    }, 15_000)
  })

  it('o aviso da mensagem que não entrou diz com quem é a conversa, e não o id dela', async () => {
    banco.aplicarDoServidor([{ tabela: 'conversa', linha: linha('cv-7f3a', { setor: 'dp', extras: { pessoa_nome: 'Marta Reis' } }) as never }])
    const original = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, o: { method?: string }) => (o.method === 'POST' && /operacoes|ferramentas|linhas/.test(url) ? Promise.resolve(new Response(JSON.stringify({ codigo: 'SEM_PERMISSAO', mensagem: 'Não pode.' }), { status: 403 })) : original(url, o as never)))
    const avisos = vi.fn()
    banco.aoErro(avisos)
    try {
      repos.mensagens.criar({ conversa_id: 'cv-7f3a', autor_tipo: 'usuario', corpo: 'oi' } as never)
      expect(await ate(() => avisos.mock.calls.length > 0)).toBe(true)
    } finally {
      vi.stubGlobal('fetch', original)
    }
    expect(avisos.mock.calls.flat().join(' ')).toContain('na conversa com Marta Reis')
    expect(avisos.mock.calls.flat().join(' ')).not.toContain('cv-7f3a')
  })
})

describe('duas abas num navegador sem Web Locks', () => {
  // O Node 24 traz Web Locks e o 22 não: aqui elas faltam nos dois, para as duas abas.
  const doNode = globalThis.navigator
  beforeAll(() => void vi.stubGlobal('navigator', { onLine: true }))
  afterAll(() => void vi.stubGlobal('navigator', doNode))

  it('a fila que uma adota da outra ainda aberta vai com a mesma chave: o servidor grava uma vez só', async () => {
    const chaves: string[] = []
    const original = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, o: { headers?: Record<string, string> }) => (url.endsWith('mensagem_interna.enviar') && chaves.push(o.headers!['idempotency-key']!), original(url, o as never)))
    try {
      segurar = (p) => (p.caminho.endsWith('mensagem_interna.enviar') ? { json: { resultado: 'ok', dados: {} } } : null)
      api.enfileirar(ESC, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { corpo: 'uma vez' }, ids: [] }, naTela)
      const primeira = api.persistir(ESC, [], banco.exportar()).catch(() => undefined)
      expect(await ate(() => presos.length === 1)).toBe(true)
      expect('locks' in navigator).toBe(false)
      vi.resetModules()
      const { Banco } = await import('../../app/src/nucleo/banco/banco')
      const { adaptadorApi } = await import('../../app/src/nucleo/banco/api')
      const outra = adaptadorApi({ url: 'https://api.heild.test' })
      const b = new Banco(outra)
      ;(outra as AdaptadorApi & { ligar(b: Banco): void }).ligar(b)
      outra.definirLeitor(() => naTela)
      const aberta = b.abrir(ESC, () => {
        throw new Error('sem semente')
      })
      expect(await ate(() => presos.length === 2)).toBe(true)
      segurar = null
      presos.splice(0).forEach((f) => f())
      await Promise.all([primeira, aberta])
      await pausa(300)
      expect(chaves).toHaveLength(2)
      expect(new Set(chaves).size).toBe(1)
      expect(guardado()).not.toContain('uma vez')
    } finally {
      vi.stubGlobal('fetch', original)
    }
  }, 15_000)
})

describe('pedido ao Assistente', () => {
  const comAdaptador = async (adaptador: Record<string, unknown>) => {
    const assistente = await import('../../app/src/ambiente/assistente-servidor')
    const { banco: daTela } = await import('../../app/src/nucleo/banco')
    daTela.adaptador = { nome: 'api', ...adaptador } as never
    return assistente
  }

  it('leva a chave na entrada, a mesma do cabeçalho, e uma por pedido', async () => {
    const chamadas: { chave: unknown; daEntrada: unknown }[] = []
    const { pedirAoAssistente } = await comAdaptador({ chamarFerramenta: async (_f: string, e: Record<string, unknown>, o: { chave?: string }) => (chamadas.push({ chave: o.chave, daEntrada: e.chave_idempotencia }), { status: 200, dados: { pedido_id: 'p' }, mensagem: null }) })
    await pedirAoAssistente('Feche a folha', {})
    await pedirAoAssistente('Feche a folha', {})
    expect(chamadas.every((c) => typeof c.chave === 'string' && c.chave === c.daEntrada)).toBe(true)
    expect(new Set(chamadas.map((c) => c.chave)).size).toBe(2)
  })

  it('o mesmo texto pedido em outra conversa não é tomado por este', async () => {
    const { createHash } = await import('node:crypto')
    const em = Date.now()
    const marca = createHash('sha256').update('Feche a folha').digest('hex')
    let chegaram: [string, number][] = []
    const { procurarPedido } = await comAdaptador({ consultar: async () => ({ linhas: chegaram.map(([ref, quando]) => ({ ator_id: 'u1', argumentos_resumo: { texto_hash: marca }, resultado_ref: ref, criado_em: new Date(quando).toISOString() })), haMais: false }) })
    const procurar = (quando: number, iguais: number[], usados = new Set<string>()) => procurarPedido('Feche a folha', quando, 'u1', usados, iguais)
    chegaram = [['p-1', em]]
    expect(await procurar(em, [])).toEqual({ pedidoId: 'p-1' })
    expect(await procurar(em, [em + 60_000]), 'chegou um de dois').toBe('nao_sei')
    expect(await procurar(em, [], new Set(['p-1'])), 'o que chegou é o da outra').toBe('nao_chegou')
    chegaram = [['p-2', em + 60_000], ['p-1', em]]
    expect(await procurar(em, [em + 60_000])).toEqual({ pedidoId: 'p-1' })
    expect(await procurar(em + 60_000, [em])).toEqual({ pedidoId: 'p-2' })
  })
})

describe('o que a tela deixou para depois', () => {
  it('temporizador, serviço simulado e resposta do navegador morrem com a sessão; o de quem entrou vale', async () => {
    const c = await import('../../app/src/nucleo/continuar')
    const feitos: string[] = []
    let copiou = () => {}
    c.adiar(() => feitos.push('adiar'), 30)
    c.repetir(() => feitos.push('repetir'), 30)
    void c.esperar(30).then(() => feitos.push('esperar'))
    void c.daSessao(new Promise<void>((ok) => (copiou = ok))).then(() => feitos.push('daSessao'))
    entrar('u2')
    copiou()
    c.adiar(() => feitos.push('de u2'), 30)
    await pausa(120)
    expect(feitos).toEqual(['de u2'])
  })

  it('a escrita em nome de quem saiu, feita por algo que escapou, fica guardada e não sai', async () => {
    entrar('u2')
    await ate(() => ids('tarefa').includes('tarefa-de-u2') && !banco.trocando)
    pedidos = []
    api.enfileirar(ESC, { tipo: 'ferramenta', ferramenta: 'mensagem_interna.enviar', entrada: { corpo: 'atrasada' }, ids: [] }, { tipo: 'pessoa', usuario_id: 'u1' })
    await api.persistir(ESC, [], banco.exportar()).catch(() => undefined)
    expect(pedidos.filter((p) => p.caminho.includes('mensagem_interna'))).toEqual([])
    expect(guardado()).toContain('atrasada')
    entrar('u1')
    expect(await ate(() => pedidos.some((p) => p.quem === 'u1' && p.caminho.endsWith('mensagem_interna.enviar'))), 'vai quando a dona volta').toBe(true)
  })
})

describe('cartão do CRM na troca de pessoa', () => {
  it('a correção de quem saiu não vai na decisão de quem entrou, e a decisão diz o que era', async () => {
    const { banco: daTela } = await import('../../app/src/nucleo/banco')
    const { correcoesDe, corrigirCartaoDoServidor, decidirCartaoDoServidor } = await import('../../app/src/ambiente/cartoes-servidor')
    const chamadas: { entrada: Record<string, unknown>; oque?: string }[] = []
    daTela.adaptador = { nome: 'api', chamarFerramenta: async (_f: string, entrada: Record<string, unknown>, o: { oque?: string }) => (chamadas.push({ entrada, oque: o.oque }), { status: 200, dados: null, codigo: 'X', mensagem: 'x' }) } as never
    const cartao = { id: 'ct-crm', resumo_humano: 'Responder à Padaria', argumentos: { crm: 'conversa.responder', entrada: { texto: 'Do servidor' } } } as never
    corrigirCartaoDoServidor(cartao, 'texto', 'Escrito por quem saiu')
    expect(correcoesDe('ct-crm')).toEqual({ texto: 'Escrito por quem saiu' })
    daTela.trocarSessao({} as never)
    expect(correcoesDe('ct-crm')).toEqual({})
    await decidirCartaoDoServidor(cartao, 'aprovar')
    expect(chamadas).toEqual([{ entrada: { cartao_id: 'ct-crm', decisao: 'aprovado' }, oque: 'a decisão do cartão “Responder à Padaria”' }])
  })
})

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
type Pedido = { caminho: string; quem: string; corpo: Record<string, unknown> }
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
const local = armazem()
const daAba = armazem()

let pedidos: Pedido[] = []
/** O que segurar: os pedidos de quem saiu que casam com isto só são respondidos em `soltar`. */
let segurar: ((p: Pedido) => Resposta | null) | null = null
let presos: (() => void)[] = []
let versao = 100
const credenciais: string[] = []

const linha = (id: string, mais: Record<string, unknown> = {}) => ({ id, escritorio_id: ESC, criado_em: '2026-11-01T10:00:00.000Z', atualizado_em: '2026-11-01T10:00:00.000Z', versao_linha: ++versao, ...mais })
const escritorioDe = (quem: string) => ({
  versao: ++versao,
  acesso: `acesso-${quem}`,
  tabelas: {
    escritorio: [linha(ESC, { nome: 'Escritório' })],
    usuario: ['u1', 'u2'].map((id) => linha(id, { nome: id, situacao: 'ativo', papel: 'administrador' })),
    tarefa: [linha(`tarefa-de-${quem}`, { titulo: `só de ${quem}` })],
  },
})
const responder = (p: Pedido): Resposta => {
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
    const p: Pedido = { caminho: u.pathname, quem, corpo }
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
    addEventListener: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
  })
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

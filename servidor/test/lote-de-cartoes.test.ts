import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Um lote de cartões decidido pela função de verdade das telas (`useEfeitosCartao`), sobre o banco e a fila de verdade do
 * modo `api`: cada efeito pertence a um cartão, e o cartão que a própria tela recusa não tem efeito.
 * O provedor da loja desenha uma vez, sem navegador; o servidor é de mentira e só anota o que chega.
 */
vi.mock('../../app/node_modules/react/index.js', async (original) => {
  const react = await original<Record<string, unknown> & { useSyncExternalStore: (a: unknown, b: unknown, c: unknown) => unknown }>()
  const useSyncExternalStore = <T,>(assinar: (f: () => void) => () => void, ler: () => T, doServidor?: () => T) => react.useSyncExternalStore(assinar, ler, doServidor ?? ler)
  return { ...react, useSyncExternalStore, default: { ...react, useSyncExternalStore } }
})
const doApp = async <T>(arquivo: string) => (await import(/* @vite-ignore */ path.resolve(import.meta.dirname, '../../app', arquivo))) as T
const guarda = () =>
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
  }) as Storage

const ESC = 'esc-andrade'
type Item = { chave: string; decorre?: string; doCartao?: string; comando: unknown; recusa?: unknown }
type Resultado = { resultado: string } | undefined
let efeitos!: (cartao: string, decisao: string, op?: { comentario?: string }) => Resultado
let loja!: { iniciarTrabalho(f: Record<string, unknown>): void }
let fila: () => Item[]
let banco: typeof import('../../app/src/nucleo/banco').banco
let repos: typeof import('../../app/src/nucleo/repositorios').repos
let versao = 10
const linha = (id: string, mais: Record<string, unknown> = {}) => ({ id, escritorio_id: ESC, criado_em: '2026-11-01T10:00:00.000Z', atualizado_em: '2026-11-01T10:00:00.000Z', versao_linha: ++versao, ...mais })

beforeEach(async () => {
  vi.resetModules()
  const [local, daAba] = [guarda(), guarda()]
  daAba.setItem('heild:sessao', 'u1')
  daAba.setItem('heild:sessao-escritorio', ESC)
  vi.stubGlobal('localStorage', local)
  vi.stubGlobal('sessionStorage', daAba)
  vi.stubGlobal('window', { localStorage: local, sessionStorage: daAba, location: { hash: '#/', search: '' }, addEventListener: () => {}, removeEventListener: () => {}, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) })
  vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible', documentElement: { style: {} } })
  vi.stubEnv('VITE_HEILD_BANCO', 'api')
  vi.stubEnv('VITE_HEILD_API_URL', 'https://api.heild.test')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // Nenhuma escrita tem resposta: o que a tela mandaria fica na fila, com a decisão de que cada uma decorre.
  vi.stubGlobal('fetch', async (url: string) => {
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 })
    if (url.endsWith('/v1/auth/demonstracao')) return json({ token: 'credencial-de-teste' })
    if (url.includes('/v1/sincronizar')) return json({ versao: ++versao, acesso: 'a', simulacao: true, tabelas: { escritorio: [linha(ESC, { nome: 'Escritório', configuracao: {} })], usuario: [linha('u1', { nome: 'Ana', situacao: 'ativo', papel: 'administrador' })], cartao_aprovacao: [] } })
    if (/listar/.test(url)) return json({ dados: { linhas: [], proximo_cursor: null } })
    return new Promise<Response>(() => {})
  })
  ;({ banco } = await import('../../app/src/nucleo/banco'))
  const { definirContexto, repos: r } = await import('../../app/src/nucleo/repositorios')
  repos = r
  definirContexto({ ator: { tipo: 'pessoa', perfil: { usuario_id: 'u1', nome: 'Ana', escritorio_id: ESC, papel: 'administrador', situacao: 'ativo', vinculos: [], excecoes: [], carteira: [], carteira_ligada: false, modulos: ['painel', 'agentes', 'crm', 'financeiro'] } }, origem: 'tela' } as never)
  await banco.abrir(ESC, () => {
    throw new Error('sem semente')
  })
  fila = () => Object.keys(local).filter((k) => k.startsWith('heild:fila-api:')).flatMap((k) => JSON.parse(local.getItem(k)!) as Item[])
  const { createElement } = await doApp<{ createElement: (...a: unknown[]) => never }>('node_modules/react/index.js')
  const { renderToString } = await doApp<{ renderToString: (e: unknown) => string }>('node_modules/react-dom/server.node.js')
  const { LojaProvider, useLoja } = await doApp<{ LojaProvider: unknown; useLoja: () => typeof loja }>('src/ambiente/loja.tsx')
  const { useEfeitosCartao } = await doApp<{ useEfeitosCartao: () => typeof efeitos }>('src/ambiente/efeitos.tsx')
  const Pega = () => ((efeitos = useEfeitosCartao()), (loja = useLoja()), null)
  renderToString(createElement(LojaProvider, { semRotinas: true }, createElement(Pega)))
}, 60_000)
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Outra pessoa já decidiu este cartão, e a tela sabe: decidir de novo é recusado aqui mesmo. */
const jaDecidido = (id: string) => banco.aplicarDoServidor([{ tabela: 'cartao_aprovacao', linha: linha(id, { ferramenta: 'x', argumentos: {}, resumo_humano: `Cartão ${id}`, pedido_por_tipo: 'integrante', pode_aprovar: [], status: 'aprovado', decidido_por: 'u2', decidido_em: '2026-11-01T10:00:00.000Z', extras: { decidido_por_nome: 'João Lima' } }) as never }])
/** A decisão de cada cartão, e os efeitos que a seguem. */
const porCartao = () => {
  const itens = fila()
  const decisoes = itens.filter((x) => JSON.stringify(x.comando).includes('cartoes.decidir'))
  return Object.fromEntries(decisoes.map((d) => [d.doCartao, itens.filter((x) => x.decorre === d.chave).length]))
}
const soltos = () => fila().filter((x) => !x.decorre && !JSON.stringify(x.comando).includes('cartoes.decidir'))

describe('lote de cartões', () => {
  it('cada cartão leva os seus efeitos', () => {
    efeitos('fk1', 'aprovar')
    const doPrimeiro = porCartao().fk1
    efeitos('dk1', 'aprovar')
    expect(doPrimeiro).toBeGreaterThan(0)
    expect(porCartao().fk1).toBe(doPrimeiro)
    expect(porCartao().dk1).toBeGreaterThan(0)
    expect(soltos()).toEqual([])
  })

  it.each([
    ['o último', ['fk1', 'dk1'], 'dk1'],
    ['o primeiro', ['dk1', 'fk1'], 'dk1'],
    ['o do meio', ['fk1', 'dk1', 'k3'], 'dk1'],
  ])('%s é recusado na tela: não tem efeito, e os vizinhos continuam com os seus', (_, lote, recusado) => {
    // O que cada um faz sozinho, para comparar.
    jaDecidido(recusado)
    const antes = fila().length
    const sozinho = efeitos(recusado, 'aprovar', { comentario: 'pode ir' })
    expect(sozinho).toEqual({ resultado: 'nao_valeu' })
    expect(fila().length).toBe(antes)

    const passos = lote.map((id) => {
      const eram = fila().length
      const r = efeitos(id, 'aprovar')
      return { id, r: r?.resultado ?? 'decidido', novos: fila().length - eram }
    })
    expect(passos.filter((p) => p.r === 'nao_valeu')).toEqual([{ id: recusado, r: 'nao_valeu', novos: 0 }])
    for (const id of lote.filter((x) => x !== recusado)) expect(porCartao()[id]).toBe(passos.find((p) => p.id === id)!.novos - 1)
    expect(soltos()).toEqual([])
  })

  it('o Financeiro recusado na tela também não executa', () => {
    jaDecidido('s07-x')
    efeitos('fk1', 'aprovar')
    const antes = fila().length
    expect(efeitos('s07-x', 'aprovar')).toEqual({ resultado: 'nao_valeu' })
    expect(fila().length).toBe(antes)
  })

  it.each([['s07-y'], ['fk1']])('à espera de o servidor dizer o que valeu: %s não se decide, e nada é feito', (id) => {
    banco.aplicarDoServidor([{ tabela: 'cartao_aprovacao', linha: linha(id, { ferramenta: 'conta_pagar.aprovar', argumentos: { tipo: 'fechar_mes', competencia: '2026-10' }, resumo_humano: 'Fechar o mês', pedido_por_tipo: 'integrante', pode_aprovar: [], status: 'pendente', extras: {} }) as never }])
    vi.spyOn(banco.adaptador as unknown as { estadoDoCartao(c: string): string | null }, 'estadoDoCartao').mockImplementation((c) => (c === id ? 'corrigindo' : null))
    const antes = fila().length
    expect(efeitos(id, 'aprovar')).toEqual({ resultado: 'nao_valeu' })
    expect(fila().length).toBe(antes)
  })

  it.each([
    ['dk0', 'dk1'],
    ['dk1', 'dk0'],
  ])('%s: um clique são duas decisões, e os efeitos são da que a pessoa tomou', (clicado, outro) => {
    efeitos(clicado, 'aprovar')
    const meus = porCartao()
    expect(Object.keys(meus).sort()).toEqual(['dk0', 'dk1'])
    expect(meus[clicado]).toBeGreaterThan(0)
    expect(meus[outro]).toBe(0)
    expect(soltos()).toEqual([])
  })

  it('o que o cartão anterior deixou em curso não segue para o que a tela recusa em seguida', async () => {
    const { decisaoEmCurso } = await import('../../app/src/nucleo/continuar')
    efeitos('fk1', 'aprovar')
    expect(decisaoEmCurso()).not.toBeNull()
    jaDecidido('k3')
    expect(() => repos.cartoes.decidir('k3', 'aprovado')).toThrow(/já foi decidido por João Lima/)
    expect(decisaoEmCurso()).toBeNull()
  })
})

describe('trabalho simulado', () => {
  const abrir = async () => ({ ...(await doApp<typeof import('../../app/src/ambiente/trabalhos-daqui')>('src/ambiente/trabalhos-daqui.ts')), ...(await import('../../app/src/nucleo/continuar')) })
  const decisao = () => ({ chave: 'd', parou: false, em: Date.now() })

  it('segue a decisão que o pôs para andar: se ela não valeu, ele não termina', async () => {
    const { concluirProntos, comecarDecisao, decisaoEmCurso } = await abrir()
    const d = decisao()
    // Posto para andar pela loja de verdade, no passo da decisão.
    comecarDecisao(d)
    loja.iniciarTrabalho({ id: 'f', integrante: 'i-fiscal', setor: 'fiscal', titulo: 'Conferir as notas', inicio: 'Vou conferir.', etapas: ['Conferir'], seg: 1, fim: { texto: 'Conferi.' } })
    await Promise.resolve()
    expect(decisaoEmCurso()).toBeNull()
    const [{ uid }] = JSON.parse(sessionStorage.getItem('heild:trabalhos-daqui')!) as { uid: string }[]
    const feitos: unknown[] = []
    const concluir = () => concluirProntos([{ uid }], null, () => void feitos.push(decisaoEmCurso()))
    concluir()
    // O que ele grava ao terminar é efeito dela.
    expect(feitos).toEqual([d])
    d.parou = true
    concluir()
    expect(feitos).toHaveLength(1)
  })

  it('é da conta que o começou: outra, na mesma aba, não o conclui nem lê que parou; a dona volta e ele segue', async () => {
    const { anotarTrabalho, podeConcluir, ehDaConta, interrompidos, encerrarContinuacoes } = await abrir()
    anotarTrabalho('tr-1', 'u1')
    encerrarContinuacoes()
    expect([podeConcluir('tr-1', 'u2'), ehDaConta('tr-1', 'u2'), interrompidos('u2'), podeConcluir('tr-1', null)]).toEqual([false, false, [], false])
    encerrarContinuacoes()
    expect([podeConcluir('tr-1', 'u1'), interrompidos('u1')]).toEqual([{ decisao: null }, []])
  })

  it('de uma decisão, ou já entregando: quando a sessão acaba ele para, e só a dona lê, uma vez', async () => {
    const { anotarTrabalho, podeConcluir, ehDaConta, interrompidos, entregarTrabalho, darPorParado, comecarDecisao, encerrarContinuacoes } = await abrir()
    anotarTrabalho('tr-entrega', 'u1')
    entregarTrabalho('tr-entrega')
    comecarDecisao(decisao())
    anotarTrabalho('tr-decidido', 'u1')
    expect(interrompidos('u1')).toEqual([])
    encerrarContinuacoes()
    expect(interrompidos('u2')).toEqual([])
    expect(interrompidos('u1')).toEqual(['tr-entrega', 'tr-decidido'])
    expect([podeConcluir('tr-entrega', 'u1'), podeConcluir('tr-decidido', 'u1')]).toEqual([false, false])
    interrompidos('u1').forEach(darPorParado)
    expect([interrompidos('u1'), ehDaConta('tr-decidido', 'u1')]).toEqual([[], false])
  })

  it('entregue por inteiro, não há o que interromper, e o efeito continua sendo da dona', async () => {
    const { anotarTrabalho, entregarTrabalho, trabalhoEntregue, interrompidos, ehDaConta, encerrarContinuacoes } = await abrir()
    anotarTrabalho('tr-1', 'u1')
    entregarTrabalho('tr-1')
    trabalhoEntregue('tr-1', 1)
    await new Promise((r) => setTimeout(r, 30))
    encerrarContinuacoes()
    expect([interrompidos('u1'), ehDaConta('tr-1', 'u1'), ehDaConta('tr-1', 'u2')]).toEqual([[], true, false])
  })

  it('interrompido, o cartão dele diz que parou no meio, e não que concluiu', async () => {
    const { createElement } = await doApp<{ createElement: (...a: unknown[]) => never }>('node_modules/react/index.js')
    const { renderToStaticMarkup } = await doApp<{ renderToStaticMarkup: (x: never) => string }>('node_modules/react-dom/server.node.js')
    const { ProgressoTrabalho } = await doApp<{ ProgressoTrabalho: unknown }>('src/components/compostos/progresso-trabalho.tsx')
    const { LojaProvider } = await doApp<{ LojaProvider: unknown }>('src/ambiente/loja.tsx')
    const { ThemeProvider } = await doApp<{ ThemeProvider: unknown }>('src/theme/ThemeProvider.tsx')
    const desenhar = (mais: object) => renderToStaticMarkup(createElement(ThemeProvider, null, createElement(LojaProvider, null, createElement(ProgressoTrabalho, { trabalho: { uid: 't', id: 't', integrante: 'i-fiscal', setor: 'fiscal', titulo: 'Conferir as notas', inicio: '', etapas: ['Conferir'], seg: 1, inicioEm: 0, situacao: 'concluido', fim: { texto: '' }, ...mais } }))))
    expect(desenhar({ interrompido: true })).toMatch(/parou no meio: Conferir as notas.*Interrompido/)
    expect(desenhar({ interrompido: true })).not.toContain('Concluído')
    expect(desenhar({})).toContain('Concluído')
  })
})

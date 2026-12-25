import path from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/**
 * A loja da tela pertence à sessão de quem a recebeu: guardada por quem ainda está com ela na mão (uma espera, um
 * diálogo), não faz mais nada depois da troca. Aqui o provedor de verdade desenha uma vez, sem navegador.
 */
vi.mock('../../app/node_modules/react/index.js', async (original) => {
  const react = await original<Record<string, unknown> & { useSyncExternalStore: (a: unknown, b: unknown, c: unknown) => unknown }>()
  // Fora do navegador, o React pede a versão do servidor de cada leitura: é a mesma.
  const useSyncExternalStore = <T,>(assinar: (f: () => void) => () => void, ler: () => T, doServidor?: () => T) => react.useSyncExternalStore(assinar, ler, doServidor ?? ler)
  return { ...react, useSyncExternalStore, default: { ...react, useSyncExternalStore } }
})

interface Loja {
  registrar(quem: string, texto: string): void
  decidir(cartaoId: string, d: string): void
}
/** Telas não entram na conferência de tipos do servidor: o caminho só se sabe ao rodar. */
const doApp = async <T>(arquivo: string) => (await import(/* @vite-ignore */ path.resolve(import.meta.dirname, '../../app', arquivo))) as T

const guarda = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() }
}
beforeAll(() => {
  const [local, daAba] = [guarda(), guarda()]
  vi.stubGlobal('localStorage', local)
  vi.stubGlobal('sessionStorage', daAba)
  vi.stubGlobal('window', { localStorage: local, sessionStorage: daAba, location: { hash: '#/lab', search: '' }, addEventListener: () => {}, removeEventListener: () => {}, setTimeout, clearTimeout, setInterval, clearInterval, matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) })
  vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible', documentElement: { style: {} } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('quem pegou a loja numa sessão não escreve nela na seguinte', async () => {
  const { createElement } = await doApp<{ createElement: (...a: unknown[]) => never }>('node_modules/react/index.js')
  const { renderToString } = await doApp<{ renderToString: (e: unknown) => string }>('node_modules/react-dom/server.node.js')
  const { banco } = await import('../../app/src/nucleo/banco')
  const { LojaProvider, useLoja } = await doApp<{ LojaProvider: unknown; useLoja: () => Loja }>('src/ambiente/loja.tsx')
  const { encerrarContinuacoes } = await import('../../app/src/nucleo/continuar')
  const { contextoSistema } = await import('../../app/src/nucleo/permissoes')
  const { definirContexto } = await import('../../app/src/nucleo/repositorios')
  const { escritorioAtivoGuardado, escritorioDeExemplo } = await import('../../app/src/nucleo/semente')
  definirContexto(contextoSistema)
  const aberto = escritorioAtivoGuardado()
  await banco.abrir(aberto, escritorioDeExemplo(aberto).semente)
  let loja!: Loja
  const Pega = () => ((loja = useLoja()), null)
  renderToString(createElement(LojaProvider, { semRotinas: true }, createElement(Pega)))
  const gravou = vi.spyOn(banco, 'transacao').mockImplementation(() => undefined as never)

  loja.registrar('João', 'escreveu com a sessão aberta')
  expect(gravou).toHaveBeenCalled()

  const deAntes = loja
  encerrarContinuacoes()
  gravou.mockClear()
  deAntes.registrar('João', 'escreveu depois de sair')
  deAntes.decidir('ct-1', 'aprovar')
  expect(gravou).not.toHaveBeenCalled()

  // Quem entrou recebe outra, que escreve.
  renderToString(createElement(LojaProvider, { semRotinas: true }, createElement(Pega)))
  loja.registrar('Ana', 'escreveu na sessão dela')
  expect(gravou).toHaveBeenCalled()
})

import { expect, it, vi } from 'vitest'
// A regra roda no build do app; aqui se prova que ela acusa o que tem de acusar.
// @ts-expect-error módulo de script, sem tipos
import { esperasSoltas, protegerEsperas, saidasParaARede } from '../../app/scripts/regra-continuacao.mjs'

const acusa = (fonte: string): string[] => (esperasSoltas as (f: string) => { oque: string }[])(fonte).map((x) => x.oque)

it.each([
  ['relógio', 'function f() { setTimeout(() => gravar(), 900) }'],
  ['relógio da janela', 'window.setInterval(() => gravar(), 1000)'],
  ['relógio por globalThis', 'globalThis.setTimeout(gravar, 1)'],
  ['promessa feita à mão', 'new Promise((ok) => leitor.onload = ok).then(gravar)'],
  ['resposta do navegador', "navigator.clipboard.writeText('x').then(() => avisar())"],
  ['resposta do navegador com await', "async function f() { await navigator.clipboard.readText(); gravar() }"],
  ['pedido por fora do adaptador', "fetch('/x')"],
  ['módulo que chega depois', "import('./tela').then(gravar)"],
])('acusa: %s', (_nome, fonte) => {
  expect(acusa(fonte)).not.toEqual([])
})

it.each([
  ['adiar', 'adiar(() => gravar(), 900)'],
  ['promessa embrulhada', 'daSessao(new Promise((ok) => (leitor.onload = ok))).then(gravar)'],
  ['resposta embrulhada', "daSessao(navigator.clipboard.writeText('x')).then(() => avisar())"],
  ['exceção com motivo', '// não é da sessão: só visual\nsetTimeout(esmaecer, 100)'],
])('aceita: %s', (_nome, fonte) => {
  expect(acusa(fonte)).toEqual([])
})

it('a marca sem motivo não vale', () => {
  expect(acusa('// não é da sessão:\nsetTimeout(esmaecer, 100)')).not.toEqual([])
})

/** Roda um trecho de tela como o Vite o entrega ao navegador, com a sessão mudando no meio da espera. */
async function rodar(fonte: string, troca: boolean) {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const { encerrarContinuacoes, naSessao } = await import('../../app/src/nucleo/continuar')
  const codigo = (protegerEsperas as (f: string, tsx: boolean) => string | null)(fonte, false) ?? fonte
  const gravar = vi.fn()
  let soltar = () => {}
  const arquivo = { text: () => new Promise<string>((ok) => (soltar = () => ok('x'))) }
  new Function('arquivo', 'gravar', '__naSessao', codigo.replace(/^import .*$/m, ''))(arquivo, gravar, naSessao)
  if (troca) encerrarContinuacoes()
  soltar()
  await new Promise((r) => setTimeout(r, 20))
  vi.unstubAllGlobals()
  return gravar.mock.calls.length
}
it.each([
  ['await de um arquivo', 'const f = async () => { await arquivo.text(); gravar() }\nf()'],
  ['await de função própria', 'const ler = () => arquivo.text()\nconst f = async () => { await ler(); gravar() }\nf()'],
  ['then', 'arquivo.text().then(() => gravar())'],
  ['then depois de catch', 'arquivo.text().catch(() => null).then(() => gravar())'],
  ['finally', 'arquivo.text().finally(() => gravar())'],
  ['await num laço', 'const f = async () => { for (const a of [arquivo]) { const t = (await a.text()).trim(); gravar(t) } }\nf()'],
])('a espera que a regra não vê morre com a sessão: %s', async (_nome, fonte) => {
  expect(acusa(fonte), 'a regra não vê').toEqual([])
  expect(await rodar(fonte, false), 'sem troca, segue').toBe(1)
  expect(await rodar(fonte, true)).toBe(0)
})
it('a espera que tem de seguir depois da troca diz por quê, e segue', async () => {
  expect(await rodar('const f = async () => {\n// não é da sessão: desliga a extensão\nawait arquivo.text()\ngravar() }\nf()', true)).toBe(1)
})
it('acusa a rede fora da saída única, com outro nome também', () => {
  const na = saidasParaARede as (f: string, tsx: boolean) => number[]
  expect(na("const b = fetch\nwindow.fetch('/x')\nnavigator.sendBeacon('/x')\nnew EventSource('/x')", false)).toEqual([1, 2, 3, 4])
  expect(na("if (typeof fetch === 'undefined') api.fetch({ fetch: 1 })", false)).toEqual([])
})

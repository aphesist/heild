import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { loadConfigFromFile, type Plugin } from 'vite'
import { beforeAll, expect, it, vi } from 'vitest'
// A regra roda no build do app; aqui se prova que ela acusa o que tem de acusar.
// @ts-expect-error módulo de script, sem tipos
import { chamadasDeFetch, esperasSoltas, saidasParaARede } from '../../app/scripts/regra-continuacao.mjs'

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

const APP = path.resolve(import.meta.dirname, '../../app')
/** A proteção como o app a recebe: a do `vite.config.ts`. Sem ela lá, nada daqui para baixo passa. */
let proteger: (fonte: string, arquivo: string) => string | null
beforeAll(async () => {
  const { config } = (await loadConfigFromFile({ command: 'build', mode: 'production' }, path.join(APP, 'vite.config.ts'), APP))!
  const plugin = (config.plugins as Plugin[]).flat().find((p) => p?.name === 'heild:esperas-da-sessao')
  expect(plugin, 'o vite.config.ts registra a proteção das esperas').toBeTruthy()
  expect(plugin!.enforce, 'antes de o TypeScript e o JSX sumirem').toBe('pre')
  const transformar = plugin!.transform as unknown as (fonte: string, id: string) => { code: string } | null
  proteger = (fonte, arquivo) => transformar(fonte, path.join(APP, 'src', arquivo))?.code ?? null
})
it('as telas de verdade saem embrulhadas; o núcleo e o laboratório, não', () => {
  const de = (a: string) => proteger(readFileSync(path.join(APP, 'src', a), 'utf8'), a)
  expect(de('ambiente/aprovacoes.tsx')).toContain('await __naSessao(')
  expect(de('cliente/pecas.tsx'), 'com caminho opcional').toContain('__naSessao(navigator.clipboard?.writeText(texto))?.catch(')
  expect(de('components/widgets/grade.tsx'), 'com caminho opcional').toContain('__naSessao(document.fonts?.ready)?.then(')
  expect(de('nucleo/banco/api.ts')).toBeNull()
  expect(proteger('await x()', 'lab/x.ts')).toBeNull()
})

/** Roda um trecho de tela como o Vite o entrega ao navegador, com a sessão mudando no meio da espera. */
async function rodar(fonte: string, troca: boolean) {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const { encerrarContinuacoes, naSessao } = await import('../../app/src/nucleo/continuar')
  const codigo = proteger(fonte, 'telas/trecho.ts') ?? fonte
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
  ['then depois de caminho opcional', 'const a = { b: arquivo }\na?.b.text().then(() => gravar())'],
  ['then opcional', 'arquivo.text()?.then(() => gravar())'],
  ['await num laço', 'const f = async () => { for (const a of [arquivo]) { const t = (await a.text()).trim(); gravar(t) } }\nf()'],
])('a espera que a regra não vê morre com a sessão: %s', async (_nome, fonte) => {
  expect(acusa(fonte), 'a regra não vê').toEqual([])
  expect(await rodar(fonte, false), 'sem troca, segue').toBe(1)
  expect(await rodar(fonte, true)).toBe(0)
})
it('a espera que tem de seguir depois da troca diz por quê, e segue', async () => {
  expect(await rodar('const f = async () => {\n// não é da sessão: desliga a extensão\nawait arquivo.text()\ngravar() }\nf()', true)).toBe(1)
})
it('o caminho opcional que não leva a nada continua não fazendo nada', async () => {
  expect(await rodar('const a = undefined\na?.b.text().then(() => gravar()).catch(() => gravar())\na?.then(() => gravar())', false)).toBe(0)
})

const naRede = (f: string) => (saidasParaARede as (f: string, tsx: boolean) => number[])(f, false)
it.each([
  ['com outro nome', 'const b = fetch'],
  ['pela janela', "window.fetch('/x')"],
  ['pela janela da janela', "window.window.fetch('/x')"],
  ['pelo nome entre colchetes', "globalThis['fetch']('/x')"],
  ['pelo nome num texto de crase', 'globalThis[`fetch`]("/x")'],
  ['tirado da janela com outro nome', 'const { fetch: f } = window'],
  ['tirado da janela com o nome entre aspas', "const { 'fetch': f } = window"],
  ['guardado numa variável', "const nome = 'fetch'\nself[nome]('/x')"],
  ['sendBeacon', "navigator.sendBeacon('/x')"],
  ['sendBeacon entre colchetes', "navigator['sendBeacon']('/x')"],
  ['XMLHttpRequest entre colchetes', "new window['XMLHttpRequest']()"],
  ['EventSource', "new EventSource('/x')"],
  ['WebSocket', "new WebSocket('/x')"],
  ['Worker', "new Worker('/x.js')"],
  ['SharedWorker', "new window.SharedWorker('/x.js')"],
])('acusa a rede fora da saída única: %s', (_nome, fonte) => {
  expect(naRede(fonte)).toEqual([1])
})
it('a regra lê também o que está em `.js`, e o núcleo', () => {
  const alvo = path.join(APP, 'src/nucleo/zz-regra-da-rede.js')
  const rodarRegra = () => spawnSync(process.execPath, [path.join(APP, 'scripts/regra-continuacao.mjs')], { encoding: 'utf8' })
  expect(rodarRegra().status).toBe(0)
  try {
    writeFileSync(alvo, "export const f = () => new Worker('/x.js')\n")
    const r = rodarRegra()
    expect([r.status, r.stderr]).toEqual([1, expect.stringContaining('src/nucleo/zz-regra-da-rede.js:1')])
  } finally {
    rmSync(alvo, { force: true })
  }
})
it('não confunde com a rede quem só fala dela', () => {
  expect(naRede("const texto = 'A busca (fetch) falhou'\nbuscar('fetches')")).toEqual([])
  expect((chamadasDeFetch as (f: string) => number[])("if (typeof fetch === 'undefined') sair()\nawait fetch('/x')")).toEqual([2])
})

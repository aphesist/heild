import { expect, it } from 'vitest'
// A regra roda no build do app; aqui se prova que ela acusa o que tem de acusar.
// @ts-expect-error módulo de script, sem tipos
import { esperasSoltas } from '../../app/scripts/regra-continuacao.mjs'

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

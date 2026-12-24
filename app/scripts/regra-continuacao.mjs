// Regra da continuação (BE-SYNC): o que a tela deixa para depois morre com a sessão. Temporizador, promessa ou resposta
// do navegador que nasceu com uma pessoa na tela ainda tem na mão o perfil dela, e não pode escrever quando já há outra.
//
// Em src/ (fora do núcleo, dos rascunhos do lab e das histórias), acusa quem começa uma espera por fora de
// `@/nucleo/continuar`:
//   - `setTimeout`, `setInterval`, `queueMicrotask`, `requestIdleCallback`: use `adiar`, `repetir`, `esperar`;
//   - `new Promise(...)` e a promessa do navegador (`navigator.x.y().then`, `await navigator...`): passe por `daSessao(...)`;
//   - `fetch`, `XMLHttpRequest`, `EventSource`, `WebSocket`, `BroadcastChannel`, `Worker`, `FileReader`, `import()`: quem fala com fora é
//     o adaptador do banco, que já descarta a resposta de outra sessão.
// Como toda espera nasce de um destes, a continuação (`await`, `.then`) de qualquer outra função já vem protegida.
// É a segunda linha. A primeira é `protegerEsperas`, que o Vite aplica a cada arquivo da tela (`vite.config.ts`): todo
// `await` e todo `.then`, `.catch` e `.finally` só seguem se a sessão ainda é a mesma de quando começaram a esperar. A
// regra não vê (e a proteção também não) o que o navegador chama de volta sem promessa: `requestAnimationFrame`,
// `addEventListener`, `onmessage`, observadores e `setTimeout` com outro nome.
//
// E em todo o src/ (menos o adaptador do Supabase, que o modo `api` não usa), um `fetch` só: o de `irAoServidor`, em
// `nucleo/banco/api.ts`, que confere a sessão no instante de pôr a credencial.
//
// O que é do navegador e não da pessoa leva, na linha ou na de cima, `não é da sessão: <motivo>`.
//
// Uso: node scripts/regra-continuacao.mjs   (roda também em `npm run build`)
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseAst } from 'vite'

const RELOGIOS = new Set(['setTimeout', 'setInterval', 'queueMicrotask', 'requestIdleCallback'])
const DE_FORA = new Set(['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket', 'BroadcastChannel', 'Worker', 'SharedWorker', 'FileReader'])
const GLOBAL = new Set(['window', 'globalThis', 'self'])
const CASCA = /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression|ChainExpression)$/

const ehNo = (v) => !!v && typeof v === 'object' && typeof v.type === 'string'
const semCasca = (n) => (ehNo(n) && CASCA.test(n.type) ? semCasca(n.expression) : n)
/** `setTimeout` e `window.setTimeout` são a mesma coisa. */
const nomeGlobal = (bruto) => {
  const n = semCasca(bruto)
  if (n?.type === 'Identifier') return n.name
  if (n?.type === 'MemberExpression' && !n.computed && GLOBAL.has(semCasca(n.object)?.name)) return n.property.name
  return null
}
const doNavegador = (bruto) => {
  const n = semCasca(bruto)
  if (n?.type === 'CallExpression') return doNavegador(n.callee)
  if (n?.type === 'MemberExpression') return nomeGlobal(n) === 'navigator' || doNavegador(n.object)
  return n?.type === 'Identifier' && n.name === 'navigator'
}

/** As esperas soltas de um arquivo: `[{ linha, oque }]`. */
export function esperasSoltas(fonte, tsx = true) {
  const linhas = fonte.split('\n')
  const achados = []
  const anotar = (n, oque) => {
    const linha = fonte.slice(0, n.start).split('\n').length
    if (isenta(linhas, linha)) return
    achados.push({ linha, oque })
  }
  const visitar = (n, protegida) => {
    if (n.type === 'CallExpression') {
      const nome = nomeGlobal(n.callee)
      if (RELOGIOS.has(nome)) anotar(n, `${nome}: use adiar, repetir ou esperar`)
      if (DE_FORA.has(nome)) anotar(n, `${nome}: peça ao adaptador do banco`)
      const alvo = semCasca(n.callee)
      if (alvo?.type === 'MemberExpression' && /^(then|finally)$/.test(alvo.property.name ?? '') && doNavegador(alvo.object)) anotar(n, 'resposta do navegador: passe por daSessao(...)')
    }
    if (n.type === 'AwaitExpression' && doNavegador(n.argument)) anotar(n, 'resposta do navegador: passe por daSessao(...)')
    if (n.type === 'NewExpression') {
      const nome = nomeGlobal(n.callee)
      if (nome === 'Promise' && !protegida) anotar(n, 'new Promise: passe por daSessao(...)')
      if (DE_FORA.has(nome)) anotar(n, `${nome}: peça ao adaptador do banco`)
    }
    if (n.type === 'ImportExpression') anotar(n, 'import(): carregue no alto do arquivo')
    const protege = n.type === 'CallExpression' && semCasca(n.callee)?.name === 'daSessao'
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) v.forEach((x) => ehNo(x) && visitar(x, protege && v === n.arguments))
      else if (ehNo(v)) visitar(v, protegida && CASCA.test(n.type))
    }
  }
  visitar(parseAst(fonte, { lang: tsx ? 'tsx' : 'ts' }), false)
  return achados
}

const isenta = (linhas, linha) => /não é da sessão: \S/.test(`${linhas[linha - 2] ?? ''}\n${linhas[linha - 1]}`)
const daTela = (a) => /\.tsx?$/.test(a) && !/\.(stories|test)\.tsx?$/.test(a) && !/^(nucleo|lab|vendor)\//.test(a)
const temOpcional = (bruto) => {
  const n = bruto?.type === 'ParenthesizedExpression' ? null : bruto
  return !!n && (n.optional === true || temOpcional(n.type === 'MemberExpression' ? n.object : n.type === 'CallExpression' ? n.callee : n.type === 'TSNonNullExpression' ? n.expression : null))
}

/** O mesmo arquivo, com cada espera presa à sessão em que começou (`naSessao`). As linhas continuam as mesmas. `null`: não espera nada. */
export function protegerEsperas(fonte, tsx = true) {
  const linhas = fonte.split('\n')
  const trechos = []
  const visitar = (n) => {
    const alvo = n.type === 'AwaitExpression' ? n.argument : n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && /^(then|catch|finally)$/.test(n.callee.property.name) && !temOpcional(n.callee) ? n.callee.object : null
    if (alvo && !isenta(linhas, fonte.slice(0, n.start).split('\n').length)) trechos.push([alvo.start, alvo.end])
    for (const v of Object.values(n)) for (const x of Array.isArray(v) ? v : [v]) if (ehNo(x)) visitar(x)
  }
  visitar(parseAst(fonte, { lang: tsx ? 'tsx' : 'ts' }))
  if (!trechos.length) return null
  // De dentro para fora no mesmo ponto: o que abre antes fecha depois.
  const pontos = trechos.flatMap(([de, ate]) => [{ em: de, fecha: false, outro: ate }, { em: ate, fecha: true, outro: de }]).sort((a, b) => b.em - a.em || Number(a.fecha) - Number(b.fecha) || (a.fecha ? a.outro - b.outro : a.outro - b.outro))
  let saida = fonte
  for (const p of pontos) saida = saida.slice(0, p.em) + (p.fecha ? ')' : '__naSessao(') + saida.slice(p.em)
  return `${saida}\nimport { naSessao as __naSessao } from '@/nucleo/continuar'\n`
}

/** Para o `vite.config.ts`: vale no app, na suíte e no Storybook. */
export const esperasDaSessao = () => ({
  name: 'heild:esperas-da-sessao',
  enforce: 'pre',
  transform(fonte, id) {
    const arquivo = path.relative(SRC, id.split('?')[0]).split(path.sep).join('/')
    if (id.includes('?') || arquivo.startsWith('..') || !daTela(arquivo)) return null
    const codigo = protegerEsperas(fonte, arquivo.endsWith('x'))
    return codigo ? { code: codigo, map: null } : null
  },
})

/** Todo uso de `fetch` e de quem mais fala com a rede num arquivo, com as linhas (`typeof fetch` não conta). */
export function saidasParaARede(fonte, tsx = true) {
  const achadas = []
  const visitar = (n, pai) => {
    const nome = n.type === 'Identifier' ? n.name : null
    const propriedade = pai && ((pai.type === 'MemberExpression' && pai.property === n && !pai.computed && !GLOBAL.has(semCasca(pai.object)?.name) && semCasca(pai.object)?.name !== 'navigator') || (pai.type === 'Property' && pai.key === n && !pai.computed && !pai.shorthand))
    if (nome && /^(fetch|XMLHttpRequest|EventSource|WebSocket|sendBeacon)$/.test(nome) && !propriedade && !(pai?.type === 'UnaryExpression' && pai.operator === 'typeof')) achadas.push(fonte.slice(0, n.start).split('\n').length)
    for (const v of Object.values(n)) for (const x of Array.isArray(v) ? v : [v]) if (ehNo(x)) visitar(x, n)
  }
  visitar(parseAst(fonte, { lang: tsx ? 'tsx' : 'ts' }), null)
  return achadas
}

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const todos = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).map((a) => a.split(path.sep).join('/'))
  const arquivos = todos.filter(daTela)
  const naRede = todos.filter((a) => /\.tsx?$/.test(a) && !/\.stories\.tsx?$/.test(a)).flatMap((a) => saidasParaARede(readFileSync(path.join(SRC, a), 'utf8'), a.endsWith('x')).map((linha) => `src/${a}:${linha}`))
  if (naRede.length !== 1 || !naRede[0].startsWith('src/nucleo/banco/api.ts:')) {
    console.error('Regra da continuação: o app fala com a rede por um `fetch` só, o de `irAoServidor` (src/nucleo/banco/api.ts). Achei:')
    for (const a of naRede) console.error('  ' + a)
    process.exit(1)
  }
  const achados = arquivos.flatMap((a) => esperasSoltas(readFileSync(path.join(SRC, a), 'utf8'), a.endsWith('x')).map((x) => `src/${a}:${x.linha}: ${x.oque}`))
  if (achados.length) {
    console.error(`Regra da continuação: ${achados.length} espera(s) que não morrem com a sessão (ver src/nucleo/continuar.ts):`)
    for (const a of achados) console.error('  ' + a)
    process.exit(1)
  }
  console.log('Regra da continuação: toda espera da tela morre com a sessão, e o app só tem uma saída para a rede.')
}

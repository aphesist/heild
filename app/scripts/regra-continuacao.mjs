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
    if (/não é da sessão: \S/.test(`${linhas[linha - 2] ?? ''}\n${linhas[linha - 1]}`)) return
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
  const arquivos = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((a) => /\.tsx?$/.test(a) && !/\.(stories|test)\.tsx?$/.test(a) && !/^(nucleo|lab|vendor)\//.test(a))
  const achados = arquivos.flatMap((a) => esperasSoltas(readFileSync(path.join(SRC, a), 'utf8'), a.endsWith('x')).map((x) => `src/${a}:${x.linha}: ${x.oque}`))
  if (achados.length) {
    console.error(`Regra da continuação: ${achados.length} espera(s) que não morrem com a sessão (ver src/nucleo/continuar.ts):`)
    for (const a of achados) console.error('  ' + a)
    process.exit(1)
  }
  console.log('Regra da continuação: toda espera da tela morre com a sessão.')
}

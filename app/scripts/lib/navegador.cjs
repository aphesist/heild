// O navegador de todos os roteiros. É o do Playwright com uma vigia: exceção de página e erro de console (chave de lista
// repetida, propriedade inválida, atualização durante a renderização…) derrubam o roteiro no fim, com a rota de cada um.
//
// O React só escreve esses avisos em modo de desenvolvimento: num build de produção eles não existem, e o silêncio não
// prova nada. Por isso a medição roda no servidor de desenvolvimento ou neste build:
//      NODE_ENV=development npx vite build --mode development --outDir <pasta>
// Num build de produção o roteiro roda igual e avisa, no fim, que os avisos do React não foram vistos.
//
// Uso: const { chromium } = require('./lib/navegador.cjs')     no lugar de require('playwright')
//      vigiar(p, lista)      também põe os erros desta página em `lista` (a régua separa por caso)
//      avisosDoReact()       true se alguma página rodou o React em modo de desenvolvimento
//      permitir(/texto/)     um erro que o roteiro provoca de propósito
const playwright = require('playwright')

/** Rede que falta na demonstração, e não defeito da tela. */
const permitidos = [/favicon/, /Failed to load resource/]
const erros = new Map()
const vistas = new WeakSet()
const listas = new WeakMap()
let desenvolvimento = false
let abriu = false

const rotaDe = (p) => p.url().replace(/^[^#]*/, '') || '#/'
function anotar(p, texto) {
  if (permitidos.some((r) => r.test(texto))) return
  // O React manda o texto com `%s` e os valores depois: a chave repetida vai para o lugar dela.
  const [, chaveRepetida] = texto.match(/two children with the same key[\s\S]*?future version\.\s*(.*)/) ?? []
  const curto = (chaveRepetida === undefined ? texto.replace(/\s+/g, ' ') : `chave de lista repetida: "${chaveRepetida}"`).slice(0, 260)
  for (const l of listas.get(p) ?? []) l.push(curto)
  const chave = `${rotaDe(p)}  ${curto}`
  erros.set(chave, (erros.get(chave) ?? 0) + 1)
}
function ligar(p) {
  if (vistas.has(p)) return
  vistas.add(p)
  // Só conta quem abriu o app: a prova que monta a própria página não tem React.
  p.on('framenavigated', (f) => /^http/.test(f.url()) && (abriu = true))
  p.on('pageerror', (e) => anotar(p, e.message))
  p.on('console', (m) => {
    const texto = m.text()
    if (/React DevTools|^\[vite\] connect/.test(texto)) desenvolvimento = true
    if (m.type() === 'error') anotar(p, texto)
  })
}
const vigiar = (p, lista) => {
  ligar(p)
  listas.set(p, [...(listas.get(p) ?? []), lista])
}

const chromium = Object.create(playwright.chromium)
chromium.launch = async (...a) => {
  const b = await playwright.chromium.launch(...a)
  const novo = b.newContext.bind(b)
  b.newContext = async (...o) => {
    const ctx = await novo(...o)
    ctx.on('page', ligar)
    return ctx
  }
  return b
}

let calado = false
/** A régua conta os erros por caso, no relatório dela: não precisa da lista do fim. */
const semResumo = () => (calado = true)
process.on('exit', (codigo) => {
  if (calado || !abriu) return
  if (!desenvolvimento) console.log('aviso: build de produção, onde o React não escreve os avisos dele (ver scripts/lib/navegador.cjs)')
  if (!erros.size) return
  const total = [...erros.values()].reduce((s, n) => s + n, 0)
  console.log(`FALHA erros de console ou de página: ${total}`)
  for (const [texto, n] of [...erros].slice(0, 12)) console.log(`      ${n} × ${texto}`)
  if (!codigo) process.exitCode = 1
})

module.exports = { ...playwright, chromium, vigiar, permitir: (r) => permitidos.push(r), avisosDoReact: () => desenvolvimento, semResumo }

// Abertura comum dos testes de comportamento que não são de uma sessão só:
// app limpo, uma pessoa dentro, `ok()` que marca a falha no código de saída.
// Uso: node scripts/<teste>.cjs [pasta-das-capturas]   (URL_APP, padrão http://localhost:6300/)
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('./navegador.cjs')
const { entrar } = require('./entrar.cjs')

const base = process.env.URL_APP || 'http://localhost:6300/'

async function abrir(nome, { largura = 1600, altura = 900, pessoa, escritorio, prazo = 8000 } = {}) {
  const out = process.argv[2] || path.join(os.tmpdir(), `heild-${nome}`)
  fs.mkdirSync(out, { recursive: true })
  const b = await chromium.launch()
  const p = await b.newPage({ viewport: { width: largura, height: altura } })
  p.setDefaultTimeout(prazo)
  const erros = []
  p.on('pageerror', (e) => erros.push(e.message))
  await entrar(p, base, { pessoa, escritorio, demonstracao: true })
  let falhas = 0
  const ok = (r, m) => {
    if (!r) falhas++
    console.log((r ? 'ok   ' : 'FALHA') + ' ' + m)
  }
  const fim = async () => {
    console.log('erros', JSON.stringify(erros.slice(0, 5)))
    console.log(falhas || erros.length ? `${falhas} falha(s), ${erros.length} erro(s) de página` : 'tudo certo')
    process.exitCode = falhas || erros.length ? 1 : 0
    await b.close()
  }
  return { p, out, ok, fim, shot: (n) => p.screenshot({ path: `${out}/${n}.png` }) }
}

module.exports = { abrir, base }

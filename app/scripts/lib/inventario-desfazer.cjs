// Todo lugar do código que oferece "Desfazer", tirado da árvore do código (o leitor do Vite), pelo nome dele
// (lib/pontos-desfazer.cjs). O nome aparece escrito onde a ação nasce: em `fazerComDesfazer`, `anotando`,
// `devolverPreferencia`, `desfazer: '…'`, num ajudante da tela que o repassa, ou em `data-desfazer` num botão.
const fs = require('fs')
const path = require('path')
const { parseSync } = require('vite')

const raiz = path.join(__dirname, '..', '..', 'src')
const GERADO = 'nucleo/repositorios/pontos-desfazer.gerado.ts'
// O aviso com o botão "Desfazer" mora na loja: é o botão de todos os pontos, não um próprio.
const DO_AVISO = new Set(['ambiente/loja.tsx'])

/** Todo nó da árvore; `f` recebe o nó e os que o contêm, do mais perto ao mais longe. */
function andar(no, f, acima = []) {
  if (!no || typeof no !== 'object') return
  if (Array.isArray(no)) return no.forEach((x) => andar(x, f, acima))
  const ehNo = typeof no.type === 'string'
  if (ehNo) f(no, acima)
  const dentro = ehNo ? [no, ...acima] : acima
  for (const k in no) if (k !== 'parent' && no[k] && typeof no[k] === 'object') andar(no[k], f, dentro)
}

/** Cada arquivo de src/ com a árvore dele. */
function* arquivos(filtro = () => true) {
  for (const nome of fs.readdirSync(raiz, { recursive: true }).sort()) {
    const arquivo = nome.split(path.sep).join('/')
    if (!/\.tsx?$/.test(arquivo) || /\.stories\.tsx$/.test(arquivo) || arquivo === GERADO) continue
    const fonte = fs.readFileSync(path.join(raiz, nome), 'utf8')
    if (filtro(fonte, arquivo)) yield { arquivo, fonte, arvore: parseSync(arquivo, fonte).program, linha: (n) => fonte.slice(0, n.start).split('\n').length }
  }
}

/** Onde cada nome aparece escrito: { nome: [{ arquivo, linha }] }. */
function usos(nomes) {
  const de = Object.fromEntries(nomes.map((n) => [n, []]))
  for (const { arquivo, arvore, linha } of arquivos((f) => nomes.some((n) => f.includes(n))))
    andar(arvore, (n) => {
      if (n.type === 'Literal' && Object.hasOwn(de, n.value)) de[n.value].push({ arquivo, linha: linha(n) })
    })
  return de
}

/** Os botões "Desfazer" que não são o do aviso, com o `data-desfazer` do elemento (ou nada). */
function botoes() {
  const lista = []
  for (const { arquivo, fonte, arvore, linha } of arquivos((f, a) => /\.tsx$/.test(a) && !DO_AVISO.has(a) && f.includes('Desfazer')))
    andar(arvore, (no, acima) => {
      const texto =
        no.type === 'JSXText' ? no.value
        : no.type === 'JSXAttribute' && /^(?:aria-label|title)$/.test(no.name.name) ? fonte.slice(no.value?.start, no.value?.end)
        : no.type === 'Literal' && typeof no.value === 'string' && !acima.some((x) => x.type === 'JSXAttribute') ? no.value
        : ''
      if (!/^[\s{"'`]*Desfazer\b/.test(texto)) return
      const abertura = acima.map((x) => (x.type === 'JSXOpeningElement' ? x : x.type === 'JSXElement' ? x.openingElement : null)).filter(Boolean)
      const nome = abertura.flatMap((x) => x.attributes).find((a) => a.name?.name === 'data-desfazer')?.value?.value
      lista.push({ arquivo, linha: linha(no) + (texto.match(/^\s*\n/) ? 1 : 0), nome })
    })
  return lista
}

module.exports = { andar, arquivos, usos, botoes, GERADO, raiz }
if (require.main === module) {
  const de = usos(Object.keys(require('./pontos-desfazer.cjs')))
  for (const n in de) console.log(`${n.padEnd(36)} ${de[n].map((u) => `${u.arquivo}:${u.linha}`).join(', ') || 'sem uso'}`)
}

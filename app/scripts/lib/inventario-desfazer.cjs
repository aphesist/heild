// Todo ponto do código que oferece "Desfazer", tirado da árvore do código (o leitor do Vite):
//   loja.fazerComDesfazer(texto, …)      executar(…, { sucesso, desfazer: true })
//   loja.toastDesfazer(texto, …)         anotando(…, oQue)
// Fora as portas (loja, useAcao, ValorEditavel), que só repassam: o ValorEditavel tem
// o seu próprio inventário (lib/editaveis.cjs). A chave é o arquivo e o texto do
// aviso, com "…" no lugar do que varia; é ela que lib/pontos-desfazer.cjs cobre.
const fs = require('fs')
const path = require('path')
const { parseSync } = require('vite')

const raiz = path.join(__dirname, '..', '..', 'src')
const portas = new Set(['ambiente/loja.tsx', 'components/kit/permissao.tsx', 'components/kit/valor-editavel/valor-editavel.tsx'])

/** Todo nó da árvore, com quem veio antes. */
function andar(no, f) {
  if (!no || typeof no !== 'object') return
  if (Array.isArray(no)) return no.forEach((x) => andar(x, f))
  if (typeof no.type === 'string') f(no)
  for (const k in no) if (k !== 'parent' && no[k] && typeof no[k] === 'object') andar(no[k], f)
}

/** Os textos que a expressão pode dar, com "…" no que varia. */
function modelos(e, programa) {
  if (e?.type === 'Literal' && typeof e.value === 'string') return [e.value]
  if (e?.type === 'ParenthesizedExpression') return modelos(e.expression, programa)
  if (e?.type === 'ConditionalExpression') return [...modelos(e.consequent, programa), ...modelos(e.alternate, programa)]
  if (e?.type === 'TemplateLiteral') return [e.quasis.map((q) => q.value.cooked).join('…')]
  if (e?.type === 'Identifier') {
    let achado
    andar(programa, (n) => {
      if (n.type === 'VariableDeclarator' && n.id.name === e.name && n.init && n.start < e.start) achado = n.init
    })
    if (achado && achado.type !== 'Identifier') return modelos(achado, programa)
  }
  return ['…']
}

function pontos() {
  const lista = []
  for (const nome of fs.readdirSync(raiz, { recursive: true }).sort()) {
    const rel = nome.split(path.sep).join('/')
    if (!/\.tsx?$/.test(rel) || /\.stories\.tsx$/.test(rel) || /^(?:nucleo|lab)\//.test(rel) || portas.has(rel)) continue
    const fonte = fs.readFileSync(path.join(raiz, nome), 'utf8')
    if (!/[dD]esfazer|anotando/.test(fonte)) continue
    const { program } = parseSync(rel, fonte)
    const trecho = (n) => (n ? fonte.slice(n.start, n.end) : '')
    const achou = (no, expr) => {
      const linha = fonte.slice(0, no.start).split('\n').length
      for (const m of new Set(modelos(expr, program))) lista.push({ arquivo: rel, linha, texto: m, chave: `${rel} › ${m}` })
    }
    andar(program, (no) => {
      if (no.type !== 'CallExpression') return
      const metodo = no.callee.property?.name ?? no.callee.name ?? ''
      if (metodo === 'fazerComDesfazer') achou(no, no.arguments[0])
      else if (metodo === 'anotando') achou(no, no.arguments[1])
      // Com `anotando` no mesmo ponto, é ele que conta; sem ele, o valor de um gesto (a grade de widgets).
      else if (metodo === 'toastDesfazer' && !/\bdesfazer\b|\bsaidas\b/.test(trecho(no.arguments[1]))) achou(no, no.arguments[0])
      for (const a of no.arguments) {
        if (a.type !== 'ObjectExpression') continue
        const de = (n) => a.properties.find((p) => p.key?.name === n)?.value
        if (de('desfazer')?.value === true) achou(no, de('sucesso'))
      }
    })
  }
  return lista
}

/** Os botões "Desfazer" que não são o do aviso: desfazem uma decisão da tela, com regra própria. */
function botoes() {
  const lista = []
  for (const nome of fs.readdirSync(raiz, { recursive: true }).sort()) {
    const rel = nome.split(path.sep).join('/')
    if (!/\.tsx$/.test(rel) || /\.stories\.tsx$/.test(rel) || /^lab\//.test(rel) || portas.has(rel)) continue
    const fonte = fs.readFileSync(path.join(raiz, nome), 'utf8')
    if (!/Desfazer/.test(fonte)) continue
    andar(parseSync(rel, fonte).program, (no) => {
      const texto = no.type === 'JSXText' ? no.value : no.type === 'JSXAttribute' && /^(?:aria-label|title)$/.test(no.name.name) ? fonte.slice(no.value?.start, no.value?.end) : no.type === 'Literal' && typeof no.value === 'string' ? no.value : ''
      if (/^[\s{"'`]*Desfazer\b/.test(texto)) lista.push({ arquivo: rel, linha: fonte.slice(0, no.start).split('\n').length + (texto.match(/^\s*\n/) ? 1 : 0) })
    })
  }
  return lista
}

/** O texto que apareceu na tela é deste ponto? O aviso perde o ponto final no registro. */
const regexDe = (texto) => new RegExp(`^${texto.replace(/[.…]$/, (f) => (f === '…' ? '…' : '')).split('…').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^]*')}$`)

module.exports = { andar, pontos, botoes, regexDe }
if (require.main === module) for (const p of pontos()) console.log(`${p.chave}   (${p.linha})`)

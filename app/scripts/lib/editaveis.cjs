// Os lugares do sistema onde um valor se edita no lugar, lidos do código: cada
// `<ValorEditavel` de src/ (fora do Lab e do próprio kit) com o rótulo dele. O
// qa-edicao.cjs percorre as telas e confere que passou por todos: lugar novo que
// o roteiro não alcança vira falha, não silêncio.
const fs = require('fs')
const path = require('path')

const raiz = path.join(__dirname, '..', '..', 'src')
const fora = /^(lab|components\/kit)\/|\.stories\.tsx$/

/** O valor de `rotulo=` a partir de `i`: texto fixo, ou o modelo com `${…}` virando curinga. */
function rotuloEm(fonte, i) {
  const j = fonte.indexOf('rotulo=', i)
  if (j < 0 || j - i > 400) return null
  const resto = fonte.slice(j + 7)
  if (resto[0] === '"') return { texto: resto.slice(1, resto.indexOf('"', 1)), fixo: true }
  const modelo = resto.match(/^\{`((?:[^`$]|\$\{[^}]*\}|\$)*)`\}/)
  if (modelo) return { texto: modelo[1], fixo: false }
  return { texto: '${' + (resto.match(/^\{([^}]*)\}/)?.[1] ?? '?') + '}', fixo: false }
}

function lugares() {
  const lista = []
  for (const nome of fs.readdirSync(raiz, { recursive: true })) {
    const arquivo = nome.split(path.sep).join('/')
    if (!/\.tsx$/.test(arquivo) || fora.test(arquivo)) continue
    const fonte = fs.readFileSync(path.join(raiz, arquivo), 'utf8')
    for (const m of fonte.matchAll(/<(?:ValorEditavel|EdicaoEmLinha)\b/g)) {
      const antes = fonte.slice(fonte.lastIndexOf('\n', m.index) + 1, m.index)
      if (/^\s*(?:\*|\/\/)/.test(antes)) continue
      const r = rotuloEm(fonte, m.index)
      const linha = fonte.slice(0, m.index).split('\n').length
      const regra = new RegExp('^' + r.texto.split(/\$\{[^}]*\}/).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+') + '$')
      lista.push({ arquivo, linha, rotulo: r.texto, regra, solto: !r.fixo && !r.texto.replace(/\$\{[^}]*\}/g, '').trim() })
    }
  }
  return lista
}
module.exports = { lugares }

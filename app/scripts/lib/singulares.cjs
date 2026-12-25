// Os singulares que o sistema usa em contagem, tirados do código: o primeiro nome de cada `plural(n, 'dia', 'dias')`,
// `concorda(n, 'pronta', 'prontas')` e par `['dia', 'dias']`. A régua acusa "2 dia" com eles.
const fs = require('fs')
const path = require('path')

const PAR = /'((?:[^'\\]|\\.)+)', '((?:[^'\\]|\\.)+)'(?=\]|\))/g
function singulares(raiz = path.join(__dirname, '..', '..', 'src')) {
  // Os que aparecem sozinhos na tela, sem par no código.
  const lista = new Set('aberto pago paga conciliado conciliada novo nova vence vencido vence precisa chegou'.split(' '))
  for (const nome of fs.readdirSync(raiz, { recursive: true })) {
    if (!/\.tsx?$/.test(nome) || /\.stories\./.test(nome)) continue
    for (const [, um, varios] of fs.readFileSync(path.join(raiz, nome), 'utf8').matchAll(PAR)) {
      const [a, b] = [um.trim().split(/\s+/)[0], varios.trim().split(/\s+/)[0]]
      // A primeira palavra muda e as duas são da mesma família: é singular e plural, não um par qualquer.
      if (a !== b && /^\p{Ll}{3,}$/u.test(a) && /^\p{Ll}{3,}$/u.test(b) && a.slice(0, 3) === b.slice(0, 3) && /(?:s|m|ão)$/.test(b) && !/s$/.test(a)) lista.add(a)
    }
  }
  // Preposição e adjetivo de um gênero só também são outra palavra ("2 para hoje").
  for (const fora of ['para', 'igual', 'extra']) lista.delete(fora)
  return [...lista].sort()
}
module.exports = { singulares }

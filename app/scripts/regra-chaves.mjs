// Chave de lista é o id, e não o nome: dois clientes podem ter o mesmo nome, e com chave repetida o React duplica ou omite
// linhas (e trava a lista longa). Acusa em src/, em `key={…}` e `chave={(x) => …}`:
//   1. campo de nome sozinho (`c.nome`, `p.pasta`, `d.rotulo`), também depois de `??`/`||`, num ramo de `?:` ou num texto
//      montado só de nomes (`${a.cliente} ${a.nome}`);
//   2. a própria variável, quando é um texto qualquer (`textos.map((t) => <li key={t}>`).
// Passa: id, código, número da posição, texto montado que tenha um deles, o que o tipo limita a uma lista fechada, a chave
// de `Object.keys`, `Object.entries`, `Map` e `Set` (nunca repete) e a lista escrita ali mesmo com textos diferentes.
// O que é único por outro motivo diz na linha: `// chave: <motivo>` (em JSX, `{/* chave: … */}`), na linha ou na de cima.
//
// Uso: node scripts/regra-chaves.mjs           (roda também em `npm run build`, com a prova junto)
//      node scripts/regra-chaves.mjs --prova   (só os casos de lib/casos-chaves/casos.tsx)
//      node scripts/regra-chaves.mjs --json    (os achados com a posição)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { API } from 'typescript/unstable/sync'
import * as is from 'typescript/unstable/ast/is'

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const api = new API({ cwd: app })
let projeto
let checker
const usar = (config) => {
  projeto = api.updateSnapshot({ openProject: config }).getProjects().find((p) => p.configFileName === config)
  checker = projeto.checker
}

const NOME = /^(?:nome\w*|rotulo\w*|titulo\w*|label|name|texto\w*|text|pasta\w*|cliente|clientes|empresa\w*|pagador|fornecedor|favorecido|contato|pessoa|quem|autor|socio|responsavel|descricao|motivo|assunto|item|servico|documento|arquivo|frase|pergunta|mensagem|detalhe|resumo|orgao|banco|conta|historico|atividade|tarefa|categoria|centro|quando)$/i
/** A variável que já é a identidade, pelo nome dela. */
const CODIGO = /^(?:id|uid|iso|cod\w*|chave|key|competencia|\w+Id)$/
const UNIAO = 134217728
const NADA = 4 | 8 | 16
const folhas = (t) => (!t ? [] : t.flags & UNIAO ? (t.getTypes() ?? []).flatMap(folhas) : [t])
/** O tipo aceita qualquer texto: uma lista fechada (`'fiscal' | 'dp'`), não. */
const textoLivre = (n) => folhas(checker.getTypeAtLocation(n)).some((t) => !(t.flags & NADA) && t.flags & 32)

let achados = []
const varrer = (dir) => {
  for (const nome of fs.readdirSync(dir)) {
    const p = path.join(dir, nome)
    if (fs.statSync(p).isDirectory()) varrer(p)
    else if (/\.tsx$/.test(nome) && !/\.stories\.tsx$/.test(nome)) ler(p)
  }
}
function ler(p) {
  const rel = path.relative(app, p)
  if (/^src\/lab\//.test(rel)) return
  const sf = projeto.program.getSourceFile(p)
  const texto = sf.text
  const linhas = texto.split('\n')
  const trecho = (n) => texto.slice(n.getStart(sf), n.end)
  const semCasca = (n) => (is.isParenthesizedExpression(n) || is.isAsExpression(n) || is.isNonNullExpression(n) ? semCasca(n.expression) : n)
  /** A lista escrita à mão no arquivo, só com textos diferentes, ou a que nunca repete. */
  const semRepetir = (n) => {
    const e = semCasca(n)
    if (is.isArrayLiteralExpression(e)) {
      if (e.elements.length === 1 && is.isSpreadElement(e.elements[0])) return semRepetir(e.elements[0].expression)
      const v = e.elements.map((x) => trecho(is.isArrayLiteralExpression(semCasca(x)) ? (semCasca(x).elements[0] ?? x) : x))
      return e.elements.every((x) => !is.isSpreadElement(x)) && new Set(v).size === v.length
    }
    if (is.isNewExpression(e)) return /^(?:Set|Map)$/.test(trecho(e.expression))
    if (is.isCallExpression(e)) {
      const f = trecho(e.expression)
      if (/^Object\.(?:keys|entries)$/.test(f)) return true
      if (/^Array\.from$/.test(f)) return !!e.arguments[0] && semRepetir(e.arguments[0])
      if (is.isPropertyAccessExpression(e.expression) && /^(?:keys|entries)$/.test(e.expression.name.text)) return true
      if (is.isPropertyAccessExpression(e.expression) && /^(?:filter|slice|sort|reverse|toSorted|toReversed)$/.test(e.expression.name.text)) return semRepetir(e.expression.expression)
      return false
    }
    if (is.isIdentifier(e)) {
      const d = declaracoes().get(e.text)
      return d?.length === 1 && !!d[0].initializer && semRepetir(d[0].initializer)
    }
    return false
  }
  let mapa
  const declaracoes = () => {
    if (!mapa) {
      mapa = new Map()
      const juntar = (x) => {
        if (is.isVariableDeclaration(x) && is.isIdentifier(x.name)) mapa.set(x.name.text, [...(mapa.get(x.name.text) ?? []), x])
        x.forEachChild((c) => void juntar(c))
      }
      juntar(sf)
    }
    return mapa
  }
  /** De onde vem a variável: o parâmetro de um `.map` (e se a lista repete), ou outra coisa. */
  const origem = (nome, de) => {
    for (let x = de; x; x = x.parent) {
      if (!is.isArrowFunction(x) && !is.isFunctionExpression(x)) continue
      const i = x.parameters.findIndex((a) => (is.isIdentifier(a.name) ? a.name.text === nome : a.name.elements?.some((y) => y.name && trecho(y.name) === nome)))
      if (i < 0) continue
      if (i > 0) return 'posicao'
      const c = x.parent
      const a = x.parameters[0].name
      const primeiro = is.isIdentifier(a) || (is.isArrayBindingPattern(a) && a.elements[0]?.name && trecho(a.elements[0].name) === nome)
      return is.isCallExpression(c) && is.isPropertyAccessExpression(c.expression) && primeiro && semRepetir(c.expression.expression) ? 'unica' : 'lista'
    }
    return 'fora'
  }
  const ruim = (n) => {
    const e = semCasca(n)
    if (is.isBinaryExpression(e)) {
      const op = texto.slice(e.left.end, e.right.getStart(sf)).trim()
      if (op === '??' || op === '||') return ruim(e.left) || ruim(e.right)
      return op === '+' && [e.left, e.right].every((x) => is.isStringLiteral(x) || ruim(x))
    }
    if (is.isConditionalExpression(e)) return ruim(e.whenTrue) || ruim(e.whenFalse)
    if (is.isTemplateExpression(e)) return e.templateSpans.every((s) => ruim(s.expression))
    if (is.isCallExpression(e)) return is.isPropertyAccessExpression(e.expression) && /^(?:trim|toLowerCase|toUpperCase|slice)$/.test(e.expression.name.text) ? ruim(e.expression.expression) : false
    if (is.isPropertyAccessExpression(e)) return NOME.test(e.name.text) && textoLivre(e) && !(is.isIdentifier(e.expression) && origem(e.expression.text, e) === 'fora')
    if (is.isIdentifier(e)) return !CODIGO.test(e.text) && textoLivre(e) && origem(e.text, e) === 'lista'
    return false
  }
  const andar = (n) => {
    if (is.isJsxAttribute(n) && /^(?:key|chave)$/.test(n.name.getText(sf)) && n.initializer && is.isJsxExpression(n.initializer) && n.initializer.expression) {
      let e = n.initializer.expression
      if (is.isArrowFunction(e)) e = e.body
      const linha = texto.slice(0, n.getStart(sf)).split('\n').length
      const dita = /chave: \S/.test(linhas[linha - 1]) || /^\s*(?:\/\/|\{?\/\*).*chave: \S/.test(linhas[linha - 2] ?? '')
      if (!dita && ruim(e)) achados.push({ arquivo: rel, linha, ini: e.getStart(sf), fim: e.end, expr: trecho(n).replace(/\s+/g, ' ').slice(0, 110) })
    }
    n.forEachChild((c) => void andar(c))
  }
  andar(sf)
}
/* A prova vem antes: uma regra que deixou de ver um caso não vale o "tudo certo" dela. */
const casos = path.join(app, 'scripts/lib/casos-chaves/casos.tsx')
usar(path.join(path.dirname(casos), 'tsconfig.json'))
ler(casos)
const apontadas = new Set(achados.map((a) => a.linha))
achados = []
let provados = 0
const errados = fs
  .readFileSync(casos, 'utf8')
  .split('\n')
  .flatMap((l, i) => {
    const deve = l.match(/\/\/ (acusa|passa)$/)?.[1]
    if (!deve) return []
    provados++
    return apontadas.has(i + 1) === (deve === 'acusa') ? [] : [`  casos.tsx:${i + 1}: devia ser "${deve}": ${l.trim()}`]
  })
if (errados.length || provados < 40) {
  console.error(`Regra das chaves: a prova não passou (${provados} casos):\n${errados.join('\n')}`)
  process.exit(1)
}
if (process.argv.includes('--prova')) {
  api.close()
  console.log(`Regra das chaves: ${provados} casos provados.`)
  process.exit(0)
}
usar(path.join(app, 'tsconfig.app.json'))
varrer(path.join(app, 'src'))
api.close()
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(achados))
  process.exit(0)
}
if (achados.length) {
  console.error(`Regra das chaves: ${achados.length} ${achados.length === 1 ? 'chave feita' : 'chaves feitas'} de nome:`)
  for (const a of achados) console.error(`  ${a.arquivo}:${a.linha}: ${a.expr}`)
  console.error('Use o id do item; se ele não tem, a posição junto (`${i}-${x.nome}`). Se o nome não pode repetir ali, diga na linha: // chave: …')
  process.exit(1)
}
console.log(`Regra das chaves: toda chave de lista é id, código ou posição (${provados} casos provados).`)

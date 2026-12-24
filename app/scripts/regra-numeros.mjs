// Cada tipo de número se escreve por uma conta só (src/lib/numeros.ts, tamanho.ts e plural.ts). Acusa em src/:
//   1. a conta feita à mão fora dali: `Intl.NumberFormat`, `n.toLocaleString(…)` de um número, `toFixed` que vira texto e
//      a vírgula posta depois (`String(n).replace('.', ',')`);
//      e a leitura do campo à mão (`.replace(/\./g, '').replace(',', '.')`, que é `lerNumero`);
//   2. o número cru colado na unidade: `${n}%`, `{n} h`, `${n} min`, `${n} KB`, mesmo com a unidade em
//      variável (`{n} {unidade}`). O tipo diz o que é número; medida de
//      CSS (`style`, `width: ${n}%`, `calc(…)`), atributo e caminho de SVG não são texto e passam, também quando
//      passam antes por uma variável que só vai para lá.
//   3. valor em dinheiro ou porcentagem posto num campo com `String(…)`: "1234.56" volta como 123456 (`paraCampo`).
// Exceção é por linha, com o porquê: `// numero: <motivo>` (em JSX, `{/* numero: … */}`), na linha ou na de cima.
//
// Uso: node scripts/regra-numeros.mjs           (roda também em `npm run build`, com a prova junto)
//      node scripts/regra-numeros.mjs --prova   (só os casos de lib/casos-numeros/casos.tsx)
//      node scripts/regra-numeros.mjs --json    (os achados com a posição, para trocar em lote)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { API } from 'typescript/unstable/sync'
import * as is from 'typescript/unstable/ast/is'

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const config = path.join(app, 'tsconfig.app.json')
const api = new API({ cwd: app })
const abrir = (c) => api.updateSnapshot({ openProject: c }).getProjects().find((p) => p.configFileName === c)
let projeto
let checker
const usar = (c) => {
  projeto = abrir(c)
  checker = projeto.checker
}

const DONOS = /^src\/lib\/(?:numeros|tamanho|plural)\.ts$/
/** Nome de coisa com centavos ou casas: o que a pessoa escreve com vírgula. */
const VALOR = /(?:^|[.\s?])(?:valor\w*|preco\w*|custo\w*|saldo|salario|honorario\w*|juros\w*|multa|percentual|margem)(?:\s*\?\?.*)?$/i
const UNIAO = 134217728
const NUMERO = 64 | 2048
const NADA = 4 | 8 | 16
const folhas = (t) => (!t ? [] : t.flags & UNIAO ? (t.getTypes() ?? []).flatMap(folhas) : [t])
const ehNumero = (n) => {
  const ts = folhas(checker.getTypeAtLocation(n)).filter((t) => !(t.flags & NADA))
  return ts.length > 0 && ts.every((t) => t.flags & NUMERO)
}
const UNIDADE = /^(?:%|\s?(?:h|min|[KMG]B)(?![\p{L}\d(:]))/u
const CSS = /(?:calc|var|translate\w*|scale|rotate|color-mix|gradient|minmax|repeat|inset|clamp|polygon|circle|oklch|hsl|rgb)\(|\b(?:width|height|left|right|top|bottom|flex)\b\s*:/

/** Expressão que só pode ser uma unidade: o tipo só tem "h", "min", "%"…, ou o nome diz e o tipo é texto. */
const ehUnidade = (n) => {
  const ts = folhas(checker.getTypeAtLocation(n)).filter((t) => !(t.flags & NADA))
  if (!ts.length || ts.some((t) => t.flags & NUMERO)) return false
  return ts.every((t) => typeof t.value === 'string' && /^(?:%|h|min|[KMG]B)$/.test(t.value)) || /(?:^|\.)unidade$/i.test(n.getText())
}
let achados = []
const varrer = (dir) => {
  for (const nome of fs.readdirSync(dir)) {
    const p = path.join(dir, nome)
    if (fs.statSync(p).isDirectory()) varrer(p)
    else if (/\.tsx?$/.test(nome) && !/\.(?:stories|d)\.tsx?$/.test(nome)) ler(p)
  }
}
function ler(p) {
  const rel = path.relative(app, p)
  if (DONOS.test(rel) || /^src\/lab\//.test(rel)) return
  const sf = projeto.program.getSourceFile(p)
  const texto = sf.text
  const linhas = texto.split('\n')
  const trecho = (n) => texto.slice(n.getStart(sf), n.end)
  const acusar = (n, porque) => {
    const linha = texto.slice(0, n.getStart(sf)).split('\n').length
    if (/numero: \S/.test(linhas[linha - 1]) || /^\s*(?:\/\/|\{?\/\*).*numero: \S/.test(linhas[linha - 2] ?? '')) return
    achados.push({ arquivo: rel, linha, ini: n.getStart(sf), fim: n.end, porque, expr: trecho(n).replace(/\s+/g, ' ').slice(0, 90) })
  }
  const DESENHO = /^(?:style|className|width|height|x|y|x1|x2|y1|y2|cx|cy|r|d|offset|points|transform|stroke\w*|grid\w*)$/
  let nomes
  /** Onde a variável é lida no arquivo (o nome de propriedade e o de atributo não contam). */
  const leituras = (nome) => {
    if (!nomes) {
      nomes = new Map()
      const juntar = (x) => {
        if (is.isIdentifier(x)) {
          const y = x.parent
          const soNome = (is.isPropertyAccessExpression(y) && y.name === x) || ((is.isPropertyAssignment(y) || is.isJsxAttribute(y) || is.isVariableDeclaration(y)) && y.name === x)
          if (!soNome) nomes.set(x.text, [...(nomes.get(x.text) ?? []), x])
        }
        x.forEachChild((c) => void juntar(c))
      }
      juntar(sf)
    }
    return nomes.get(nome) ?? []
  }
  /** Dentro de `style`, de atributo de desenho ou de um texto de CSS; ou numa variável que só é lida em lugar assim. */
  const deCss = (n, vistas = []) => {
    for (let f = n, x = n.parent; x; f = x, x = x.parent) {
      if (is.isJsxAttribute(x)) return DESENHO.test(x.name.getText(sf))
      if (is.isBinaryExpression(x) && f === x.right && /\.style\.\w+$/.test(trecho(x.left))) return true
      if (is.isCallExpression(x) && f !== x.expression && (/\.style\.setProperty$/.test(trecho(x.expression)) || (/\.setAttribute$/.test(trecho(x.expression)) && DESENHO.test(x.arguments[0]?.text ?? '')))) return true
      if (is.isTemplateExpression(x) && /^[Mm]\s?$/.test(x.head.text)) return true
      if (is.isVariableDeclaration(x) && f === x.initializer && is.isIdentifier(x.name)) {
        const nome = x.name.text
        const usos = leituras(nome)
        return !vistas.includes(nome) && usos.length > 0 && usos.every((u) => deCss(u, [...vistas, nome]))
      }
      if (is.isPropertyAssignment(x) && f === x.initializer && /^['"]?(?:width|height|left|right|top|bottom|inset\w*|background\w*|flex\w*|transform|--[\w-]+|grid\w*|max\w+|min(?:Width|Height)|margin\w*|padding\w*)['"]?$/.test(x.name.getText(sf))) return true
      if (is.isTemplateExpression(x) && CSS.test(trecho(x))) return true
    }
    return false
  }
  const cru = (n, depois) => {
    if (UNIDADE.test(depois) && !is.isNumericLiteral(n) && ehNumero(n) && !deCss(n)) acusar(n, `número cru antes de "${depois.trim().slice(0, 4)}"`)
  }
  /** `n` e, depois de no máximo um espaço, a expressão da unidade. */
  const comVariavel = (n, meio, u) => {
    if (/^\s?$/.test(meio) && u && !is.isNumericLiteral(n) && ehNumero(n) && !deCss(n) && ehUnidade(u)) acusar(n, `número cru antes de {${trecho(u).slice(0, 20)}}`)
  }
  const andar = (n) => {
    if (is.isTemplateExpression(n))
      n.templateSpans.forEach((s, i) => {
        cru(s.expression, s.literal.text)
        comVariavel(s.expression, s.literal.text, n.templateSpans[i + 1]?.expression)
      })
    if (is.isJsxElement(n) || is.isJsxFragment(n))
      n.children.forEach((c, i) => {
        const d = n.children[i + 1]
        if (is.isJsxExpression(c) && c.expression && d && is.isJsxText(d)) {
          cru(c.expression, d.text.replace(/^\s*\n\s*/, ''))
          const u = n.children[i + 2]
          if (u && is.isJsxExpression(u)) comVariavel(c.expression, d.text, u.expression)
        } else if (is.isJsxExpression(c) && c.expression && d && is.isJsxExpression(d)) comVariavel(c.expression, '', d.expression)
      })
    if (is.isPropertyAccessExpression(n)) {
      const nome = n.name.text
      if (nome === 'replace' && /\\\./.test(trecho(n.expression).slice(-12)) && /^\.replace\(['"],['"], ?['"]\.['"]\)/.test(texto.slice(n.expression.end, n.parent.end))) acusar(n.parent, 'campo lido à mão')
      if (nome === 'NumberFormat') acusar(n, 'Intl.NumberFormat fora de lib/numeros.ts')
      if (nome === 'toLocaleString' && ehNumero(n.expression)) acusar(n.parent, 'toLocaleString de número fora de lib/numeros.ts')
      if (nome === 'replace' && /^\.replace\(['"/]\\?\.['"/], ?['"],['"]\)/.test(texto.slice(n.expression.end, n.parent.end))) {
        const e = n.expression
        const dentro = is.isCallExpression(e) && trecho(e.expression) === 'String' ? e.arguments[0] : is.isCallExpression(e) && /\.toString$/.test(trecho(e.expression)) ? e.expression.expression : is.isTemplateExpression(e) && e.templateSpans.length === 1 ? e.templateSpans[0].expression : null
        if (dentro && ehNumero(dentro)) acusar(n.parent, 'vírgula posta à mão')
      }
      // `+x.toFixed(2)` arredonda e continua número; o que vira texto para a tela é conta à mão.
      if (nome === 'toFixed' && !/^(?:\+|Number\()/.test(trecho(n.parent.parent))) acusar(n.parent, 'toFixed que vira texto')
    }
    if (is.isCallExpression(n) && trecho(n.expression) === 'String' && n.arguments.length === 1 && VALOR.test(trecho(n.arguments[0])) && ehNumero(n.arguments[0])) acusar(n, 'valor posto num campo com String')
    n.forEachChild((c) => void andar(c))
  }
  andar(sf)
}
/* A prova vem antes: uma regra que deixou de ver um caso não vale o "tudo certo" dela. */
const casos = path.join(app, 'scripts/lib/casos-numeros/casos.tsx')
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
if (errados.length || provados < 30) {
  console.error(`Regra dos números: a prova não passou (${provados} casos):\n${errados.join('\n')}`)
  process.exit(1)
}
if (process.argv.includes('--prova')) {
  api.close()
  console.log(`Regra dos números: ${provados} casos provados.`)
  process.exit(0)
}
usar(config)
varrer(path.join(app, 'src'))
api.close()
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(achados))
  process.exit(0)
}
if (achados.length) {
  console.error(`Regra dos números: ${achados.length} ${achados.length === 1 ? 'conta feita' : 'contas feitas'} à mão:`)
  for (const a of achados) console.error(`  ${a.arquivo}:${a.linha}: ${a.porque}   ${a.expr}`)
  console.error("Use porcento, dinheiro, horas, duracao (@/lib/numeros), tamanhoLegivel (@/lib/tamanho) ou comMilhar (@/lib/plural). Se não é texto de tela, diga na linha: // numero: …")
  process.exit(1)
}
console.log(`Regra dos números: cada tipo de número por uma conta só (${provados} casos provados).`)

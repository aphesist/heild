// Cada tipo de número se escreve por uma conta só (src/lib/numeros.ts, tamanho.ts e plural.ts). Acusa em src/:
//   1. a conta feita à mão fora dali: `Intl.NumberFormat`, `n.toLocaleString(…)` de um número, `toFixed` que vira texto e
//      a vírgula posta depois (`String(n).replace('.', ',')`);
//   2. o número cru colado na unidade: `${n}%`, `{n} h`, `${n} min`, `${n} KB`, mesmo com a unidade em
//      variável (`{n} {unidade}`). O tipo diz o que é número; medida de
//      CSS (`style`, `width: ${n}%`, `calc(…)`), atributo e caminho de SVG não são texto e passam, também quando
//      passam antes por uma variável que só vai para lá.
//   3. o texto que vira número fora de `lerNumero`: `Number(t)`, `parseFloat(t)`, `parseInt(t)`, `+t`, com ou sem trocar a
//      vírgula antes (`replace`, `replaceAll`, `split`/`join`). Só quando o tipo é texto livre; passam a lista fechada, a data ou o
//      código cortado por posição, o grupo de uma expressão, a medida de CSS e o `<input type="range">`;
//   4. o número com casas que vira texto sem `paraCampo` (`String(v)`, `v.toString()`, `${v}` sozinho entre crases), quando o nome
//      diz que é valor, preço, custo, honorário, juros, multa, margem ou percentual. Com outro nome, ela não vê;
//   5. campo com `type="number"` ou `tipo="number"`: o do kit é o `CampoNumero`;
//   6. `CampoNumero` cujo `onMudar` joga fora o "não vale" (`v !== null && set(v)`, `if (v === null) return`, `v ?? 0`): fica guardado um
//      pedaço do que a pessoa escreveu, ou zero. O formulário guarda o `null` e trava o botão; sem botão, use `onGravar`.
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
/** Texto livre: a lista fechada (`'6' | '12'`) não é o que a pessoa digita. */
const ehTexto = (n) => folhas(checker.getTypeAtLocation(n)).some((t) => t.flags & 32)
const tipoDe = (n) => folhas(checker.getTypeAtLocation(n)).map((t) => t.getSymbol?.()?.name ?? t.symbol?.name ?? '').join()
/** Pedaço de um código, de uma data ou de um endereço, e não o que a pessoa digitou. */
const DE_POSICAO = /\.toFixed\([^)]*\)$|\.(?:slice|substring|charAt|at)\(|\.match\(|\.exec\(|\.split\(['"][-/:T~.]['"]\)(?!\.join)|\\D/
const UNIDADE = /^(?:%|(?:\s?(?:h|min|[KMG]B)|\s+d)(?![\p{L}\d(:]))/u
const CSS = /(?:calc|var|translate\w*|scale|rotate|color-mix|gradient|minmax|repeat|inset|clamp|polygon|circle|oklch|hsl|rgb)\(|\b(?:width|height|left|right|top|bottom|flex)\b\s*:/

/** Expressão que só pode ser uma unidade: o tipo só tem "h", "min", "%"…, ou o nome diz e o tipo é texto. */
const ehUnidade = (n) => {
  const ts = folhas(checker.getTypeAtLocation(n)).filter((t) => !(t.flags & NADA))
  if (!ts.length || ts.some((t) => t.flags & NUMERO)) return false
  return ts.every((t) => typeof t.value === 'string' && /^(?:%|h|min|d|[KMG]B)$/.test(t.value)) || /(?:^|\.)unidade$/i.test(n.getText())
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
  /**
   * Um texto virando número fora de `lerNumero`: `Number(t)`, `parseFloat(t)`, `parseInt(t)`, `+t`, `t * 1`, com ou sem troca de
   * vírgula antes. Passa o que não veio de campo: pedaço cortado por posição (`iso.slice(0, 4)`), dígitos achados por expressão,
   * parte de data ou de id (`'10/2026'.split('/')`).
   */
  const lidoAMao = (n) => {
    let x
    if (is.isCallExpression(n) && n.arguments.length && /^(?:Number|(?:Number\.|window\.|globalThis\.)?parse(?:Float|Int))$/.test(trecho(n.expression))) x = n.arguments[0]
    else if (is.isPrefixUnaryExpression(n) && trecho(n).startsWith('+')) x = n.operand
    if (!x || !ehTexto(x) || DE_POSICAO.test(trecho(x))) return ''
    // Medida lida do CSS, base que não é dez, pedaço achado por expressão (`m[1]`) e `<input type="range">` não são texto digitado.
    if (/getComputedStyle\(/.test(trecho(x)) || (is.isCallExpression(n) && n.arguments[1] && trecho(n.arguments[1]) !== '10')) return ''
    const dono = is.isBinaryExpression(x) ? x.left : x
    if ((is.isPropertyAccessExpression(dono) || is.isElementAccessExpression(dono)) && /^(?:CSSStyleDeclaration|RegExp\w+Array)/.test(tipoDe(dono.expression))) return ''
    if (/\.target\.value$/.test(trecho(x))) for (let y = n.parent; y; y = y.parent) if (is.isJsxSelfClosingElement(y)) return /type="range"/.test(trecho(y)) ? '' : trecho(n).slice(0, 6)
    return trecho(n).split('(')[0].slice(0, 12)
  }
  /** O contrário: número com casas virando texto sem `paraCampo`. */
  const postoAMao = (n) => {
    const com = (x, como) => (VALOR.test(trecho(x)) && ehNumero(x) ? como : '')
    if (is.isCallExpression(n) && trecho(n.expression) === 'String' && n.arguments.length === 1) return com(n.arguments[0], 'String')
    if (is.isCallExpression(n) && !n.arguments.length && is.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'toString') return com(n.expression.expression, 'toString')
    if (is.isTemplateExpression(n) && !n.head.text && n.templateSpans.length === 1 && !n.templateSpans[0].literal.text && !is.isTaggedTemplateExpression(n.parent)) return com(n.templateSpans[0].expression, 'texto entre crases')
    return ''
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
    if (is.isJsxAttribute(n) && /^(?:type|tipo)=(?:\{?['"])number['"]\}?$/.test(trecho(n))) acusar(n, 'campo de número que não é o do kit')
    if (is.isJsxAttribute(n) && n.name.getText(sf) === 'onMudar' && n.parent.parent.tagName.getText(sf) === 'CampoNumero') {
      const [, v, corpo] = trecho(n).match(/^onMudar=\{\(?(\w+)[^)]*?\)?\s*=>([\s\S]*)\}$/) ?? []
      if (v && new RegExp(`(?<![\\w.])${v}\\s*(?:[!=]==?\\s*null|\\?\\?|\\|\\||&&)|(?:null\\s*[!=]==?\\s*|if\\s*\\(!?)${v}(?!\\w)`).test(corpo)) acusar(n, 'o campo guarda um pedaço do número (ou zero) quando o texto não vale')
    }
    const lido = lidoAMao(n)
    if (lido) acusar(n, `texto lido como número à mão (${lido})`)
    const posto = postoAMao(n)
    if (posto) acusar(n, `valor posto num campo com ${posto}`)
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
if (errados.length || provados < 108) {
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
  console.error("Campo de número: CampoNumero (@/components/kit) e lerNumero. Na tela: porcento, dinheiro, horas, duracao (@/lib/numeros), tamanhoLegivel (@/lib/tamanho) ou comMilhar (@/lib/plural). Se não é um nem outro, diga na linha: // numero: …")
  process.exit(1)
}
console.log(`Regra dos números: cada tipo de número por uma conta só (${provados} casos provados).`)

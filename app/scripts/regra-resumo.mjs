// Valor arredondado é só do resumo, e resumo não decide nem paga. Acusa em src/:
//   1. `brl(…, false)` ou `dinheiro(…, 0)` fora de um elemento com `data-resumo` e fora do `valor`/`detalhe` do indicador
//      (`Numero`, `NumeroInteiro`, `Kpi`); dentro de um `onClick`, o resumo não vale: é o que a ação leva;
//   2. botão, link, campo, valor editável ou cartão de aprovação dentro de um elemento com `data-resumo`. O próprio botão
//      pode ser o resumo (o indicador que filtra, a barra que se escolhe); o que ele diz, a régua lê (`resumo-com-acao`).
// O que é resumo e o código não mostra diz na linha: `// resumo: <motivo>`, na linha ou na de cima.
// Não vê: o componente que esconde um botão com outro nome, nem o valor arredondado por outra conta. A régua vê o que aparece.
//
// Uso: node scripts/regra-resumo.mjs           (roda também em `npm run build`, com a prova junto)
//      node scripts/regra-resumo.mjs --prova   (só os casos de lib/casos-resumo/casos.tsx)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { API } from 'typescript/unstable/sync'
import * as is from 'typescript/unstable/ast/is'

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const api = new API({ cwd: app })
let projeto
const usar = (config) => (projeto = api.updateSnapshot({ openProject: config }).getProjects().find((p) => p.configFileName === config))

const INDICADOR = /^(?:Numero|NumeroBase|NumeroInteiro|Kpi)$/
const ACAO = /^(?:button|a|input|select|textarea|Button|Botao\w*|Link\w*|Campo\w*|Caixa(?:Selecao|Marcar)\w*|Checkbox|Interruptor|Switch|Segmentado|Deslizante|Seletor\w*|ValorEditavel|Lacuna\w*|Cartao(?:Aprovacao|Pendente|Acao)\w*)$/

let achados = []
const varrer = (dir) => {
  for (const nome of fs.readdirSync(dir)) {
    const p = path.join(dir, nome)
    if (fs.statSync(p).isDirectory()) varrer(p)
    else if (/\.tsx?$/.test(nome) && !/\.(?:stories\.tsx|d\.ts)$/.test(nome)) ler(p)
  }
}
function ler(p) {
  const rel = path.relative(app, p)
  if (/^src\/lab\//.test(rel)) return
  const texto = fs.readFileSync(p, 'utf8')
  if (!/data-resumo|dinheiro\(|brl\(/.test(texto)) return
  const sf = projeto.program.getSourceFile(p)
  const linhas = texto.split('\n')
  const trecho = (n) => texto.slice(n.getStart(sf), n.end)
  const abertura = (n) => (is.isJsxElement(n) ? n.openingElement : is.isJsxSelfClosingElement(n) ? n : null)
  const marcado = (a) => a.attributes.properties.some((x) => is.isJsxAttribute(x) && x.name.getText(sf) === 'data-resumo')
  const acusar = (n, motivo) => {
    const linha = texto.slice(0, n.getStart(sf)).split('\n').length
    const dita = /resumo: \S/.test(linhas[linha - 1]) || /^\s*(?:\/\/|\{?\/\*).*resumo: \S/.test(linhas[linha - 2] ?? '')
    if (!dita) achados.push({ arquivo: rel, linha, motivo, expr: trecho(n).replace(/\s+/g, ' ').slice(0, 90) })
  }
  const arredonda = (n) => {
    if (!is.isCallExpression(n) || !is.isIdentifier(n.expression)) return false
    const ultimo = n.arguments.length > 1 && trecho(n.arguments[n.arguments.length - 1])
    return (n.expression.text === 'brl' && ultimo === 'false') || (n.expression.text === 'dinheiro' && ultimo === '0')
  }
  /** Sobe até o resumo; um `onClick` no caminho é a ação, não a tela. */
  const noResumo = (n) => {
    for (let x = n.parent; x; x = x.parent) {
      if (is.isJsxAttribute(x)) {
        const nome = x.name.getText(sf)
        if (/^on\p{Lu}/u.test(nome)) return false
        const dono = x.parent.parent
        if (/^(?:valor|detalhe)$/.test(nome) && INDICADOR.test(dono.tagName.getText(sf))) return true
      }
      const a = abertura(x)
      if (a && marcado(a)) return true
    }
    return false
  }
  const andar = (n, resumo) => {
    if (arredonda(n) && !noResumo(n)) acusar(n, 'valor arredondado fora de resumo')
    const a = abertura(n)
    if (a && resumo && ACAO.test(a.tagName.getText(sf))) acusar(a, 'ação ou campo dentro de resumo')
    const dentro = resumo || (!!a && marcado(a))
    n.forEachChild((c) => void andar(c, dentro))
  }
  andar(sf, false)
}

/* A prova vem antes: uma regra que deixou de ver um caso não vale o "tudo certo" dela. */
const casos = path.join(app, 'scripts/lib/casos-resumo/casos.tsx')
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
if (errados.length || provados < 36) {
  console.error(`Regra do resumo: a prova não passou (${provados} casos):\n${errados.join('\n')}`)
  process.exit(1)
}
if (process.argv.includes('--prova')) {
  api.close()
  console.log(`Regra do resumo: ${provados} casos provados.`)
  process.exit(0)
}
usar(path.join(app, 'tsconfig.app.json'))
varrer(path.join(app, 'src'))
api.close()
if (achados.length) {
  console.error(`Regra do resumo: ${achados.length} ${achados.length === 1 ? 'lugar' : 'lugares'}:`)
  for (const a of achados) console.error(`  ${a.arquivo}:${a.linha}: ${a.motivo}: ${a.expr}`)
  console.error('Mostre os centavos, ou tire a ação de dentro do resumo. Se é mesmo resumo, diga na linha: // resumo: …')
  process.exit(1)
}
console.log(`Regra do resumo: valor arredondado só em resumo, e nenhum resumo com ação dentro (${provados} casos provados).`)

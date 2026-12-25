// Regra das siglas: o texto escrito direto na tela que tem sigla com hífen ("NFS-e", "e-CAC", a lista fechada de
// src/lib/siglas.json) ou código de atividade ("FIS-019") passa por <SemQuebra> (src/lib/siglas.tsx), para não quebrar
// no hífen. Vale também para `{t.atividade_id}` e `{t.titulo}`, que vêm do dado e costumam trazer um dos dois. Lê a árvore do código. Quem já faz isso por dentro está em JA_CUIDA: a legenda, o título e a descrição do
// kit, e o que nunca quebra linha.
//
// Uso: node scripts/regra-siglas.cjs [--corrigir]   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')
const { andar, arquivos, raiz } = require('./lib/inventario-desfazer.cjs')
const siglas = require('../src/lib/siglas.json')

const CODIGO = new RegExp(`(?:\\p{Lu}{2,4}-\\d{2,4}(?!\\d)|(?<![\\p{L}\\d-])(?:${siglas.join('|')})s?(?![\\p{L}\\d]))`, 'u')
const JA_CUIDA = new Set(['SemQuebra', 'TituloBloco', 'DialogTitle', 'DialogDescription', 'SheetTitle', 'SheetDescription', 'CardTitle', 'CardDescription', 'TextoLinha', 'Dado', 'Badge', 'text', 'tspan', 'option', 'title', 'style', 'code'])

/** Os textos de um filho: solto, entre chaves, ou nos dois lados de uma condição. */
function textos(n) {
  if (!n) return []
  if (n.type === 'JSXText') return [{ no: n, texto: n.value }]
  if (n.type === 'JSXExpressionContainer') return textos(n.expression)
  if (n.type === 'ConditionalExpression') return [...textos(n.consequent), ...textos(n.alternate)]
  if (n.type === 'LogicalExpression') return textos(n.right)
  if (n.type === 'Literal' && typeof n.value === 'string') return [{ no: n, texto: n.value }]
  // `{t.atividade_id}` é sempre um código, e o título de tarefa, aviso ou documento costuma trazer sigla: vêm do dado.
  if (n.type === 'MemberExpression' && ['atividade_id', 'titulo'].includes(n.property.name)) return [{ no: n, texto: 'FIS-000' }]
  if (n.type === 'TemplateLiteral' && n.quasis.some((q) => CODIGO.test(q.value.cooked))) return [{ no: n, texto: n.quasis.map((q) => q.value.cooked).join('…') }]
  if (n.type === 'TemplateLiteral' && n.expressions.some((e) => e.type === 'MemberExpression' && e.property.name === 'atividade_id')) return [{ no: n, texto: 'FIS-000' }]
  return []
}

/** Caixa flexível: cada pedaço de texto solto vira uma coluna, então o <SemQuebra> leva a frase inteira. */
const FLEXIVEL = /^<(?:Button|Badge|Rotulo)\b|\b(?:inline-)?flex\b/
const solto = (n) => (n?.type === 'JSXText' ? !!n.value.trim() || !n.value.includes('\n') : n?.type === 'JSXExpressionContainer' && n.expression.type !== 'JSXEmptyExpression' && n.expression.type !== 'LogicalExpression')

const achados = []
for (const { arquivo, fonte, arvore, linha } of arquivos((f, a) => /\.tsx$/.test(a) && !a.startsWith('lab/') && (CODIGO.test(f) || /atividade_id|\.titulo/.test(f)))) {
  const trocas = []
  andar(arvore, (e, acima) => {
    if (e.type !== 'JSXElement' && e.type !== 'JSXFragment') return
    if (e.type === 'JSXElement' && FLEXIVEL.test(fonte.slice(e.openingElement.start, e.openingElement.end)))
      e.children.forEach((c, i) => {
        if (c.type !== 'JSXElement' || c.openingElement.name.name !== 'SemQuebra') return
        const vizinho = (passo) => [e.children[i + passo], e.children[i + 2 * passo]].find((x) => x && !(x.type === 'JSXText' && !x.value.trim()))
        if ([vizinho(-1), vizinho(1)].some(solto)) achados.push(`src/${arquivo}:${linha(c)}: a frase continua fora do <SemQuebra> numa caixa flexível (ponha a frase inteira dentro)`)
      })
    // O fragmento não é elemento: vale quem o contém.
    const dono = e.type === 'JSXElement' ? e : acima.find((x) => x.type === 'JSXElement')
    const nome = dono ? fonte.slice(dono.openingElement.name.start, dono.openingElement.name.end) : ''
    if (JA_CUIDA.has(nome)) return
    for (const f of e.children)
      for (const { no, texto } of textos(f)) {
        if (!CODIGO.test(texto)) continue
        const i = no.start + (no.type === 'JSXText' ? texto.length - texto.trimStart().length : 0)
        const fim = no.type === 'JSXText' ? no.end - (texto.length - texto.trimEnd().length) : no.end
        achados.push(`src/${arquivo}:${fonte.slice(0, i).split('\n').length}: <${nome || '>'}> ${texto.trim().replace(/\s+/g, ' ').slice(0, 90)}`)
        trocas.push([i, fim, no.type === 'JSXText' ? `<SemQuebra>${fonte.slice(i, fim)}</SemQuebra>` : `<SemQuebra>{${fonte.slice(i, fim)}}</SemQuebra>`])
      }
  })
  if (process.argv.includes('--corrigir') && trocas.length) {
    let novo = fonte
    for (const [i, fim, por] of trocas.sort((a, b) => b[0] - a[0])) novo = novo.slice(0, i) + por + novo.slice(fim)
    novo = novo.replace(/(?<![$=])\{(<SemQuebra>\{[^{}]*\}<\/SemQuebra>)\}/g, '$1') // sem chaves em volta do elemento
    const tem = novo.match(/import \{([^}]*)\} from '@\/lib\/siglas'/)
    if (tem) novo = novo.replace(tem[0], tem[1].includes('SemQuebra') ? tem[0] : `import {${tem[1].trimEnd().replace(/,$/, '')}, SemQuebra } from '@/lib/siglas'`)
    else novo = novo.replace(/^import /m, `import { SemQuebra } from '@/lib/siglas'\nimport `)
    fs.writeFileSync(path.join(raiz, arquivo), novo)
  }
}
if (process.argv.includes('--corrigir')) return console.log(`${achados.length} trocados`)
if (achados.length) {
  console.error(`Regra das siglas: ${achados.length} ${achados.length === 1 ? 'texto' : 'textos'} a acertar:`)
  for (const a of achados) console.error('  ' + a)
  console.error('Ponha a frase dentro de <SemQuebra> (src/lib/siglas.tsx).')
  process.exit(1)
}
console.log('Regra das siglas: todo texto com sigla ou código passa pelo que não quebra no hífen.')

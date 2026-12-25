// As frases com número do código: cada texto de várias partes (o modelo com `${…}` e
// os filhos do JSX) vira uma sequência de pedaços, e a concordância é olhada na frase
// inteira, não só na palavra colada ao número. `quantidade(expr)` diz se o pedaço conta: 'exata'
// (`plural(…)`, `xs.length`) ou 'talvez' (um número numa variável).
const VERBO = /^(?:são|vão|estão|têm|vêm|foram|eram|serão|[a-zà-ú]{2,}(?:am|em|êm))$/
const PARTICIPIO = /^(?:[a-zà-ú]{2,}(?:ad|id)[oa]s|(?:feit|abert|pag|escrit|vist|post|pront|nov|suspens|entregue|pendente|atrasad|just|únic|diferente|seguinte|disponíve|incluíd)(?:[oa]?s|is))$/
const NAO_E_VERBO = new Set('pedidos em sem bem quem também além ontem porém item ordem nuvem homem nem quando com tem vem fim assim algum nenhum um bom jam cem margem mensagem imagem origem linguagem passagem triagem contagem folha vantagem'.split(' '))
const DE_VARIOS = /(?:^|[\s(])(?:os|as|nos|nas|dos|das|aos|às|pelos|pelas|outros|outras|últimos|últimas|primeiros|primeiras|próximos|próximas|estes|estas|esses|essas|seus|suas|São|são|Foram|foram|Vão|vão|Estão|estão|Faltam|faltam|Restam|restam|Ficam|ficam|Existem|Chegaram|chegaram|Entraram|entraram|Saíram|saíram|Vencem|vencem|Esperam|esperam|Passaram|passaram|Encontrei os|Sobram|sobram)\s$/
const VARIO = /(?:s|ns)$/

function andar(no, f) {
  if (!no || typeof no !== 'object') return
  if (Array.isArray(no)) return no.forEach((x) => andar(x, f))
  if (typeof no.type === 'string') f(no)
  for (const k in no) if (no[k] && typeof no[k] === 'object') andar(no[k], f)
}

/** Pedaços de um texto: { t } é texto fixo; { e } é a expressão. */
function pedacos(no) {
  if (no.type === 'TemplateLiteral') return no.quasis.flatMap((q, i) => [{ t: q.value.cooked ?? '' }, ...(no.expressions[i] ? [{ e: no.expressions[i] }] : [])])
  const de = (filhos) =>
    filhos.flatMap((c) => {
      if (c.type === 'JSXText') return [{ t: c.value.replace(/\s*\n\s*/g, ' ') }]
      if (c.type === 'JSXExpressionContainer') return c.expression.type === 'Literal' ? [{ t: String(c.expression.value) }] : c.expression.type === 'TemplateLiteral' ? pedacos(c.expression) : c.expression.type === 'JSXEmptyExpression' ? [] : [{ e: c.expression }]
      // Só o que corre na mesma linha: outro bloco é outra frase.
      if (c.type === 'JSXElement') return /^(?:strong|b|em|span|code|NumeroInteiro)$/.test(c.openingElement.name.name ?? '') ? de(c.children) : [{ t: ' ¶ ' }]
      return [{ t: ' ¶ ' }]
    })
  return de(no.children)
}

/** As frases da árvore em que o número pode ser 1 e a palavra só serve para vários. */
function semConcordancia(programa, quantidade, trecho) {
  const achados = []
  // O ramo de quem já perguntou pelo 1 (`n === 1 ? 'a guia' : `as ${n} guias``) só vê vários.
  const deVarios = []
  andar(programa, (no) => {
    if (!/^(?:Conditional|Logical)Expression$|^IfStatement$/.test(no.type)) return
    const teste = trecho(no.test ?? no.left)
    if (/(?:===|<=) 1$|< 2$/.test(teste) && no.alternate) deVarios.push(no.alternate)
    if (/> 1$|!== 1$|>= \d\d(?: |$)/.test(teste)) deVarios.push(no.consequent ?? no.right)
    if (/^concorda\(/.test(teste)) deVarios.push(no.alternate)
  })
  const jaPerguntou = (n) => deVarios.some((v) => v && v.start <= n.start && n.end <= v.end)
  andar(programa, (no) => {
    if (no.type !== 'TemplateLiteral' && no.type !== 'JSXElement' && no.type !== 'JSXFragment') return
    const ps = pedacos(no)
    ps.forEach((p, i) => {
      if (!p.e || !quantidade(p.e) || jaPerguntou(p.e)) return
      const antes = ps[i - 1]?.t ?? ''
      const exata = quantidade(p.e) === 'exata'
      // "às {hora}", "das {hora}": sem saber que é contagem, não acusa.
      if (DE_VARIOS.test(antes) && (exata || !/[àÀd](?:as|s) $/.test(antes))) achados.push({ no: p.e, frase: `${antes.trim().split(' ').at(-1)} {…}` })
      // Até o fim da frase; o que está entre parênteses é outra. Outra quantidade no meio muda o sujeito.
      let resto = ''
      for (const q of ps.slice(i + 1)) {
        if (q.e) {
          if (quantidade(q.e)) break
          resto += '⟦⟧'
        } else resto += q.t
      }
      // Porcentagem, horas e minutos não concordam com um nome.
      if (/^(?:%|h\b| h\b| min\b)/.test(resto)) return
      const palavras = resto.replace(/^ \(/, ' ').replace(/\([^()]*\)/g, ' ').split(/[.;:!?·,¶—"“”\n)]| e (?=\d|⟦)/)[0].split(/\s+/)
      palavras.forEach((w, k) => {
        const anterior = palavras[k - 1] ?? ''
        const serve = VERBO.test(w) && !NAO_E_VERBO.has(w) && !/gem$/.test(w) && !/^(?:quando|se|para)$/.test(anterior)
        // "3 clientes com recibos guardados": o plural é do nome ao lado, não do número.
        if (serve ? !VARIO.test(anterior) || k <= 1 : PARTICIPIO.test(w) && !NAO_E_VERBO.has(w) && !VARIO.test(anterior)) achados.push({ no: p.e, frase: `{…}${palavras.slice(0, k + 1).join(' ')}` })
      })
    })
  })
  return achados
}
module.exports = { semConcordancia }

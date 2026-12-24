// A concordância pelo verificador de tipos do TypeScript, e não por expressão regular.
//
// Cada pedaço de tela (filhos do JSX, também de elementos vizinhos; modelo com `${…}`;
// soma de textos) vira uma frase: texto fixo, número e outra expressão. Número é o que o
// verificador diz que é `number`, ou texto feito de um (`String(n)`, `n.toLocaleString()`,
// `'' + n`, `<span>{n}</span>`, uma função do projeto que só formata).
//
// Número seguido de palavra, na mesma frase, é achado. Passa:
//   - `plural`, `concorda`, `comArtigo`, `legendaDe`, `<Contagem>` e `<Numero>`, que recebem o par;
//   - a palavra de INVARIAVEIS, que é a mesma para um e para vários;
//   - o ramo de quem já perguntou pelo 1 (`n === 1 ? … : …`, `n > 1 && …`) e o número literal;
//   - a linha com `plural: <motivo>` num comentário: a exceção é daquela linha e diz por quê.
import * as is from 'typescript/unstable/ast/is'
import { SyntaxKind } from 'typescript/unstable/ast'

const NUMERO = 64 | 2048
const LITERAL = 2048
const UNIAO = 134217728
const NADA = 4 | 8 | 16
const TEXTO = 32
const TEXTO_LITERAL = 1024

export const CONCORDAM = /^(?:plural|concorda|comArtigo|legendaDe|unidadeDe)$/
/** Preposições, conjunções e unidades: nada aqui muda com a quantidade. */
export const INVARIAVEIS = new Set('a até com como contra da de desde do e em entre há mais menos na no ou para pela pelo por que se sem sob sobre acima abaixo fora conosco também já x h min s ms d m km b kb mb gb tb kwh mil mi px rem em fr pt º ª'.split(' '))
/** Gerúndio também não muda: "3 esperando". */
export const invariavel = (p) => INVARIAVEIS.has(p.toLowerCase()) || /^\p{L}+[aeio]ndo$/u.test(p)
/** O número é nome, e não quantidade: "v3", "nº 12", "passo 2", "versão 4". */
const E_NOME = /(?:\bv|nº ?|#|\b(?:versão|parcela|passo|etapa|fase|página|dia|nfs-e|nf-e|nota|número|ano|protocolo|em) ?|\/ ?)$/i
/** Antes do número: artigo, demonstrativo e verbo que já dizem quantos são. */
export const PEDE_NUMERO =
  /(?:^|[\s(“"'>])(?:os|as|dos|das|nos|nas|aos|pelos|pelas|uns|umas|seus|suas|estes|estas|esses|essas|outros|outras|últimos|últimas|primeiros|primeiras|próximos|próximas|demais|são|foram|vão|estão|falta|faltam|resta|restam|sobra|sobram|existe|existem|chegou|chegaram|entrou|entraram|saiu|saíram|vence|vencem|espera|esperam|passou|passaram|ficou|ficaram|foi|está)\s*$/i
/** Elementos que separam uma frase da outra. */
const QUEBRA = /^(?:td|th|tr|li|ul|ol|table|thead|tbody|section|article|header|footer|h[1-6]|br|hr|option|dt|dd|Td|Th|Tr|TableCell|TableRow|TableHead)$/

const mesmo = (a, b) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '')

export function lerArquivo(sf, checker) {
  const texto = sf.text
  const linhas = texto.split('\n')
  const trecho = (n) => texto.slice(n.getStart(sf), n.end)
  const linhaDe = (n) => texto.slice(0, n.getStart(sf)).split('\n').length
  const achados = []
  const vistos = new Set()

  const flagsDe = (t) => {
    if (!t) return []
    if (t.flags & UNIAO) return (t.getTypes() ?? []).flatMap(flagsDe)
    return [t.flags]
  }
  const tipos = new Map()
  const tipo = (n) => {
    if (!tipos.has(n)) {
      let r
      // A API ainda recusa algumas listas (tupla genérica); lista não é número nem texto.
      if (!is.isArrayLiteralExpression(n) && !is.isObjectLiteralExpression(n))
        try {
          r = checker.getTypeAtLocation(n)
        } catch (e) {
          if (!/TupleType/.test(String(e))) throw e
        }
      tipos.set(n, r)
    }
    return tipos.get(n)
  }
  const ehNumero = (n) => {
    const fs = flagsDe(tipo(n)).filter((f) => !(f & NADA) && !(f & (256 | 8192)))
    return fs.length > 0 && fs.some((f) => f & NUMERO) && fs.every((f) => f & (NUMERO | 1024 | 32))
  }
  const literal = (n) => {
    const fs = flagsDe(tipo(n))
    return fs.length === 1 && !!(fs[0] & LITERAL)
  }
  const nu = (n) => {
    while (is.isParenthesizedExpression(n) || is.isNonNullExpression(n) || is.isAsExpression(n)) n = n.expression
    return n
  }

  /** Um texto que pode ser uma palavra: `string`, fora a união de unidades (`'h' | '%'`). Elemento e lista não são. */
  const ehPalavra = (n) => {
    const folhas = (t) => (!t ? [] : t.flags & UNIAO ? (t.getTypes() ?? []).flatMap(folhas) : [t])
    const ts = folhas(tipo(n)).filter((t) => !(t.flags & NADA))
    return ts.length > 0 && ts.every((t) => t.flags & (TEXTO | TEXTO_LITERAL)) && !ts.every((t) => t.flags & TEXTO_LITERAL && (!String(t.value).trim() || invariavel(String(t.value).trim()) || t.value === '%'))
  }

  /** A expressão é um número, ou um texto feito só de um número? Devolve o nó do número. */
  const deNumero = (n0, fundo = 0) => {
    const n = nu(n0)
    if (fundo > 6) return null
    if (is.isStringLiteral(n) || is.isNoSubstitutionTemplateLiteral(n)) return null
    if (is.isConditionalExpression(n)) return null
    if (ehNumero(n)) return n
    if (is.isTemplateExpression(n)) return n.head.text === '' && n.templateSpans.length === 1 && n.templateSpans[0].literal.text === '' ? deNumero(n.templateSpans[0].expression, fundo + 1) : null
    if (is.isBinaryExpression(n) && n.operatorToken.kind === SyntaxKind.PlusToken) {
      const vazio = (x) => (is.isStringLiteral(nu(x)) || is.isNoSubstitutionTemplateLiteral(nu(x))) && nu(x).text === ''
      return vazio(n.left) ? deNumero(n.right, fundo + 1) : vazio(n.right) ? deNumero(n.left, fundo + 1) : null
    }
    if (is.isBinaryExpression(n) && (n.operatorToken.kind === SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === SyntaxKind.BarBarToken)) return deNumero(n.left, fundo + 1)
    if (is.isCallExpression(n)) {
      const f = n.expression
      if (is.isPropertyAccessExpression(f)) {
        const nome = f.name.text
        if (/^(?:toString|toLocaleString)$/.test(nome) && ehNumero(f.expression)) return /style:|unit:|toString\(\d+\)/.test(trecho(n)) ? null : f.expression
        if (/^(?:trim|replace)$/.test(nome)) return deNumero(f.expression, fundo + 1)
        return null
      }
      if (!is.isIdentifier(f) || concorda(f)) return null
      if (f.text === 'String') return n.arguments[0] ? deNumero(n.arguments[0], fundo + 1) : null
      return n.arguments.length === 1 && (f.text === 'comMilhar' || soFormata(f)) && ehNumero(n.arguments[0]) ? n.arguments[0] : null
    }
    if (is.isIdentifier(n)) {
      const d = declaracao(n)
      if (d && is.isVariableDeclaration(d) && d.initializer && d.getSourceFile() === sf) return deNumero(d.initializer, fundo + 1)
    }
    return null
  }
  const declaracao = (id) => {
    let s = checker.getSymbolAtLocation(id)
    if (!s) return null
    try {
      s = checker.getAliasedSymbol(s) ?? s
    } catch {
      /* não é apelido */
    }
    return s.valueDeclaration?.resolve?.() ?? null
  }
  /** `plural` e companhia, de `src/lib/plural.ts`: uma função com o mesmo nome feita na tela não vale. */
  const conhecidas = new Map()
  const concorda = (id) => {
    if (!CONCORDAM.test(id.text)) return false
    if (!conhecidas.has(id.text)) conhecidas.set(id.text, /\/lib\/plural\.ts$/.test(declaracao(id)?.getSourceFile().fileName ?? ''))
    return conhecidas.get(id.text)
  }
  const formatadores = new Map()
  /** `const fmt = (n: number) => n.toLocaleString('pt-BR')`: quem só formata não esconde o número. */
  const soFormata = (id) => {
    if (formatadores.has(id.text)) return formatadores.get(id.text)
    let r = false
    const d = declaracao(id)
    const f = d && is.isVariableDeclaration(d) ? d.initializer : d
    if (f?.body) {
      const corpo = f.body.getText(f.getSourceFile()).replace(/\s+/g, ' ')
      r = /^(?:\{ return )?[\w.()]+\.toLocaleString\((?:'pt-BR')?\)(?: \})?$/.test(corpo) || /^(?:\{ return )?(?:nf|numero|inteiro)\w*\.format\(\w+\)(?: \})?$/i.test(corpo)
    }
    formatadores.set(id.text, r)
    return r
  }

  /* ---------- A frase ---------- */

  const doTexto = (s) => ({ t: 'texto', s })
  const doJsxText = (s) => {
    const partes = s.split('\n')
    if (partes.length === 1) return [doTexto(s)]
    const limpo = partes
      .map((l, i) => (i === 0 ? l.replace(/\s+$/, '') : i === partes.length - 1 ? l.replace(/^\s+/, '') : l.trim()))
      .filter((l) => l !== '')
      .join(' ')
    return limpo ? [doTexto(limpo)] : []
  }
  const raizes = new Set()

  function doExpr(n0) {
    const n = nu(n0)
    if (is.isStringLiteral(n) || is.isNoSubstitutionTemplateLiteral(n)) return [doTexto(n.text)]
    const num = deNumero(n)
    if (num) return literal(num) ? [{ t: 'literal', n }] : [{ t: 'numero', n, num }]
    if (is.isTemplateExpression(n)) {
      raizes.add(n)
      return [doTexto(n.head.text), ...n.templateSpans.flatMap((s) => [...doExpr(s.expression), doTexto(s.literal.text)])]
    }
    if (is.isConditionalExpression(n)) return [{ t: 'ou', ramos: [{ teste: n.condition, sim: true, ps: doExpr(n.whenTrue) }, { teste: n.condition, sim: false, ps: doExpr(n.whenFalse) }] }]
    if (is.isBinaryExpression(n)) {
      const op = n.operatorToken.kind
      if (op === SyntaxKind.AmpersandAmpersandToken) return [{ t: 'ou', ramos: [{ teste: n.left, sim: true, ps: doExpr(n.right) }, { teste: n.left, sim: false, ps: [] }] }]
      if (op === SyntaxKind.PlusToken) {
        raizes.add(n)
        return [...doExpr(n.left), ...doExpr(n.right)]
      }
    }
    if (is.isCallExpression(n) && is.isIdentifier(n.expression)) {
      if (concorda(n.expression)) return [{ t: 'certo', n }]
      if (n.expression.text === 'semQuebrarCodigo' && n.arguments[0]) return doExpr(n.arguments[0])
    }
    if (is.isJsxElement(n) || is.isJsxFragment(n) || is.isJsxSelfClosingElement(n)) return doJsx(n)
    if (n.kind === SyntaxKind.NullKeyword || n.kind === SyntaxKind.FalseKeyword || trecho(n) === 'undefined') return []
    if (trecho(n) === "' '") return [doTexto(' ')]
    return [{ t: 'outra', n }]
  }
  function doJsx(n) {
    if (is.isJsxExpression(n)) return n.expression ? doExpr(n.expression) : []
    if (is.isJsxText(n)) return doJsxText(n.text)
    if (is.isJsxSelfClosingElement(n)) {
      const nome = trecho(n.tagName)
      if (nome === 'NumeroInteiro') {
        const v = n.attributes.properties.find((a) => is.isJsxAttribute(a) && a.name.getText(sf) === 'valor')
        return v?.initializer && is.isJsxExpression(v.initializer) ? [{ t: 'borda' }, ...doExpr(v.initializer.expression), { t: 'borda' }] : [{ t: 'fim' }]
      }
      // Ícone não é palavra: a frase segue depois dele.
      return /Icon(?:e)?$|^Icone$|^svg$/.test(nome) ? [] : [{ t: 'fim' }]
    }
    raizes.add(n)
    const nome = is.isJsxElement(n) ? trecho(n.openingElement.tagName) : ''
    const dentro = n.children.flatMap(doJsx)
    if (is.isJsxFragment(n)) return dentro
    return QUEBRA.test(nome) ? [{ t: 'fim' }, ...dentro, { t: 'fim' }] : [{ t: 'borda' }, ...dentro, { t: 'borda' }]
  }

  /** O que pode vir primeiro numa sequência: [{ pedaço, borda }]. `depois` é o que vem depois dela. */
  const primeiros = (ps, depois) => {
    let borda = false
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]
      if (p.t === 'borda') {
        borda = true
        continue
      }
      if (p.t === 'texto' && !p.s.trim()) continue
      if (p.t === 'ou') {
        const resto = primeiros(ps.slice(i + 1), depois)
        return p.ramos.flatMap((r) => primeiros(r.ps, resto).map((x) => (x.guarda ? x : { ...x, guarda: r }))).map((x) => ({ ...x, borda: x.borda || borda }))
      }
      return [{ p, borda }]
    }
    return depois.map((x) => ({ ...x, borda: x.borda || borda }))
  }
  const ultimoTexto = (ps, i) => {
    for (let k = i - 1; k >= 0; k--) {
      if (ps[k].t === 'borda') return { s: '', borda: true }
      if (ps[k].t === 'texto') return ps[k].s.trim() ? { s: ps[k].s } : k > 0 ? ultimoTexto(ps, k) : { s: '' }
      return { s: '' }
    }
    return { s: '' }
  }

  /** Quem está neste ramo já perguntou pelo 1? */
  const perguntou = (guardas, num) => {
    const alvo = trecho(num)
    const temNumero = (t) => {
      const achou = []
      const ver = (n) => {
        const x = nu(n)
        if (is.isBinaryExpression(x)) {
          if (x.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken) return ver(x.left), ver(x.right)
          achou.push([trecho(x.left), x.operatorToken.getText(sf), trecho(x.right)])
        }
      }
      ver(t)
      return achou
    }
    return guardas.some((g) =>
      temNumero(g.teste).some(([e, op, d]) => {
        if (!mesmo(e, alvo)) return false
        if (g.sim) return (op === '===' && /^\d+$/.test(d)) || (op === '!==' && d === '1') || (op === '>' && +d >= 1) || (op === '>=' && +d >= 2)
        return (op === '===' && d === '1') || (op === '<=' && +d >= 1) || (op === '<' && +d >= 2)
      }),
    )
  }
  const guardasDeFora = (n) => {
    const gs = []
    for (let p = n.parent, f = n; p; f = p, p = p.parent) {
      if (is.isConditionalExpression(p) && f !== p.condition) gs.push({ teste: p.condition, sim: f === p.whenTrue })
      if (is.isBinaryExpression(p) && p.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken && f === p.right) gs.push({ teste: p.left, sim: true })
      if (p.kind === SyntaxKind.IfStatement && f !== p.expression) gs.push({ teste: p.expression, sim: f === p.thenStatement })
    }
    return gs
  }
  const motivo = (n) => {
    const l = linhaDe(n)
    return /plural: \S/.test(linhas[l - 1]) || /plural: \S/.test(linhas[l - 2] ?? '') && /^\s*(?:\/\/|\{?\/\*)/.test(linhas[l - 2])
  }
  const acusar = (n, frase) => {
    const chave = `${n.pos}:${frase}`
    if (vistos.has(chave) || motivo(n)) return
    vistos.add(chave)
    achados.push({ linha: linhaDe(n), frase, expr: trecho(n).replace(/\s+/g, ' ').slice(0, 60) })
  }

  const conferir = (ps, depois = []) => {
    ps.forEach((p, i) => {
      const seguintes = primeiros(ps.slice(i + 1), depois)
      if (p.t === 'ou') return p.ramos.forEach((r) => conferir(r.ps, seguintes))
      if (p.t !== 'numero') return
      const guardas = guardasDeFora(p.n)
      if (perguntou(guardas, p.num)) return
      const antes = ultimoTexto(ps, i)
      // A posição numa lista (`i + 1`) e o número que é nome não são quantidade.
      if (E_NOME.test(antes.s) || /^(?:i|k|idx|indice|index) \+ 1$/.test(trecho(p.num))) return
      for (const { p: q, borda, guarda } of seguintes) {
        if (guarda && perguntou([guarda], p.num)) continue
        // Quem pergunta pelo número na palavra seguinte (`n === 1 ? 'dia' : 'dias'`) já concorda.
        if (q.t === 'texto') {
          const m = q.s.match(/^\s*([\p{L}ºª]+(?:-[\p{L}]+)*)/u)
          // Depois da borda de outro elemento, palavra maiúscula começa outra frase (o botão ao lado, o título seguinte).
          if (m && !invariavel(m[1]) && !(borda && /^\p{Lu}/u.test(m[1]))) acusar(p.n, `{…} ${m[1]}`)
        } else if (q.t === 'outra' && ehPalavra(q.n) && (borda ? !/(?:^|\s)de $/.test(antes.s) : (ps[i + 1]?.t === 'texto' && ps[i + 1].s !== '') || ps[i + 1]?.t === 'ou')) acusar(p.n, `{…}${borda ? ' |' : ''} {${trecho(q.n).slice(0, 30)}}`)
      }
      const m = antes.s.match(PEDE_NUMERO)
      if (m) acusar(p.n, `${m[0].trim()} {…}`)
    })
  }

  /* ---------- O par fora da frase: a legenda e o número em propriedades ou numa lista ---------- */

  const NOME_DO_VALOR = /^(?:v|valor|n|numero|qtd|quantidade|contagem|total)$/
  const NOME_DA_LEGENDA = /^(?:r|rotulo|legenda|label|l)$/
  const legendaSolta = (n0) => {
    const n = nu(n0)
    if (is.isStringLiteral(n) || is.isNoSubstitutionTemplateLiteral(n)) return /^\p{Ll}/u.test(n.text) && /^[\p{L} -]+$/u.test(n.text) && !/^(?:text|bg|border)-/.test(n.text)
    if (is.isTemplateExpression(n)) return /^\p{Ll}/u.test(n.head.text) && !E_NOME.test(n.head.text)
    return false
  }
  const algumNumero = (n0) => {
    const n = nu(n0)
    if (is.isConditionalExpression(n)) return algumNumero(n.whenTrue) ?? algumNumero(n.whenFalse)
    const x = deNumero(n)
    return x && !literal(x) ? x : null
  }
  const conferirPar = (n) => {
    if (is.isArrayLiteralExpression(n)) {
      if (n.elements.length < 2 || n.elements.length > 5) return
      // Com um nome próprio na lista (`['pedidos', 'Pedidos', n]`), o texto em minúscula é a chave, e não a legenda.
      const legenda = n.elements.some((e) => is.isStringLiteral(e) && /^\p{Lu}/u.test(e.text)) ? null : n.elements.find((e) => legendaSolta(e))
      const valor = legenda && n.elements.find((e) => algumNumero(e))
      if (valor && legenda) acusar(n, `[${trecho(legenda)}, {…}]`)
      return
    }
    const pares = is.isObjectLiteralExpression(n)
      ? n.properties.flatMap((p) => (is.isPropertyAssignment(p) ? [[p.name.getText(sf), p.initializer]] : []))
      : n.attributes.properties.flatMap((a) => (is.isJsxAttribute(a) && a.initializer ? [[a.name.getText(sf), is.isJsxExpression(a.initializer) ? a.initializer.expression : a.initializer]] : []))
    const valor = pares.find(([k, v]) => NOME_DO_VALOR.test(k) && v && algumNumero(v))
    const legenda = pares.find(([k, v]) => NOME_DA_LEGENDA.test(k) && v && legendaSolta(v))
    if (valor && legenda) acusar(n, `${valor[0]}={…} ${legenda[0]}=${trecho(legenda[1])}`)
  }

  const frases = []
  const andar = (n) => {
    const x = n
    if ((is.isJsxElement(x) || is.isJsxFragment(x) || is.isTemplateExpression(x) || (is.isBinaryExpression(x) && x.operatorToken.kind === SyntaxKind.PlusToken)) && !raizes.has(x)) {
      const soma = is.isBinaryExpression(x) ? flagsDe(tipo(x)).some((f) => f & (32 | 1024)) : true
      if (soma) frases.push(is.isJsxElement(x) || is.isJsxFragment(x) ? doJsx(x) : doExpr(x))
    }
    if (is.isArrayLiteralExpression(x) || is.isObjectLiteralExpression(x) || is.isJsxSelfClosingElement(x) || (is.isJsxOpeningElement(x) && /^[A-Z]/.test(trecho(x.tagName)))) conferirPar(x)
    x.forEachChild((c) => void andar(c))
  }
  andar(sf)
  frases.forEach((f) => conferir(f))
  return achados
}

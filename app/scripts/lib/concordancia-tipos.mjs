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
import singularesDoCodigo from './singulares.cjs'

const NUMERO = 64 | 2048
const LITERAL = 2048
const UNIAO = 134217728
const NADA = 4 | 8 | 16
const TEXTO = 32
const TEXTO_LITERAL = 1024

export const CONCORDAM = /^(?:plural|concorda|comArtigo|legendaDe|unidadeDe)$/
/** Preposições, conjunções e unidades: nada aqui muda com a quantidade. */
export const INVARIAVEIS = new Set('a até com como contra da de desde do e em entre há mais menos na no ou para pela pelo por que se sem sob sobre acima abaixo fora conosco também já só hoje agora depois ainda não cada ontem amanhã quando x h min s ms d m km b kb mb gb tb kwh mil mi px rem em fr pt º ª'.split(' '))
/** Gerúndio também não muda: "3 esperando". "Comando" e "memorando" são nome. */
const NOME_EM_NDO = /^(?:comando|memorando|dividendo|adendo|bando|contrabando|redondo)$/i
export const invariavel = (p) => INVARIAVEIS.has(p.toLowerCase()) || /^(?:nfs?|nfc|ct|mdf)-e$/i.test(p) || (/^\p{L}+[aeio]ndo$/u.test(p) && !NOME_EM_NDO.test(p))
/** Palavra que deixa o verbo para depois dela: "3 se perderam", "2 ainda não conta". */
const ANTES_DO_VERBO = /^(?:se|já|não|só|também|ainda|agora|hoje)$/i
const VERBO = /^(?:é|são|vai|vão|está|estão|tem|têm|vem|vêm|foi|foram|era|eram|será|serão|\p{Ll}{2,}(?:am|em|êm|ou|eu|iu)|conta|vence|falta|resta|sobra|espera|precisa|entra|passa|fica|chega|existe|volta|muda|some|sai|depende|segue)$/u
const PARTICIPIO = /^\p{Ll}{2,}(?:[ai]d|feit|abert|pag|escrit|vist|post|pront|suspens)[oa]s?$/u
const TEMPO = /^(?:dia|hora|minuto|segundo|semana|mês|ano|vez)$/
const SINGULARES = new Set(singularesDoCodigo.singulares())
/** Termina como plural ("itens", "XMLs"), e não como "mês" ou "status". */
const pareceVarios = (p) => /[^\P{L}éêíáú]s$/u.test(p) && !/^(?:menos|mais|status|lápis|ônus|bônus|vírus|simples|atrás|após|às|nos|nas|dos|das|aos|pelos|pelas|mas|os|as)$/i.test(p)
/** O número é nome depois de "dia" e "em" ("dia 5 vence", "em 2026"), mas "em 3 dias" é quantidade. */
const DIA_OU_EM = /\b(?:dia|em) $/i
/** O número é nome, e não quantidade: "v3", "nº 12", "passo 2", "versão 4". */
const E_NOME = /(?:\bv|nº ?|#|\b(?:versão|parcela|passo|etapa|fase|página|nfs-e|nf-e|nota|número|ano|protocolo) ?|\/ ?)$/i
/** Antes do número: artigo, demonstrativo e verbo que já dizem quantos são. */
export const PEDE_NUMERO =
  /(?:^|[\s(“"'>])(?:\p{L}{3,}(?:aram|eram|iram)|chegam|chega|voltam|volta|vieram|veio|sobrou|restou|faltou|faltava|faltavam|restava|restavam|existia|existiam|há só|os|as|dos|das|nos|nas|aos|pelos|pelas|uns|umas|seus|suas|estes|estas|esses|essas|outros|outras|últimos|últimas|primeiros|primeiras|próximos|próximas|demais|são|foram|vão|estão|falta|faltam|resta|restam|sobra|sobram|existe|existem|chegou|chegaram|entrou|entraram|saiu|saíram|vence|vencem|espera|esperam|passou|passaram|ficou|ficaram|foi|está)\s*$/iu
/** Elementos que separam uma frase da outra. */
const QUEBRA = /^(?:td|th|tr|li|ul|ol|table|thead|tbody|section|article|header|footer|h[1-6]|hr|option|dt|dd|Td|Th|Tr|TableCell|TableRow|TableHead)$/

const mesmo = (a, b) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '')

export function lerArquivo(sf, checker) {
  const texto = sf.text
  const linhas = texto.split('\n')
  const trecho = (n) => {
    const f = n.getSourceFile() ?? sf
    return f.text.slice(n.getStart(f), n.end)
  }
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
      if (is.isPropertyAccessExpression(f) || !is.isIdentifier(f) || concorda(f)) return null
      if (f.text === 'String') return n.arguments[0] ? deNumero(n.arguments[0], fundo + 1) : null
      if (n.arguments.length === 1 && (f.text === 'comMilhar' || soFormata(f)) && ehNumero(n.arguments[0])) return n.arguments[0]
      // Função do projeto, deste arquivo ou de outro, que devolve um número escrito.
      const corpo = devolve(f)
      const num = corpo && deNumero(corpo, fundo + 1)
      return num ? (n.arguments.length === 1 && ehNumero(n.arguments[0]) ? n.arguments[0] : num) : null
    }
    if (is.isIdentifier(n)) {
      const d = declaracao(n)
      if (d && is.isVariableDeclaration(d) && d.initializer && !d.getSourceFile().isDeclarationFile) return deNumero(d.initializer, fundo + 1)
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
  /** O que uma função de uma expressão só devolve. */
  const devolve = (id) => {
    const d = declaracao(id)
    const f = d && is.isVariableDeclaration(d) ? d.initializer : d
    if (!f?.body || f.getSourceFile().isDeclarationFile) return null
    if (f.body.kind !== SyntaxKind.Block) return f.body
    const [so, ...mais] = f.body.statements
    return so && !mais.length && so.kind === SyntaxKind.ReturnStatement ? (so.expression ?? null) : null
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
  const juntas = new Set()

  function doExpr(n0) {
    const n = nu(n0)
    if (is.isStringLiteral(n) || is.isNoSubstitutionTemplateLiteral(n)) return [doTexto(n.text)]
    const num = deNumero(n)
    if (num) return literal(num) ? [{ t: 'literal', n, num }] : [{ t: 'numero', n, num }]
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
      if (concorda(n.expression)) return [{ t: 'certo', n, nome: n.expression.text }]
      if (n.expression.text === 'semQuebrarCodigo' && n.arguments[0]) return doExpr(n.arguments[0])
    }
    // `['Há', n, 'itens'].join(' ')` é uma frase como as outras.
    const lista = is.isCallExpression(n) && is.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'join' ? nu(n.expression.expression) : null
    if (lista && is.isArrayLiteralExpression(lista)) {
      raizes.add(n)
      juntas.add(lista)
      const sep = n.arguments[0] ? (is.isStringLiteral(n.arguments[0]) ? n.arguments[0].text : ' ') : ','
      return lista.elements.flatMap((e, i) => [...(i ? [doTexto(sep)] : []), ...doExpr(e)])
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
      if (nome === 'br') return [{ t: 'borda' }]
      // A palavra que mora num componente: na propriedade (`<Realce texto="itens" />`) ou dentro dele (`<Palavra />`).
      if (/^[A-Z]\w*$/.test(nome) && !/Icon(?:e)?$/.test(nome)) {
        const props = n.attributes.properties
        const dita = props.length === 1 && is.isJsxAttribute(props[0]) && props[0].initializer && (is.isJsxExpression(props[0].initializer) ? props[0].initializer.expression : props[0].initializer)
        if (dita && /^(?:texto|rotulo|label|legenda|palavra)$/.test(props[0].name.getText(sf)) && legendaSolta(dita)) return [{ t: 'borda' }, ...doExpr(dita), { t: 'borda' }]
        const corpo = !props.length && devolve(n.tagName)
        if (corpo && is.isJsxElement(nu(corpo)) && nu(corpo).children.every((c) => is.isJsxText(c))) return [{ t: 'borda' }, ...nu(corpo).children.flatMap(doJsx), { t: 'borda' }]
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

  /** Quem está neste ramo já perguntou pelo 1? 'um' (é 1), 'varios' (não é) ou nada. */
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
    for (const g of guardas)
      for (const [e, op, d] of temNumero(g.teste)) {
        if (!mesmo(e, alvo)) continue
        if (g.sim ? op === '===' && d === '1' : op === '!==' && d === '1') return 'um'
        if (g.sim ? (op === '===' && /^\d+$/.test(d)) || (op === '!==' && d === '1') || (op === '>' && +d >= 1) || (op === '>=' && +d >= 2) : (op === '===' && d === '1') || (op === '<=' && +d >= 1) || (op === '<' && +d >= 2)) return 'varios'
      }
    return ''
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

  /** A palavra que segue o número, também depois de pontuação: "3, itens", "3 (itens)", "3+ itens". */
  const palavra = (s) => s.match(/^\+?\s*[,(“"«']*\s*([\p{L}ºª]+(?:-[\p{L}]+)*)(?![\p{L}(])/u)?.[1]
  /** O verbo que concorda com o número mais adiante na mesma frase: "2 se perderam", "2 em implantação ainda não conta". */
  const verboAdiante = (s) => {
    const ws = s.split(/[.;:!?·,¶—()“”"]/)[0].trim().split(/\s+/)
    if (ws.includes('que') || /^(?:de|do|da)$/.test(ws[0])) return null
    return ws.find((w, k) => k > 0 && ANTES_DO_VERBO.test(ws[k - 1]) && (VERBO.test(w) || PARTICIPIO.test(w))) ?? null
  }
  /** `plural(n, 'guia', 'guias')` já concorda; a palavra solta antes ou depois dele, não. */
  const depoisDoPar = (p, antes, seguintes) => {
    if (!/^(?:plural|concorda)$/.test(p.nome) || perguntou(guardasDeFora(p.n), nu(p.n.arguments[0]))) return
    const m = antes.s.match(PEDE_NUMERO)
    if (m) acusar(p.n, `${m[0].trim()} {…}`)
    const um = p.n.arguments[1]
    if (p.nome !== 'plural' || !um || (is.isStringLiteral(um) && TEMPO.test(um.text.split(' ')[0]))) return
    for (const { p: q, borda, guarda } of seguintes) {
      const w = !borda && !guarda && q.t === 'texto' && q.s.match(/^ (\p{Ll}+)/u)?.[1]
      if (w && !invariavel(w) && (PARTICIPIO.test(w) || VERBO.test(w))) acusar(p.n, `{plural} ${w}`)
    }
  }
  /** O par em si: `plural(n, 'itens', 'item')`, `plural(n, 'item', 'item')`, `plural(n, 'guia enviada', 'guias enviada')`. */
  const IRREGULAR = /^(?:é|foi|era|vai|está|tem|vem|um|uma|o|a|ao|à|do|da|no|na|pelo|pela|seu|sua|este|esta|esse|essa|deste|desta|desse|dessa|ele|ela|dele|dela|será|qualquer|outro|outra|só|que)$/i
  const inicio = (p) => p.normalize('NFD').replace(/\p{M}/gu, '').slice(0, 2).toLowerCase()
  const conferirForma = (n) => {
    const [, a, b] = n.arguments
    if (!a || !b || !is.isStringLiteral(a) || !is.isStringLiteral(b)) return
    const [um, varios] = [a.text.trim().split(/\s+/), b.text.trim().split(/\s+/)]
    if (!um[0] || !varios[0]) return
    const erro =
      a.text === b.text
        ? 'as duas formas iguais (use semPlural)'
        : pareceVarios(um[0]) && !pareceVarios(varios[0])
          ? 'as formas trocadas'
          : !IRREGULAR.test(um[0]) && inicio(um[0]) !== inicio(varios[0])
            ? 'duas palavras diferentes'
            : pareceVarios(varios[0]) && varios[1] && um[1] === varios[1] && PARTICIPIO.test(varios[1]) && !pareceVarios(varios[1])
              ? `"${varios.slice(0, 2).join(' ')}"`
              : ''
    if (erro) acusar(n, `${erro}: '${a.text}', '${b.text}'`)
  }

  const conferir = (ps, depois = []) => {
    ps.forEach((p, i) => {
      const seguintes = primeiros(ps.slice(i + 1), depois)
      if (p.t === 'ou') return p.ramos.forEach((r) => conferir(r.ps, seguintes))
      if (p.t === 'certo') return depoisDoPar(p, ultimoTexto(ps, i), seguintes)
      // `n === 1 ? …`: ali o verificador já diz que o tipo é 1, e o número continua sendo número.
      if (p.t !== 'numero' && p.t !== 'literal') return
      const guardas = guardasDeFora(p.n)
      const antes = ultimoTexto(ps, i)
      const ramo = perguntou(guardas, p.num)
      // Quem já perguntou pelo 1 só erra se escreveu a forma do outro ramo: `n === 1 ? `${n} itens``.
      if (ramo || p.t === 'literal') {
        if (!ramo) return
        for (const { p: q, guarda } of seguintes) {
          const w = !guarda && q.t === 'texto' && palavra(q.s)
          if (w && !invariavel(w) && (ramo === 'um' ? pareceVarios(w) : SINGULARES.has(w))) acusar(p.n, `{…} ${w} (o número aqui é ${ramo === 'um' ? '1' : 'mais de 1'})`)
        }
        return
      }
      // A posição numa lista (`i + 1`) e o número que é nome não são quantidade.
      if (E_NOME.test(antes.s) || /^(?:i|k|idx|indice|index) \+ 1$/.test(trecho(p.num))) return
      for (const { p: q, borda, guarda } of seguintes) {
        if (guarda && perguntou([guarda], p.num)) continue
        // Quem pergunta pelo número na palavra seguinte (`n === 1 ? 'dia' : 'dias'`) já concorda.
        if (q.t === 'texto') {
          const w = palavra(q.s)
          if (!w) continue
          // Entre parênteses pode ser o nome do valor ("50 (teto)"): ali só conta o que é claramente plural.
          if (/^\s*\(/.test(q.s) && !pareceVarios(w)) continue
          // "dia 5 vence", "em 12 parcelas": depois de "dia" e "em", só a palavra que é contagem conta.
          if (DIA_OU_EM.test(antes.s) && !pareceVarios(w) && !SINGULARES.has(w)) continue
          if (DIA_OU_EM.test(antes.s) && VERBO.test(w)) continue
          // Depois da borda de outro elemento, palavra maiúscula começa outra frase (o botão ao lado, o título seguinte).
          if (!invariavel(w) && !(borda && /^\p{Lu}/u.test(w))) acusar(p.n, `{…} ${w}`)
          else if (invariavel(w)) {
            const v = verboAdiante(q.s)
            if (v) acusar(p.n, `{…} … ${v}`)
          }
        } else if (q.t === 'outra' && ehPalavra(q.n) && (borda ? /(?:^|\.)(?:rotulo|legenda|label|unidade|palavra)$/.test(trecho(q.n)) : (ps[i + 1]?.t === 'texto' && ps[i + 1].s !== '') || ps[i + 1]?.t === 'ou')) acusar(p.n, `{…}${borda ? ' |' : ''} {${trecho(q.n).slice(0, 30)}}`)
      }
      const m = antes.s.match(PEDE_NUMERO)
      if (m) acusar(p.n, `${m[0].trim()} {…}`)
    })
  }

  /* ---------- O par fora da frase: a legenda e o número em propriedades ou numa lista ---------- */

  const NOME_DO_VALOR = /^(?:v|valor|n|numero|qtd|qtde|quantidade|quantos|quantas|contagem|contador|total)$/
  const NOME_DA_LEGENDA = /^(?:r|rotulo|legenda|label|l|titulo|texto|palavra|sufixo|descricao)$/
  const legendaSolta = (n0) => {
    const n = nu(n0)
    if (is.isConditionalExpression(n)) return legendaSolta(n.whenTrue) || legendaSolta(n.whenFalse)
    if ((is.isStringLiteral(n) || is.isNoSubstitutionTemplateLiteral(n)) && !/\s/.test(n.text) && PARTICIPIO.test(n.text.toLowerCase()) && pareceVarios(n.text)) return true
    if (is.isStringLiteral(n) || is.isNoSubstitutionTemplateLiteral(n)) return /^\p{Ll}/u.test(n.text) && /^[\p{L} -]+$/u.test(n.text) && !/^(?:text|bg|border)-/.test(n.text)
    if (is.isTemplateExpression(n)) return /^\p{Ll}/u.test(n.head.text) && !E_NOME.test(n.head.text) && !DIA_OU_EM.test(n.head.text)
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
      if (juntas.has(n) || n.elements.length < 2 || n.elements.length > 5) return
      // Com um nome próprio na lista (`['pedidos', 'Pedidos', n]`), o texto em minúscula é a chave, e não a legenda.
      const legenda = n.elements.some((e) => is.isStringLiteral(e) && /^\p{Lu}/u.test(e.text)) ? null : n.elements.find((e) => !is.isConditionalExpression(nu(e)) && legendaSolta(e))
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
    if (is.isCallExpression(x) && is.isPropertyAccessExpression(x.expression) && x.expression.name.text === 'join' && is.isArrayLiteralExpression(nu(x.expression.expression)) && !raizes.has(x)) frases.push(doExpr(x))
    if (is.isCallExpression(x) && is.isIdentifier(x.expression) && /^(?:plural|concorda)$/.test(x.expression.text) && concorda(x.expression)) conferirForma(x)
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

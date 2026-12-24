// Regra do plural: número seguido de nome concorda ("1 dia", "2 dias"). A régua
// só vê o que está na tela; o aviso, o cartão e o evento aparecem depois de um
// clique, então esta regra lê o código. Acusa em src/:
//   1. "(s)", "(ões)", "(ns)" colado em palavra: "3 conta(s)";
//   2. plural fixo depois de um valor: `${n} dias`, `{n} contas`, e o verbo que o segue (`${n} esperam você`).
//   3. a frase inteira (lib/frases.cjs): o verbo e o particípio mais adiante
//      ("1 lançamento acima da faixa vão") e o plural antes do número ("São 1 decisão", "as 1 sugestão").
//   4 e 5. singular fixo, artigo com número e número grande fora de <Numero> e <Contagem> (ver abaixo).
// O valor é julgado pelo que a expressão devolve: `xs.reduce((s, x) => s + x.n, 0)` conta, `nomeDe(x)` é texto.
// O certo é `plural(n, 'dia', 'dias')` (src/lib/plural.ts). Passam os valores
// que nunca são 1: constante em maiúsculas (MAX_OPCOES), sorteio que começa em
// dois ou mais (demonstração). Outra exceção é por linha, com o porquê nela:
// `// plural: <porquê>` (em JSX, `{/* plural: ... */}`).
//
// Uso: node scripts/regra-plural.cjs   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')
const { parseSync } = require('vite')
const { semConcordancia } = require('./lib/frases.cjs')
const { singulares } = require('./lib/singulares.cjs')

const raiz = path.join(__dirname, '..', 'src')
const marca = /(?<![\w.(!])[a-zà-ú]{3,}\((?:s|es|ões|ns|is)\)(?!\s*(?:=>|&&|\|\||\?|===|\.\w|\)|\[|as\b))/
const fixo = /(?<!=)\$?\{([^{}]*)\} ([a-zà-ú]+(?:s|am|em|êm)|são|vão|estão)(?![\wà-ú=(])/g
// Palavras que terminam em "s" e não são contagem ("R$ 10 às 12h", "3 mais 2").
const naoConta = new Set('às mas nas nos dos das aos menos mais seus suas as os após depois antes atrás pelas pelos três pôs propôs através graus ms tokens gratuitos em sem bem quem também além ontem porém item ordem nuvem homem'.split(' '))
// Valor que é texto, e não quantidade ("40% aprovados": quem concorda é o que a porcentagem mede).
const texto = /['"`]|\b(?:porcento|variacao|dinheiro|duracao|tamanhoLegivel|nome\w*|rotulo\w*|titulo|brl\w*|reais|quem|texto|fmtH?|ddmm|hm|diaMes|moeda|exemplo|semEdicao|core)\b(?!\.length)|\b(?:cliente|competencia)\s*$|^\s*\w+: /
/** A expressão sem o que está entre parênteses: fica quem devolve o valor, sem os nomes de dentro dos filtros. */
const nua = (e) => {
  let antes
  do [antes, e] = [e, e.replace(/\([^()]*\)/g, '')]
  while (e !== antes)
  return e
}
/** Expressão que claramente não é contagem: hora, data, pedaço de tela. */
const naoENumero = /toTimeString|toLocale|descricao|\bhora|Fala|slots|\.map\(|primeiro\w*\(|\bbase$/
const sempreVarios = /^\s*[A-Z][A-Z_]+\s*$|^\s*(?:[2-9]|\d\d) \+|entre\((?:[2-9]|\d\d)/

const achados = []
const olhar = (p, linha, i) => {
  if (/^\s*(?:\*|\/\/|\/\*)/.test(linha) || /plural: /.test(linha)) return
  const onde = `${path.relative(path.join(raiz, '..'), p)}:${i + 1}`
  const m = linha.match(marca)
  if (m && !/(?:=>|[({?:,=])\s*$/.test(linha.slice(0, m.index))) achados.push(`${onde}: "${m[0]}"`)
  for (const f of linha.matchAll(fixo)) {
    const [tudo, expr, palavra] = f
    if (naoConta.has(palavra) || /gem$/.test(palavra) || texto.test(nua(expr)) || sempreVarios.test(expr)) continue
    // Sujeito composto ("2 tarefas e 1 conversa vão"): o verbo é plural.
    if (/^\s*plural\s*$/.test(nua(expr)) && /\} e \$?$/.test(linha.slice(0, f.index + 1).replace(/\{$/, ''))) continue
    // A propriedade seguinte do JSX (`{x} opcoes={`) já ficou de fora pelo "="; o ramo de quem já perguntou pelo 1 também passa.
    if (/(?:===|!==|>) ?1\b[^:]*(?:\?|:|&&)[^{}]*$/.test(linha.slice(Math.max(0, f.index - 110), f.index))) continue
    achados.push(`${onde}: "${tudo}"`)
  }
}
// 4. singular fixo depois de uma contagem (`{n} rejeitado`), artigo antes dela (`o ${n} cartão`) e número grande cuja
//    contagem virou texto antes de chegar ao componente, que assim não pode concordar a legenda.
const umSo = new RegExp('\\$?\\{([^{}]*)\\} (' + singulares().join('|') + ')(?![\\wà-ú=(${-])', 'g')
const artigo = /(?:^|[\s(`'>“])(?:[Oo]|[Aa]o|[Dd][oa]|[Nn][oa]|[Pp]el[oa]|seu|sua) \$?\{(?:plural\(|[\w.]+\.length\})|\$\{concorda\([^()]*, '(?:o|a|ao|do|da|no|na)', '[^']*'\)\} \$\{plural\(/
const conta = (e) => /\.length\s*$|\.length \?\?|^\s*(?:n|total|qtd|quantos|quantas)\s*$|\.filter\(.*\)\.length/.test(e)
const numeroTexto = /<Numero\b[^>]*?\bvalor=\{(?:String\(|`\$\{[^{}]*\}`\}|fmt\(|[^{}]*\.toLocaleString\()[^\n]*?\b(?:rotulo|legenda)=/
// 5. número grande desenhado à mão: a contagem e a legenda dela saem de <Numero> ou <Contagem>, que pedem o par.
const aMao = /className=(?:"|\{cn\(')[^"']*font-heading[^"']*tabular-nums[^>]*>\{([^{}]*)\}<\/(?:span|strong|b|p)>/
const olharUmSo = (p, linha, i) => {
  if (/^\s*(?:\*|\/\/|\/\*)/.test(linha) || /plural: /.test(linha)) return
  const onde = `${path.relative(path.join(raiz, '..'), p)}:${i + 1}`
  for (const [tudo, expr] of linha.matchAll(umSo)) if (conta(expr)) achados.push(`${onde}: "${tudo}"`)
  const a = linha.match(artigo)
  if (a) achados.push(`${onde}: artigo com número: "${a[0].trim()}…"`)
  const grande = linha.match(aMao)
  if (grande && conta(grande[1])) achados.push(`${onde}: contagem desenhada à mão: use <Contagem valor={…} legenda={[um, vários]} />: ${grande[1].slice(0, 50)}`)
  if (numeroTexto.test(linha)) achados.push(`${onde}: passe a contagem como número e a legenda como par: ${linha.trim().slice(0, 90)}`)
}
const quantidade = (trecho) => (e) => {
  const t = trecho(e)
  if (/^plural\(/.test(t) || /\.length$/.test(t)) return 'exata'
  if (!/^(?:Identifier|MemberExpression|ChainExpression|BinaryExpression|LogicalExpression|CallExpression)$/.test(e.type)) return null
  return texto.test(nua(t)) || naoENumero.test(t) || sempreVarios.test(t) ? null : 'talvez'
}
const olharFrases = (p, fonte) => {
  const trecho = (n) => fonte.slice(n.start, n.end)
  const linhas = fonte.split('\n')
  for (const { no, frase } of semConcordancia(parseSync(p, fonte).program, quantidade(trecho), trecho)) {
    const i = fonte.slice(0, no.start).split('\n').length
    if (/plural: /.test(linhas[i - 1])) continue
    achados.push(`${path.relative(path.join(raiz, '..'), p)}:${i}: "${frase}" (${trecho(no).slice(0, 40)})`)
  }
}
const varrer = (dir) => {
  for (const nome of fs.readdirSync(dir)) {
    const p = path.join(dir, nome)
    if (fs.statSync(p).isDirectory()) varrer(p)
    else if (/\.tsx?$/.test(nome) && !/\.stories\.tsx$/.test(nome)) {
      const fonte = fs.readFileSync(p, 'utf8')
      fonte.split('\n').forEach((l, i) => (olhar(p, l, i), olharUmSo(p, l, i)))
      olharFrases(p, fonte)
    }
  }
}
varrer(raiz)
if (achados.length) {
  console.error(`Regra do plural: ${achados.length} ${achados.length === 1 ? 'contagem' : 'contagens'} sem concordância:`)
  for (const a of achados) console.error('  ' + a)
  console.error("Use plural(n, 'dia', 'dias'), de @/lib/plural.")
  process.exit(1)
}
console.log('Regra do plural: toda contagem concorda com o número.')

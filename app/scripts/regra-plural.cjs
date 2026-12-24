// Regra do plural: número seguido de nome concorda ("1 dia", "2 dias"). A régua
// só vê o que está na tela; o aviso, o cartão e o evento aparecem depois de um
// clique, então esta regra lê o código. Acusa em src/:
//   1. "(s)", "(ões)", "(ns)" colado em palavra: "3 conta(s)";
//   2. plural fixo depois de um valor: `${n} dias`, `{n} contas`, e o verbo que o segue (`${n} esperam você`).
// O valor é julgado pelo que a expressão devolve: `xs.reduce((s, x) => s + x.n, 0)` conta, `nomeDe(x)` é texto.
// O certo é `plural(n, 'dia', 'dias')` (src/lib/plural.ts). Passam os valores
// que nunca são 1: constante em maiúsculas (MAX_OPCOES), sorteio que começa em
// dois ou mais (demonstração) e a linha que termina
// com `// plural: <porquê>` (em JSX, `{/* plural: ... */}`).
//
// Uso: node scripts/regra-plural.cjs   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')

const raiz = path.join(__dirname, '..', 'src')
const marca = /(?<![\w.(!])[a-zà-ú]{3,}\((?:s|es|ões|ns|is)\)(?!\s*(?:=>|&&|\|\||\?|===|\.\w|\)|\[|as\b))/
const fixo = /\$?\{([^{}]*)\} ([a-zà-ú]+(?:s|am|em|êm)|são|vão|estão)(?![\wà-ú=(])/g
// Palavras que terminam em "s" e não são contagem ("R$ 10 às 12h", "3 mais 2").
const naoConta = new Set('às mas nas nos dos das aos menos mais seus suas as os após depois antes atrás pelas pelos três pôs propôs através graus ms tokens gratuitos em sem bem quem também além ontem porém item ordem nuvem homem'.split(' '))
// Valor que é texto, e não quantidade.
const texto = /['"`]|\b(?:nome\w*|rotulo\w*|titulo|brl\w*|reais|quem|texto|fmtH?|ddmm|hm|diaMes|moeda|exemplo|semEdicao|core)\b(?!\.length)|\b(?:cliente|competencia)\s*$|^\s*\w+: /
/** A expressão sem o que está entre parênteses: fica quem devolve o valor, sem os nomes de dentro dos filtros. */
const nua = (e) => {
  let antes
  do [antes, e] = [e, e.replace(/\([^()]*\)/g, '')]
  while (e !== antes)
  return e
}
const sempreVarios = /^\s*[A-Z][A-Z_]+\s*$|\b(?:passosImplantacao|passosOnboarding|agregado|provedor)\b|^\s*(?:false|fin)\s*$|^\s*(?:[2-9]|\d\d) \+|entre\((?:[2-9]|\d\d)/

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
const varrer = (dir) => {
  for (const nome of fs.readdirSync(dir)) {
    const p = path.join(dir, nome)
    if (fs.statSync(p).isDirectory()) varrer(p)
    else if (/\.tsx?$/.test(nome) && !/\.stories\.tsx$/.test(nome)) fs.readFileSync(p, 'utf8').split('\n').forEach((l, i) => olhar(p, l, i))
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

// Regra do desfazer: todo "Desfazer" devolve só o que a ação levou, e o que mudou depois fica. A volta sai do diário
// da ação, nunca de uma cópia de antes regravada. Quem garante primeiro é o tipo (`Devolver` só nasce em
// repositorios/desfazer.ts, que guarda as que fabricou: o aviso recusa as outras); esta regra fecha o que o tipo não vê. Lê a árvore
// do código, em src/ inteiro (o núcleo também):
//   1. `.reverter(` fora de repositorios/desfazer.ts: regrava a linha por cima;
//   2. o que se entrega a `toastDesfazer` e a `devolverTodas` vem de `anotando`, `devolverTodas` ou
//      `devolverPreferencia`, sem `as`, sem função escrita à mão e sem `Object.assign`;
//   3. `as Devolver` e `as PontoDesfazer`: furam o tipo;
//   4. `anotandoValor` (a volta de um valor que só vive na tela) fora do ValorEditavel;
//   5. `conferir` ou `nomear` que grava, escrito ali ou pelo nome (quando roda, o núcleo também barra: `soLendo`);
//   6. `return` de uma função que grava, num arquivo do núcleo (`return () => banco…`): é uma volta à mão.
// E o inventário (lib/pontos-desfazer.cjs): cada nome tem um roteiro que o prova e aparece no código uma vez só; o
// ponto de cada ação está escrito ali mesmo, ou chega num parâmetro `ponto`; todo botão "Desfazer" próprio tem o seu
// `data-desfazer`; e o tipo gerado está em dia. Quem roda as provas é o qa-desfazer.cjs.
// Uma linha passa com `// desfazer: <porquê>`.
//
// Uso: node scripts/regra-desfazer.cjs [--gerar]   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')
const { andar, arquivos, usos, botoes, GERADO, raiz } = require('./lib/inventario-desfazer.cjs')
const PONTOS = require('./lib/pontos-desfazer.cjs')

const nomes = Object.keys(PONTOS).sort()
const gerado = `// Gerado por scripts/regra-desfazer.cjs --gerar, a partir de scripts/lib/pontos-desfazer.cjs. Não edite à mão.
/** O nome de um lugar do código que oferece "Desfazer". Nome novo entra na lista com o roteiro que o prova. */
export type PontoDesfazer =
${nomes.filter((n) => !PONTOS[n].botao).map((n) => `  | '${n}'`).join('\n')}
`
if (process.argv.includes('--gerar')) fs.writeFileSync(path.join(raiz, GERADO), gerado)

const DONO = 'nucleo/repositorios/desfazer.ts'
const GRAVA = /\.(?:atualizar|gravar|lembrar|criar|remover|excluir|reverter|mover|reordenar|transacao|setItem|esquecer|mudar)\s*\(|\bset[A-Z]\w*\(\s*(?:antes|anterior|era)\b/
const FABRICAS = /^(?:anotando|anotandoValor|devolverTodas|devolverPreferencia)$/
const ehFuncao = (n) => /^(?:ArrowFunctionExpression|FunctionExpression)$/.test(n?.type ?? '')
const ehAs = (n) => /^TS(?:As|TypeAssertion|Satisfies|NonNull)/.test(n?.type ?? '')
const nomeDaChamada = (n) => n.callee.property?.name ?? n.callee.name ?? ''
const achados = []

for (const { arquivo, fonte, arvore, linha } of arquivos((f, a) => a !== DONO && /[dD]esfazer|reverter|Devolver|devolver|anotando|return \(\) =>/.test(f))) {
  const linhas = fonte.split('\n')
  const texto = (n) => fonte.slice(n.start, n.end)
  const acusar = (n, porque) => {
    const i = linha(n)
    const a = `src/${arquivo}:${i}: ${porque}: ${linhas[i - 1].trim().slice(0, 110)}`
    if (!/\/\/ desfazer: \S/.test(linhas[i - 1]) && !achados.includes(a)) achados.push(a)
  }
  // De onde veio cada nome declarado no arquivo.
  const origem = new Map()
  const declaradas = new Map()
  andar(arvore, (n) => {
    if (n.type === 'FunctionDeclaration' && n.id) declaradas.set(n.id.name, [n])
    if (n.type !== 'VariableDeclarator' || !n.init) return
    const guardar = (nome) => origem.set(nome, [...(origem.get(nome) ?? []), n.init])
    if (n.id.type === 'Identifier') guardar(n.id.name)
    if (n.id.type === 'ObjectPattern') for (const p of n.id.properties) if (p.value?.type === 'Identifier') guardar(p.value.name)
  })
  /** A expressão é uma volta fabricada pelo núcleo? */
  const legitima = (e, vistos = new Set()) => {
    if (!e || ehAs(e)) return false
    if (e.type === 'Literal') return e.value === null
    if (e.type === 'ParenthesizedExpression') return legitima(e.expression, vistos)
    if (e.type === 'CallExpression') return FABRICAS.test(nomeDaChamada(e)) && e.callee.type === 'Identifier'
    if (e.type === 'ConditionalExpression' || e.type === 'LogicalExpression') return [e.consequent ?? e.left, e.alternate ?? e.right].every((x) => legitima(x, vistos))
    if (e.type === 'ArrayExpression') return e.elements.every((x) => legitima(x.type === 'SpreadElement' ? x.argument : x, vistos))
    // `{ resultado, desfazer: null }`: sem "Desfazer" para oferecer.
    if (e.type === 'ObjectExpression') return legitima(e.properties.find((p) => p.key?.name === 'desfazer')?.value, vistos)
    // Guardada antes: o tipo já disse que é um `Devolver[]` (as retiradas seguidas da base de perguntas).
    if (e.type === 'ChainExpression' || e.type === 'MemberExpression') return /\bDevolver\[\]/.test(fonte)
    if (e.type === 'Identifier') {
      if (vistos.has(e.name)) return true
      vistos.add(e.name)
      const de = origem.get(e.name)
      return !!de && de.every((x) => legitima(x, vistos))
    }
    return false
  }
  const pontoEscrito = (e) =>
    e?.type === 'Literal' ? Object.hasOwn(PONTOS, e.value) : e?.type === 'ConditionalExpression' ? pontoEscrito(e.consequent) && pontoEscrito(e.alternate) : (e?.type === 'Identifier' && e.name === 'ponto') || (e?.type === 'MemberExpression' && texto(e) === 'opcoes.desfazer')
  andar(arvore, (n) => {
    if (n.type === 'CallExpression') {
      const metodo = nomeDaChamada(n)
      // `super.reverter` é a própria classe acrescentando a conferência dela.
      if (metodo === 'reverter' && n.callee.object?.type !== 'Super') acusar(n, 'regrava a linha inteira')
      if (metodo === 'toastDesfazer' && !legitima(n.arguments[1])) acusar(n, 'a volta não vem do núcleo')
      if (metodo === 'devolverTodas' && !legitima(n.arguments[0])) acusar(n, 'a volta não vem do núcleo')
      if (/^(?:fazerComDesfazer|anotando|anotandoValor|devolverPreferencia)$/.test(metodo) && !pontoEscrito(n.arguments[0])) acusar(n, 'o nome do ponto não está escrito aqui')
    }
    if (ehAs(n) && n.typeAnnotation && /\b(?:Devolver|PontoDesfazer|toastDesfazer|fazerComDesfazer)\b/.test(texto(n.typeAnnotation))) acusar(n, 'tipo forçado')
    if (n.type === 'ImportSpecifier' && n.imported.name === 'anotandoValor' && arquivo !== 'components/kit/valor-editavel/valor-editavel.tsx') acusar(n, 'só o ValorEditavel volta um valor de tela')
    if (n.type === 'Property' && !n.method) {
      const chave = n.key.name ?? n.key.value
      if (chave === 'desfazer' && ehFuncao(n.value)) acusar(n, 'volta escrita à mão')
      // Com nome (`conferir: voltar`), vale a função declarada no arquivo. O que vem de fora, o núcleo barra quando roda.
      const funcoes = ehFuncao(n.value) ? [n.value] : n.value?.type === 'Identifier' ? [...(origem.get(n.value.name) ?? []).filter(ehFuncao), ...(declaradas.get(n.value.name) ?? [])] : []
      if (/^(?:conferir|nomear)$/.test(chave) && funcoes.some((f) => GRAVA.test(texto(f.body)))) acusar(n, `${chave} grava`)
    }
    if (n.type === 'ReturnStatement' && arquivo.startsWith('nucleo/repositorios/') && ehFuncao(n.argument) && GRAVA.test(texto(n.argument.body))) acusar(n, 'devolve uma volta escrita à mão')
  })
}

const LISTA = 'scripts/lib/pontos-desfazer.cjs'
const onde = usos(nomes)
for (const n of nomes) {
  if (!PONTOS[n].motivo && !(PONTOS[n].roteiro && fs.existsSync(path.join(__dirname, `${PONTOS[n].roteiro}.cjs`)))) achados.push(`${LISTA}: "${n}" não diz que roteiro o prova`)
  if (!onde[n].length) achados.push(`${LISTA}: "${n}" não é usado no código`)
  if (onde[n].length > 1) achados.push(`"${n}" aparece em ${onde[n].length} lugares (${onde[n].map((u) => `src/${u.arquivo}:${u.linha}`).join(', ')}): cada ponto tem o seu nome`)
}
const visiveis = botoes()
for (const b of visiveis) if (!PONTOS[b.nome]?.botao) achados.push(`src/${b.arquivo}:${b.linha}: botão "Desfazer" próprio sem data-desfazer com um nome de ${LISTA}`)
if (!fs.existsSync(path.join(raiz, GERADO)) || fs.readFileSync(path.join(raiz, GERADO), 'utf8') !== gerado) achados.push(`src/${GERADO} está atrás da lista: rode node scripts/regra-desfazer.cjs --gerar`)

if (achados.length) {
  console.error(`Regra do desfazer: ${achados.length} ${achados.length === 1 ? 'ponto' : 'pontos'} a acertar:`)
  for (const a of achados) console.error('  ' + a)
  console.error(`Use loja.fazerComDesfazer('nome.do.ponto', texto, () => acao) ou executar(acao, { sucesso, desfazer: 'nome.do.ponto' }), com o nome em ${LISTA}.`)
  process.exit(1)
}
console.log(`Regra do desfazer: ${nomes.length} pontos com nome, todos com prova.`)

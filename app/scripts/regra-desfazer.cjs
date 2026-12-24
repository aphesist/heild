// Regra do desfazer: todo "Desfazer" devolve só o que a ação levou, e o que mudou
// depois fica. A volta sai do diário da ação (`fazerComDesfazer`, `desfazer: true`,
// `anotando`), nunca de uma cópia de antes regravada. Lê a árvore do código, em
// src/ inteiro (o núcleo também):
//   1. `.reverter(` fora de repositorios/desfazer.ts: regrava a linha por cima;
//   2. `as Devolver` fora dali: fura o tipo que só o diário produz;
//   3. uma função escrita à mão em `desfazer:` ou entregue a `toastDesfazer`;
//   4. `conferir`, `aoVoltar` e `soDaTela` que gravam: são para conferir e para a tela;
//   5. `return` de uma função de volta num arquivo do núcleo (`return () => banco…`).
// E o inventário: cada ponto que oferece "Desfazer" (lib/inventario-desfazer.cjs)
// tem em lib/pontos-desfazer.cjs o roteiro que o prova em dois passos (faz A, muda B
// na mesma linha, desfaz A, B fica). Ponto novo sem prova, ou prova de ponto que não
// existe mais, falha aqui. Quem roda as provas é o qa-desfazer.cjs.
// Uma linha passa com `// desfazer: <porquê>`.
//
// Uso: node scripts/regra-desfazer.cjs   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')
const { parseSync } = require('vite')
const { andar, pontos, botoes } = require('./lib/inventario-desfazer.cjs')
const { PONTOS, BOTOES } = require('./lib/pontos-desfazer.cjs')

const raiz = path.join(__dirname, '..', 'src')
const DONO = 'nucleo/repositorios/desfazer.ts'
const GRAVA = /\.(?:atualizar|gravar|lembrar|criar|remover|excluir|reverter|mover|reordenar|transacao|setItem|esquecer|mudar)\s*\(|\bset[A-Z]\w*\(\s*(?:antes|anterior|era)\b/
const ehFuncao = (n) => /^(?:ArrowFunctionExpression|FunctionExpression)$/.test(n?.type ?? '')
const achados = []
for (const nome of fs.readdirSync(raiz, { recursive: true }).sort()) {
  const arquivo = nome.split(path.sep).join('/')
  if (!/\.tsx?$/.test(arquivo) || /\.stories\.tsx$/.test(arquivo) || arquivo === DONO) continue
  const fonte = fs.readFileSync(path.join(raiz, nome), 'utf8')
  if (!/[dD]esfazer|reverter|Devolver|aoVoltar|return \(\) =>/.test(fonte)) continue
  const linhas = fonte.split('\n')
  const texto = (n) => fonte.slice(n.start, n.end)
  const acusar = (n, porque) => {
    const i = fonte.slice(0, n.start).split('\n').length
    if (!/\/\/ desfazer: /.test(linhas[i - 1])) achados.push(`src/${arquivo}:${i}: ${porque}: ${linhas[i - 1].trim().slice(0, 110)}`)
  }
  andar(parseSync(arquivo, fonte).program, (n) => {
    if (n.type === 'CallExpression') {
      const metodo = n.callee.property?.name ?? n.callee.name
      // `super.reverter` é a própria classe acrescentando a conferência dela.
      if (metodo === 'reverter' && n.callee.object?.type !== 'Super') acusar(n, 'regrava a linha inteira')
      if (metodo === 'toastDesfazer' && ehFuncao(n.arguments[1])) acusar(n, 'volta escrita à mão')
    }
    if (n.type === 'TSAsExpression' && /\bDevolver\b/.test(texto(n.typeAnnotation))) acusar(n, 'tipo forçado')
    if (n.type === 'Property' && !n.method) {
      const chave = n.key.name ?? n.key.value
      if (chave === 'desfazer' && ehFuncao(n.value)) acusar(n, 'volta escrita à mão')
      if (/^(?:conferir|aoVoltar|soDaTela)$/.test(chave) && ehFuncao(n.value) && GRAVA.test(texto(n.value.body))) acusar(n, `${chave} grava`)
    }
    if (n.type === 'ReturnStatement' && arquivo.startsWith('nucleo/repositorios/') && ehFuncao(n.argument) && GRAVA.test(texto(n.argument.body))) acusar(n, 'devolve uma volta escrita à mão')
  })
}

const existem = new Map(pontos().map((p) => [p.chave, p]))
for (const [chave, p] of existem) if (!PONTOS[chave]) achados.push(`src/${p.arquivo}:${p.linha}: oferece "Desfazer" (“${p.texto}”) e não está em lib/pontos-desfazer.cjs`)
for (const chave of Object.keys(PONTOS)) if (!existem.has(chave)) achados.push(`lib/pontos-desfazer.cjs: "${chave}" não existe mais no código`)
const visiveis = new Map(botoes().map((b) => [b.arquivo, b]))
for (const [arquivo, b] of visiveis) if (!BOTOES[arquivo]) achados.push(`src/${arquivo}:${b.linha}: botão "Desfazer" próprio, sem prova em lib/pontos-desfazer.cjs`)
for (const arquivo of Object.keys(BOTOES)) if (!visiveis.has(arquivo)) achados.push(`lib/pontos-desfazer.cjs: ${arquivo} não tem mais botão "Desfazer"`)

if (achados.length) {
  console.error(`Regra do desfazer: ${achados.length} ${achados.length === 1 ? 'ponto' : 'pontos'} a acertar:`)
  for (const a of achados) console.error('  ' + a)
  console.error('Use loja.fazerComDesfazer(texto, () => acao) ou executar(acao, { sucesso, desfazer: true }), e diga em lib/pontos-desfazer.cjs qual roteiro prova.')
  process.exit(1)
}
console.log(`Regra do desfazer: ${existem.size} pontos e ${visiveis.size} botões, todos com prova.`)

// Regra do desfazer: o aviso com "Desfazer" devolve só o que a ação levou
// (`fazerComDesfazer`, `desfazer: true` ou `anotando`). Guardar uma cópia de
// antes e regravá-la depois apaga o que mudou no meio. Acusa em src/, fora do
// núcleo:
//   1. `.reverter(`: regrava a linha inteira por cima;
//   2. `toastDesfazer(…, () => setX(…))`: volta o estado da tela por uma cópia;
//   3. `desfazer: () => repos…`: refaz a ação ao contrário.
// Passa a linha que termina com `// desfazer: <porquê>`.
//
// Uso: node scripts/regra-desfazer.cjs   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')

const raiz = path.join(__dirname, '..', 'src')
const casos = [/\.reverter\w*\(|\breverter[A-Z]\w*\(/, /toastDesfazer\(.*=>\s*\{?\s*set[A-Z]\w*\(/, /desfazer: \([^)]*\) => (?:repos|banco)\./]
const achados = []
for (const nome of fs.readdirSync(raiz, { recursive: true })) {
  const arquivo = nome.split(path.sep).join('/')
  if (!/\.tsx?$/.test(arquivo) || /\.stories\.tsx$/.test(arquivo) || arquivo.startsWith('nucleo/')) continue
  fs.readFileSync(path.join(raiz, nome), 'utf8').split('\n').forEach((l, i) => {
    if (/^\s*(?:\*|\/\/|\/\*)/.test(l) || /\/\/ desfazer: /.test(l)) return
    if (casos.some((c) => c.test(l))) achados.push(`src/${arquivo}:${i + 1}: ${l.trim().slice(0, 140)}`)
  })
}
if (achados.length) {
  console.error(`Regra do desfazer: ${achados.length} ${achados.length === 1 ? 'aviso volta' : 'avisos voltam'} por uma cópia de antes:`)
  for (const a of achados) console.error('  ' + a)
  console.error('Use loja.fazerComDesfazer(texto, () => acao) ou executar(acao, { sucesso, desfazer: true }).')
  process.exit(1)
}
console.log('Regra do desfazer: todo aviso devolve só o que a ação levou.')

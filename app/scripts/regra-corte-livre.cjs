// Regra do corte livre: `data-corte-livre="mensagem"` desliga a régua do corte
// ("some no corte"). Só a prévia de uma mensagem que a pessoa abre para ler
// pode usar, e só nos arquivos daqui. Todo o resto usa `TextoLinha`, que corta
// o nome e nunca o prazo ou o valor.
//
// Uso: node scripts/regra-corte-livre.cjs   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')

const raiz = path.join(__dirname, '..', 'src')
const previas = new Set(['cliente/conversa.tsx', 'telas/crm/ConversasTela.tsx', 'telas/interna/PainelConversa.tsx', 'telas/interna/ListaInternas.tsx'])
const achados = []
for (const nome of fs.readdirSync(raiz, { recursive: true })) {
  if (!/\.tsx$/.test(nome)) continue
  fs.readFileSync(path.join(raiz, nome), 'utf8').split('\n').forEach((l, i) => {
    if (/data-corte-livre/.test(l) && (!previas.has(nome.split(path.sep).join('/')) || !/data-corte-livre="mensagem"/.test(l))) achados.push(`src/${nome}:${i + 1}: ${l.trim().slice(0, 120)}`)
  })
}
if (achados.length) {
  console.error(`Regra do corte livre: ${achados.length} fora de prévia de mensagem:`)
  for (const a of achados) console.error('  ' + a)
  console.error('Use TextoLinha.')
  process.exit(1)
}
console.log('Regra do corte livre: só prévia de mensagem.')

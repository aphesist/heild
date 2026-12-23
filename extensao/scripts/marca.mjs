// Copia do branch design-system o que a extensão usa da marca. Nada daqui se edita à mão.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const ramo = process.env.HEILD_RAMO_MARCA ?? 'origin/design-system'
const ler = (c) => execFileSync('git', ['show', `${ramo}:design-system/${c}`], { maxBuffer: 16 * 1024 * 1024 })
const destino = new URL('../src/ui/marca/', import.meta.url)
// Sem as fontes: a licença registrada é de web, não de distribuição dentro de um pacote.
mkdirSync(destino, { recursive: true })

for (const [de, para] of [
  ['tokens.css', 'tokens.css'],
  ['componentes/heild-logo/heild-logo.js', 'heild-logo.js'],
  ['logos/heild-i-tinta.svg', 'pilula.svg'],
])
  writeFileSync(new URL(para, destino), ler(de))
console.log(`Marca copiada de ${ramo}.`)

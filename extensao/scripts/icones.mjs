// Os ícones da loja e da barra: a pílula (logos/heild-i-tinta.svg) sobre um quadrado de `areia-50`.
import { readFileSync, mkdirSync } from 'node:fs'
import { chromium } from 'playwright'

const raiz = new URL('../', import.meta.url)
const tokens = readFileSync(new URL('src/ui/marca/tokens.css', raiz), 'utf8')
const fundo = tokens.match(/--areia-50:\s*(#[0-9a-f]+)/i)[1]
const svg = readFileSync(new URL('src/ui/marca/pilula.svg', raiz)).toString('base64')
mkdirSync(new URL('icones/', raiz), { recursive: true })

const navegador = await chromium.launch()
for (const lado of [16, 32, 48, 128]) {
  const pagina = await navegador.newPage({ viewport: { width: lado, height: lado } })
  await pagina.setContent(
    `<body style="margin:0;width:${lado}px;height:${lado}px;display:grid;place-items:center;background:${fundo};border-radius:25%;overflow:hidden">` +
      `<img src="data:image/svg+xml;base64,${svg}" style="height:72%"></body>`,
  )
  await pagina.screenshot({ path: new URL(`icones/${lado}.png`, raiz).pathname, omitBackground: true })
  await pagina.close()
}
await navegador.close()

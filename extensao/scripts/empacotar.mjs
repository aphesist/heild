// Um `.zip` por loja (Chrome Web Store e Edge Add-ons), a partir do mesmo código.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { construir, hostsDeArmazenamento } from './construir.mjs'

if (!hostsDeArmazenamento(process.env.HEILD_HOSTS_ARMAZENAMENTO).length)
  throw new Error('Defina HEILD_HOSTS_ARMAZENAMENTO com o host do bucket (ex.: balde.s3.sa-east-1.amazonaws.com).')

const saida = await construir('producao')
const arquivos = {}
const juntar = (dir, prefixo = '') => {
  for (const nome of readdirSync(dir).sort()) {
    const c = `${dir}/${nome}`
    if (statSync(c).isDirectory()) juntar(c, `${prefixo}${nome}/`)
    // Data fixa: o mesmo código gera o mesmo pacote.
    else arquivos[`${prefixo}${nome}`] = [readFileSync(c), { mtime: new Date('2026-01-01T12:00:00') }]
  }
}
juntar(saida)
const { version } = JSON.parse(readFileSync(`${saida}/manifest.json`, 'utf8'))
const zip = zipSync(arquivos, { level: 9 })
for (const loja of ['chrome', 'edge']) {
  const destino = new URL(`../dist/heild-extensao-${version}-${loja}.zip`, import.meta.url)
  writeFileSync(destino, zip)
  console.log(destino.pathname)
}

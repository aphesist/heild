// Monta `dist/<alvo>/`. Alvos: `producao` (padrão) e `teste`.
// HEILD_ORIGEM_API e HEILD_ORIGEM_APP trocam as origens; HEILD_ORIGENS_MARCA_BRANCA soma os
// domínios de escritórios com marca própria (separados por vírgula). Nunca curinga.
import { build } from 'esbuild'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const raiz = new URL('../', import.meta.url)
const caminho = (c) => new URL(c, raiz).pathname

export async function construir(alvo = 'producao', saida = caminho(`dist/${alvo}`)) {
  const teste = alvo === 'teste'
  // Aplicação: decisão do dono. API: proposta da coordenação (domínio ainda não comprado).
  const api = teste ? 'https://api.heild.test' : (process.env.HEILD_ORIGEM_API ?? 'https://api.heild.com.br')
  const marcaBranca = process.env.HEILD_ORIGENS_MARCA_BRANCA?.split(',').map((s) => s.trim()).filter(Boolean) ?? []
  const apps = teste ? ['https://app.heild.test'] : [process.env.HEILD_ORIGEM_APP ?? 'https://painel.heild.com.br', ...marcaBranca]
  for (const o of [api, ...apps]) if (o.includes('*') || new URL(o).origin !== o || !o.startsWith('https:')) throw new Error(`Origem inválida: ${o}`)

  rmSync(saida, { recursive: true, force: true })
  mkdirSync(saida, { recursive: true })

  // Os domínios da primeira versão saem da mesma lista que o código usa.
  const lista = await build({ entryPoints: [caminho('src/nucleo/portais.ts')], bundle: true, format: 'esm', write: false })
  const { PORTAIS_PADRAO, padraoDeHost } = await import(`data:text/javascript,${encodeURIComponent(lista.outputFiles[0].text)}`)
  const matches = PORTAIS_PADRAO.flatMap((p) => p.dominios.map(padraoDeHost))

  // A cor do aviso no ícone é o token `destaque`.
  const tokens = readFileSync(caminho('src/ui/marca/tokens.css'), 'utf8')
  const destaque = tokens.match(/--destaque:\s*(#[0-9a-f]+)/i)[1]

  const comum = {
    bundle: true,
    target: 'chrome127',
    legalComments: 'none',
    minify: false, // a revisão das lojas lê o código
    define: { __ORIGEM_API__: JSON.stringify(api), __ORIGENS_APP__: JSON.stringify(apps), __COR_AVISO__: JSON.stringify(destaque) },
    logLevel: 'warning',
  }
  await build({ ...comum, format: 'esm', entryPoints: { fundo: caminho('src/fundo/index.ts'), popup: caminho('src/ui/popup.ts'), opcoes: caminho('src/ui/opcoes.ts'), arquivo: caminho('src/ui/arquivo.ts') }, outdir: saida })
  await build({ ...comum, format: 'iife', entryPoints: { conteudo: caminho('src/conteudo/index.ts') }, outdir: saida })

  for (const f of ['popup.html', 'opcoes.html', 'arquivo.html', 'base.css']) cpSync(caminho(`src/ui/${f}`), `${saida}/${f}`)
  cpSync(caminho('src/ui/marca'), `${saida}/marca`, { recursive: true, filter: (s) => !s.endsWith('.svg') })
  cpSync(caminho('icones'), `${saida}/icones`, { recursive: true })

  const manifesto = JSON.parse(readFileSync(caminho('manifest/base.json'), 'utf8'))
  manifesto.version = JSON.parse(readFileSync(caminho('package.json'), 'utf8')).version
  manifesto.host_permissions = [`${api}/*`, ...matches]
  manifesto.content_scripts = [{ matches, js: ['conteudo.js'], all_frames: true, run_at: 'document_idle' }]
  manifesto.externally_connectable = { matches: apps.map((o) => `${o}/*`) }
  if (teste) {
    // Sem gesto humano não há como aceitar o pedido de permissão no teste automático.
    manifesto.permissions.push('downloads')
    delete manifesto.optional_permissions
  }
  writeFileSync(`${saida}/manifest.json`, `${JSON.stringify(manifesto, null, 2)}\n`)
  return saida
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await construir(process.argv[2]))
}

// Monta `dist/<alvo>/`. Alvos: `producao` (padrão) e `teste`.
// HEILD_ORIGEM_API e HEILD_ORIGEM_APP trocam as origens; HEILD_ORIGENS_MARCA_BRANCA soma os
// domínios de escritórios com marca própria (separados por vírgula). Nunca curinga.
import { build } from 'esbuild'
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const raiz = new URL('../', import.meta.url)
const caminho = (c) => new URL(c, raiz).pathname

export function hostsDeArmazenamento(texto = '') {
  const hosts = texto.split(',').map((s) => s.trim()).filter(Boolean)
  for (const h of hosts)
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\.s3[.-][a-z0-9-]+\.amazonaws\.com$/.test(h)) throw new Error(`HEILD_HOSTS_ARMAZENAMENTO pede o host do bucket (balde.s3.sa-east-1.amazonaws.com), não "${h}"`)
  return hosts
}

export async function construir(alvo = 'producao', saida = caminho(`dist/${alvo}`)) {
  const teste = alvo === 'teste'
  // Aplicação: decisão do dono. API: proposta da coordenação (domínio ainda não comprado).
  const api = teste ? 'https://api.heild.test' : (process.env.HEILD_ORIGEM_API ?? 'https://api.heild.com.br')
  const marcaBranca = process.env.HEILD_ORIGENS_MARCA_BRANCA?.split(',').map((s) => s.trim()).filter(Boolean) ?? []
  const apps = teste ? ['https://app.heild.test'] : [process.env.HEILD_ORIGEM_APP ?? 'https://painel.heild.com.br', ...marcaBranca]
  for (const o of [api, ...apps]) if (o.includes('*') || new URL(o).origin !== o || !o.startsWith('https:')) throw new Error(`Origem inválida: ${o}`)

  // Para onde o arquivo pode subir: o host exato do bucket. Sem a variável, o pacote não envia
  // arquivo nenhum (e o `empacotar` se recusa a gerar o zip).
  const armazenamento = teste ? ['upload.heild.test'] : hostsDeArmazenamento(process.env.HEILD_HOSTS_ARMAZENAMENTO)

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
    target: 'chrome140',
    legalComments: 'none', // as licenças vão em LICENCAS.txt
    minify: false, // a revisão das lojas lê o código
    define: { __ORIGEM_API__: JSON.stringify(api), __ORIGENS_APP__: JSON.stringify(apps), __COR_AVISO__: JSON.stringify(destaque), __HOSTS_ARMAZENAMENTO__: JSON.stringify(armazenamento), __ACEITA_TEST__: JSON.stringify(teste) },
    logLevel: 'warning',
  }
  await build({ ...comum, format: 'esm', entryPoints: { fundo: caminho('src/fundo/index.ts'), popup: caminho('src/ui/popup.ts'), opcoes: caminho('src/ui/opcoes.ts'), arquivo: caminho('src/ui/arquivo.ts') }, outdir: saida })
  await build({ ...comum, format: 'iife', entryPoints: { conteudo: caminho('src/conteudo/index.ts') }, outdir: saida })

  for (const f of ['popup.html', 'opcoes.html', 'arquivo.html', 'base.css']) cpSync(caminho(`src/ui/${f}`), `${saida}/${f}`)
  cpSync(caminho('src/ui/marca'), `${saida}/marca`, { recursive: true, filter: (s) => !s.endsWith('.svg') && !s.endsWith('.woff2') && !s.endsWith('/fontes') })
  // A fonte da marca não vai no pacote (licença só de web): fica a pilha do sistema dos tokens.
  writeFileSync(`${saida}/marca/tokens.css`, tokens.replace(/^@font-face\s*\{[^}]*\}\n?/gm, ''))
  writeFileSync(
    `${saida}/LICENCAS.txt`,
    ['zod', 'tldts', 'tldts-core'].map((d) => {
      const pasta = caminho(`node_modules/${d}`)
      const licenca = readdirSync(pasta).find((f) => /^licen[cs]e/i.test(f))
      if (!licenca) throw new Error(`Sem o texto da licença de ${d}`)
      return `== ${d} ==\n\n${readFileSync(`${pasta}/${licenca}`, 'utf8')}`
    }).concat(
      '== Public Suffix List (embutida no tldts) ==\n\nSujeita à Mozilla Public License 2.0 (https://mozilla.org/MPL/2.0/).\nA lista, em forma de código-fonte: https://publicsuffix.org/list/public_suffix_list.dat\n',
    ).join('\n'),
  )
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

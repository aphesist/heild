// Número ao lado de palavra concorda, pelo tipo. O que a regra lê está em lib/concordancia-tipos.mjs.
//
// Uso: node scripts/regra-concordancia.mjs           (roda também em `npm run build`, com a prova junto)
//      node scripts/regra-concordancia.mjs --prova   (só os casos de lib/casos-concordancia/casos.tsx)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { API } from 'typescript/unstable/sync'
import { lerArquivo } from './lib/concordancia-tipos.mjs'

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const api = new API({ cwd: app })
const abrir = (config) => api.updateSnapshot({ openProject: config }).getProjects().find((p) => p.configFileName === config)

/* A prova vem antes: uma regra que deixou de ver um contorno não vale o "tudo certo" dela. */
const pastaDosCasos = path.join(app, 'scripts/lib/casos-concordancia')
const casos = path.join(pastaDosCasos, 'casos.tsx')
const daProva = abrir(path.join(pastaDosCasos, 'tsconfig.json'))
const apontadas = new Set(lerArquivo(daProva.program.getSourceFile(casos), daProva.checker).map((a) => a.linha))
let provados = 0
const errados = fs
  .readFileSync(casos, 'utf8')
  .split('\n')
  .flatMap((l, i) => {
    const deve = l.match(/\/[/*] (acusa|passa)(?: \*\/\}|$)/)?.[1]
    if (!deve) return []
    provados++
    return apontadas.has(i + 1) === (deve === 'acusa') ? [] : [`  casos.tsx:${i + 1}: devia ser "${deve}": ${l.trim()}`]
  })
if (errados.length || provados < 40) {
  console.error(`Regra da concordância: a prova não passou (${provados} casos):\n${errados.join('\n')}`)
  process.exit(1)
}
if (process.argv.includes('--prova')) {
  api.close()
  console.log(`Regra da concordância: ${provados} casos provados.`)
  process.exit(0)
}

const projeto = abrir(path.join(app, 'tsconfig.app.json'))
const achados = []
let lidos = 0
const varrer = (dir) => {
  for (const nome of fs.readdirSync(dir)) {
    const p = path.join(dir, nome)
    if (fs.statSync(p).isDirectory()) varrer(p)
    else if (/\.tsx?$/.test(nome) && !/\.(?:stories|d)\.tsx?$/.test(nome)) {
      const sf = projeto.program.getSourceFile(p)
      lidos++
      if (!sf) throw new Error(`Regra da concordância: ${p} ficou fora do projeto do TypeScript`)
      for (const a of lerArquivo(sf, projeto.checker)) achados.push({ onde: `${path.relative(app, p)}:${a.linha}`, ...a })
    }
  }
}
varrer(path.join(app, 'src'))
api.close()
if (achados.length) {
  console.error(`Regra da concordância: ${achados.length} ${achados.length === 1 ? 'número' : 'números'} ao lado de palavra sem par:`)
  for (const a of achados) console.error(`  ${a.onde}: ${a.frase}   ${a.expr}`)
  console.error("Use plural(n, 'dia', 'dias'), concorda, comArtigo ou <Contagem legenda={['dia', 'dias']} />. Se a palavra não muda, diga o motivo na linha: /* plural: … */")
  process.exit(1)
}
console.log(`Regra da concordância: todo número ao lado de palavra tem o par (pelo tipo; ${lidos} arquivos, ${provados} casos provados).`)

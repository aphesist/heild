// A suíte inteira, com um comando: monta o app numa pasta à parte, sobe os servidores em portas livres,
// roda um roteiro por vez, diz o que passou e o que falhou, e sai com código 1 se algo falhou.
// Entra todo scripts/*.cjs que é prova (diz se passou): roteiro novo entra sozinho. Ficam de fora as regras,
// que já rodam no `npm run build`, e os medidores de MEDIDORES, que pedem opções e a leitura de uma pessoa.
//
// Um erro no console de qualquer página conta como falha (lib/vigia-console.cjs).
//
// Uso: npm run suite -- [opções]
//   --so=<regex>     só os roteiros cujo nome bate (ex.: --so='^s0|fatura')
//   --curta          sem os dois longos (qa-desfazer e qa-edicao)
//   --dev            tudo no servidor de desenvolvimento, onde o React avisa no console (chave repetida, por exemplo)
//   --saida=<pasta>  onde ficam os registros e as capturas (padrão: pasta temporária)
//   --lista          só mostra o que rodaria
const { spawn } = require('node:child_process')
const { createWriteStream, mkdirSync, mkdtempSync, readdirSync, readFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const raiz = join(__dirname, '..')
const vite = join(raiz, 'node_modules/vite/bin/vite.js')
const opcao = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3)
const MEDIDORES = ['ui-lab-qa', 'qa-interface', 'varrer']
const LONGOS = ['qa-desfazer', 'qa-edicao']
/** Importa arquivos de src pelo navegador: só o servidor de desenvolvimento entrega. */
const NO_DEV = ['s09c-equipe-contas']
/** O primeiro argumento deles não é a pasta das capturas (na prova-de-data, é filtro: a pasta faria passar sem conferir nada). */
const SEM_PASTA = [...LONGOS, 'prova-de-data']
const MINUTOS = { 'qa-desfazer': 180, 'qa-edicao': 90 }

const so = new RegExp(opcao('so') ?? '.')
const roteiros = readdirSync(__dirname)
  .filter((f) => f.endsWith('.cjs'))
  .map((f) => f.slice(0, -4))
  .filter((r) => r !== 'suite' && !r.startsWith('regra-') && !MEDIDORES.includes(r) && !(process.argv.includes('--curta') && LONGOS.includes(r)) && so.test(r))
  // Os longos por último: o que falha rápido aparece antes.
  .sort((a, b) => LONGOS.indexOf(a) - LONGOS.indexOf(b) || a.localeCompare(b))

const vivos = new Set()
function rodar(args, registro, env = {}) {
  const p = spawn(process.execPath, args, { cwd: raiz, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  const arquivo = createWriteStream(registro)
  p.stdout.pipe(arquivo, { end: false })
  p.stderr.pipe(arquivo, { end: false })
  vivos.add(p)
  p.fim = new Promise((ok) => p.on('close', (codigo) => (vivos.delete(p), arquivo.end(() => ok(codigo ?? 1)))))
  return p
}
/** Encerra o processo e o que ele abriu (o navegador do roteiro, por exemplo). */
const encerrar = (p) => {
  try {
    process.kill(-p.pid, 'SIGTERM')
  } catch {
    // já saiu
  }
}
const encerrarTudo = () => vivos.forEach(encerrar)
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => (encerrarTudo(), process.exit(130)))

const portaLivre = () =>
  new Promise((ok, erro) => {
    const s = createServer()
    s.on('error', erro)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => ok(port))
    })
  })

async function noAr(url, servidor) {
  const teto = Date.now() + 60_000
  while (Date.now() < teto && vivos.has(servidor)) {
    if (await fetch(url).then((r) => r.ok, () => false)) return
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`o servidor não respondeu em ${url}`)
}

const tempo = (ms) => `${Math.floor(ms / 60_000)}min${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}`

async function suite() {
  if (!roteiros.length) throw new Error('nenhum roteiro com esse nome')
  if (process.argv.includes('--lista')) return console.log(roteiros.join('\n')), 0
  const pasta = opcao('saida') ? resolve(opcao('saida')) : mkdtempSync(join(tmpdir(), 'heild-suite-'))
  mkdirSync(pasta, { recursive: true })
  console.log(`Registros e capturas em ${pasta}`)

  const dist = join(pasta, 'dist')
  if (await rodar([vite, 'build', '--outDir', dist, '--emptyOutDir'], join(pasta, 'build.log')).fim) throw new Error(`o app não montou: ${join(pasta, 'build.log')}`)
  const [porta, portaDev] = [await portaLivre(), await portaLivre()]
  const endereco = (n) => `http://localhost:${n}/`
  const preview = rodar([vite, 'preview', '--outDir', dist, '--port', String(porta), '--strictPort'], join(pasta, 'preview.log'))
  const dev = rodar([vite, '--port', String(portaDev), '--strictPort'], join(pasta, 'dev.log'))
  await noAr(endereco(porta), preview)
  await noAr(endereco(portaDev), dev)

  const tudoNoDev = process.argv.includes('--dev')
  const falhas = []
  for (const [i, r] of roteiros.entries()) {
    const capturas = join(pasta, r)
    mkdirSync(capturas, { recursive: true })
    const registro = join(pasta, `${r}.log`)
    const inicio = Date.now()
    const p = rodar(['--require', join(__dirname, 'lib/vigia-console.cjs'), join(__dirname, `${r}.cjs`), ...(SEM_PASTA.includes(r) ? [] : [capturas])], registro, { URL_APP: endereco(tudoNoDev || NO_DEV.includes(r) ? portaDev : porta), URL_DEV: endereco(portaDev) })
    let passou = false
    const teto = setTimeout(() => ((passou = true), encerrar(p)), (MINUTOS[r] ?? 30) * 60_000)
    const codigo = await p.fim
    clearTimeout(teto)
    const linhas = readFileSync(registro, 'utf8').split('\n')
    const acusadas = linhas.filter((l) => /^\s*(FALHA|FALHOU|✗)/.test(l))
    const certas = linhas.filter((l) => /^\s*(ok|✓)[\s:]/.test(l)).length
    // Passar sem dizer o que conferiu não é prova. (O qa-edicao conta casos, e não linha por linha.)
    const vazio = !certas && r !== 'qa-edicao'
    const certo = !codigo && !acusadas.length && !passou && !vazio
    if (!certo) falhas.push(r)
    console.log(`${certo ? 'passou' : 'FALHOU'}  ${String(i + 1).padStart(2)}/${roteiros.length}  ${r} · ${tempo(Date.now() - inicio)}${certas ? ` · conferências certas: ${certas}` : ''}${passou ? ' · passou do tempo' : ''}${vazio && !codigo ? ' · não conferiu nada' : ''}`)
    if (!certo) for (const l of (acusadas.length ? acusadas : linhas.filter(Boolean).slice(-5)).slice(0, 8)) console.log(`          ${l.trim().slice(0, 300)}`)
  }
  console.log(`\nPassaram ${roteiros.length - falhas.length} de ${roteiros.length}.${falhas.length ? ` Falharam: ${falhas.join(', ')}.` : ''}`)
  return falhas.length ? 1 : 0
}

suite().then(
  (codigo) => (encerrarTudo(), process.exit(codigo)),
  (e) => (console.error(`A suíte não rodou: ${e.message}`), encerrarTudo(), process.exit(2)),
)

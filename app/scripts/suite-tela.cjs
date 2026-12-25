// A suíte da tela inteira, nos dois modos, em faixas paralelas (BE-SYNC).
//
//   node scripts/suite-tela.cjs --modo=local                 (só o app, dados no navegador)
//   node scripts/suite-tela.cjs --modo=api                   (API + Postgres locais)
//     --faixas=3            quantos scripts por vez (padrão 3)
//     --so=s01,s08b         só estes (pelo começo do nome)
//     --repetir=3           roda cada um mais de uma vez
//     --manter              só sobe a primeira faixa e fica no ar, para rodar um script à mão (Ctrl+C encerra)
//     --saida=/tmp/suite    capturas, registros e o app construído (padrão: pasta temporária)
//
// No modo api, cada faixa tem o próprio banco (heild_tela_N), a própria API, o próprio worker e
// o próprio app, e a semente é regravada antes de cada script: uma faixa não vê o que a outra faz. Precisa do
// Postgres local no ar (`npm run pg -- iniciar`). Nada aqui fala com a nuvem.
const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const postgres = require('postgres')

const APP = path.resolve(__dirname, '..')
const SERVIDOR = path.resolve(APP, '../servidor')
const opcao = (n, padrao) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `=${padrao}`).split('=').slice(1).join('=')
const modo = opcao('modo', 'local')
const faixas = Number(opcao('faixas', 3))
const repetir = Number(opcao('repetir', 1))
const saida = path.resolve(opcao('saida', path.join(os.tmpdir(), `suite-tela-${modo}`)))
const so = opcao('so', '').split(',').filter(Boolean)
if (!['local', 'api'].includes(modo)) throw new Error('--modo=local ou --modo=api')

// Os mais longos primeiro: as faixas terminam juntas.
const TODOS = ['s08d-bpo-gestao', 's10-app-cliente', 's08a-bpo-visao', 's06-timesheet', 's08b-operacao', 's07-financeiro', 's03-painel-b', 's08-bpo', 's06b-lancamento-manual', 's09-arquivos-config', 's09b-armazenamento', 's05-crm-interna', 's04-painel-c', 's01-inicio', 's02-painel-a', 's08c-aprovacoes', 'fundacao-fumaca']
/** Só no modo api: a tela ligada ao servidor (executor, motor e Assistente) e quem fica como autor. */
const SO_API = ['api-tela-ligada', 'fila-da-tela', 'identidade-da-sessao', 'troca-de-sessao', 'api-simulacao', 'app-conta-do-cliente']
const lista = [...(modo === 'api' ? SO_API.filter((s) => fs.existsSync(path.join(__dirname, `${s}.cjs`))) : []), ...TODOS].filter((s) => !so.length || so.some((x) => s === x || s.startsWith(`${x}-`)))
const fila = Array.from({ length: repetir }, () => lista).flat()

const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' }
/** Serve o app construído (sem recarga a quente: o arquivo não muda no meio da suíte). */
function servir(pasta, porta) {
  const s = http.createServer((req, res) => {
    const alvo = path.join(pasta, decodeURIComponent(new URL(req.url, 'http://x').pathname))
    const arq = alvo.startsWith(pasta) && fs.existsSync(alvo) && fs.statSync(alvo).isFile() ? alvo : path.join(pasta, 'index.html')
    res.writeHead(200, { 'content-type': TIPOS[path.extname(arq)] ?? 'application/octet-stream' })
    fs.createReadStream(arq).pipe(res)
  })
  return new Promise((ok, falhou) => s.once('error', falhou).listen(porta, '127.0.0.1', () => ok(s)))
}
function construir(destino, env) {
  const r = spawnSync(process.execPath, [path.join(APP, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', destino, '--emptyOutDir', '--logLevel', 'error'], { cwd: APP, env: { ...process.env, ...env }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`o app não construiu:\n${r.stdout}${r.stderr}`)
}
const tsx = (args, env) => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', ...args], { cwd: SERVIDOR, env: { ...process.env, ...env }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${args.join(' ')}:\n${r.stdout}${r.stderr}`)
}

/**
 * O banco da faixa guarda as migrações da rodada anterior, que pode ter sido de outro branch: uma migração renomeada ou
 * que não existe mais aqui faria o `migrar` falhar. Se o que foi aplicado não é o começo do que está na pasta, recria.
 */
async function descartarSeForDeOutroBranch(banco, urlBanco) {
  if (!/^heild_tela_\d+$/.test(banco)) throw new Error(`${banco} não é banco de faixa`)
  const pasta = fs.readdirSync(path.join(APP, 'supabase/migrations')).filter((a) => a.endsWith('.sql')).sort()
  const daFaixa = postgres(urlBanco, { max: 1, onnotice: () => {} })
  // Banco ou tabela que ainda não existe: o `migrar` cria.
  const aplicadas = await daFaixa`select nome from heild_interno.migracao`.then((l) => l.map((x) => x.nome).sort(), (e) => {
    if (e.code === '3D000' || e.code === '42P01' || e.code === '3F000') return []
    throw e
  })
  await daFaixa.end()
  const estranha = aplicadas.find((nome, i) => nome !== pasta[i])
  if (!estranha) return
  const raiz = postgres(urlBanco.replace(/[^/]+$/, 'postgres'), { max: 1, onnotice: () => {} })
  await raiz.unsafe(`drop database "${banco}" with (force)`)
  await raiz.end()
  console.log(`${banco} recriado: ${estranha} não segue a ordem das migrações daqui`)
}

const filhos = new Set()
const encerrar = () => filhos.forEach((f) => f.kill('SIGTERM'))
process.on('exit', encerrar)
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(1))

/** Sobe um processo do servidor e espera ele dizer que está pronto. */
async function subir(arquivo, log, env, pronto) {
  const fd = fs.openSync(log, 'w')
  const filho = spawn(process.execPath, ['--import', 'tsx', path.resolve(APP, '..', arquivo)], { cwd: SERVIDOR, env: { ...process.env, ...env }, stdio: ['ignore', fd, fd] })
  filhos.add(filho)
  for (let t = 0; t < 150; t++) {
    if (await pronto(fs.readFileSync(log, 'utf8'))) return
    if (filho.exitCode !== null) break
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`${arquivo} não subiu: ver ${log}`)
}

async function prepararFaixa(i) {
  const porta = 6200 + i
  const pasta = path.join(saida, `app-${i}`)
  const url = `http://127.0.0.1:${porta}/`
  if (modo === 'local') {
    if (i === 0) construir(path.join(saida, 'app-0'), { VITE_HEILD_BANCO: 'local' })
    await servir(path.join(saida, 'app-0'), porta)
    return { i, env: { URL_APP: url }, antes: async () => {} }
  }
  const portaApi = 8800 + i
  const api = `http://127.0.0.1:${portaApi}`
  // O robô faz num minuto o que uma pessoa faz em vinte: o limite de taxa sobe aqui (o 429 tem teste próprio na api-tela-ligada).
  const env = { HEILD_PG_BANCO: `heild_tela_${i}`, HEILD_API_PORTA: String(portaApi), HEILD_ORIGENS: `http://127.0.0.1:${porta},http://127.0.0.1:${porta + 50}`, HEILD_LOGS: 'warn', HEILD_LIMITE_EQUIPE: process.env.HEILD_LIMITE_EQUIPE ?? '1200', HEILD_LIMITE_CLIENTE: process.env.HEILD_LIMITE_CLIENTE ?? '1200', HEILD_LIMITE_LOGIN: process.env.HEILD_LIMITE_LOGIN ?? '600' }
  // O worker dos integrantes é o dono do esquema da fila (IMPLEMENTACAO, B2): sobe antes da API.
  // O operário dele é simulado (api-tela-apoio.ts): nenhum teste chama modelo.
  const urlBanco = `postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? 54329}/heild_tela_${i}`
  await descartarSeForDeOutroBranch(`heild_tela_${i}`, urlBanco)
  tsx(['src/banco/migrar.ts'], env)
  await subir('app/scripts/api-tela-apoio.ts', path.join(saida, `worker-${i}.log`), { ...env, DATABASE_URL: urlBanco }, (log) => log.includes('no ar'))
  // O id é de uma extensão que não existe: a tela de vínculo só entrega o código a quem está na lista.
  construir(pasta, { VITE_HEILD_BANCO: 'api', VITE_HEILD_API_URL: api, VITE_HEILD_EXTENSAO_IDS: 'a'.repeat(32) })
  await servir(pasta, porta)
  await subir('servidor/src/servidor.ts', path.join(saida, `api-${i}.log`), env, () => fetch(`${api}/v1/saude`).then((r) => r.ok, () => false))
  return { i, env: { URL_APP: url, PORTA_APP_DEV: String(porta + 50), URL_API: api, URL_BANCO: urlBanco }, antes: async (script) => (tsx(['src/banco/semear.ts'], env), SO_API.includes(script) && tsx([path.join(__dirname, 'api-tela-apoio.ts'), 'preparar'], { ...env, DATABASE_URL: urlBanco })) }
}

function rodar(script, faixa, vez) {
  return new Promise((ok) => {
    const nome = `${script}${repetir > 1 ? `-${vez}` : ''}`
    const pasta = path.join(saida, nome)
    fs.mkdirSync(pasta, { recursive: true })
    const inicio = Date.now()
    const f = spawn(process.execPath, [path.join(__dirname, `${script}.cjs`), pasta], { cwd: APP, env: { ...process.env, ...faixa.env } })
    let texto = ''
    f.stdout.on('data', (d) => (texto += d))
    f.stderr.on('data', (d) => (texto += d))
    f.on('close', (codigo) => {
      fs.writeFileSync(path.join(saida, `${nome}.log`), texto)
      const oks = (texto.match(/^ok\s/gm) ?? []).length
      const falhas = texto.split('\n').filter((l) => l.startsWith('FALHA '))
      ok({ script, oks, falhas, codigo, seg: Math.round((Date.now() - inicio) / 1000), fim: codigo && !falhas.length ? texto.trim().split('\n').slice(-6).join('\n') : '' })
    })
  })
}

;(async () => {
  fs.mkdirSync(saida, { recursive: true })
  const inicio = Date.now()
  if (process.argv.includes('--manter')) {
    const faixa = await prepararFaixa(0)
    await faixa.antes(SO_API[0])
    console.log(`no ar; rode com: ${Object.entries(faixa.env).map(([k, v]) => `${k}=${v}`).join(' ')} node scripts/<script>.cjs <pasta>`)
    return
  }
  const prontas = []
  for (let i = 0; i < Math.min(faixas, fila.length); i++) prontas.push(await prepararFaixa(i))
  console.log(`modo ${modo}, ${prontas.length} faixas, ${fila.length} rodadas; registros em ${saida}`)
  const resultados = []
  const comecou = {}
  await Promise.all(
    prontas.map(async (faixa) => {
      for (let s = fila.shift(); s; s = fila.shift()) {
        const vez = (comecou[s] = (comecou[s] ?? 0) + 1)
        // Banco que não ficou pronto é falha deste roteiro: a faixa segue, e as outras nem percebem.
        const semBanco = await faixa.antes(s).then(() => null, (e) => ({ script: s, oks: 0, falhas: [`FALHA o banco não ficou pronto: ${e.message}`], codigo: 1, seg: 0, fim: '' }))
        const r = semBanco ?? (await rodar(s, faixa, vez))
        resultados.push(r)
        console.log(`${r.falhas.length || r.codigo ? 'FALHA' : 'ok   '} ${s.padEnd(26)} ${String(r.oks).padStart(3)} ok ${r.falhas.length} falha(s) ${r.seg}s`)
        r.falhas.forEach((l) => console.log(`        ${l}`))
        if (r.fim) console.log(r.fim.replace(/^/gm, '        '))
      }
    }),
  )
  const ruins = resultados.filter((r) => r.falhas.length || r.codigo)
  console.log(`\n${resultados.length - ruins.length} de ${resultados.length} rodadas inteiras, ${resultados.reduce((n, r) => n + r.oks, 0)} checagens ok, ${Math.round((Date.now() - inicio) / 1000)}s`)
  process.exit(ruins.length ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})

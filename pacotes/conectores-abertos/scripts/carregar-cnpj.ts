/**
 * Carga dos dados abertos do CNPJ (passo de operação, fora do CI).
 *
 *   npm run cnpj -w @heild/conectores-abertos -- listar   2026-12
 *   npm run cnpj -w @heild/conectores-abertos -- baixar   2026-12 /dados/cnpj
 *   npm run cnpj -w @heild/conectores-abertos -- carregar 2026-12 /dados/cnpj [--amostra=N] [--publicar-parcial] [--recomecar]
 *
 * `carregar` usa a conexão de administração (dono do esquema) em HEILD_PG_ADMIN, com as
 * migrações já aplicadas. Atrás de proxy HTTPS, acrescente NODE_USE_ENV_PROXY=1.
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'
import { baixar, listarMes } from '../src/cnpj/baixar.ts'
import { carregar } from '../src/cnpj/carga.ts'
import { ARQUIVOS_DO_MES } from '../src/cnpj/leiaute.ts'

const argumentos = process.argv.slice(2)
const [comando, mes, raiz] = argumentos.filter((a) => !a.startsWith('--'))
const amostra = Number(argumentos.find((a) => a.startsWith('--amostra='))?.slice(10) ?? 0) || undefined
const MiB = (n: number) => `${(n / 1024 ** 2).toFixed(1)} MiB`

function uso(): never {
  console.error('Uso: listar <AAAA-MM> | baixar <AAAA-MM> <pasta> | carregar <AAAA-MM> <pasta> [--amostra=N] [--publicar-parcial] [--recomecar]')
  process.exit(2)
}
if (!mes || !/^\d{4}-\d{2}$/.test(mes)) uso()
// Uma pasta por mês: arquivos de meses diferentes têm o mesmo nome.
const pasta = raiz && path.join(raiz, mes)

if (comando === 'listar') {
  const arquivos = await listarMes(mes)
  for (const a of arquivos) console.log(`${a.nome.padEnd(24)} ${MiB(a.bytes)}`)
  console.log(`${arquivos.length} arquivos, ${MiB(arquivos.reduce((s, a) => s + a.bytes, 0))}`)
} else if (comando === 'baixar' && pasta) {
  mkdirSync(pasta, { recursive: true })
  for (const a of (await listarMes(mes)).filter((x) => ARQUIVOS_DO_MES.includes(x.nome))) {
    console.log(`${a.nome} (${MiB(a.bytes)})`)
    await baixar(mes, a, pasta)
  }
} else if (comando === 'carregar' && pasta && existsSync(pasta)) {
  const url = process.env.HEILD_PG_ADMIN
  if (!url) {
    console.error('Defina HEILD_PG_ADMIN com a conexão de administração do banco.')
    process.exit(2)
  }
  const sql = postgres(url, { max: 2, onnotice: () => {} })
  try {
    const arquivos = readdirSync(pasta)
      .filter((n) => ARQUIVOS_DO_MES.includes(n))
      .map((n) => path.join(pasta, n))
    const r = await carregar(sql, { mes, arquivos, amostra, publicarParcial: argumentos.includes('--publicar-parcial'), recomecar: argumentos.includes('--recomecar'), dizer: (m) => console.log(m) })
    console.log(`índices e troca: ${r.indices_ms} ms; publicada: ${r.publicada ? 'sim' : 'não'}`)
  } finally {
    await sql.end()
  }
} else uso()

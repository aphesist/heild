/**
 * O ensaio real da F4: compara um mês de um cliente com o que o portal do órgão mostra.
 *
 *   npm run ensaio -w @heild/notas -- --escritorio ID --cliente ID --competencia 2026-11 --portal PASTA [--modelos nfe,cte,nfse]
 *
 * PASTA tem o que a pessoa baixou do portal: os XML, ou uma lista (CSV, TXT) com as chaves. O roteiro
 * inteiro está em docs/backend/entregas/BE-E4A.md. Só lê: não chama órgão nem muda o banco.
 * Sai com 0 se tudo confere, 1 se há diferença e 2 se faltou informação.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { comEscritorio, conectar } from '@heild/processos'
import { conferirComPortal, lerDoPortal, type Modelo } from '../src/index.ts'

const { values: v } = parseArgs({ options: { escritorio: { type: 'string' }, cliente: { type: 'string' }, competencia: { type: 'string' }, portal: { type: 'string' }, modelos: { type: 'string', default: 'nfe,cte,nfse' } } })
const modelos = v.modelos.split(',') as Modelo[]
if (!v.escritorio || !v.cliente || !v.portal || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v.competencia ?? '') || modelos.some((m) => !['nfe', 'cte', 'nfse'].includes(m))) {
  console.error('Uso: npm run ensaio -w @heild/notas -- --escritorio ID --cliente ID --competencia AAAA-MM --portal PASTA [--modelos nfe,cte,nfse]')
  process.exit(2)
}
// O npm roda na pasta do pacote; o caminho é de onde a pessoa chamou.
const onde = path.resolve(process.env.INIT_CWD ?? '.', v.portal)
const nomes = statSync(onde).isDirectory() ? readdirSync(onde).map((n) => path.join(onde, n)) : [onde]
const { notas, ignorados } = lerDoPortal(nomes.filter((n) => statSync(n).isFile()).map((n) => ({ nome: path.basename(n), conteudo: readFileSync(n, 'utf8') })))
const sql = conectar(process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/heild', 1)
try {
  const r = await comEscritorio(sql, v.escritorio, (tx) => conferirComPortal(tx, { cliente_id: v.cliente!, competencia: v.competencia!, modelos }, notas))
  console.log(JSON.stringify({ ...r, arquivos_ignorados: ignorados }, null, 2))
  console.log(r.confere ? `Confere: ${r.iguais} notas iguais às do portal.` : r.no_portal ? 'Não confere: veja as listas acima.' : 'O arquivo do portal não trouxe nenhuma nota deste mês.')
  process.exitCode = r.confere ? 0 : r.no_portal ? 1 : 2
} finally {
  await sql.end()
}

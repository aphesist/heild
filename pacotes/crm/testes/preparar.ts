import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import postgres from 'postgres'
import { prepararBanco, urlDeTeste } from './banco-teste.ts'

/** A pasta desta rodada leva o número do processo: por ele se sabe se a rodada que a criou ainda existe. */
export const pastaDaRodada = (pid = process.pid) => path.join(tmpdir(), `heild-crm-rodada-${pid}`)
const vive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** A suíte termina com a fila de saída vazia: a mensagem que um arquivo deixa vai parar no worker do seguinte, que tem outra chave do selo. */
export async function conferirFilaVazia(url = urlDeTeste('heild_e6_teste')) {
  const sql = postgres(url, { max: 1, onnotice: () => {} })
  try {
    const l = await sql`select e.escritorio_id, e.estado, m.corpo from entrega_mensagem e join mensagem m on m.id = e.mensagem_id where e.estado in ('na_fila', 'enviando')`
    if (l.length) throw new Error(`A suíte terminou com ${l.length} mensagem(ns) na fila de saída. Feche a montagem (\`m.fechar()\`) do arquivo que as deixou: ${l.slice(0, 5).map((x) => `${x.escritorio_id} ${x.estado} "${String(x.corpo).slice(0, 60)}"`).join('; ')}`)
  } finally {
    await sql.end()
  }
}

/**
 * O banco e a pasta desta rodada da E6, com todas as migrações; apagados no fim. A rodada interrompida à
 * força não chega ao fim: a pasta que ela deixou sai no começo da seguinte.
 */
export default () => {
  for (const nome of readdirSync(tmpdir())) {
    const pid = /^heild-crm-rodada-(\d+)$/.exec(nome)?.[1]
    if (pid && !vive(Number(pid))) rmSync(path.join(tmpdir(), nome), { recursive: true, force: true })
  }
  mkdirSync(pastaDaRodada(), { recursive: true })
  const apagarBanco = prepararBanco('heild_e6_teste')
  return async () => {
    try {
      await conferirFilaVazia()
    } finally {
      rmSync(pastaDaRodada(), { recursive: true, force: true })
      apagarBanco()
    }
  }
}

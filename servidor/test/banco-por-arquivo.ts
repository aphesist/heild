import path from 'node:path'
import postgres from 'postgres'
import { expect } from 'vitest'

/**
 * Um banco por arquivo de teste, copiado do que o `preparar.ts` migrou e semeou. Roda antes de o
 * arquivo importar qualquer coisa do servidor, então a configuração já nasce apontando para ele:
 * conta, lote, trabalho na fila e cadeia de um arquivo não existem para o outro, em nenhuma ordem.
 *
 * Contra um projeto remoto não há como copiar o banco: os arquivos que rodam lá dividem o mesmo.
 */
if (!process.env.HEILD_TESTE_URL_ADMIN) {
  const modelo = process.env.HEILD_TESTE_BANCO!
  const arquivo = path.basename(expect.getState().testPath!).replace(/\.test\.ts$/, '').replace(/[^a-z0-9]+/gi, '_').toLowerCase()
  const banco = `${modelo}__${arquivo}`
  const adm = postgres(`postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? '54329'}/postgres`, { onnotice: () => {}, max: 1 })
  // Só existe se o próprio arquivo já rodou nesta rodada: o nome começa pelo do banco que ela criou.
  await adm.unsafe(`drop database if exists "${banco}" with (force)`)
  await adm.unsafe(`create database "${banco}" template "${modelo}"`)
  await adm.end()
  process.env.HEILD_PG_BANCO = banco
}

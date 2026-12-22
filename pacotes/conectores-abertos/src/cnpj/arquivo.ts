import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { pipeline, Readable } from 'node:stream'
import { crc32, createInflateRaw } from 'node:zlib'

/**
 * Lê o CSV de dentro do zip em fluxo, sem descompactar em disco. Os zips da Receita têm uma
 * entrada só; o cabeçalho local diz onde ela começa. No fim, confere o CRC (um arquivo cortado
 * ou corrompido não é publicado), a não ser na amostra, que é cortada de propósito.
 */
export async function* conteudoDoZip(caminho: string, o: { cortado?: boolean } = {}): AsyncGenerator<Buffer> {
  const h = await open(caminho)
  const cab = Buffer.alloc(30)
  try {
    await h.read(cab, 0, 30, 0)
  } finally {
    await h.close()
  }
  if (cab.readUInt32LE(0) !== 0x04034b50 || cab.readUInt16LE(8) !== 8) throw new Error(`${caminho}: não é um zip comprimido com deflate.`)
  const semCrc = (cab.readUInt16LE(6) & 8) !== 0
  const esperado = cab.readUInt32LE(14)
  const inicio = 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28)
  // Na amostra, o fluxo termina no meio: Z_SYNC_FLUSH entrega o que der sem reclamar.
  const inflar = createInflateRaw(o.cortado ? { finishFlush: 2 } : {})
  const saida = pipeline(createReadStream(caminho, { start: inicio }) as Readable, inflar, () => {})
  let crc = 0
  for await (const x of saida as AsyncIterable<Buffer>) {
    crc = crc32(x, crc)
    yield x
  }
  if (!o.cortado && !semCrc && crc !== esperado) throw new Error(`${caminho}: CRC não confere (arquivo incompleto ou corrompido).`)
}

/**
 * CSV `;` com aspas, em ISO-8859-1, linha a linha e sem carregar o arquivo. Tolerante ao que a
 * Receita publica: aspas sem escape no meio do campo, `;` e quebra de linha dentro das aspas.
 * A última linha sem quebra no fim só sai quando `completo` (na amostra ela é pedaço).
 */
export async function* registros(pedacos: AsyncIterable<Buffer>, completo = true): AsyncGenerator<string[]> {
  let campos: string[] = []
  let campo = ''
  // 0: começo de campo; 1: sem aspas; 2: dentro de aspas; 3: viu uma aspa dentro de aspas.
  let estado = 0
  for await (const p of pedacos) {
    const s = p.toString('latin1')
    for (let i = 0; i < s.length; i++) {
      const c = s[i]!
      if (estado === 2) {
        const j = s.indexOf('"', i)
        if (j < 0) {
          campo += s.slice(i)
          break
        }
        campo += s.slice(i, j)
        i = j
        estado = 3
        continue
      }
      if (estado === 3) {
        if (c === '"') {
          campo += '"'
          estado = 2
          continue
        }
        if (c !== ';' && c !== '\n' && c !== '\r') {
          // Aspa solta no meio do texto: faz parte dele.
          campo += `"${c}`
          estado = 2
          continue
        }
        estado = 1
      }
      if (c === ';') {
        campos.push(campo)
        campo = ''
        estado = 0
      } else if (c === '\n') {
        campos.push(campo)
        yield campos
        campos = []
        campo = ''
        estado = 0
      } else if (c === '"' && estado === 0) estado = 2
      else if (c !== '\r') {
        campo += c
        estado = 1
      }
    }
  }
  if (completo && (campos.length || campo)) yield [...campos, campo]
}

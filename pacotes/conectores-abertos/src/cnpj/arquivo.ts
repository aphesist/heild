import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { pipeline, Readable } from 'node:stream'
import { crc32, createInflateRaw } from 'node:zlib'

/**
 * O CRC da entrada como está no diretório central (no fim do zip). É ele que vale: com
 * descritor de dados (bit 3) o cabeçalho local vem zerado. `null` quando o zip está cortado.
 */
export async function crcDoZip(caminho: string): Promise<number | null> {
  const h = await open(caminho)
  try {
    const tamanho = (await h.stat()).size
    const ler = async (posicao: number, n: number) => {
      const b = Buffer.alloc(n)
      await h.read(b, 0, n, posicao)
      return b
    }
    const rabo = await ler(Math.max(0, tamanho - 65_557), Math.min(tamanho, 65_557))
    const fim = rabo.lastIndexOf('PK\u0005\u0006', undefined, 'latin1')
    if (fim < 0 || fim + 22 > rabo.length) return null
    let inicio = rabo.readUInt32LE(fim + 16)
    if (inicio === 0xffffffff) {
      // Zip64: o localizador fica logo antes do fim.
      const loc = rabo.lastIndexOf('PK\u0006\u0007', fim, 'latin1')
      if (loc < 0) return null
      const fim64 = await ler(Number(rabo.readBigUInt64LE(loc + 8)), 56)
      inicio = Number(fim64.readBigUInt64LE(48))
    }
    if (inicio + 46 > tamanho) return null
    const entrada = await ler(inicio, 46)
    return entrada.readUInt32LE(0) === 0x02014b50 ? entrada.readUInt32LE(16) : null
  } finally {
    await h.close()
  }
}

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
  const esperado = o.cortado ? null : await crcDoZip(caminho)
  if (!o.cortado && esperado === null) throw new Error(`${caminho}: zip sem diretório central (arquivo incompleto).`)
  const inicio = 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28)
  // Na amostra, o fluxo termina no meio: Z_SYNC_FLUSH entrega o que der sem reclamar.
  const inflar = createInflateRaw(o.cortado ? { finishFlush: 2 } : {})
  const saida = pipeline(createReadStream(caminho, { start: inicio }) as Readable, inflar, () => {})
  let crc = 0
  for await (const x of saida as AsyncIterable<Buffer>) {
    crc = crc32(x, crc)
    yield x
  }
  if (!o.cortado && crc !== esperado) throw new Error(`${caminho}: CRC não confere (arquivo incompleto ou corrompido).`)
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

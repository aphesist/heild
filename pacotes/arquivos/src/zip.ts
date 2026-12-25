import { crc32, deflateRawSync } from 'node:zlib'

/** Zip simples (deflate, nomes em UTF-8, sem Zip64): o pacote do mês cabe folgado nos limites dele. */
export function criarZip(arquivos: { nome: string; bytes: Uint8Array; em: Date }[]): Uint8Array {
  if (arquivos.length > 60_000) throw new Error('Arquivos demais para um zip.')
  const partes: Buffer[] = []
  const central: Buffer[] = []
  let posicao = 0
  for (const a of arquivos) {
    const nome = Buffer.from(a.nome, 'utf8')
    const comprimido = deflateRawSync(a.bytes)
    const usa = comprimido.length < a.bytes.length
    const corpo = usa ? comprimido : Buffer.from(a.bytes)
    const ano = Math.max(1980, a.em.getUTCFullYear())
    const comum = Buffer.alloc(26)
    comum.writeUInt16LE(20, 0)
    comum.writeUInt16LE(0x0800, 2)
    comum.writeUInt16LE(usa ? 8 : 0, 4)
    comum.writeUInt16LE((a.em.getUTCHours() << 11) | (a.em.getUTCMinutes() << 5) | (a.em.getUTCSeconds() >> 1), 6)
    comum.writeUInt16LE(((ano - 1980) << 9) | ((a.em.getUTCMonth() + 1) << 5) | a.em.getUTCDate(), 8)
    comum.writeUInt32LE(crc32(a.bytes), 10)
    comum.writeUInt32LE(corpo.length, 14)
    comum.writeUInt32LE(a.bytes.length, 18)
    comum.writeUInt16LE(nome.length, 22)
    partes.push(Buffer.from([0x50, 0x4b, 3, 4]), comum, nome, corpo)
    const resto = Buffer.alloc(14)
    resto.writeUInt32LE(posicao, 10)
    central.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), comum, resto, nome)
    posicao += 4 + 26 + nome.length + corpo.length
  }
  const indice = Buffer.concat(central)
  const fim = Buffer.alloc(22)
  fim.writeUInt32LE(0x06054b50, 0)
  fim.writeUInt16LE(arquivos.length, 8)
  fim.writeUInt16LE(arquivos.length, 10)
  fim.writeUInt32LE(indice.length, 12)
  fim.writeUInt32LE(posicao, 16)
  return Buffer.concat([...partes, indice, fim])
}

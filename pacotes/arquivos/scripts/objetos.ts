/**
 * O armazenamento de objetos do desenvolvimento, no lugar do S3: URL pré-assinada, validade, tamanho,
 * tipo e checksum. Uso: npm run objetos -w @heild/arquivos (porta 8790; os arquivos ficam em .heild/objetos).
 */
import path from 'node:path'
import { iniciarObjetosLocais, pastaLocal, regrasDeCors } from '../src/index.ts'

const l = await iniciarObjetosLocais({ pasta: path.join(pastaLocal(), 'objetos'), porta: Number(process.env.HEILD_OBJETOS_PORTA ?? 8790), cors: regrasDeCors() })
console.log(`Objetos locais em ${l.url}`)
for (const sinal of ['SIGTERM', 'SIGINT'] as const) process.once(sinal, () => void l.parar().finally(() => process.exit(0)))

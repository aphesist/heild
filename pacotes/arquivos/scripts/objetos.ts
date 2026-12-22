/**
 * O armazenamento de objetos do desenvolvimento, no lugar do S3: URL pré-assinada, validade, tamanho,
 * tipo e checksum. Uso: npm run objetos -w @heild/arquivos (porta 8790; os arquivos ficam em .heild/objetos).
 */
import path from 'node:path'
import { iniciarObjetosLocais, pastaLocal } from '../src/index.ts'

const l = await iniciarObjetosLocais({ pasta: path.join(pastaLocal(), 'objetos'), porta: Number(process.env.HEILD_OBJETOS_PORTA ?? 8790), origens: (process.env.HEILD_ORIGENS ?? 'http://localhost:6100,http://127.0.0.1:6100,http://localhost:5173').split(',') })
console.log(`Objetos locais em ${l.url}`)
for (const sinal of ['SIGTERM', 'SIGINT'] as const) process.once(sinal, () => void l.parar().finally(() => process.exit(0)))

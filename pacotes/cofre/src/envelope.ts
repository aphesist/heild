import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { ContextoCifra, Kms } from './kms.ts'

/**
 * Cifra em envelope: cada credencial tem a própria chave de dados (AES-256-GCM), que só o KMS abre.
 * O pacote guarda versão, chave usada, chave de dados cifrada, iv, etiqueta e o conteúdo.
 */
const Pacote = z.object({ v: z.literal(1), chave: z.string(), dek: z.base64(), iv: z.base64(), tag: z.base64(), dados: z.base64() }).strict()

const aad = (chave: string, c: ContextoCifra) => Buffer.from(JSON.stringify(['heild-cofre', 1, chave, c.escritorio_id, c.credencial_id]))

export async function cifrar(kms: Kms, contexto: ContextoCifra, claro: Buffer): Promise<Buffer> {
  const chave = await kms.garantirChave(contexto.escritorio_id)
  const dek = await kms.gerarChaveDeDados(chave, contexto)
  try {
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', dek.clara, iv).setAAD(aad(chave, contexto))
    const dados = Buffer.concat([c.update(claro), c.final()])
    return Buffer.from(JSON.stringify({ v: 1, chave, dek: dek.cifrada.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), dados: dados.toString('base64') } satisfies z.infer<typeof Pacote>))
  } finally {
    dek.clara.fill(0)
  }
}

export async function decifrar(kms: Kms, contexto: ContextoCifra, pacote: Buffer): Promise<Buffer> {
  const p = Pacote.parse(JSON.parse(pacote.toString('utf8')))
  const dek = await kms.decifrarChaveDeDados(p.chave, Buffer.from(p.dek, 'base64'), contexto)
  try {
    const d = createDecipheriv('aes-256-gcm', dek, Buffer.from(p.iv, 'base64')).setAAD(aad(p.chave, contexto))
    d.setAuthTag(Buffer.from(p.tag, 'base64'))
    return Buffer.concat([d.update(Buffer.from(p.dados, 'base64')), d.final()])
  } finally {
    dek.fill(0)
  }
}

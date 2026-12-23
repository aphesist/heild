import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { GuardaPasta, GuardaS3, KmsAws, KmsLocal, type GuardaCifrado, type Kms } from '@heild/cofre'

/**
 * Onde o cofre guarda, pela configuração. Na nuvem: AWS KMS e S3 (`HEILD_COFRE_BUCKET` e
 * `HEILD_AMBIENTE`), com as credenciais do papel da máquina. Sem bucket, a pasta e a chave de
 * desenvolvimento, e só com o banco nesta máquina: segredo real nunca é cifrado com chave local.
 */
export function guardaDoAmbiente(env: NodeJS.ProcessEnv, urlBanco: string): { kms: Kms; guarda: GuardaCifrado } {
  if (env.HEILD_COFRE_BUCKET) {
    if (!env.HEILD_AMBIENTE) throw new Error('Defina HEILD_AMBIENTE (homologacao ou producao): ele entra no nome da chave de cada escritório.')
    const regiao = env.HEILD_COFRE_REGIAO ?? 'sa-east-1'
    return { kms: new KmsAws({ ambiente: env.HEILD_AMBIENTE, regiao }), guarda: new GuardaS3({ bucket: env.HEILD_COFRE_BUCKET, regiao }) }
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(urlBanco).hostname) || env.HEILD_AMBIENTE) throw new Error('Fora da máquina de desenvolvimento o cofre só sobe com o KMS e o bucket (HEILD_COFRE_BUCKET e HEILD_AMBIENTE).')
  const pasta = env.HEILD_COFRE_PASTA ?? path.resolve(import.meta.dirname, '../../.cofre-local')
  const chave = path.join(pasta, 'mestra-de-desenvolvimento')
  if (!existsSync(chave)) {
    mkdirSync(pasta, { recursive: true, mode: 0o700 })
    writeFileSync(chave, randomBytes(32), { mode: 0o600 })
  }
  return { kms: new KmsLocal(readFileSync(chave)), guarda: new GuardaPasta(pasta) }
}

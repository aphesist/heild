import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { autoridadesDoAmbiente, GuardaPasta, GuardaS3, KmsAws, KmsLocal, type GuardaCifrado, type Kms } from '@heild/cofre'

export type PapelCofre = 'deposito' | 'uso' | 'os_dois'

/** A máquina de desenvolvimento, dita com todas as letras: sem `HEILD_COFRE_LOCAL=1` nada cai na chave local. */
const local = (env: NodeJS.ProcessEnv, urlBanco: string) =>
  env.HEILD_COFRE_LOCAL === '1' && env.NODE_ENV !== 'production' && !env.HEILD_AMBIENTE && !env.HEILD_COFRE_BUCKET && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(urlBanco).hostname)

/**
 * Onde o cofre guarda, pela configuração. Na nuvem: AWS KMS e S3 (`HEILD_COFRE_BUCKET` e
 * `HEILD_AMBIENTE`), com as credenciais do papel da máquina. A pasta e a chave de desenvolvimento só
 * com `HEILD_COFRE_LOCAL=1` e o banco nesta máquina: segredo real nunca é cifrado com chave local.
 */
export function guardaDoAmbiente(env: NodeJS.ProcessEnv, urlBanco: string): { kms: Kms; guarda: GuardaCifrado } {
  if (env.HEILD_COFRE_BUCKET) {
    if (!env.HEILD_AMBIENTE) throw new Error('Defina HEILD_AMBIENTE (homologacao ou producao): ele entra no nome da chave de cada escritório.')
    const regiao = env.HEILD_COFRE_REGIAO ?? 'sa-east-1'
    return { kms: new KmsAws({ ambiente: env.HEILD_AMBIENTE, regiao }), guarda: new GuardaS3({ bucket: env.HEILD_COFRE_BUCKET, regiao }) }
  }
  if (!local(env, urlBanco)) throw new Error('O cofre só sobe com o KMS e o bucket (HEILD_COFRE_BUCKET e HEILD_AMBIENTE). Na máquina de desenvolvimento, com o banco local, use HEILD_COFRE_LOCAL=1.')
  const pasta = env.HEILD_COFRE_PASTA ?? path.resolve(import.meta.dirname, '../../.cofre-local')
  const chave = path.join(pasta, 'mestra-de-desenvolvimento')
  if (!existsSync(chave)) {
    mkdirSync(pasta, { recursive: true, mode: 0o700 })
    writeFileSync(chave, randomBytes(32), { mode: 0o600 })
  }
  return { kms: new KmsLocal(readFileSync(chave)), guarda: new GuardaPasta(pasta) }
}

/**
 * Qual metade este processo é. Quem recebe arquivo de fora e quem usa a chave são processos
 * separados, cada um com o seu papel na nuvem; juntos, só na máquina de desenvolvimento.
 */
export function papelDoAmbiente(env: NodeJS.ProcessEnv, urlBanco: string): PapelCofre {
  const papel = env.HEILD_COFRE_PAPEL
  if (papel === 'deposito' || papel === 'uso') return papel
  if (papel) throw new Error('HEILD_COFRE_PAPEL é deposito ou uso.')
  if (!local(env, urlBanco)) throw new Error('Defina HEILD_COFRE_PAPEL (deposito ou uso): fora do desenvolvimento são dois processos, com permissões diferentes.')
  return 'os_dois'
}

/** A lista que decide se um certificado é da ICP-Brasil. Obrigatória para receber fora do desenvolvimento. */
export function autoridadesDoCofre(env: NodeJS.ProcessEnv, urlBanco: string, papel: PapelCofre): string[] | 'dispensada' {
  const lista = autoridadesDoAmbiente(env)
  if (lista) return lista
  // Quem só usa não recebe certificado: não tem o que conferir.
  if (papel === 'uso' || local(env, urlBanco)) return 'dispensada'
  throw new Error('Defina HEILD_ICP_CADEIA (arquivo PEM com as autoridades da ICP-Brasil): sem ela o cofre aceitaria certificado de qualquer um.')
}

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Sql } from '@heild/processos'
import { autoridadesDoAmbiente, GuardaPasta, GuardaS3, KmsAws, KmsLocal, type GuardaCifrado, type Kms } from '@heild/cofre'

export type PapelCofre = 'deposito' | 'uso' | 'os_dois'

/** A máquina de desenvolvimento, dita com todas as letras: sem `HEILD_COFRE_LOCAL=1` nada cai na chave local. */
export const desenvolvimento = (env: NodeJS.ProcessEnv, urlBanco: string) =>
  env.HEILD_COFRE_LOCAL === '1' && !/^prod/i.test(env.NODE_ENV ?? '') && !env.HEILD_AMBIENTE && !env.HEILD_COFRE_BUCKET && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(urlBanco).hostname)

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
  if (!desenvolvimento(env, urlBanco)) throw new Error('O cofre só sobe com o KMS e o bucket (HEILD_COFRE_BUCKET e HEILD_AMBIENTE). Na máquina de desenvolvimento, com o banco local, use HEILD_COFRE_LOCAL=1.')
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
  if (!desenvolvimento(env, urlBanco)) throw new Error('Defina HEILD_COFRE_PAPEL (deposito ou uso): fora do desenvolvimento são dois processos, com permissões diferentes.')
  return 'os_dois'
}

/**
 * A demonstração aceita token assinado com o segredo de desenvolvimento, que está no repositório. Com a
 * chave de verdade por trás, qualquer um mandaria certificado em nome de qualquer escritório.
 */
export function conferirDemonstracao(env: NodeJS.ProcessEnv, papel: PapelCofre, demonstracao: boolean) {
  if (papel !== 'uso' && env.HEILD_COFRE_BUCKET && demonstracao) throw new Error('O depósito com o KMS de verdade não sobe com a demonstração ligada. Defina HEILD_DEMONSTRACAO=0.')
}

/**
 * Os papéis da Data API não podem ter direito nenhum nas tabelas do cofre, das notas e dos conectores
 * (`service_role` passa por cima da RLS). A migração tira; se algo devolver (uma restauração, um
 * `grant` no painel), o cofre não sobe.
 */
export async function conferirBancoFechado(sql: Sql) {
  const abertas = await sql`
    select t.tabela, r.papel from unnest(${TABELAS_FECHADAS as unknown as string[]}::text[]) t(tabela) cross join unnest(array['anon', 'authenticated', 'service_role']) r(papel)
    where to_regrole(r.papel) is not null and has_table_privilege(to_regrole(r.papel)::oid, to_regclass('public.' || t.tabela)::oid, 'select, insert, update, delete')`
  if (abertas.length) throw new Error(`A Data API tem direito em ${[...new Set(abertas.map((l) => l.tabela as string))].join(', ')}. Tire o direito de anon, authenticated e service_role antes de subir o cofre.`)
}

/** As tabelas que só os processos da Heild alcançam (migração 20261223120000_e4a). */
export const TABELAS_FECHADAS = ['credencial', 'credencial_uso', 'conector', 'conexao', 'conexao_cursor', 'conexao_lacuna', 'conexao_execucao', 'conexao_item', 'conexao_cache', 'conexao_ritmo', 'conexao_consumo', 'conector_teto', 'conector_cache_global', 'conector_ritmo_global', 'nota', 'nota_evento'] as const

/** A lista que decide se um certificado é da ICP-Brasil. Obrigatória para receber fora do desenvolvimento. */
export function autoridadesDoCofre(env: NodeJS.ProcessEnv, urlBanco: string, papel: PapelCofre): string[] | 'dispensada' {
  const lista = autoridadesDoAmbiente(env)
  if (lista) return lista
  // Quem só usa não recebe certificado: não tem o que conferir.
  if (papel === 'uso' || desenvolvimento(env, urlBanco)) return 'dispensada'
  throw new Error('Defina HEILD_ICP_CADEIA (arquivo PEM com as autoridades da ICP-Brasil): sem ela o cofre aceitaria certificado de qualquer um.')
}

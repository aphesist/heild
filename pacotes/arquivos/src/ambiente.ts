import type { Sql } from '@heild/processos'
import type { PgBoss } from 'pg-boss'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PortaEventos } from '@heild/processos'
import { ligarPastaLocal } from './armazenamento/pasta-local.ts'
import { emailLocal, emailSes, type EnvioEmail } from './email/envio.ts'
import type { ArmazenamentoObjetos } from './objetos/contrato.ts'
import { credenciaisDaAws } from './objetos/credenciais.ts'
import { armazenamentoS3 } from './objetos/s3.ts'
import { segredoDosLinks } from './segredo.ts'
import { leitorPython, leitorRemoto, type Leitor } from './trabalhador/leitor.ts'

/** O que a E2 usa de fora. Tudo escolhido por configuração; nada de nuvem por padrão. */
export interface Recursos {
  objetos: ArmazenamentoObjetos
  email: EnvioEmail
  leitor: Leitor
  /** Endereço do app do cliente: os links dos e-mails apontam para ele. */
  url_app: string
}
export interface Base extends Recursos {
  sql: Sql
  boss: PgBoss
  eventos: PortaEventos
}

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
/** Pasta de dados do desenvolvimento (fora do git). */
export const pastaLocal = (env: NodeJS.ProcessEnv = process.env) => env.HEILD_PASTA_DADOS ?? path.join(raiz, '.heild')

const exigir = (env: NodeJS.ProcessEnv, nome: string) => {
  const v = env[nome]
  if (!v) throw new Error(`Defina ${nome}.`)
  return v
}

export const urlDoApp = (env: NodeJS.ProcessEnv = process.env) => (env.HEILD_URL_APP ?? 'http://localhost:5173').replace(/\/$/, '')

/**
 * Lê o ambiente:
 *  - `HEILD_OBJETOS=s3` (HEILD_OBJETOS_BUCKET, HEILD_AWS_REGIAO, HEILD_OBJETOS_KMS_ALIAS) ou `local`
 *    (o servidor de `npm run objetos -w @heild/arquivos`, em HEILD_OBJETOS_URL);
 *  - `HEILD_EMAIL=ses` (HEILD_EMAIL_REMETENTE, HEILD_EMAIL_CONJUNTO) ou `local` (pasta);
 *  - `HEILD_LEITOR_URL`: o serviço de leitura de documentos (obrigatório em produção). Sem ela, o
 *    Python roda como processo filho isolado, só no desenvolvimento;
 *  - `HEILD_URL_APP`: endereço do app do cliente nos e-mails (em produção, obrigatório e https);
 *  - `HEILD_PASTA_LOCAL_BASE`: liga o conector de pasta local, só fora da produção.
 */
export function recursosDoAmbiente(env: NodeJS.ProcessEnv = process.env): Recursos {
  const producao = (env.HEILD_DEMONSTRACAO ?? '1') !== '1'
  const regiao = env.HEILD_AWS_REGIAO ?? 'sa-east-1'
  const tipoObjetos = env.HEILD_OBJETOS ?? 'local'
  const tipoEmail = env.HEILD_EMAIL ?? 'local'
  if (producao && (tipoObjetos === 'local' || tipoEmail === 'local' || env.HEILD_PASTA_LOCAL_BASE)) {
    throw new Error('Os adaptadores locais (objetos, e-mail e pasta) são só do desenvolvimento: defina HEILD_OBJETOS=s3 e HEILD_EMAIL=ses e tire HEILD_PASTA_LOCAL_BASE.')
  }
  if (producao) {
    // Os e-mails levam token: nunca por http nem para o endereço de desenvolvimento.
    if (!URL.canParse(exigir(env, 'HEILD_URL_APP')) || new URL(env.HEILD_URL_APP!).protocol !== 'https:') throw new Error('HEILD_URL_APP precisa ser um endereço https em produção.')
    exigir(env, 'HEILD_LEITOR_URL')
  }
  // Falta de segredo aparece na partida, não no primeiro convite.
  segredoDosLinks(env)
  if (env.HEILD_PASTA_LOCAL_BASE) ligarPastaLocal(path.resolve(env.HEILD_PASTA_LOCAL_BASE))
  return {
    objetos:
      tipoObjetos === 's3'
        ? armazenamentoS3({ bucket: exigir(env, 'HEILD_OBJETOS_BUCKET'), regiao, credenciais: credenciaisDaAws(env), kms_alias: env.HEILD_OBJETOS_KMS_ALIAS })
        : armazenamentoS3({ bucket: 'heild-local', regiao: 'sa-east-1', endereco: env.HEILD_OBJETOS_URL ?? 'http://127.0.0.1:8790', credenciais: async () => ({ chave: 'heild-local', segredo: 'segredo-local-dos-objetos' }) }),
    email: tipoEmail === 'ses' ? emailSes({ regiao, remetente: exigir(env, 'HEILD_EMAIL_REMETENTE'), conjunto: env.HEILD_EMAIL_CONJUNTO, credenciais: credenciaisDaAws(env) }) : emailLocal(path.join(pastaLocal(env), 'caixa-de-saida')),
    leitor: env.HEILD_LEITOR_URL ? leitorRemoto({ endereco: env.HEILD_LEITOR_URL.replace(/\/$/, '') }) : leitorPython({ python: env.HEILD_PYTHON ?? 'python3', programa: env.HEILD_LEITOR ?? path.join(raiz, 'trabalhadores/documentos/leitor.py') }),
    url_app: urlDoApp(env),
  }
}

/**
 * Sem a configuração de produção (S3, SES, segredo dos links), os documentos ficam desligados e o
 * motivo vai para o log: o resto da API e do worker sobe normalmente.
 */
export function recursosSeConfigurados(env: NodeJS.ProcessEnv = process.env): Recursos | null {
  try {
    return recursosDoAmbiente(env)
  } catch (e) {
    console.warn(`[heild] documentos e arquivos desligados: ${(e as Error).message}`)
    return null
  }
}

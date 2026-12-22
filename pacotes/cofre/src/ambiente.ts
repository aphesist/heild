import { readFileSync } from 'node:fs'
import type { UsoDoCofre } from './contrato.ts'
import { cofreAusente, CofreRemoto } from './remoto.ts'
import type { OpcoesRede } from './rede.ts'

/** O cofre deste processo, pela configuração. Sem ela, as capturas ficam paradas com aviso claro. */
export function cofreDoAmbiente(env: NodeJS.ProcessEnv = process.env): UsoDoCofre {
  if (!env.HEILD_COFRE_URL) return cofreAusente
  return new CofreRemoto({ url: env.HEILD_COFRE_URL, token: env.HEILD_COFRE_TOKEN ?? '' })
}

/** Raízes da ICP-Brasil (arquivo PEM em `HEILD_ICP_CADEIA`): somam às do Node, nunca as substituem. */
export function redeDoAmbiente(env: NodeJS.ProcessEnv = process.env): OpcoesRede {
  if (!env.HEILD_ICP_CADEIA) return {}
  const ca = readFileSync(env.HEILD_ICP_CADEIA, 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)
  if (!ca?.length) throw new Error('HEILD_ICP_CADEIA não tem nenhum certificado no formato PEM.')
  return { ca }
}

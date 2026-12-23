import { readFileSync } from 'node:fs'
import type { UsoDoCofre } from './contrato.ts'
import { cofreAusente, CofreRemoto, semCofre } from './remoto.ts'
import type { OpcoesRede } from './rede.ts'

/**
 * O cofre deste processo, pela configuração. Ausente ou mal configurado, o processo sobe do mesmo
 * jeito: só o que precisa do cofre responde com o erro e o que corrigir.
 */
export function cofreDoAmbiente(env: NodeJS.ProcessEnv = process.env): UsoDoCofre {
  if (!env.HEILD_COFRE_URL) return cofreAusente
  try {
    if (!URL.canParse(env.HEILD_COFRE_URL)) throw new Error('HEILD_COFRE_URL não é um endereço válido.')
    return new CofreRemoto({ url: env.HEILD_COFRE_URL, token: env.HEILD_COFRE_TOKEN ?? '' })
  } catch (e) {
    const motivo = `O cofre está mal configurado neste processo: ${(e as Error).message}`
    console.error(`[cofre] ${motivo}`)
    return semCofre(motivo)
  }
}

const certificadosDe = (texto: string) => texto.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []

/** As autoridades da ICP-Brasil (arquivo PEM em `HEILD_ICP_CADEIA`). `null` se a variável não existe; arquivo ruim é erro. */
export function autoridadesDoAmbiente(env: NodeJS.ProcessEnv = process.env): string[] | null {
  if (!env.HEILD_ICP_CADEIA) return null
  const ca = certificadosDe(readFileSync(env.HEILD_ICP_CADEIA, 'utf8'))
  if (!ca.length) throw new Error('HEILD_ICP_CADEIA não tem nenhum certificado no formato PEM.')
  return ca
}

/** As mesmas autoridades somam às raízes do Node na conexão com os órgãos, nunca as substituem. */
export function redeDoAmbiente(env: NodeJS.ProcessEnv = process.env): OpcoesRede {
  const ca = autoridadesDoAmbiente(env)
  return ca ? { ca } : {}
}

import type { Credenciais } from './sigv4.ts'

/**
 * De onde vêm as credenciais da AWS: as variáveis padrão ou, no ECS, o endereço de credenciais da
 * tarefa (papel do serviço, renovado sozinho). Nada de chave em arquivo.
 */
export function credenciaisDaAws(env: NodeJS.ProcessEnv = process.env, buscar: typeof fetch = fetch): () => Promise<Credenciais> {
  let guardada: { c: Credenciais; ate: number } | null = null
  let emVoo: Promise<Credenciais> | null = null
  return async () => {
    if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) return { chave: env.AWS_ACCESS_KEY_ID, segredo: env.AWS_SECRET_ACCESS_KEY, ...(env.AWS_SESSION_TOKEN ? { token: env.AWS_SESSION_TOKEN } : {}) }
    const relativo = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI
    if (!relativo) throw new Error('Sem credencial da AWS: defina AWS_ACCESS_KEY_ID e AWS_SECRET_ACCESS_KEY ou rode com um papel de tarefa do ECS.')
    if (guardada && guardada.ate - Date.now() > 5 * 60_000) return guardada.c
    emVoo ??= (async () => {
      try {
        const r = await buscar(`http://169.254.170.2${relativo}`, { signal: AbortSignal.timeout(3_000) })
        if (!r.ok) throw new Error(`O endereço de credenciais da tarefa respondeu ${r.status}.`)
        const j = (await r.json()) as { AccessKeyId: string; SecretAccessKey: string; Token: string; Expiration: string }
        guardada = { c: { chave: j.AccessKeyId, segredo: j.SecretAccessKey, token: j.Token }, ate: Date.parse(j.Expiration) }
        return guardada.c
      } finally {
        emVoo = null
      }
    })()
    return emVoo
  }
}

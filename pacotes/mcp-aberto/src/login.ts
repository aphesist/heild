import type { Configuracao } from './config.ts'

/**
 * Login com senha no Supabase Auth, pelo servidor (a tela de consentimento não tem script). A
 * senha e o código só passam: não vão a log, banco nem resposta. A sessão aberta aqui serve para
 * saber quem é a pessoa e é encerrada em seguida.
 */
export type Entrada = { ok: true; autorizacao: string; encerrar: () => Promise<void> } | { ok: false; motivo: 'credenciais' | 'falta_codigo' | 'codigo' | 'fator' | 'limite' | 'indisponivel' }

export async function entrarNoSupabase(c: Configuracao, email: string, senha: string, codigo: string): Promise<Entrada> {
  if (!c.supabaseUrl || !c.supabaseChavePublica) return { ok: false, motivo: 'indisponivel' }
  const pedir = async (caminho: string, corpo: unknown, token?: string) => {
    const r = await fetch(`${c.supabaseUrl}/auth/v1${caminho}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
      headers: { apikey: c.supabaseChavePublica!, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(corpo),
    })
    return { status: r.status, corpo: (await r.json().catch(() => ({}))) as Record<string, unknown> }
  }
  const encerrar = (token: string) => async () => void (await pedir('/logout?scope=local', {}, token).catch(() => undefined))
  try {
    const r = await pedir('/token?grant_type=password', { email, password: senha })
    // O limite do Supabase conta por endereço, e daqui todos os logins saem do endereço da API.
    if (r.status === 429) return { ok: false, motivo: 'limite' }
    if (r.status >= 500) return { ok: false, motivo: 'indisponivel' }
    if (r.status !== 200 || typeof r.corpo.access_token !== 'string') return { ok: false, motivo: 'credenciais' }
    const token = r.corpo.access_token
    const verificados = ((r.corpo.user as { factors?: { id: string; status: string; factor_type: string }[] } | undefined)?.factors ?? []).filter((f) => f.status === 'verified')
    // Quem ligou a verificação em duas etapas usa sempre, qualquer que seja o papel e o tipo de fator.
    if (!verificados.length) return { ok: true, autorizacao: `Bearer ${token}`, encerrar: encerrar(token) }
    const fatores = verificados.filter((f) => f.factor_type === 'totp')
    if (!fatores.length) {
      await encerrar(token)()
      return { ok: false, motivo: 'fator' }
    }
    if (!/^\d{6}$/.test(codigo)) {
      await encerrar(token)()
      return { ok: false, motivo: codigo ? 'codigo' : 'falta_codigo' }
    }
    let limitado = false
    for (const f of fatores.slice(0, 3)) {
      const desafio = await pedir(`/factors/${encodeURIComponent(f.id)}/challenge`, {}, token)
      limitado ||= desafio.status === 429
      if (typeof desafio.corpo.id !== 'string') continue
      const v = await pedir(`/factors/${encodeURIComponent(f.id)}/verify`, { challenge_id: desafio.corpo.id, code: codigo }, token)
      if (v.status === 200 && typeof v.corpo.access_token === 'string') return { ok: true, autorizacao: `Bearer ${v.corpo.access_token}`, encerrar: encerrar(v.corpo.access_token) }
      limitado ||= v.status === 429
    }
    await encerrar(token)()
    return { ok: false, motivo: limitado ? 'limite' : 'codigo' }
  } catch {
    return { ok: false, motivo: 'indisponivel' }
  }
}

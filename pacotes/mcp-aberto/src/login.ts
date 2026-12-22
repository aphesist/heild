import type { Configuracao } from './config.ts'

/**
 * Login com senha no Supabase Auth, pelo servidor (a tela de consentimento não tem script). A
 * senha e o código só passam: não vão a log, banco nem resposta. A sessão aberta aqui serve para
 * saber quem é a pessoa e é encerrada em seguida.
 */
export type Entrada = { ok: true; autorizacao: string; encerrar: () => Promise<void> } | { ok: false; motivo: 'credenciais' | 'falta_codigo' | 'codigo' | 'indisponivel' }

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
    if (r.status >= 500 || r.status === 429) return { ok: false, motivo: 'indisponivel' }
    if (r.status !== 200 || typeof r.corpo.access_token !== 'string') return { ok: false, motivo: 'credenciais' }
    const token = r.corpo.access_token
    const fatores = ((r.corpo.user as { factors?: { id: string; status: string; factor_type: string }[] } | undefined)?.factors ?? []).filter((f) => f.status === 'verified' && f.factor_type === 'totp')
    // Quem ligou a verificação em duas etapas usa sempre, qualquer que seja o papel.
    if (!fatores.length) return { ok: true, autorizacao: `Bearer ${token}`, encerrar: encerrar(token) }
    if (!/^\d{6}$/.test(codigo)) {
      await encerrar(token)()
      return { ok: false, motivo: codigo ? 'codigo' : 'falta_codigo' }
    }
    for (const f of fatores.slice(0, 3)) {
      const desafio = await pedir(`/factors/${encodeURIComponent(f.id)}/challenge`, {}, token)
      if (typeof desafio.corpo.id !== 'string') continue
      const v = await pedir(`/factors/${encodeURIComponent(f.id)}/verify`, { challenge_id: desafio.corpo.id, code: codigo }, token)
      if (v.status === 200 && typeof v.corpo.access_token === 'string') return { ok: true, autorizacao: `Bearer ${v.corpo.access_token}`, encerrar: encerrar(v.corpo.access_token) }
    }
    await encerrar(token)()
    return { ok: false, motivo: 'codigo' }
  } catch {
    return { ok: false, motivo: 'indisponivel' }
  }
}

import type { Adaptador, NomeAdaptador } from './adaptador'
import { Banco } from './banco'
import { adaptadorIndexedDb, adaptadorLocal, adaptadorMemoria } from './navegador'
import { adaptadorSupabase } from './supabase'

export * from './adaptador'
export { Banco, type EstadoBanco, type Transacao } from './banco'
export { fotografiaVazia } from './navegador'

/** Verdadeiro quando a página abriu no UI Lab (banco em memória, longe dos dados do navegador). */
export const bancoDoLab = typeof window !== 'undefined' && /^#\/lab(\/|$|\?)/.test(window.location.hash)

/** O cenário pedido no endereço, antes do `#` (`?cenario=i50.tl`): as telas reais sobre o banco do cenário. */
export function cenarioDoEndereco(): string {
  return typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('cenario') ?? '')
}

/**
 * Qual adaptador usar, pela variável de ambiente `VITE_HEILD_BANCO`
 * (`local` padrão, `indexeddb`, `supabase`, `memoria`). Ver app/.env.exemplo.
 */
export function adaptadorConfigurado(): Adaptador {
  // O UI Lab (#/lab) e os cenários (?cenario=) nunca tocam nos dados do navegador: abrem em memória.
  if (bancoDoLab || cenarioDoEndereco()) return adaptadorMemoria(6)
  const env = import.meta.env ?? {}
  const nome = (env.VITE_HEILD_BANCO as NomeAdaptador | undefined) ?? (typeof window === 'undefined' ? 'memoria' : 'local')
  if (nome === 'supabase') {
    if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) {
      console.warn('[heild] VITE_HEILD_BANCO=supabase sem VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY: usando o localStorage.')
      return adaptadorLocal()
    }
    // Uma conta de demonstração por escritório de exemplo (o JWT de cada uma só vê o próprio escritório):
    // VITE_SUPABASE_EMAIL_ESC_ANDRADE / VITE_SUPABASE_SENHA_ESC_ANDRADE, e assim por diante.
    // VITE_SUPABASE_EMAIL / VITE_SUPABASE_SENHA valem para o primeiro (esc-andrade).
    const contas: Record<string, { email: string; senha: string }> = {}
    for (const [k, v] of Object.entries(env)) {
      const m = k.match(/^VITE_SUPABASE_EMAIL_(.+)$/)
      const senha = m && env[`VITE_SUPABASE_SENHA_${m[1]}`]
      if (m && v && senha) contas[m[1].toLowerCase().replace(/_/g, '-')] = { email: String(v), senha: String(senha) }
    }
    if (env.VITE_SUPABASE_EMAIL && env.VITE_SUPABASE_SENHA) contas['esc-andrade'] ??= { email: env.VITE_SUPABASE_EMAIL, senha: env.VITE_SUPABASE_SENHA }
    return adaptadorSupabase({ url: env.VITE_SUPABASE_URL, chaveAnon: env.VITE_SUPABASE_ANON_KEY, contas })
  }
  if (nome === 'indexeddb' && typeof indexedDB !== 'undefined') return adaptadorIndexedDb()
  if (nome === 'memoria') return adaptadorMemoria()
  return adaptadorLocal()
}

/** O banco do app (um só por página). */
export const banco = new Banco(adaptadorConfigurado())

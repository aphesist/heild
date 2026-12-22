/** Texto e números: normalização usada na entrada, no fluxo e nas regras de envio. */

export const normal = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

export const cortar = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** A mesma regra da função `identidade_chave` do banco (migração da E6): 55 e sem o nono dígito. */
export function chaveTelefone(valor: string): string {
  const n = valor.split('@')[0]!.replace(/\D/g, '')
  if (/^55[1-9]\d9\d{8}$/.test(n)) return n.slice(0, 4) + n.slice(5)
  if (/^[1-9]\d9\d{8}$/.test(n)) return `55${n.slice(0, 2)}${n.slice(3)}`
  if (/^[1-9]\d[2-9]\d{7}$/.test(n)) return `55${n}`
  return n
}

export const ehTelefone = (n: string) => /^\d{10,15}$/.test(n.replace(/[\s()+.-]/g, ''))

/** CNPJ numérico ou alfanumérico (válido desde julho de 2026), com os dígitos verificadores. */
export function cnpjValido(bruto: string): string | null {
  const c = bruto.toUpperCase().replace(/[^0-9A-Z]/g, '')
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1+$/.test(c)) return null
  const digito = (n: number) => {
    let soma = 0
    for (let i = 0, peso = n - 7; i < n; i++, peso = peso === 2 ? 9 : peso - 1) soma += (c.charCodeAt(i) - 48) * peso
    const r = soma % 11
    return r < 2 ? 0 : 11 - r
  }
  return digito(12) === Number(c[12]) && digito(13) === Number(c[13]) ? c : null
}

/** "SAIR" e "PARAR" (WHATSAPP.md, 3): só a mensagem inteira conta; "parar de emitir nota" não é descadastro. */
export const ehOptOut = (texto: string) => /^(sair|parar|pare|stop|descadastrar|descadastro)$/.test(normal(texto))

const ENCURTADORES = /(^|\.)(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|cutt\.ly|encurtador\.com\.br|rebrand\.ly|shorturl\.at)$/i
/** Links só HTTPS e sem encurtador (WHATSAPP.md, 3). Devolve o primeiro problema. */
export function problemaDeLink(texto: string): string | null {
  for (const [url] of texto.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi)) {
    if (!/^https:\/\//i.test(url)) return `O link ${cortar(url, 80)} precisa começar com https://.`
    let host = ''
    try {
      host = new URL(url).hostname
    } catch {
      return `O link ${cortar(url, 80)} não é válido.`
    }
    if (ENCURTADORES.test(host)) return `Link encurtado (${host}) não sai: use o endereço completo.`
  }
  return null
}

/** Lacuna sem preencher (04, A.13): pontilhado, sublinhado longo ou {{campo}}. O cliente nunca recebe. */
export const temLacuna = (texto: string) => /[·•]{3,}|_{4,}|\{\{[^}]*\}\}|\[\[[^\]]*\]\]/.test(texto)

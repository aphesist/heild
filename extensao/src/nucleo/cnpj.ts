/**
 * CNPJ numérico e alfanumérico (IN RFB 2.229/2024). É cópia da regra única do domínio
 * (`app/src/nucleo/cnpj.ts`, d2f621c): a extensão é um pacote à parte, e os casos de lá rodam
 * nos testes daqui para as duas não se separarem. Ninguém tira as letras de um CNPJ.
 */
const FORMA = /^[0-9A-Z]{12}[0-9]{2}$/
const PESOS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]

/** Os 14 caracteres em maiúsculas, sem pontuação, ou `null` se o texto não tem a forma. */
export function normalizarCnpj(texto: string | null | undefined): string | null {
  if (!texto) return null
  const s = texto.replace(/[./\s-]/g, '').toUpperCase()
  return FORMA.test(s) ? s : null
}

/** Cada caractere vale o código ASCII menos 48. */
function digito(base: string): number {
  const pesos = PESOS.slice(PESOS.length - base.length)
  let soma = 0
  for (let i = 0; i < base.length; i++) soma += (base.charCodeAt(i) - 48) * pesos[i]!
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

export function cnpjValido(texto: string | null | undefined): boolean {
  const c = normalizarCnpj(texto)
  if (!c || /^(.)\1{13}$/.test(c)) return false
  const d1 = digito(c.slice(0, 12))
  return c.slice(12) === `${d1}${digito(c.slice(0, 12) + d1)}`
}

export function formatarCnpj(texto: string | null | undefined): string {
  const c = normalizarCnpj(texto)
  if (!c) return (texto ?? '').trim()
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`
}

const NO_TEXTO = /(?<![0-9A-Z])[0-9A-Z]{2}\.?[0-9A-Z]{3}\.?[0-9A-Z]{3}\/?[0-9A-Z]{4}-?[0-9]{2}(?![0-9A-Z])/g

/** Os CNPJ válidos e distintos de um texto corrido, normalizados, na ordem em que aparecem. */
export function acharCnpjs(texto: string | null | undefined): string[] {
  if (!texto) return []
  const achados = new Set<string>()
  for (const m of texto.toUpperCase().matchAll(NO_TEXTO)) {
    const c = normalizarCnpj(m[0])
    if (c && cnpjValido(c)) achados.add(c)
  }
  return [...achados]
}

/**
 * CNPJ, numérico ou alfanumérico (em vigor desde julho de 2026): 12 posições de 0-9 e A-Z e
 * dois dígitos verificadores por módulo 11, com o valor do caractere igual ao código ASCII − 48.
 */
const PESOS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]

function digito(base: string): number {
  const pesos = PESOS.slice(PESOS.length - base.length)
  let soma = 0
  for (let i = 0; i < base.length; i++) soma += (base.charCodeAt(i) - 48) * pesos[i]!
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

export const limparCnpj = (t: string) => t.toUpperCase().replace(/[.\-/\s]/g, '')

export function cnpjValido(t: string): boolean {
  const c = limparCnpj(t)
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false
  const d1 = digito(c.slice(0, 12))
  return c.slice(12) === `${d1}${digito(c.slice(0, 12) + d1)}`
}

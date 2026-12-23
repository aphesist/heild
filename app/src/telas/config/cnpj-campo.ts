import { cnpjValido, mesmoCnpj, normalizarCnpj } from '@/nucleo/cnpj'

/**
 * O que há de errado num CNPJ digitado, ou `null`. O que já está gravado passa como está
 * (a demonstração tem CNPJ fictício); digitação nova confere os dígitos.
 */
export function erroDeCnpj(digitado: string, gravado?: string) {
  if (gravado && mesmoCnpj(digitado, gravado)) return null
  if (!normalizarCnpj(digitado)) return 'CNPJ com 14 caracteres.'
  return cnpjValido(digitado) ? null : 'Os dígitos do CNPJ não conferem.'
}

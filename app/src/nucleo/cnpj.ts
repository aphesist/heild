/**
 * CNPJ, numérico e alfanumérico (IN RFB 2.229/2024, em vigor desde julho de 2026): doze
 * posições com algarismos ou letras maiúsculas e dois dígitos verificadores numéricos.
 *
 * Uma regra só, para o navegador e para o servidor (R8). Ninguém tira as letras de um CNPJ:
 * `replace(/\D/g, '')` transforma um CNPJ alfanumérico em outro número, e o cliente some.
 * Quem recebe, guarda, compara ou procura CNPJ usa as funções daqui.
 */

const FORMA = /^[0-9A-Z]{12}[0-9]{2}$/
const PESOS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]

/**
 * Tira pontuação e espaços e põe em maiúsculas. Devolve os 14 caracteres, ou `null` quando o
 * texto não tem a forma de um CNPJ. Não confere os dígitos verificadores (para isso, `cnpjValido`).
 */
export function normalizarCnpj(texto: string | null | undefined): string | null {
  if (!texto) return null
  const s = texto.replace(/[./\s-]/g, '').toUpperCase()
  return FORMA.test(s) ? s : null
}

/** O dígito verificador de uma base de 12 ou de 13 posições: cada caractere vale o código ASCII menos 48. */
function digito(base: string): number {
  const pesos = PESOS.slice(PESOS.length - base.length)
  let soma = 0
  for (let i = 0; i < base.length; i++) soma += (base.charCodeAt(i) - 48) * pesos[i]!
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

/** Os dois dígitos verificadores das doze primeiras posições (já normalizadas), ou `null` se a base não serve. */
export function digitosDoCnpj(base12: string): string | null {
  const b = base12.replace(/[./\s-]/g, '').toUpperCase()
  if (!/^[0-9A-Z]{12}$/.test(b)) return null
  const d1 = digito(b)
  return `${d1}${digito(b + d1)}`
}

/** Forma certa e dígitos verificadores certos. Sequência de um caractere só (00000000000000) não vale. */
export function cnpjValido(texto: string | null | undefined): boolean {
  const c = normalizarCnpj(texto)
  if (!c || /^(.)\1{13}$/.test(c)) return false
  return c.slice(12) === digitosDoCnpj(c.slice(0, 12))
}

/** `12ABC34501DE35` → `12.ABC.345/01DE-35`. O que não tem a forma de um CNPJ volta como veio, sem as bordas. */
export function formatarCnpj(texto: string | null | undefined): string {
  const c = normalizarCnpj(texto)
  if (!c) return (texto ?? '').trim()
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`
}

/** As oito primeiras posições (a empresa, sem o estabelecimento), ou `null`. */
export function raizDoCnpj(texto: string | null | undefined): string | null {
  return normalizarCnpj(texto)?.slice(0, 8) ?? null
}

/** O mesmo CNPJ, com qualquer pontuação e caixa. Dois textos que não são CNPJ nunca são iguais. */
export function mesmoCnpj(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizarCnpj(a)
  return x !== null && x === normalizarCnpj(b)
}

/** A mesma empresa (mesma raiz), em estabelecimentos iguais ou diferentes. */
export function mesmaRaizDeCnpj(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = raizDoCnpj(a)
  return x !== null && x === raizDoCnpj(b)
}

const NO_TEXTO = /(?<![0-9A-Za-z])[0-9A-Za-z]{2}\.?[0-9A-Za-z]{3}\.?[0-9A-Za-z]{3}\/?[0-9A-Za-z]{4}-?[0-9]{2}(?![0-9A-Za-z])/g

/** Um trecho de texto com a forma de um CNPJ: normalizado, com a posição no texto e se os dígitos conferem. */
export interface CnpjNoTexto {
  cnpj: string
  ini: number
  fim: number
  valido: boolean
}

/**
 * Tudo o que tem a forma de um CNPJ num texto corrido, na ordem em que aparece. Para casar
 * com um cadastro conhecido a forma basta (compare com `mesmoCnpj`); para tirar CNPJ de texto
 * solto, use `acharCnpjs`, que só aceita o que passa nos dígitos verificadores.
 */
export function localizarCnpjs(texto: string | null | undefined): CnpjNoTexto[] {
  if (!texto) return []
  const saida: CnpjNoTexto[] = []
  for (const m of texto.matchAll(NO_TEXTO)) {
    const cnpj = normalizarCnpj(m[0])
    if (cnpj) saida.push({ cnpj, ini: m.index, fim: m.index + m[0].length, valido: cnpjValido(cnpj) })
  }
  return saida
}

/**
 * Os CNPJ válidos que aparecem num texto corrido, normalizados, sem repetição e na ordem em
 * que aparecem. Só entra o que passa nos dígitos verificadores, para palavra não virar CNPJ.
 */
export function acharCnpjs(texto: string | null | undefined): string[] {
  return [...new Set(localizarCnpjs(texto).filter((x) => x.valido).map((x) => x.cnpj))]
}

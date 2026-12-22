/** CNPJ numérico e alfanumérico (IN RFB 2.229/2024): o valor de cada caractere é o código ASCII menos 48. */

const PESOS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]

function digito(base: string): number {
  const pesos = PESOS.slice(PESOS.length - base.length)
  const soma = [...base].reduce((s, c, i) => s + (c.charCodeAt(0) - 48) * pesos[i]!, 0)
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

export function cnpjValido(c: string): boolean {
  if (!/^[A-Z0-9]{12}\d{2}$/.test(c) || /^(.)\1+$/.test(c)) return false
  const d1 = digito(c.slice(0, 12))
  const d2 = digito(c.slice(0, 12) + d1)
  return c.endsWith(`${d1}${d2}`)
}

const COM_MASCARA = /(?<![A-Z0-9])[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2}(?![A-Z0-9])/g
const SEM_MASCARA = /(?<![A-Z0-9])[A-Z0-9]{12}\d{2}(?![A-Z0-9])/g

/** Os CNPJ válidos e distintos que aparecem no texto, na ordem em que aparecem. */
export function acharCnpjs(texto: string): string[] {
  const achados: { i: number; c: string }[] = []
  for (const re of [COM_MASCARA, SEM_MASCARA])
    for (const m of texto.matchAll(re)) {
      const c = m[0].replace(/[./-]/g, '')
      // Sem máscara, exigimos um dígito entre as 12 primeiras: palavra de 14 letras não é CNPJ.
      if (cnpjValido(c) && /\d/.test(c.slice(0, 12))) achados.push({ i: m.index, c })
    }
  return [...new Set(achados.sort((a, b) => a.i - b.i).map((a) => a.c))]
}

export const formatarCnpj = (c: string) => c.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5')

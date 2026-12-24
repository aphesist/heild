/**
 * Quantidade com o nome concordando: `plural(1, 'dia', 'dias')` = "1 dia". Todo
 * número seguido de nome na tela passa por aqui (a regra `regra-plural`, no
 * build, recusa "(s)" e o plural fixo depois de um número).
 */
export const plural = (n: number, um: string, varios: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`
/** Só a palavra, quando o número já está escrito: `concorda(n, 'pronta', 'prontas')`. */
export const concorda = (n: number, um: string, varios: string) => (n === 1 ? um : varios)
/** Um título no meio da frase: só a primeira letra baixa, e sigla fica ("Extrato Inter" vira "extrato Inter"; "XML de compra" continua). */
export const noMeio = (t: string) => (/^\p{Lu}(?!\p{Lu}|\d)/u.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t)

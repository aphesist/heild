// O que a tela importa de outro arquivo, para os casos da regra da concordância.
export const emTexto = (n: number) => String(n)
export const comModelo = (n: number) => `${n}`
export function comReturn(n: number) {
  return n.toString()
}
declare const lista: string[]
export const quantosHa = () => String(lista.length)
export const total = lista.length
export const totalEmTexto = String(lista.length)
export const Palavra = () => <b>itens</b>

/** O relógio do prazo dos cartões: o teste troca, para provar quando um cartão vence. Fora dele, é a hora de verdade. */
let relogio: () => Date = () => new Date()
export const agora = () => relogio()
export const definirRelogioDosCartoes = (r?: () => Date) => {
  relogio = r ?? (() => new Date())
}

import { canonizar, sha256Hex } from '@heild/dominio'

/** O hash do que o cartão executa: a mesma conta do executor (servidor/src/executor), conferida no teste. */
export const hashDoComando = (rotulo: string, comando: unknown) => sha256Hex(canonizar({ rotulo, comando }))

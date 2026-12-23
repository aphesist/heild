import { procedimentosDosIntegrantes } from '@heild/integrantes'
import { procedimentosDeNotas } from '../src/index.ts'

/** O que se publica e o que o worker roda têm de ser a mesma lista. */
export const procedimentosDoWorker = [...procedimentosDosIntegrantes, ...procedimentosDeNotas]

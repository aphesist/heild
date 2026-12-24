import type { Conectores } from '@heild/conectores'
import { procedimentosDosIntegrantes } from '@heild/integrantes'
import { procedimentosDeNotasCom } from '../src/index.ts'

/** O que se publica e o que o worker roda têm de ser a mesma lista. */
export const procedimentosDoWorker = (conectores?: () => Conectores) => [...procedimentosDosIntegrantes, ...procedimentosDeNotasCom(conectores)]

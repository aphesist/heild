import type { CasoDaTela } from './bancada.ts'
import { timesheet } from './timesheet.ts'

/** Os casos de cada módulo, um arquivo por módulo nesta pasta e uma linha aqui. Toda operação ligada tem pelo menos um. */
export const CASOS: CasoDaTela[] = [...timesheet]

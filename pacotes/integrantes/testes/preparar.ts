import { prepararBanco } from '../../processos/scripts/banco-teste.ts'

/** O banco desta rodada da B3, com todas as migrações; apagado no fim. */
export default () => prepararBanco('heild_b3_teste')

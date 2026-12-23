/** Os segredos de desenvolvimento, que estão no repositório, começam todos assim. */
const LOCAL = 'segredo-local-'

/** Serve fora do ambiente local: 32 caracteres ou mais, sem contar espaço nas pontas, e nenhum dos do repositório. */
export const segredoProprio = (s: string | undefined): s is string => !!s && s.trim().length >= 32 && !s.trim().toLowerCase().startsWith(LOCAL)

/**
 * Opções de conexão de quem migra. Fica fora de `migrar.ts` porque ele lê a configuração do servidor, que
 * exige as variáveis da API; `aplicar-projeto` só precisa da conexão do projeto.
 */
export const opcoesConexao = () => ({ onnotice: () => {}, max: 4, connection: { application_name: 'heild-migrar' } })

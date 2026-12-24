/**
 * Opções de conexão de quem migra. Fica fora de `migrar.ts` porque ele lê a configuração do servidor, que
 * exige as variáveis da API; `aplicar-projeto` só precisa da conexão do projeto.
 */
export const opcoesConexao = () => ({ onnotice: () => {}, max: 4, connection: { application_name: 'heild-migrar' } })

/** Todo gatilho pergunta a `heild.em_restauracao()`, também o de um módulo que entrou depois da troca. */
export const TROCAR_MARCA = 'select heild_interno.trocar_marca_da_restauracao()'

/**
 * Erro de fonte externa, com os códigos estáveis da API interna (API_INTERNA 2.4). A mensagem é
 * para a pessoa e nunca leva o endereço chamado (ele pode conter CNPJ ou CEP).
 */
export type CodigoFonte =
  | 'INDISPONIVEL'
  | 'LIMITE_EXTERNO'
  | 'ESQUEMA_EXTERNO'
  | 'NAO_ENCONTRADO'
  | 'RECUSADO'
  | 'DADO_NAO_PUBLICADO'
  | 'ENTRADA_INVALIDA'

export class ErroFonte extends Error {
  constructor(
    readonly codigo: CodigoFonte,
    mensagem: string,
    readonly fonte: string,
    readonly tentar_de_novo_em: string | null = null,
  ) {
    super(mensagem)
  }
}

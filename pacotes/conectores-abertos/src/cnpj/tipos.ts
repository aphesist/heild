/** O cadastro devolvido pela consulta de CNPJ, igual venha da base local ou da reserva. */
export type NivelCnpj = 'basica' | 'qsa' | 'empresa'

export interface CodigoDescricao {
  codigo: string
  descricao: string | null
}

export interface Socio {
  nome: string
  /** CPF ou CNPJ como a Receita publica (CPF mascarado). */
  documento: string | null
  qualificacao: CodigoDescricao | null
  data_entrada: string | null
}

export interface Cadastro {
  cnpj: string
  matriz: boolean
  razao_social: string
  nome_fantasia: string | null
  situacao: CodigoDescricao
  data_situacao: string | null
  data_inicio: string | null
  natureza: CodigoDescricao | null
  porte: string | null
  capital_social: string | null
  cnae_principal: CodigoDescricao | null
  endereco: { logradouro: string; numero: string | null; complemento: string | null; bairro: string | null; cep: string | null; municipio: string | null; uf: string | null }
  telefone: string | null
  email: string | null
  simples: boolean | null
  mei: boolean | null
  socios?: Socio[]
  cnaes_secundarios?: CodigoDescricao[]
}

export const SITUACOES: Record<string, string> = { '01': 'NULA', '02': 'ATIVA', '03': 'SUSPENSA', '04': 'INAPTA', '08': 'BAIXADA' }
export const PORTES: Record<string, string> = { '00': 'NÃO INFORMADO', '01': 'MICRO EMPRESA', '03': 'EMPRESA DE PEQUENO PORTE', '05': 'DEMAIS' }

import { z } from 'zod'

/**
 * Contrato do cofre (STACK 9; subplano 08, seção 3). O chamador pede uma OPERAÇÃO e recebe o
 * resultado dela; nenhum método devolve o segredo, a senha, a chave ou o caminho do objeto.
 *
 * - `usar({ uso: { tipo: 'https' } })`: o cofre abre a conexão (TLS mútuo com o certificado, ou o
 *   token no cabeçalho) e devolve a resposta. O host tem de estar na política do conector.
 * - `usar({ uso: { tipo: 'assinar_xml' } })`: assina o XML com o certificado (XMLDSig da NF-e).
 * - `usar({ uso: { tipo: 'verificar_hmac' } })`: confere a assinatura de um webhook.
 *
 * Cada uso grava o evento `credencial.usar` na cadeia do escritório, inclusive o recusado.
 */

/** Tipos do cofre (08, 3.1). `login_portal` não se guarda na v1. */
export const TipoCredencial = z.enum(['ecnpj_escritorio', 'a1_cliente', 'procuracao_rfb', 'procuracao_estadual', 'token_api', 'oauth', 'chave_nuvem'])
export type TipoCredencial = z.infer<typeof TipoCredencial>

/** `a_vincular`: o segredo já está no cofre e falta o aceite do termo (`credencial.vincular`). */
export const SituacaoCredencial = z.enum(['a_vincular', 'ativa', 'vencida', 'revogada', 'substituida'])
export type SituacaoCredencial = z.infer<typeof SituacaoCredencial>

/** Serviços que o termo autoriza. O uso fora deles é recusado (08, 3.2, regra 4). */
export const ServicoAutorizado = z.enum(['captura', 'manifestacao_ciencia', 'manifestacao_conclusiva', 'emissao', 'consultas', 'consultas_por_fornecedor', 'transmissao', 'mensagens', 'cobranca', 'armazenamento'])
export type ServicoAutorizado = z.infer<typeof ServicoAutorizado>

/** Como o segredo entra no pedido. Os nomes em `campo` são os campos guardados na credencial. */
export type Autenticacao =
  /** Certificado da credencial (A1) na conexão TLS. */
  | { forma: 'mtls' }
  /** `Authorization: Bearer <campo>` (padrão: `token`). */
  | { forma: 'bearer'; campo?: string }
  /** Cabeçalho próprio: `X-Api-Key: <campo>`. */
  | { forma: 'cabecalho'; nome: string; campo?: string; prefixo?: string }
  /** HTTP Basic com dois campos (padrão: `usuario` e `senha`). */
  | { forma: 'basic'; usuario?: string; senha?: string }
  /** Parâmetro na consulta ou no corpo de formulário (fornecedores que pedem o token assim). */
  | { forma: 'parametro'; onde: 'query' | 'formulario'; nome: string; campo?: string }
  /** OAuth 2.0 client credentials: o cofre troca, guarda o token em memória e usa. `client_id` e `client_secret`. */
  | { forma: 'oauth2_cliente'; url_token: string; escopo?: string }
  /** OAuth 2.0 refresh token: o cofre renova dentro dele (`client_id`, `client_secret`, `refresh_token`). */
  | { forma: 'oauth2_renovacao'; url_token: string }

export interface PedidoHttps {
  metodo: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** URL completa, sempre https. O host é conferido contra a política do conector. Redirecionamento não é seguido. */
  url: string
  cabecalhos?: Record<string, string>
  corpo?: string | Uint8Array
  /** Padrão 30 s; teto 120 s. */
  tempo_ms?: number
  /** Teto da resposta. Padrão 10 MB. */
  max_bytes?: number
}

export interface RespostaHttps {
  status: number
  cabecalhos: Record<string, string>
  corpo: Uint8Array
}

export type UsoCofre =
  | { tipo: 'https'; pedido: PedidoHttps; autenticacao: Autenticacao[] }
  /** Assinatura enveloped do elemento com o `Id` dado (NF-e: C14N, RSA-SHA1, exigido pelo leiaute). */
  | { tipo: 'assinar_xml'; xml: string; id: string; algoritmo?: 'rsa-sha1' | 'rsa-sha256' }
  | { tipo: 'verificar_hmac'; algoritmo: 'sha256' | 'sha512'; mensagem: Uint8Array; assinatura: string; codificacao: 'hex' | 'base64'; campo?: string }

export type ResultadoUso<U extends UsoCofre = UsoCofre> = U extends { tipo: 'https' } ? RespostaHttps : U extends { tipo: 'assinar_xml' } ? { xml: string } : { confere: boolean }

export interface PedidoUso<U extends UsoCofre = UsoCofre> {
  escritorio_id: string
  credencial_id: string
  /** Quem está usando: sai no evento e escolhe a política (hosts e tipos aceitos). */
  conector: string
  capacidade: string
  servico: ServicoAutorizado
  cliente_id: string | null
  uso: U
}

/** O que qualquer leitura devolve sobre uma credencial. Nunca o segredo nem o caminho dele. */
export interface CredencialPublica {
  id: string
  tipo: TipoCredencial
  titular_tipo: 'escritorio' | 'cliente' | 'usuario'
  cliente_id: string | null
  /** O que a credencial abre, quando não é certificado (id do conector). */
  destino: string | null
  titular_nome: string | null
  titular_documento: string | null
  emissor: string | null
  valido_de: string | null
  valido_ate: string | null
  situacao: SituacaoCredencial
  servicos_autorizados: ServicoAutorizado[]
  termo_versao: string | null
  compartilhada_com: string[]
  versao: number
  ultimo_uso_em: string | null
  usos: number
}

/** O que os conectores enxergam do cofre: só o uso. */
export interface UsoDoCofre {
  usar<U extends UsoCofre>(p: PedidoUso<U>): Promise<ResultadoUso<U>>
}

export type CodigoCofre =
  | 'CREDENCIAL_INEXISTENTE'
  | 'CREDENCIAL_VENCIDA'
  | 'CREDENCIAL_REVOGADA'
  | 'SERVICO_NAO_AUTORIZADO'
  | 'HOST_NAO_PERMITIDO'
  | 'CREDENCIAL_INCOMPATIVEL'
  | 'PFX_INVALIDO'
  | 'SENHA_INCORRETA'
  | 'TITULAR_NAO_CONFERE'
  | 'CERTIFICADO_NAO_E_ICP'
  | 'CREDENCIAL_RECUSADA'
  | 'FALHA_DE_REDE'
  | 'TEMPO_ESGOTADO'
  | 'RESPOSTA_GRANDE_DEMAIS'
  | 'COFRE_INDISPONIVEL'

/** Erro do cofre: código estável e frase para a pessoa. Nunca carrega a causa original (poderia trazer material). */
export class ErroCofre extends Error {
  readonly codigo: CodigoCofre
  constructor(codigo: CodigoCofre, mensagem: string) {
    super(mensagem)
    this.name = 'ErroCofre'
    this.codigo = codigo
  }
}

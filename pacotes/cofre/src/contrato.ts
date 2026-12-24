import { z } from 'zod'

/**
 * Contrato do cofre (STACK 9; subplano 08, seção 3). O chamador pede uma OPERAÇÃO e recebe o
 * resultado dela; nenhum método devolve o segredo, a senha, a chave ou o caminho do objeto.
 *
 * O chamador diz conector, capacidade, credencial e os dados da operação. O resto (serviço do termo,
 * endereço, método, forma de autenticação, o que se pode assinar, se precisa de cartão) sai da
 * política que o cofre carrega das MESMAS definições, do lado dele. Quem tiver só o token de serviço
 * não escolhe para onde o certificado fala nem o que ele assina.
 *
 * - `https`: o cofre abre a conexão (TLS mútuo com o certificado, ou o token no cabeçalho) e devolve
 *   a resposta. Método e endereço têm de casar com um dos `pedidos` da capacidade.
 * - `assinar_evento_nfe`: o cofre monta o evento da NF-e e assina. Não existe assinatura de XML pronto.
 * - `verificar_hmac`: confere a assinatura de um webhook.
 *
 * Cada uso é anotado ANTES de acontecer (`credencial_uso`) e fecha com um evento `credencial.usar` na
 * cadeia do escritório, inclusive o recusado.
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

/** Se outro sistema já consulta a distribuição de NF-e e CT-e deste CNPJ (a fila do órgão é uma só por CNPJ). */
export const OutroSistema = z.enum(['nao', 'sim', 'nao_sei'])
export type OutroSistema = z.infer<typeof OutroSistema>

/** Como o segredo entra no pedido. Os nomes em `campo` são os campos guardados na credencial. */
export type Autenticacao =
  /**
   * Certificado na conexão TLS. Padrão (`icp`): a credencial É o certificado (A1, e-CNPJ). `fornecedor`: o que
   * o próprio fornecedor emite para a conta (Efí Pix, Inter), guardado junto dos campos da mesma credencial.
   */
  | { forma: 'mtls'; emissor?: 'icp' | 'fornecedor' }
  /** `Authorization: Bearer <campo>` (padrão: `token`). */
  | { forma: 'bearer'; campo?: string }
  /** Cabeçalho próprio: `X-Api-Key: <campo>`. */
  | { forma: 'cabecalho'; nome: string; campo?: string; prefixo?: string }
  /** HTTP Basic com dois campos (padrão: `usuario` e `senha`). */
  | { forma: 'basic'; usuario?: string; senha?: string }
  /** Parâmetro na consulta ou no corpo de formulário (fornecedores que pedem o token assim). */
  | { forma: 'parametro'; onde: 'query' | 'formulario'; nome: string; campo?: string }
  /** OAuth 2.0 client credentials: o cofre troca, guarda o token em memória e usa. `client_id` e `client_secret`. */
  | { forma: 'oauth2_cliente'; url_token: string; escopo?: string; pedido_do_token?: PedidoDoToken }
  /** OAuth 2.0 refresh token: o cofre renova dentro dele (`client_id`, `client_secret`, `refresh_token`). */
  | { forma: 'oauth2_renovacao'; url_token: string }

/**
 * Como o fornecedor quer o pedido do token: `basic` (padrão da norma: id e segredo no cabeçalho, o resto em
 * formulário), `basic_json` (o resto em JSON: Efí) ou `formulario` (id e segredo também no corpo: Inter).
 */
export type PedidoDoToken = 'basic' | 'basic_json' | 'formulario'

export interface PedidoHttps {
  metodo: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** URL completa, sempre https. Conferida contra os pedidos da capacidade. Redirecionamento não é seguido. */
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

/** Eventos da NF-e que o cofre sabe montar e assinar. */
export const NomeEventoNfe = z.enum(['ciencia', 'confirmada', 'desconhecida', 'nao_realizada'])
export type NomeEventoNfe = z.infer<typeof NomeEventoNfe>
export interface EventoNfe {
  nome: NomeEventoNfe
  chave: string
  /** Só vai no XML da operação não realizada. */
  justificativa: string | null
}

export type UsoCofre =
  | { tipo: 'https'; pedido: PedidoHttps }
  /** Evento da NF-e montado aqui, com o CNPJ do cliente lido do cadastro (C14N, RSA-SHA1, exigido pelo leiaute). */
  | { tipo: 'assinar_evento_nfe'; evento: EventoNfe }
  | { tipo: 'verificar_hmac'; mensagem: Uint8Array; assinatura: string }

export type ResultadoUso<U extends UsoCofre = UsoCofre> = U extends { tipo: 'https' } ? RespostaHttps : U extends { tipo: 'assinar_evento_nfe' } ? { xml: string } : { confere: boolean }

export interface PedidoUso<U extends UsoCofre = UsoCofre> {
  escritorio_id: string
  credencial_id: string
  conector: string
  capacidade: string
  /** A conexão que está chamando. É dela, no banco, que o cofre tira o ambiente (produção ou teste). */
  conexao_id: string
  cliente_id: string | null
  /** O cartão aprovado e a entrada que ele aprovou. Obrigatórios quando a capacidade exige cartão. */
  cartao_id?: string | null
  entrada?: Record<string, unknown> | null
  uso: U
}

/* ---------- Política: o que cada capacidade pode pedir ---------- */

/** Um pedido autenticado que a capacidade faz. Sai da definição do conector, nunca do chamador. */
export interface PedidoPermitido {
  metodo: PedidoHttps['metodo']
  /** Endereço inteiro; cada `{nome}` vale um trecho do caminho, sem barra: `https://api.x.com/clientes/{id}`. */
  url: string
  /** Parâmetros de consulta aceitos. Os que não estão aqui são recusados. */
  consulta?: string[]
  /** Como o segredo entra, com os nomes dos campos. */
  autenticacao: Autenticacao[]
  /** Só quando o mesmo host atende os dois ambientes; nos outros casos o host já diz. */
  ambiente?: Ambiente
  /**
   * Só pergunta ao órgão o que ele tem, e não muda nada lá: sai sem o cartão que a capacidade exige. Vale só
   * para um envio registrado que pode ter saído, do mesmo cliente: `elemento` é onde o corpo (XML) diz do que
   * se pergunta, e `campo`, o nome dele na entrada do envio.
   */
  so_pergunta?: { elemento: string; campo: string }
}

export type Ambiente = 'producao' | 'teste'

export interface PoliticaCapacidade {
  servico: ServicoAutorizado
  tipos: TipoCredencial[]
  pedidos: PedidoPermitido[]
  assina?: { evento_nfe: NomeEventoNfe[] }
  hmac?: { algoritmo: 'sha256' | 'sha512'; codificacao: 'hex' | 'base64'; campo: string }
  /** Ato sem volta ou que dá ciência: só com cartão aprovado desta ferramenta, para esta mesma entrada. */
  cartao?: { ferramenta: string }
}

export interface PoliticaConector {
  /** Hosts de produção. Conexão em teste não fala com eles, e vice-versa. */
  hosts: string[]
  hosts_teste?: string[]
  /** O formato ainda não passou pelo ensaio: o cofre só usa a credencial se a configuração DELE confirmar. */
  a_confirmar?: boolean
  capacidades: Record<string, PoliticaCapacidade>
}

/** O que cada processo pode pedir ao cofre. Cada um tem o próprio token. */
export interface Chamador {
  nome: 'api' | 'worker'
  usos: UsoCofre['tipo'][]
  /** Se pode usar certificado (A1, e-CNPJ ou o do fornecedor). A API não assina nem se identifica por ninguém. */
  certificado: boolean
}
export const CHAMADORES: Record<Chamador['nome'], Chamador> = {
  api: { nome: 'api', usos: ['https', 'verificar_hmac'], certificado: false },
  worker: { nome: 'worker', usos: ['https', 'assinar_evento_nfe', 'verificar_hmac'], certificado: true },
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
  /** Resposta de quem aceitou o termo: outro sistema já consulta a distribuição deste CNPJ? */
  outro_sistema: OutroSistema | null
  /** Primeira resposta boa, conferida por quem leu. Até lá, a anterior continua guardada. */
  confirmada_em: string | null
  ultimo_uso_em: string | null
  usos: number
  /** Saiu de uso: o arquivo é apagado nesta data. A revogada volta até lá (`credencial.desfazer_revogacao`). */
  apagar_em: string | null
}

/** A resposta que veio pelo cofre foi conferida e é boa: a credencial funciona, e o cartão está gasto. */
export type Confirmacao = Pick<PedidoUso, 'escritorio_id' | 'credencial_id' | 'conector' | 'capacidade' | 'cartao_id'>

/** O que os conectores enxergam do cofre: o uso, e o aviso de que ele deu certo. */
export interface UsoDoCofre {
  usar<U extends UsoCofre>(p: PedidoUso<U>): Promise<ResultadoUso<U>>
  /**
   * Só quem leu a resposta sabe se o órgão aceitou: a SEFAZ recusa certificado com HTTP 200. Antes
   * desta confirmação a credencial anterior não é apagada. Repetir não muda nada.
   */
  confirmar(p: Confirmacao): Promise<void>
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
  /** A capacidade exige cartão, e o que veio não autoriza esta operação. */
  | 'SEM_CARTAO'
  /** Este processo não pode pedir este uso. */
  | 'CHAMADOR_NAO_AUTORIZADO'
  /** O conector ainda não passou pelo ensaio, pela configuração do cofre. */
  | 'AGUARDANDO_ENSAIO'

/** Erro do cofre: código estável e frase para a pessoa. Nunca carrega a causa original (poderia trazer material). */
export class ErroCofre extends Error {
  readonly codigo: CodigoCofre
  /** Status HTTP que o outro lado deu antes da falha, para a trilha. */
  readonly status_http: number | null
  constructor(codigo: CodigoCofre, mensagem: string, status_http: number | null = null) {
    super(mensagem)
    this.name = 'ErroCofre'
    this.codigo = codigo
    this.status_http = status_http
  }
}

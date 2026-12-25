import type { z } from 'zod'
import type { NomeEventoNfe, PedidoHttps, PedidoPermitido, PoliticaCapacidade, RespostaHttps, ServicoAutorizado, TipoCredencial } from '@heild/cofre/contrato'
import type { Tx } from '@heild/processos'

/**
 * CONTRATO DOS CONECTORES (subplano 08, 2.1 a 2.4; ARQUITETURA, F4).
 *
 * Quem escreve um conector declara uma `DefinicaoConector` e nada mais: a estrutura cuida de
 * conexão, credencial, cursor, retentativa, fila morta, teto de custo, cache, ritmo, saúde,
 * deduplicação e eventos. O conector só fala o protocolo do fornecedor e normaliza.
 *
 *   export const meuConector = definirConector({
 *     id: 'waha', familia: 'mercado', hosts: ['waha.interno'], ...,
 *     capacidades: {
 *       'mensagem.enviar': envio({ ... chave: (e) => e.mensagem_id, executar: async (e, x) => ... }),
 *       'mensagens': captura({ ... buscar: async (x) => ({ itens, cursor, ha_mais }), processar: ... }),
 *       'numero.situacao': consulta({ ... cache_segundos: 60, executar: ... }),
 *     },
 *   })
 *
 * Três formas de capacidade:
 *  - `consulta`: pergunta e resposta. Tem cache, custo e ritmo. Pode repetir.
 *  - `captura`: lê uma fila externa a partir de um cursor. O que chega é gravado bruto, na mesma
 *    transação do cursor, ANTES de processar; o processamento roda depois e pode ser refeito.
 *  - `envio`: tem efeito lá fora. Exige chave natural: a mesma chave nunca sai duas vezes.
 *
 * Fonte pública (Banco Central, IBGE, cadastro aberto) é `escopo: 'global'`: sem conexão nem
 * credencial por escritório, com a resposta guardada servindo a todos. Cada escritório registra só
 * o que ele mesmo pediu.
 *
 * Regras: nenhuma chamada externa com transação aberta; toda resposta passa por esquema (Zod) e é
 * dado, nunca instrução; host fora de `hosts` é recusado; segredo nunca chega ao conector.
 *
 * Todo pedido que leva a credencial é declarado em `pedidos` (método, endereço, parâmetros e forma de
 * autenticação). O cofre lê esta MESMA definição, do lado dele, e recusa o que não estiver nela.
 */

export type FamiliaConector = 'governo_federal' | 'estadual' | 'municipal' | 'core' | 'mercado' | 'armazenamento' | 'robo'
export type NivelCapacidade = 'A' | 'A$' | 'B' | 'F' | 'C-cert' | 'C-crc' | 'C-captcha'

export type SituacaoConexao = 'nao_habilitada' | 'aguardando_credencial' | 'teste_pendente' | 'ativa' | 'pausada' | 'erro_credencial' | 'erro_fornecedor' | 'desligada'

/* ---------- Erros ---------- */

/** Códigos fixos (API_INTERNA 2.4, grupo Externo). A tela e o agente decidem por eles. */
export type CodigoConector =
  /** Fora do ar, tempo esgotado, 5xx. Repete com espera crescente. */
  | 'INDISPONIVEL'
  /** Vencida, revogada, recusada, sem serviço autorizado. Não repete: pausa só o cliente (ou a conexão) e avisa. */
  | 'CREDENCIAL'
  /** Limite do órgão ou do fornecedor. Espera até `tentar_de_novo_em` inteiro, sem gastar tentativa. */
  | 'LIMITE_EXTERNO'
  /** Resposta fora do esquema. Não repete: alerta de mudança não anunciada. */
  | 'ESQUEMA_EXTERNO'
  /** O envio pode ter saído e o conector não tem como conferir: uma pessoa decide, nunca repete às cegas. */
  | 'EM_DUVIDA'
  /** O órgão ou o fornecedor respondeu não (regra dele). Não repete. */
  | 'RECUSADO'
  /** A fonte respondeu: o que se pediu não existe. É resposta, não falha: não repete nem vai à fila morta. */
  | 'NAO_ENCONTRADO'
  /** A fonte respondeu: o período pedido ainda não saiu. Também é resposta; `tentar_de_novo_em` diz quando sai, se ela disser. */
  | 'DADO_NAO_PUBLICADO'
  /** O órgão respondeu: o prazo do ato já terminou. Não repete nem vai à fila morta. */
  | 'PRAZO_ENCERRADO'
  | 'CAPTCHA'
  /** A capacidade dá ciência e precisa de cartão aprovado. */
  | 'DA_CIENCIA'
  /** A conexão ou o escritório chegou ao teto do mês. */
  | 'TETO_CUSTO'
  | 'CONEXAO_INATIVA'
  /** O formato deste serviço ainda não foi confirmado contra o real: desligado até o ensaio. */
  | 'AGUARDANDO_ENSAIO'
  | 'CONECTOR_DESCONHECIDO'
  | 'ENTRADA_INVALIDA'

/** Códigos que são resposta da fonte: ela está de pé e atendeu. Contam como sucesso para a saúde e para o custo. */
export const RESPOSTAS_DE_NEGOCIO: ReadonlySet<CodigoConector> = new Set(['NAO_ENCONTRADO', 'DADO_NAO_PUBLICADO', 'PRAZO_ENCERRADO'])

export interface FilaAndou {
  /** O cursor na posição em que o órgão está. */
  cursor: Record<string, unknown>
  /** O trecho que passou sem ser lido, inclusive. */
  de: number
  ate: number
}

export class ErroConector extends Error {
  readonly codigo: CodigoConector
  readonly tentar_de_novo_em: Date | null
  /** Código do fornecedor (cStat 656, HTTP 429), para o diagnóstico. */
  readonly codigo_externo: string | null
  /** Captura: o cursor corrigido por uma resposta de negócio. */
  readonly cursor: Record<string, unknown> | null
  /**
   * Captura: a recusa diz que a fila andou sem nós (o 656 informa o NSU em que o órgão está). Quem
   * decide se é página nossa que se perdeu ou outro sistema na mesma fila é a estrutura.
   */
  readonly andou: FilaAndou | null
  constructor(codigo: CodigoConector, mensagem: string, o: { tentar_de_novo_em?: Date | null; codigo_externo?: string | null; cursor?: Record<string, unknown>; andou?: FilaAndou } = {}) {
    super(mensagem)
    this.name = 'ErroConector'
    this.codigo = codigo
    this.tentar_de_novo_em = o.tentar_de_novo_em ?? null
    this.codigo_externo = o.codigo_externo ?? null
    this.cursor = o.cursor ?? null
    this.andou = o.andou ?? null
  }
}

/* ---------- O que o conector recebe ---------- */

export interface Cliente {
  id: string
  nome: string
  documento: string
  /** A UF do perfil fiscal vigente (`SP`); vazia quando o cadastro ainda não tem perfil. */
  uf: string | null
}

/** O contexto de uma chamada. Sem banco: aqui só se fala com fora. */
export interface ContextoConector {
  readonly escritorio_id: string
  /** Vazio no conector global. */
  readonly conexao_id: string | null
  readonly execucao_id: string
  /** Vazio também no conector global: a resposta serve a todos, então não pode depender do cliente. */
  readonly cliente: Cliente | null
  /** De quem é a credencial escolhida (o CNPJ do certificado do escritório). Nunca o segredo. */
  readonly titular: { nome: string | null; documento: string | null } | null
  /** Configuração da conexão (validada por `configuracao` da definição). */
  readonly configuracao: Record<string, unknown>
  readonly ambiente: 'producao' | 'teste'
  readonly sinal: AbortSignal
  agora(): Date
  /**
   * A única saída de rede. Com `credencial`, o pedido sai pelo cofre, autenticado do jeito declarado
   * em `pedidos` (o segredo não passa por aqui); sem ela, sai direto. Nos dois casos o host tem de estar em `hosts` e redirecionamento
   * não é seguido. Rede, tempo esgotado e credencial recusada já viram `ErroConector`; status HTTP
   * de erro volta como resposta, para o conector ler.
   */
  http(p: PedidoHttps & { credencial?: boolean }): Promise<RespostaHttps>
  /** O cofre monta e assina o evento da NF-e com o certificado do cliente. Devolve o XML do evento. */
  assinarEventoNfe(e: { nome: NomeEventoNfe; chave: string; justificativa: string | null }): Promise<string>
}

/* ---------- Capacidades ---------- */

interface CapacidadeBase {
  nome: string
  nivel: NivelCapacidade
  descricao: string
  /** O serviço do termo que a credencial precisa ter. */
  servico: ServicoAutorizado
  /** Credencial exigida, na ordem de preferência; `null` para fonte pública. */
  credencial: TipoCredencial[] | null
  /** Os pedidos que levam a credencial. O cofre recusa qualquer outro. */
  pedidos?: PedidoPermitido[]
  /** O que o cofre pode assinar por esta capacidade. */
  assina?: PoliticaCapacidade['assina']
  irreversivel?: boolean
  da_ciencia?: boolean
  /** A ferramenta do cartão que autoriza. Obrigatório no irreversível e no que dá ciência; conferido aqui e no cofre. */
  cartao?: { ferramenta: string }
  /** Preço de tabela por chamada, em centavos (aceita fração), com a referência da tabela. */
  custo?: { centavos: number; tabela_ref: string }
  /** Limites do fornecedor, além dos do conector. */
  ritmo?: LimiteRitmo[]
  /** Teto de tempo da chamada inteira. Padrão 60 s. */
  tempo_ms?: number
}

export interface LimiteRitmo {
  /** Sobre o que o limite conta. `cliente` usa a raiz do CNPJ; `fonte` soma todos os escritórios (só em conector global). */
  escopo: 'escritorio' | 'conexao' | 'cliente' | 'fonte'
  maximo: number
  janela_segundos: number
}

export interface Consulta<E extends z.ZodObject = z.ZodObject, S extends z.ZodType = z.ZodType> extends CapacidadeBase {
  tipo: 'consulta'
  entrada: E
  saida: S
  /** Resposta guardada: repetir dentro da janela custa zero e volta com `cache: true` (API_INTERNA 2.8). */
  cache_segundos?: number
  /** A resposta não depende do cliente (o cadastro de um CNPJ): a guardada serve ao escritório inteiro. */
  mesmo_para_todos?: boolean
  /**
   * Se a fonte cair, a resposta guardada pode ser servida por mais este tempo depois de vencer, sempre
   * marcada (`vencido` na resposta) e só a quem pediu com `aceita_vencido`. Sem este campo, nunca: é o
   * caso do dado que só vale no dia (a PTAX de hoje).
   */
  dado_vencido?: { ate_segundos: number }
  executar: (entrada: z.output<E>, x: ContextoConector) => Promise<z.input<S>>
}

export interface Envio<E extends z.ZodObject = z.ZodObject, S extends z.ZodType = z.ZodType> extends CapacidadeBase {
  tipo: 'envio'
  entrada: E
  saida: S
  /** Chave natural do efeito (id da mensagem, da cobrança, do evento). Única por conexão e capacidade. */
  chave: (entrada: z.output<E>) => string
  executar: (entrada: z.output<E>, x: ContextoConector & { chave: string; anotarEnvio: (marca: string) => Promise<void> }) => Promise<z.input<S>>
  /**
   * O que identifica, na resposta, qual envio o órgão tem: o digest do evento, o hash do arquivo. Nulo quando
   * ele não diz. Quem declara chama `x.anotarEnvio(marca)` logo antes de mandar. Com isto o recibo fica com o
   * pedido que enviou, mesmo que um envio antigo apareça depois de um novo, e o que veio de fora não é de ninguém.
   */
  marca?: (dados: z.output<S>) => string | null
  /**
   * Pergunta ao fornecedor se a chave já entrou, antes de repetir um envio que caiu no meio.
   * Sem ela, um envio em dúvida para em `em_duvida` e uma pessoa decide: nunca repete às cegas. Com
   * `excludentes`, a pergunta é feita antes de todo envio: `primeira` diz que nada nosso pode ter saído, e
   * `marcas`, os envios nossos que saíram. Entre dois registros que servem, o nosso é o que está nelas.
   */
  consultar?: (chave: string, entrada: z.output<E>, x: ContextoConector & { primeira: boolean; marcas: string[] }) => Promise<z.input<S> | null>
  /** Repetir não faz mal nem deixa dúvida: o fornecedor responde que já tinha (a ciência da NF-e). */
  repetivel?: boolean
  /**
   * Mandar o mesmo envio outra vez não faz dois atos (a SEFAZ recusa o mesmo evento com 573). Só com isto a Heild
   * repete sozinha um envio que pode ter saído e que `consultar` não mostra. Sem isto, ela só pergunta: o "não
   * aparece" não prova nada, e uma pessoa decide.
   */
  repetir_e_seguro?: true
  /** As chaves que se contradizem, esta inclusive (confirmar e desconhecer a mesma nota): só uma delas sai. */
  excludentes?: (entrada: z.output<E>) => string[]
  /**
   * O que o banco já sabe e impede o envio: devolve a mesma recusa (e o mesmo `codigo_externo`) que o órgão
   * daria. Nulo: pode seguir. É perguntado logo antes de sair, sempre; e já na posse, quando nada pode ter
   * saído. Com um envio em dúvida, quem responde primeiro é o órgão: perguntar não envia nada, e é o que
   * encerra a dúvida.
   */
  impedimento?: (tx: Tx, r: { entrada: z.output<E>; cliente_id: string | null; agora: Date }) => Promise<ErroConector | null>
  /**
   * A recusa com este `codigo_externo` é um registro contrário, que uma pessoa pode ver e mandar passar por
   * cima. Sem isto, ou com qualquer outro código, o que o órgão recusa na consulta nunca sai. Quando são
   * vários registros, o código traz todos, separados por vírgula, e a decisão vale para os que ela viu.
   */
  recusaVencivel?: (codigo_externo: string) => boolean
  /**
   * O envio ficou em dúvida e uma pessoa conferiu no portal do órgão que ele entrou: o que se registra a
   * partir do protocolo que ela informou. Sem isto, só dá para dizer que não saiu. Havendo `consultar`, a
   * palavra dela não conclui: o órgão é perguntado, e o envio segue em dúvida, à vista, até ele mostrar.
   */
  conferidoPorPessoa?: (r: { protocolo: string }) => z.input<S>
  /** O que há de errado com o protocolo que a pessoa informou (é o da nota, e não o do evento), ou `null`. */
  recusarProtocolo?: (tx: Tx, r: { entrada: z.output<E>; protocolo: string; cliente_id: string | null }) => Promise<string | null>
  /**
   * Grava o efeito na plataforma, na mesma transação que marca o envio como feito. Roda uma vez por chave.
   * `pessoa_id` é quem deu a ordem que concluiu, se foi uma. `por_cima_de` traz os registros contrários que uma pessoa viu e mandou passar por cima, se foi assim.
   * `cartao_id` é o do pedido que perguntou; `envio`, o do pedido cujo envio o órgão tem (veja `marca`).
   */
  aoConcluir?: (r: { entrada: z.output<E>; dados: z.output<S>; cliente_id: string | null; cartao_id: string | null; envio: { cartao_id: string | null } | null; por_cima_de: string | null; pessoa_id: string | null }, f: FacilidadesProcessamento) => Promise<void>
}

/** Um item que chegou de fora, como veio. */
export interface ItemBruto {
  /** Id do fornecedor (NSU, id da mensagem). Repetido na mesma conexão e cliente é contado, não gravado. */
  id_externo: string
  /** Rótulo do tipo do item (`resNFe`, `procNFe`, `mensagem`). */
  tipo: string
  /** O conteúdo como chegou (a estrutura comprime e guarda). */
  conteudo: string | Uint8Array
  metadados?: Record<string, unknown>
}

export interface PaginaCaptura {
  itens: ItemBruto[]
  /** Cursor depois desta página. Só é gravado junto com os itens dela. */
  cursor: Record<string, unknown>
  ha_mais: boolean
  /** Quando dá para perguntar de novo (o 137 do DF-e pede 1 h). Sem ela, vale a frequência da capacidade. */
  proxima_em?: Date | null
  /** Algo que não impede a captura e o diagnóstico precisa ver (o 656 que o conector contornou). */
  aviso?: { codigo: string; texto: string }
}

export interface Captura extends CapacidadeBase {
  tipo: 'captura'
  /** `cliente`: um cursor por cliente. `conexao`: um só. */
  por: 'cliente' | 'conexao'
  cursor_inicial: Record<string, unknown>
  /** De quanto em quanto tempo procurar quando nada diz o contrário. */
  frequencia_segundos: number
  /** Teto de páginas por execução; o resto continua na próxima. Padrão 20. */
  max_paginas?: number
  /**
   * A fila do órgão é uma só por CNPJ: se outro sistema também lê, cada um fica com metade. Só liga
   * quando alguém disser que não há outro, ou quiser ligar assim mesmo.
   */
  fila_unica?: boolean
  /** Por quantos dias o órgão guarda o que distribui. Ficar mais que isso sem consultar perde documento de vez. */
  guarda_dias?: number
  buscar: (cursor: Record<string, unknown>, x: ContextoConector) => Promise<PaginaCaptura>
  /** Busca um número só da fila, para preencher o que passou sem ser lido. `null`: o órgão não tem mais. */
  preencher?: { maximo_por_hora: number; buscar: (numero: number, x: ContextoConector) => Promise<ItemBruto | null> }
  /** Transforma o bruto em dado da plataforma. Idempotente: pode rodar de novo sobre o mesmo item. */
  processar: (item: ItemGuardado, f: FacilidadesProcessamento) => Promise<ResultadoProcessamento>
  /**
   * Uma vez por lote processado, na mesma transação: o lugar do evento agrupado ("12 documentos da
   * Empresa X"), em vez de um evento por item.
   */
  aoConcluirLote?: (r: { cliente_id: string | null; resultados: (ResultadoProcessamento & { item: ItemGuardado })[] }, f: FacilidadesProcessamento) => Promise<void>
}

export interface ItemGuardado extends Omit<ItemBruto, 'conteudo'> {
  id: string
  escritorio_id: string
  conexao_id: string
  cliente_id: string | null
  conteudo: Buffer
  recebido_em: Date
}

/** O processamento grava na transação da estrutura (RLS do escritório): item, dado e evento juntos. */
export interface FacilidadesProcessamento {
  tx: Tx
  agora(): Date
  evento: (e: { nome: string; texto: string; ferramenta?: string; cliente_id?: string | null; setor?: string | null; resultado_ref?: string | null; argumentos_resumo?: unknown; visivel?: boolean }) => Promise<string>
  /** Pede uma capacidade de envio ou consulta para depois do commit (nunca chama fora com a transação aberta). */
  pedir: (p: { capacidade: string; entrada: Record<string, unknown>; cliente_id?: string | null; depois?: Date }) => Promise<void>
  /** O ato está no órgão: se o selo da decisão com que ele saiu não confere mais, a administração é avisada, uma vez por cartão. Devolve o motivo, para ficar no que se registrar; nulo, confere. */
  conferirAprovacao: (p: { de: { cartoes: (string | null)[]; incerto: boolean }; cliente_id?: string | null; nome: string; numero?: string | null }) => Promise<string | null>
  /** O pedido que parou neste ato deixa de dizer que ele pode sair de novo: o órgão já o tem. */
  contarQueEstaNoOrgao: (p: { ferramenta: string; chave: string; numero?: string | null }) => Promise<void>
}

export type ResultadoProcessamento = { situacao: 'novo' | 'duplicado' | 'ignorado'; ref?: string | null }

export type Capacidade = Consulta | Envio | Captura

/* ---------- Webhook ---------- */

export interface PedidoWebhook {
  cabecalhos: Record<string, string>
  corpo: Uint8Array
  recebido_em: Date
}

export interface Webhook {
  /** Captura que processa o que chega (os itens entram na mesma fila, com a mesma deduplicação). */
  capacidade: string
  /** Como o fornecedor assina, e o campo da credencial que tem o segredo. */
  hmac?: PoliticaCapacidade['hmac']
  /** Confere a assinatura. `hmac` pergunta ao cofre; o segredo não aparece. */
  verificar: (p: PedidoWebhook, f: { hmac: (o: { mensagem: Uint8Array; assinatura: string }) => Promise<boolean> }) => Promise<boolean>
  /**
   * A hora que o fornecedor assinou junto. Declarada, o aviso com mais de 5 minutos é recusado: um
   * aviso copiado não serve depois. Sem ela, a repetição para na deduplicação pelo `id_externo`.
   */
  assinado_em?: (p: PedidoWebhook) => Date | null
  extrair: (p: PedidoWebhook) => (ItemBruto & { cliente_id?: string | null })[]
}

/* ---------- Conector ---------- */

export interface DefinicaoConector {
  id: string
  nome: string
  familia: FamiliaConector
  /**
   * `global`: fonte pública, sem credencial. Só tem consultas; não há conexão a habilitar, pausar ou
   * configurar, e cache e ritmo são da plataforma. O teto do conector é `teto_padrao_centavos`, por
   * escritório. Padrão `escritorio`.
   */
  escopo?: 'escritorio' | 'global'
  perfil: 'nacional' | 'por_uf' | 'por_municipio'
  versao_adaptador: string
  versao_api_externa: string
  /** Setor dono (recebe o aviso da fila morta), pelo código. */
  setor: string
  /**
   * O que falta confirmar contra o serviço real (não há fonte oficial do formato). Com isto, o conector
   * nasce desligado e só anda quando a configuração o listar em `HEILD_CONECTORES_CONFIRMADOS`. `null` diz
   * que o formato foi conferido em fonte oficial: quem define um conector tem de responder a isto.
   */
  a_confirmar: string | null
  /** Lista fechada de hosts. A do ambiente de teste vale só em `ambiente: 'teste'`. */
  hosts: string[]
  hosts_teste?: string[]
  credenciais_aceitas: TipoCredencial[]
  modo_teste: 'sandbox' | 'producao_restrita' | 'credito_de_teste' | 'nenhum'
  risco_mudanca: 'baixo' | 'medio' | 'alto'
  /** Teto mensal que a conexão nasce com (centavos). Sem custo, não se aplica. */
  teto_padrao_centavos?: number
  /** Uma vez por dia, em cada escritório com captura, na transação dele: prazos que correm mesmo sem documento novo. */
  ronda?: (f: FacilidadesProcessamento & { escritorio_id: string }) => Promise<void>
  /** Esquema da configuração da conexão (nunca segredo). */
  configuracao?: z.ZodObject
  capacidades: Record<string, Capacidade>
  webhook?: Webhook
  /** Prova barata de que a conexão funciona (`conector.testar`). Sem ela, a conexão fica ativa ao vincular a credencial. */
  testar?: { servico: ServicoAutorizado; pedidos?: PedidoPermitido[]; executar: (x: ContextoConector) => Promise<{ detalhe: string }> }
}

/* ---------- Como se chama ---------- */

export interface PedidoChamada {
  escritorio_id: string
  conector: string
  /** Só quando o escritório tem mais de uma conexão do mesmo conector (dois números de WhatsApp). */
  conexao_id?: string
  capacidade: string
  entrada: Record<string, unknown>
  cliente_id?: string | null
  /** Ignora o cache; exige motivo (API_INTERNA 2.8). */
  forcar?: { motivo: string }
  /**
   * Aceita resposta vencida se a fonte falhar e a consulta permitir. Quem pede tem de mostrar a data e
   * o aviso. Cálculo e captura não pedem: dado degradado nunca entra neles como se fosse atual.
   */
  aceita_vencido?: boolean
  /** Pessoa que autorizou passar do teto do mês. Job e integrante não passam. */
  acima_do_teto?: { usuario_id: string; motivo: string }
  /** Cartão aprovado, exigido por capacidade que dá ciência ou é irreversível: da ferramenta dela e com esta mesma entrada. */
  cartao_id?: string | null
  /** Envio que o motor reservou: na posse, o conector confere que a reserva ainda é desta execução. */
  reserva?: { chave: string; execucao_id: string }
  /** A porta de saída do motor: chamada logo antes de mandar, depois de perguntado se o anterior chegou. Se ela recusa, nada sai. */
  ao_sair?: () => Promise<void>
}

export interface RespostaChamada<S = unknown> {
  dados: S
  cache: boolean
  /** Quando a fonte deu esta resposta. */
  obtido_em: Date
  /** Só com `aceita_vencido`: a fonte falhou (`motivo`) e esta é a última resposta dela, vencida desde `desde`. */
  vencido: { desde: Date; motivo: CodigoConector } | null
  /** Envio repetido: o efeito já tinha saído e esta é a resposta dele. */
  repetido: boolean
  /** O cartão do pedido cujo envio o órgão tem; `cartao_id` nulo, veio de fora. Ausente: a resposta não diz qual é. */
  envio?: { cartao_id: string | null }
  /** O ato está registrado, e o selo da aprovação dele (ou de uma das que podem ser) não confere: o motivo. */
  aprovacao_a_conferir?: string
  custo_centavos: number
  execucao_id: string
}

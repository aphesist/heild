/**
 * O formato padrão de resposta dos integrantes, `heild.resposta@2`, como a tela lê (o contrato é do
 * servidor: `pacotes/integrantes/src/resposta.ts`). A resposta vem pronta do integrante e a tela
 * mostra como veio: não reescreve o texto nem o título.
 */
export type ValorResposta = string | number | boolean | null
export type TipoDadoResposta = 'cliente' | 'competencia' | 'valor' | 'setor' | 'procedimento' | 'canal' | 'documento' | 'data' | 'quantidade' | 'categoria' | 'texto'

export interface OpcaoResposta {
  valor: ValorResposta
  rotulo: string
}

export interface SuposicaoServidor {
  campo: string
  rotulo: string
  valor: ValorResposta
  tipo: TipoDadoResposta
  opcoes: OpcaoResposta[]
  origem: 'regra' | 'modelo' | 'pessoa' | 'pedido'
  confianca: number | null
}

export interface LacunaServidor {
  id: string
  campo: string
  rotulo: string
  tipo: TipoDadoResposta
  /** Onde o marcador "[rótulo]" está em `texto`. */
  posicao: { inicio: number; fim: number } | null
  opcoes: OpcaoResposta[]
}

export type CartaoVisual = { tipo: 'tabela'; titulo: string; colunas: string[]; linhas: (string | number)[][] } | { tipo: 'lista'; titulo: string; itens: string[] } | { tipo: 'aviso'; titulo: string; texto: string }

export type TipoRespostaServidor = 'concluido' | 'aguardando_aprovacao' | 'nao_consegui' | 'na_fila' | 'em_execucao' | 'falhou' | 'cancelado' | 'pergunta' | 'sem_procedimento' | 'negado'

export interface RespostaHeild {
  formato: 'heild.resposta@2'
  de: { tipo: 'integrante' | 'assistente'; id: string; setor: string; nome: string }
  tipo: TipoRespostaServidor
  titulo: string
  texto: string
  cartoes: CartaoVisual[]
  acao: { cartao_id: string; tipo: string; resumo_humano: string; expira_em: string | null } | null
  opcoes: { id: string; rotulo: string }[]
  dados: Record<string, ValorResposta>
  origem: { procedimento: string | null; execucao_id: string | null; pedido_id: string | null; posicao_na_fila: number | null }
  suposicoes: SuposicaoServidor[]
  lacunas: LacunaServidor[]
}

/** O que `assistente.pedir` e `assistente.obter` devolvem. */
export interface PedidoRespondido {
  pedido_id: string
  estado: string
  encaminhado_para: { integrante_id: string; setor: string; nome: string } | null
  suposicao_de_rota: SuposicaoServidor | null
  resposta: RespostaHeild
}

/** O que `assistente.prever_suposicoes` devolve (só regras: nada é executado). */
export interface PreviaServidor {
  procedimento: { id: string; nome: string; setor: string } | null
  suposicoes: SuposicaoServidor[]
  lacunas: LacunaServidor[]
}

import type { ConferirHmac, ContextoCanal, ItemBruto, PedidoWebhook } from '../externo.ts'

export const CONECTORES = ['whatsapp_web', 'whatsapp_cloud', 'gmail', 'graph', 'email_local'] as const
export type Conector = (typeof CONECTORES)[number]

/** O que o canal diz, já sem o sotaque do fornecedor. Sempre dado, nunca instrução. */
export type EventoCanal =
  | {
      tipo: 'mensagem'
      id: string
      chat_id: string
      de_mim: boolean
      /** Saiu por nós (eco) ou pelo aparelho/webmail do escritório. */
      pela_api: boolean
      /** Nossa mensagem, quando o fornecedor devolve a referência (Cloud API, cabeçalho do e-mail). */
      referencia: string | null
      texto: string
      midias: MidiaExterna[]
      responde_a: string | null
      em: Date
      nome: string | null
      telefone: string | null
      /** O número da sessão que recebeu, quando o fornecedor diz. */
      numero?: string | null
      /**
       * `rfc_id`: o Message-ID, que a resposta cita para o fio não se partir no cliente. `autenticado`:
       * o provedor da caixa provou (DMARC) que o endereço do remetente é dele mesmo.
       */
      email?: { assunto: string; fio: string; rfc_id: string | null; autenticado: boolean }
    }
  | { tipo: 'entrega'; id: string; situacao: 'enviada' | 'entregue' | 'lida' | 'falhou'; referencia: string | null; erro: { codigo: string; mensagem: string } | null; em: Date }
  | { tipo: 'apagada'; id: string; em: Date }
  | { tipo: 'editada'; id: string; texto: string; em: Date }
  | { tipo: 'sessao'; situacao: SituacaoSessao; motivo: string | null; restricao: Restricao | null; em: Date; numero?: string | null }

export type SituacaoSessao = 'conectando' | 'aguardando_qr' | 'conectado' | 'caido' | 'desligado'
export interface Restricao {
  codigo: string
  ate: Date | null
}
export interface MidiaExterna {
  /** Como o adaptador acha o arquivo de novo (URL do WAHA, id da mídia da Meta, id do anexo). */
  ref: string
  nome: string | null
  mime: string | null
  tamanho: number | null
}

export interface Saida {
  mensagem_id: string
  /** Id da mensagem no WhatsApp, derivado do nosso: repetir a mesma mensagem não duplica no aparelho. */
  id_proprio: string
  chat_id: string
  texto: string
  responde_a: string | null
  anexos: { nome: string; mime: string; bytes: Uint8Array }[]
  /** Modelo aprovado (Cloud API, fora da janela de 24 h). */
  modelo: { nome: string; idioma: string; variaveis: string[] } | null
  /** Sem o nome do contato: ele é do cadastro, que um integrante também escreve, e o endereço basta. */
  email: { assunto: string; fio: string | null; rfc_id: string | null } | null
}

/** Item bruto com o que a fila de entrada precisa: de que canal é, em que ordem e quando aconteceu. */
export interface ItemEntrada extends ItemBruto {
  ref_canal: string
  chave_ordem: string
  ocorrido_em: Date
}

export interface AdaptadorCanal {
  conector: Conector
  midia: 'whatsapp' | 'email'
  hosts: () => string[]
  /** Segredo do canal (`canal_<id>`) e, se for o caso, o da plataforma. */
  segredo_da_plataforma: boolean
  configuracao: (canal: { ref_externa: string; endereco: string }) => Record<string, unknown>
  enviar(x: ContextoCanal, s: Saida): Promise<{ id_externo: string; fio?: string }>
  /** A mensagem já saiu? `null`: não saiu, pode repetir. Sem este método, dúvida fica com uma pessoa. */
  conferir?(x: ContextoCanal, s: { mensagem_id: string; id_proprio: string; chat_id: string; tem_anexo: boolean }): Promise<{ id_externo: string } | null | 'nao_sei'>
  /** "Visto" e "digitando" antes de responder (ritmo humano; WHATSAPP.md, 3). */
  preparar?(x: ContextoCanal, chat_id: string, visto: string | null, esperar: () => Promise<void>): Promise<void>
  normalizar(bruto: { tipo: string; conteudo: unknown }): EventoCanal | null
  webhook?: {
    verificar(p: PedidoWebhook, f: { hmac: ConferirHmac }): Promise<boolean>
    extrair(p: PedidoWebhook): ItemEntrada[]
    /** Aperto de mão da assinatura do webhook (Meta). */
    desafio?(consulta: Record<string, string>, token: string | null): string | null
  }
  /** Leitura por cursor (caixas de e-mail). */
  buscar?(x: ContextoCanal, cursor: Record<string, unknown> | null): Promise<{ itens: ItemEntrada[]; cursor: Record<string, unknown>; ha_mais: boolean }>
  telefoneDe?(x: ContextoCanal, chat_id: string): Promise<string | null>
  chatDe?(x: ContextoCanal, telefone: string): Promise<string | null>
  baixar(x: ContextoCanal, m: MidiaExterna, mensagem_externa: string): Promise<{ bytes: Uint8Array; mime: string | null }>
  /** Liga o canal: cria a sessão (WAHA) ou prova que a credencial é desse número/caixa (os outros). */
  conectar(x: ContextoCanal): Promise<{ situacao: SituacaoSessao; endereco?: string }>
  qr?(x: ContextoCanal): Promise<{ mime: string; base64: string } | null>
  desconectar?(x: ContextoCanal): Promise<void>
  /** `numero`: o que está de fato na sessão, quando o fornecedor diz (só vale se for o do cadastro). */
  saude(x: ContextoCanal): Promise<{ situacao: SituacaoSessao; motivo: string | null; restricao: Restricao | null; numero?: string | null }>
}

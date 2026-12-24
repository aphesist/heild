import { randomUUID } from 'node:crypto'
import { acharPedido } from '@heild/cofre'
import type { Autenticacao, PedidoHttps, RespostaHttps } from '@heild/cofre/contrato'
import { ErroConector, politicaDe, type ContextoConector, type DefinicaoConector, type PedidoChamada, type RespostaChamada } from '@heild/conectores'
import type { Tx } from '@heild/processos'
import type { NomeEscrita } from './entradas.ts'

/**
 * As duas portas para fora. O Financeiro nunca fala HTTP: pede uma capacidade.
 *
 * `PortaConectores` é a execução da E4-A (credencial do cofre, retentativa, ritmo, eventos). O
 * contrato e a execução são os do pacote de conectores. Sem porta ligada, a emissão fica pendente e a tela
 * mostra que falta a conexão: nada finge que saiu.
 */
export interface PortaConectores {
  chamar(p: PedidoChamada & { conexao_ref: string | null; configuracao: Record<string, unknown>; ambiente: 'producao' | 'teste' }): Promise<RespostaChamada>
}

/** A ligação com a E4-A: `portaDaEstrutura((p) => conectores.chamar(p))`. Conta, ambiente e credencial são da conexão de lá (`conexao_ref`). */
export const portaDaEstrutura = (chamar: (p: PedidoChamada & { conexao_id?: string }) => Promise<RespostaChamada>): PortaConectores => ({
  chamar: ({ conexao_ref, configuracao: _c, ambiente: _a, ...p }) => chamar({ ...p, ...(conexao_ref ? { conexao_id: conexao_ref } : {}) }),
})

/**
 * Os cartões que a fila pede. Quem cria e quem cancela é o executor (servidor/src/cartoes-do-sistema.ts):
 * nenhum arquivo deste pacote escreve em `cartao_aprovacao`.
 */
export interface PortaCartoes {
  /** Pede `operacao` em nome do sistema, na transação da fila. `recusa`: a regra não deixa, ou não há quem decida. */
  pedir(tx: Tx, escritorio_id: string, operacao: NomeEscrita, entrada: Record<string, unknown>): Promise<{ cartao_id: string } | { recusa: string; codigo: string }>
  /** Marca como expirados os que passaram do prazo (em `agora`) sem decisão, e diz quais destes expiraram (agora ou ao tentar decidir). */
  vencer(tx: Tx, escritorio_id: string, cartao_ids: string[], agora: Date): Promise<string[]>
  /** Só os que o sistema pediu e ninguém decidiu. */
  cancelar(tx: Tx, escritorio_id: string, cartao_ids: string[], motivo: string): Promise<void>
}

/** Emissão da NFS-e do escritório. Encaixa em `pacotes/notas` quando ele existir (E4-A). */
export interface PedidoNota {
  escritorio_id: string
  /** A mesma chave nunca vira duas notas: quem implementa consulta antes de repetir. */
  chave: string
  tomador: { nome: string; documento: string }
  competencia: string
  codigo_servico: string
  descricao: string
  valor_centavos: number
  moeda: 'BRL'
  retencoes: string[]
}
export interface PortaNotas {
  emitir(p: PedidoNota): Promise<{ numero: string; id_externo: string }>
  /** Null: a nota desta chave não saiu. */
  consultar(p: { escritorio_id: string; chave: string }): Promise<{ numero: string; id_externo: string } | null>
  cancelar(p: { escritorio_id: string; id_externo: string; motivo: string }): Promise<void>
}

/**
 * Execução mínima para desenvolvimento e teste, com a rede trocada por um simulador. Não é a da
 * E4-A: sem cofre, sem ritmo, sem fila morta, e sem esperar o ensaio de quem tem `a_confirmar`.
 * Respeita o que importa aqui: entrada e saída pelo esquema, e só os pedidos que a capacidade declara,
 * conferidos pela mesma regra do cofre. O simulador recebe a autenticação que o cofre poria.
 */
export type HttpLocal = (p: PedidoHttps & { autenticacao: Autenticacao[] }) => Promise<RespostaHttps>
export function portaLocal(o: { conectores: DefinicaoConector[]; http: HttpLocal; agora?: () => Date }): PortaConectores {
  const porId = new Map(o.conectores.map((c) => [c.id, c]))
  return {
    async chamar(p) {
      const c = porId.get(p.conector)
      const cap = c?.capacidades[p.capacidade]
      if (!c || !cap || cap.tipo === 'captura') throw new ErroConector('CONECTOR_DESCONHECIDO', `${p.conector}.${p.capacidade} não existe.`)
      const e = cap.entrada.safeParse(p.entrada)
      if (!e.success) throw new ErroConector('ENTRADA_INVALIDA', e.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
      const politica = politicaDe(c)
      const execucao_id = `cx${randomUUID()}`
      const x: ContextoConector = {
        escritorio_id: p.escritorio_id, conexao_id: p.conexao_ref ?? 'local', execucao_id, cliente: null, configuracao: p.configuracao, ambiente: p.ambiente, sinal: AbortSignal.timeout(cap.tempo_ms ?? 60_000), agora: o.agora ?? (() => new Date()),
        // Fora dos pedidos declarados, o cofre recusa e a credencial não sai.
        http: async (r) => o.http({ ...r, autenticacao: acharPedido(politica, politica.capacidades[p.capacidade]!, r, p.ambiente).autenticacao }),
        titular: null,
        assinarEventoNfe: () => Promise.reject(new ErroConector('CREDENCIAL', 'Sem cofre na execução local.')),
      }
      const bruto: unknown = cap.tipo === 'envio' ? await cap.executar(e.data as never, { ...x, chave: cap.chave(e.data as never), anotarEnvio: async () => {} }) : await cap.executar(e.data as never, x)
      const s = cap.saida.safeParse(bruto)
      if (!s.success) throw new ErroConector('ESQUEMA_EXTERNO', 'Saída fora do esquema da capacidade.')
      return { dados: s.data, cache: false, obtido_em: x.agora(), vencido: null, repetido: false, custo_centavos: 0, execucao_id }
    },
  }
}

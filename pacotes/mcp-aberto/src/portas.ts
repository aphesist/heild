import type { CodigoErro, Contexto, FerramentaEscrita, FerramentaLeitura, Perfil, Registro } from '@heild/dominio'
import type postgres from 'postgres'

/**
 * O que o MCP aberto pede à API (`servidor/src/mcp-aberto.ts` entrega). O pacote não importa o
 * servidor: a mesma sessão, a mesma leitura e o mesmo executor da tela chegam por aqui, e nada
 * além disto. Não existe porta que execute uma escrita: só `propor`.
 */

export type Sql = postgres.Sql<Record<string, unknown>>
export type Tx = postgres.TransactionSql<Record<string, unknown>>

/** A pessoa que entrou na tela de consentimento (ou na API, para a gestão). */
export interface Pessoa {
  escritorio_id: string
  usuario_id: string
  perfil: Perfil
  aal: 'aal1' | 'aal2'
  /** O id do login no Supabase Auth; nulo na demonstração. */
  auth_id: string | null
  /** A sessão de login (vai para o evento). */
  sid: string
}

/** Quem autorizou e por qual aplicativo: vai em todo cartão e evento. */
export interface OrigemExterna {
  conexao_id: string
  aplicativo: string
  fornecedor: string
}

export interface SessaoExterna {
  escritorio_id: string
  usuario_id: string
  perfil: Perfil
  /** O nível do login que autorizou a conexão. */
  aal: 'aal1' | 'aal2'
  ctx: Contexto
  origem: OrigemExterna
}

export interface Resultado {
  status: number
  corpo: unknown
}

/** Decide se uma linha cabe nos escopos da conexão (por cima do que a pessoa pode). */
export type Recorte = (tabela: string, linha: Registro & Record<string, unknown>) => boolean

export interface PedidoDeProposta {
  ferramenta: FerramentaEscrita
  titulo: string
  entrada: Record<string, unknown>
  /** Mesma conexão, ferramenta e entrada: devolve o cartão que já está pendente. */
  impressao: string
  recorte: Recorte
  maximoPendentes: number
}

export interface Portas {
  sql: Sql
  /** Transação com o escritório fixado (RLS) e o papel da API. */
  noEscritorio<T>(escritorio_id: string, quem: string, fazer: (tx: Tx) => Promise<T>): Promise<T>
  /** O token do Supabase Auth (ou o de demonstração) vira a pessoa, com o segundo fator de quem precisa. */
  entrar(autorizacao: string | undefined): Promise<Pessoa>
  /** A pessoa da conexão com o perfil de agora; nulo se a conta não está ativa ou se falta o segundo fator. */
  sessaoDaConexao(c: { escritorio_id: string; usuario_id: string; aal: 'aal1' | 'aal2'; auth_id: string | null; origem: OrigemExterna }): Promise<SessaoExterna | null>
  /** A leitura da API, com o recorte da conexão por cima; anota no registro de leituras. */
  ler(s: SessaoExterna, f: FerramentaLeitura, entrada: Record<string, unknown>, recorte: Recorte): Promise<Resultado>
  /** A pessoa pode pedir esta ação hoje, neste setor (nulo: sem setor)? Processos incluídos. */
  podePedir(s: SessaoExterna, ferramenta: string, setor: string | null): boolean
  /** Confere a ação sem efeito e grava o cartão de aprovação. Nunca executa. */
  propor(s: SessaoExterna, p: PedidoDeProposta): Promise<Resultado>
  /** Recusa, como a pessoa que revoga, as propostas pendentes da conexão. Devolve quantas. */
  recusarPropostas(tx: Tx, u: Pessoa, conexao_id: string, comentario: string): Promise<number>
  /** Recusa, como o sistema, as propostas pendentes de uma conexão derrubada por segurança. Devolve quantas. */
  recusarPorSeguranca(tx: Tx, escritorio_id: string, conexao_id: string, comentario: string): Promise<number>
  /** Evento na cadeia do escritório, na transação. Sem perfil, quem age é o sistema. `visivel`: na linha do tempo. */
  evento(tx: Tx, p: { escritorio_id: string; perfil: Perfil | null; sessao: string | null; origem: 'tela' | 'api_externa' }, e: { nome: string; texto: string; ref: string; visivel?: boolean }): Promise<void>
  /** Aviso no sino da própria pessoa e dos Administradores ativos, com o atalho para as conexões. */
  avisarConexao(tx: Tx, p: { escritorio_id: string; usuario_id: string; conexao_id: string; titulo: string; corpo: string }): Promise<void>
  /** Limite por minuto: nulo se cabe, ou quando tentar de novo (ISO). */
  consumir(chave: string, porMinuto: number): string | null
  /** O erro da API, com código estável. */
  erro(codigo: CodigoErro, o?: { mensagem?: string; campo?: string; detalhes?: Record<string, unknown> }): Error
  /** Token de demonstração (nulo fora dela). */
  tokenDeDemonstracao: ((escritorio_id: string, usuario_id: string) => Promise<string | null>) | null
}

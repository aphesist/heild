import { SetorEsquema, alvoDaLinha, type NomeTabela } from '@heild/dominio'
import type { Recorte } from './portas.ts'

/**
 * Escopos do acesso (API_INTERNA 10.2: "nasce com os setores escolhidos e nunca passa do escopo da
 * pessoa que autorizou").
 *
 *  - `leitura`: o pedido do assistente, sem dizer setor. Na tela, a pessoa escolhe os setores e o
 *    que se grava é a lista: `leitura:geral leitura:fiscal ...`;
 *  - `leitura:geral`: cadastro de clientes e o que não é de um setor só;
 *  - `leitura:<setor>`: as linhas daquele setor;
 *  - `propor`: criar proposta (cartão de aprovação), sempre dentro dos setores acima.
 *
 * O escopo só estreita: cada linha passa antes pela função `autorizar` com o perfil de agora.
 */
export const PROPOR = 'propor'
export const LEITURA = 'leitura'
export const GERAL = 'geral'
export const ESCOPOS_DO_RECURSO = [LEITURA, PROPOR]
/** `offline_access` só nos metadados do servidor de autorização (a especificação pede fora do recurso). */
export const ESCOPOS_DO_SERVIDOR = [LEITURA, ...[GERAL, ...SetorEsquema.options].map((s) => `${LEITURA}:${s}`), PROPOR, 'offline_access']

const conhecidos = new Set(ESCOPOS_DO_SERVIDOR)

export interface EscopoPedido {
  /** Setores pedidos; nulo: todos os da pessoa. */
  setores: string[] | null
  propor: boolean
}

/** O `scope` do pedido. Nulo: veio algo, e nada que a Heild conheça. Sem `scope`: leitura e propostas. */
export function lerEscopo(texto: string | undefined): EscopoPedido | null {
  const partes = (texto ?? '').split(' ').filter(Boolean)
  if (!partes.length) return { setores: null, propor: true }
  const uteis = partes.filter((p) => conhecidos.has(p) && p !== 'offline_access')
  if (!uteis.length) return partes.every((p) => p === 'offline_access') ? { setores: null, propor: true } : null
  const setores = uteis.filter((p) => p.startsWith(`${LEITURA}:`)).map((p) => p.slice(LEITURA.length + 1))
  // Só `propor`: propor sem ver nada não serve; a pessoa escolhe os setores na tela.
  return { setores: uteis.includes(LEITURA) || !setores.length ? null : setores, propor: uteis.includes(PROPOR) }
}

export const escoposConcedidos = (setores: string[], propor: boolean): string[] => [...setores.map((s) => `${LEITURA}:${s}`), ...(propor ? [PROPOR] : [])]
export const setoresDosEscopos = (escopos: string[]): Set<string> => new Set(escopos.filter((e) => e.startsWith(`${LEITURA}:`)).map((e) => e.slice(LEITURA.length + 1)))

/** O setor de uma linha, ou `geral` quando ela não é de um setor. */
export function setorDaLinha(tabela: string, linha: Record<string, unknown>): string {
  return alvoDaLinha(tabela as NomeTabela, linha as never).setor_id ?? GERAL
}

/** A linha cabe nos setores da conexão? */
export function recorteDosEscopos(escopos: string[]): Recorte {
  const setores = setoresDosEscopos(escopos)
  return (tabela, linha) => setores.has(setorDaLinha(tabela, linha))
}

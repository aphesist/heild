import { urlDeDocumento, type Cliente } from './clientes.ts'
import type { Configuracao } from './config.ts'
import { PREFIXO } from './cripto.ts'
import { fornecedorDoRetorno, lerRetorno, retornoConfere } from './fornecedores.ts'
import type { Tx } from './portas.ts'

/**
 * Os conectores que o Administrador liberou, um a um. O endereço de retorno do fornecedor é
 * compartilhado (qualquer cliente do Power Platform recebe um em `global.consent.azure-apim.net`):
 * fazer parte da lista de fornecedores não prova que o conector é deste escritório. O cadastro
 * prova, pelo retorno exato ou pelo client_id, e é dele que sai o nome mostrado à pessoa.
 */
export interface Conector {
  id: string
  nome: string
  fornecedor: string
  tipo: 'retorno' | 'aplicativo'
  valor: string
}

export const MAXIMO_CONECTORES = 50
export const NAO_LIBERADO = 'Este conector não foi liberado pelo seu escritório. Se foi você que começou esta ligação, peça ao Administrador para liberar em Configurações. Se não foi, feche esta tela.'

export const conectoresAtivos = async (tx: Tx): Promise<Conector[]> => (await tx`select id, nome, fornecedor, tipo, valor from mcp_conector where removido_em is null order by nome, id limit ${MAXIMO_CONECTORES}`) as unknown as Conector[]

/** O conector liberado que corresponde a este pedido. O client_id é mais específico e vem antes. */
export async function conectorDoPedido(tx: Tx, cliente: Cliente, retorno: string): Promise<Conector | null> {
  const ativos = (await conectoresAtivos(tx)).filter((k) => k.fornecedor === cliente.fornecedor)
  return ativos.find((k) => k.tipo === 'aplicativo' && k.valor === cliente.client_id) ?? ativos.find((k) => k.tipo === 'retorno' && retornoConfere(retorno, [k.valor])) ?? null
}

/** De qual fornecedor é o que o Administrador informou? Nulo: não é de nenhum da lista. */
export async function fornecedorDoConector(tx: Tx, c: Configuracao, o: { tipo: Conector['tipo']; valor: string }): Promise<string | null> {
  if (o.tipo === 'retorno') return lerRetorno(o.valor) ? (fornecedorDoRetorno(o.valor, c.aplicativoLocal)?.id ?? null) : null
  if (!o.valor.startsWith(PREFIXO.cliente)) return urlDeDocumento(o.valor)
  const [r] = await tx`select fornecedor from mcp_cliente where client_id = ${o.valor} and tipo = 'registro'`
  return r && (r.fornecedor !== 'local' || c.aplicativoLocal) ? String(r.fornecedor) : null
}

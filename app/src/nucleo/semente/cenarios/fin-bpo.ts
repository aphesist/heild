import type { Fotografia, NomeTabela, Tabelas } from '../../modelo/entidades'
import type { Cenario } from '../cenario'
import { montador } from '../comum'

/**
 * Ajuda dos cenários do Financeiro e do BPO: nomes, valores e datas pedidos
 * pelo cenário (semente/cenario.ts), variando pelo índice para a lista não
 * ficar com linhas iguais. Tudo é determinístico: o mesmo cenário dá sempre a
 * mesma tela.
 */

export const HOJE = '2026-11-18'

const RAMOS = ['Padaria', 'Metalúrgica', 'Clínica', 'Transportes', 'Loja', 'Construtora', 'Auto Peças', 'Mercado', 'Studio', 'Confecções', 'Restaurante', 'Distribuidora']
const NOMES = ['São Jorge', 'Boa Esperança', 'Rota Norte', 'Primavera', 'Dois Irmãos', 'Vale Verde', 'Santa Clara', 'Aurora', 'Litoral', 'Horizonte']
const FINAIS = ['ME', 'Ltda', 'S.A.', 'Eireli']

/** Um nome de empresa. Sem eixo de texto, um em cada sete já é longo, como na vida real. */
export function empresa(c: Cenario, i: number): string {
  const base = `${RAMOS[i % RAMOS.length]} ${NOMES[(i * 7) % NOMES.length]}`
  if (c.texto === 'curto') return RAMOS[i % RAMOS.length]
  if (c.texto === 'sem-espaco') return `${base.replace(/\s/g, '')}_12345678000190_${i}`
  if (c.texto === 'longo' || i % 7 === 6) return `${base} Comércio, Importação e Representação de Produtos Alimentícios ${FINAIS[i % 4]}`
  return `${base} ${FINAIS[i % 4]}`
}

/** Texto de gente (fornecedor, descrição do extrato, item da fila). */
export function texto(c: Cenario, base: string, i = 0): string {
  if (c.texto === 'curto') return base.split(' ').slice(0, 2).join(' ')
  if (c.texto === 'sem-espaco') return `${base.replace(/\s/g, '')}_35261112345678000190550010000${1000 + i}`
  if (c.texto === 'longo') return `${base}, conferido com o pedido de compra, a nota de entrada e o extrato dos três bancos da competência`
  return base
}

/** Valor em reais: o da base; nos extremos, de zero a bilhão, com centavos. */
export function valor(c: Cenario, i: number, base: number): number {
  if (c.valores === 'extremos') return [1_234_567_890.12, 0, 0.01, 98_765_432.1, 1_000_000][i % 5]
  return +(base * (1 + ((i * 37) % 23) / 10) + ((i * 13) % 100) / 100).toFixed(2)
}

export const maisDias = (n: number, de = HOJE) => new Date(Date.parse(`${de}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)

/** Data da linha `i`: sem eixo, vencidas, de hoje e futuras misturadas. */
export function data(c: Cenario, i: number): string {
  if (c.datas === 'vencidas') return maisDias(-(1 + ((i * 11) % 75)))
  if (c.datas === 'hoje') return HOJE
  if (c.datas === 'futuras') return maisDias(1 + ((i * 7) % 60))
  return maisDias([4, -3, 0, 12, -18, 1, 27, -52][i % 8] + (i % 3))
}

export const opcional = <T>(c: Cenario, v: T): T | null => (c.opcionais === 'ausentes' ? null : v)

type Nova<K extends NomeTabela> = Omit<Tabelas[K], 'escritorio_id' | 'criado_em' | 'atualizado_em'> & { criado_em?: string }
export type Add = <K extends NomeTabela>(tabela: K, linha: Nova<K>) => Tabelas[K]

/**
 * Prepara a troca das tabelas de um módulo: `parametros` voltam a ser os da
 * semente (plano de contas, política: não são listas que crescem); `listas`
 * começam vazias e o cenário as enche com `add`.
 */
export function recomecar(foto: Fotografia, base: Fotografia, escritorioId: string, parametros: NomeTabela[], listas: NomeTabela[]): Add {
  const alvo = foto as unknown as Record<string, object[]>
  for (const t of parametros) alvo[t] = (base[t] as object[]).map((l) => ({ ...l, escritorio_id: escritorioId }))
  for (const t of listas) alvo[t] = []
  const { foto: nova, add } = montador(escritorioId)
  return ((tabela, linha) => {
    const r = add(tabela, linha as never)
    alvo[tabela].push(r)
    ;(nova[tabela] as object[]).length = 0
    return r
  }) as Add
}

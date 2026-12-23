import { regraDoDocumento } from '@heild/dominio'
import type { Tx } from '../banco/pg.ts'

type L = Record<string, unknown>

const LEITURA: Record<string, string> = { pendente: 'o leitor ainda não leu', falhou: 'o leitor não conseguiu ler', sem_leitor: 'o leitor não lê este formato' }

/**
 * O documento de que o cartão fala, para quem decide ver o que está aprovando: nome do arquivo, o tipo que
 * disseram, o que o leitor achou e o cliente. O cartão é lido pela carteira inteira do cliente, e por isso o
 * nome do arquivo de pessoal não vai nele: o tipo diz que é, e o nome está no documento, para quem o lê.
 */
export async function resumoDoDocumento(tx: Tx, ferramenta: string, entrada: unknown): Promise<string | null> {
  const id = (entrada as { documento_id?: unknown } | null)?.documento_id
  if (!ferramenta.startsWith('documento.') || typeof id !== 'string') return null
  const [d] = (await tx`select d.nome_arquivo, d.tipo, d.extras, c.nome as cliente, a.leitura_estado, a.leitura from documento d
    left join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id left join cliente c on c.escritorio_id = d.escritorio_id and c.id = d.cliente_id where d.id = ${id}`) as unknown as L[]
  if (!d) return null
  const l = (d.leitura ?? {}) as { tipo?: string | null; pessoal?: string | null }
  const estado = String(d.leitura_estado ?? 'sem_leitor')
  const achou = estado === 'lida' ? (l.pessoal && l.pessoal !== l.tipo ? `o leitor achou ${l.tipo ? `${l.tipo} com ` : ''}dado de pessoal (${l.pessoal})` : l.tipo ? `o leitor achou ${l.tipo}` : 'o leitor não reconheceu o tipo') : (LEITURA[estado] ?? LEITURA.sem_leitor)
  const sugerido = (d.extras as { tipo_sugerido?: unknown } | null)?.tipo_sugerido
  const nome = regraDoDocumento(d) ? 'um documento de pessoal' : `“${String(d.nome_arquivo)}”`
  return `${nome}, registrado como ${String(d.tipo)}, ${achou}${sugerido && sugerido !== d.tipo && sugerido !== l.pessoal ? `, sugerido como ${String(sugerido)}` : ''}; cliente ${d.cliente ? String(d.cliente) : 'nenhum'}`
}

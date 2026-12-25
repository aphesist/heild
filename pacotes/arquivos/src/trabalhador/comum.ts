import { setorDoDocumento } from '@heild/dominio'
import { comEscritorio, enfileirar, type ContextoExec, type Tx } from '@heild/processos'
import type { Base } from '../ambiente.ts'
import { abrirConector, ErroConector, LIMITES_CONECTOR, type ChamadaConector, type ConectorArmazenamento } from '../armazenamento/contrato.ts'
import { idsDasMarcas, posicao as posicaoPura, type Marca } from '../regras.ts'

export type L = Record<string, any>
export const HORA = 3_600_000
export const DIA = 24 * HORA
export const VALIDADE = { processamento: 72 * HORA, entrega: 7 * DIA, url_s: 300, pacote: DIA } as const

export const sistema = (escritorio_id: string): ContextoExec => ({ escritorio_id, origem: 'job', ator: { tipo: 'sistema', nome: 'Arquivos' } as ContextoExec['ator'] })
export const em = <T>(b: Pick<Base, 'sql'>, escritorio_id: string, fn: (tx: Tx) => Promise<T>) => comEscritorio(b.sql, escritorio_id, fn)

/** Documento e parte física numa linha só (`a_*` é a física). */
export async function carregarDocumento(tx: Tx, id: string, travar = false): Promise<{ doc: L; arq: L } | null> {
  // Trava o documento antes da parte física, como o executor faz: a mesma ordem evita impasse.
  const [doc] = travar ? await tx`select * from documento where id = ${id} for update` : await tx`select * from documento where id = ${id}`
  if (!doc) return null
  const [arq] = travar ? await tx`select * from documento_arquivo where id = ${id} for update` : await tx`select * from documento_arquivo where id = ${id}`
  return arq ? { doc, arq } : null
}

/** As tarefas a que estes documentos estão ligados, pelo id: o documento herda o recorte da dele (`clienteVeDocumento`). */
export async function tarefasDe(tx: Tx, docs: L[]): Promise<Map<string, L>> {
  const ids = [...new Set(docs.flatMap((d) => (d.tarefa_id ? [String(d.tarefa_id)] : [])))]
  const ls = ids.length ? await tx`select id, cliente_id, setor_id, origem, extras from tarefa where id = any(${ids})` : []
  return new Map(ls.map((t) => [String(t.id), t as L]))
}

/** As marcas de pasta que interessam a um conjunto de documentos, numa consulta. */
export async function carregarMarcas(tx: Tx, alvos: { pasta: string; cliente_id: string | null }[]): Promise<(id: string) => Marca | undefined> {
  const ids = [...new Set(alvos.flatMap((a) => (a.cliente_id ? idsDasMarcas(a.pasta, a.cliente_id) : [])))]
  const linhas = ids.length ? await tx`select id, visivel, area from pasta_visivel where id = any(${ids})` : []
  const m = new Map(linhas.map((l) => [String(l.id), { visivel: Boolean(l.visivel), area: l.area as string | null }]))
  return (id) => m.get(id)
}

export function posicao(doc: L, arq: L, marcas: (id: string) => Marca | undefined) {
  return posicaoPura({ cliente_id: doc.cliente_id ?? null, tipo: doc.tipo, origem: doc.origem, arquivado_em: doc.arquivado_em, pasta: arq.pasta, forcada: arq.visibilidade_forcada ?? null, estado: arq.estado, conferencia: arq.conferencia, dono_confirmado: arq.dono_confirmado }, marcas)
}

/** A conexão e a raiz, prontas para o conector (sem credencial: ele a busca no cofre). */
export async function conectorDaRaiz(b: Base, escritorio_id: string, raiz_id: string): Promise<{ conector: ConectorArmazenamento; raiz: L } | null> {
  const r = await em(b, escritorio_id, async (tx) => {
    const [raiz] = await tx`select r.*, c.tipo, c.credencial_ref, clock_timestamp() as agora from raiz_armazenamento r join conexao_armazenamento c on c.escritorio_id = r.escritorio_id and c.id = r.conexao_id where r.id = ${raiz_id} and r.situacao = 'ativa' and c.situacao = 'ativa'`
    return raiz ?? null
  })
  if (!r) return null
  return { raiz: r, conector: abrirConector({ escritorio_id, conexao_id: r.conexao_id, tipo: r.tipo, credencial_ref: r.credencial_ref, raizes: [{ id: r.id, localizacao: r.localizacao, gravaveis: [r.pasta_recebidos, r.pasta_entregas] }] }) }
}

/** Chama o conector com prazo; o que não for `ErroConector` vira origem fora do ar. */
export async function comPrazo<T>(ms: number, fn: (c: ChamadaConector) => Promise<T>): Promise<T> {
  const sinal = AbortSignal.timeout(ms)
  try {
    return await fn({ sinal })
  } catch (causa) {
    if (causa instanceof ErroConector) throw causa
    throw new ErroConector('ORIGEM_INDISPONIVEL', 'O armazenamento do escritório não respondeu.', { causa })
  }
}
export const PRAZO = LIMITES_CONECTOR.prazo_obter_ms

export const pedir = (b: Base, tx: Tx, fila: string, dados: object, o: { prioridade?: number; singleton?: string; depois?: number } = {}) => enfileirar(b.boss, tx, fila, dados, o)

/** `tx.json(null)` grava o JSON `null`; aqui, ausência é NULL do banco. */
export const jsonOuNulo = (tx: Tx, v: unknown) => (v === null || v === undefined ? null : tx.json(v as never))

/**
 * O cliente vê a versão anterior como "sendo atualizado pelo escritório", sem poder baixar: a nova espera a
 * leitura, ou uma pessoa, e a Heild não tem mais cópia da anterior. A equipe precisa saber. Uma vez por dia e por cliente.
 */
export const avisarSemCopia = (tx: Tx, doc: L) =>
  notificar(tx, {
    id: `nt-sem-copia-${doc.cliente_id}-${new Date().toISOString().slice(0, 10)}`, setor: setorDoDocumento(doc) ?? undefined, papeis: ['administrador', 'gestor'], titulo: 'Cliente sem um arquivo até a versão nova ser lida',
    corpo: 'A versão nova de um documento ainda não foi lida, e não há mais cópia da anterior. Até lá, o cliente o vê como "sendo atualizado pelo escritório" e não consegue baixar. Confira em Documentos.',
  })

/**
 * Aviso no sino de quem trabalha no setor ou, sem setor ou sem ninguém nele, de quem tem um destes papéis no
 * escritório da transação. Falso: ninguém para avisar, ou o aviso já existe.
 */
export async function notificar(tx: Tx, o: { id: string; setor?: string; papeis: string[]; titulo: string; corpo: string; quando?: Date }): Promise<boolean> {
  const doSetor = o.setor
    ? ((await tx`select distinct u.escritorio_id, u.id from usuario u join vinculo_setor v on v.escritorio_id = u.escritorio_id and v.usuario_id = u.id join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id
        where s.codigo = ${o.setor} and u.situacao = 'ativo' and (v.vigente_ate is null or v.vigente_ate >= current_date) order by u.id`) as unknown as L[])
    : []
  const quem = doSetor.length ? doSetor : (await tx`select escritorio_id, id from usuario where papel = any(${o.papeis}) and situacao = 'ativo' order by id`) as unknown as L[]
  if (!quem.length) return false
  const r = await tx`insert into notificacao ${tx({
    escritorio_id: quem[0]!.escritorio_id, id: o.id, destinatario_tipo: 'usuario', destinatario_ids: quem.map((u) => String(u.id)), categoria: 'documento', prioridade: 'alta', titulo: o.titulo, corpo: o.corpo,
    publicada_por_tipo: 'sistema', lida_por: [], quando: new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).format(o.quando ?? new Date()),
  })} on conflict (escritorio_id, id) do nothing returning id`
  return r.length > 0
}

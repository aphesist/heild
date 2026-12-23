import type { Tx } from './portas.ts'
import type { ItemIndice, LoteIndice, Raiz } from './protocolo.ts'

/**
 * Recebe o índice em lotes. Um escritório por vez (trava de transação): assim os números de
 * `versao` ficam visíveis na ordem, e o cursor de `mudancas` não pula nada.
 */
export const travarIndice = (tx: Tx, escritorioId: string) => tx`select pg_advisory_xact_lock(hashtextextended(${`agente-indice:${escritorioId}`}, 0))`

export interface Recebido {
  aceitos: number
  /** A pasta não está mais compartilhada: o agente esquece o que ia mandar. */
  ignorados: number
  removidos: number
}

export async function receberLote(tx: Tx, escritorioId: string, dispositivoId: string, lote: LoteIndice): Promise<Recebido> {
  await travarIndice(tx, escritorioId)
  const [d] = await tx`select raizes from dispositivo_agente where id = ${dispositivoId}`
  if (!((d?.raizes ?? []) as Raiz[]).some((r) => r.id === lote.raiz_id)) return { aceitos: 0, ignorados: lote.itens.length, removidos: 0 }

  // A última notícia de cada chave vale (o upsert não aceita a mesma linha duas vezes).
  const porChave = new Map<string, ItemIndice>()
  for (const i of lote.itens) porChave.set(i.chave, i)
  const itens = [...porChave.values()]
  const varredura = lote.varredura?.id ?? null
  let removidos = 0

  for (const i of itens.filter((x) => x.tipo === 'movido')) removidos += await mover(tx, dispositivoId, lote.raiz_id, i)

  const arquivos = itens
    .filter((x) => x.tipo !== 'removido')
    .map((x) => ({ chave: x.chave, caminho: x.caminho ?? x.chave, tamanho: x.tamanho!, modificado_em: x.modificado_em!, sha256: x.sha256 ?? null }))
  if (arquivos.length) await gravarArquivos(tx, escritorioId, dispositivoId, lote.raiz_id, arquivos, varredura)

  const sairam = itens.filter((x) => x.tipo === 'removido').map((x) => x.chave)
  if (sairam.length) {
    const r = await tx`update agente_arquivo set removido_em = now(), atualizado_em = now(), versao = nextval('public.agente_indice_versao')
      where dispositivo_id = ${dispositivoId} and raiz_id = ${lote.raiz_id} and removido_em is null and chave_sha256 in (select public.agente_hash_chave(c) from unnest(${sairam}::text[]) c) and chave in ${tx(sairam)}`
    removidos += r.count
  }

  if (lote.varredura?.final) {
    const r = await tx`update agente_arquivo set removido_em = now(), atualizado_em = now(), versao = nextval('public.agente_indice_versao')
      where dispositivo_id = ${dispositivoId} and raiz_id = ${lote.raiz_id} and removido_em is null and varredura_id is distinct from ${lote.varredura.id}`
    removidos += r.count
  }
  return { aceitos: itens.length, ignorados: 0, removidos }
}

export interface ArquivoRecebido {
  chave: string
  caminho: string
  tamanho: number
  modificado_em: string
  sha256: string | null
}

export async function gravarArquivos(tx: Tx, escritorioId: string, dispositivoId: string, raizId: string, arquivos: ArquivoRecebido[], varredura: string | null) {
  const lote = tx`jsonb_to_recordset(${tx.json(arquivos as never)}) as x(chave text, caminho text, tamanho bigint, modificado_em timestamptz, sha256 text)`
  const mesma = tx`a.dispositivo_id = ${dispositivoId} and a.raiz_id = ${raizId} and a.chave_sha256 = public.agente_hash_chave(x.chave) and a.chave = x.chave`
  // O que já existe (vivo ou removido) só ganha versão nova se mudou ou voltou. Sem hash neste
  // lote, o anterior vale enquanto tamanho e data forem os mesmos.
  await tx`
    update agente_arquivo a set
      caminho = x.caminho, tamanho_bytes = x.tamanho, modificado_em = x.modificado_em, removido_em = null,
      hash_sha256 = coalesce(x.sha256, case when a.tamanho_bytes = x.tamanho and a.modificado_em = x.modificado_em then a.hash_sha256 end),
      varredura_id = coalesce(${varredura}::text, a.varredura_id), atualizado_em = now(),
      versao = case when a.removido_em is not null or a.tamanho_bytes <> x.tamanho or a.modificado_em <> x.modificado_em or a.hash_sha256 is distinct from coalesce(x.sha256, a.hash_sha256)
                    then nextval('public.agente_indice_versao') else a.versao end
    from ${lote} where ${mesma}`
  await tx`
    insert into agente_arquivo (escritorio_id, dispositivo_id, raiz_id, chave, caminho, tamanho_bytes, modificado_em, hash_sha256, varredura_id)
    select ${escritorioId}, ${dispositivoId}, ${raizId}, x.chave, x.caminho, x.tamanho, x.modificado_em, x.sha256, ${varredura}
    from ${lote} where not exists (select 1 from agente_arquivo a where ${mesma})`
}

/** Movido ou renomeado: a linha (e o `id_externo`) segue o arquivo. */
async function mover(tx: Tx, dispositivoId: string, raizId: string, i: ItemIndice): Promise<number> {
  const da = (chave: string) => tx`select id, removido_em from agente_arquivo where dispositivo_id = ${dispositivoId} and raiz_id = ${raizId} and chave_sha256 = public.agente_hash_chave(${chave}) and chave = ${chave}`
  const [antes] = await da(i.de!)
  // Sem a origem no índice, é um arquivo novo: o upsert cuida.
  if (!antes) return 0
  const [destino] = await da(i.chave)
  if (destino && destino.id !== antes.id) {
    // O arquivo do destino foi substituído: a linha dele sai do caminho (fica removida, com o histórico).
    await tx`update agente_arquivo set chave = chave || ${`\u0001${destino.id}`}, removido_em = coalesce(removido_em, now()), atualizado_em = now(),
      versao = case when removido_em is null then nextval('public.agente_indice_versao') else versao end where id = ${destino.id}`
  }
  await tx`update agente_arquivo set chave = ${i.chave}, caminho = ${i.caminho ?? i.chave}, removido_em = null, versao = nextval('public.agente_indice_versao'), atualizado_em = now() where id = ${antes.id}`
  return destino && !destino.removido_em && destino.id !== antes.id ? 1 : 0
}

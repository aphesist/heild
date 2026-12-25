import { randomUUID } from 'node:crypto'
import { nomeNaTrilha, setorDoDocumento } from '@heild/dominio'
import type { BaseExtensao, ContextoExec, Tx } from '@heild/processos'
import { notificar, type L } from './trabalhador/comum.ts'

/**
 * A conversa passou a ser de outro cliente (BE-E6): os documentos que nasceram dela e já estavam num cliente
 * ficam com o dono a confirmar. Somem da vista dos dois clientes, dos links e dos envios até uma pessoa
 * confirmar cada um em `documento.confirmar_origem`. O cliente do documento não muda aqui.
 *
 * Roda na transação de quem religa e devolve os ids. Fica de fora o que o próprio cliente enviou pelo app
 * (o dono é a conta que enviou) e o que já é do cliente novo. Chamar de novo não muda nada.
 *
 * Se algum documento estava à vista do cliente anterior, ou se ele já o abriu, o evento diz e os
 * administradores e gestores recebem um aviso: pode ser vazamento, e só uma pessoa sabe.
 *
 * ATENÇÃO, quem chama confere antes: esta função NÃO confere permissão, nem se `conversa_id` existe, nem se
 * a conversa é mesmo do cliente que `ctx` pode ver, nem se `cliente_id` é o novo dono dela. Ela só recorta
 * pelo escritório da transação.
 */
export async function soltarDocumentosDaConversa(b: Pick<BaseExtensao, 'eventos'>, tx: Tx, ctx: ContextoExec, o: { conversa_id: string; cliente_id: string | null }): Promise<string[]> {
  const docs = (await tx`select d.* from documento d where d.mensagem_id in (select id from mensagem where conversa_id = ${o.conversa_id}) and d.cliente_id is not null and d.cliente_id is distinct from ${o.cliente_id}
    and d.origem <> 'upload_cliente_app' and d.arquivado_em is null order by d.id for update of d`) as unknown as L[]
  if (!docs.length) return []
  const ids = docs.map((d) => String(d.id))
  // O anexo que o CRM guardou por conta própria ainda não tem a parte física, e é nela que a espera fica.
  await tx`insert into documento_arquivo (escritorio_id, id, cliente_id, estado, leitura_estado) select escritorio_id, id, cliente_id, 'disponivel', 'sem_leitor' from documento where id = any(${ids}) on conflict (escritorio_id, id) do nothing`
  const novos = await tx`update documento_arquivo set conferencia = 'cliente_mudou', conferencia_detalhe = ${tx.json({ cliente_sugerido: o.cliente_id, conversa_id: o.conversa_id })}, dono_confirmado = false
    where id = any(${ids}) and (conferencia is distinct from 'cliente_mudou' or dono_confirmado) returning id`
  await tx`update documento set visivel_ao_cliente = false where id = any(${ids}) and visivel_ao_cliente`
  const abertos = new Set((await tx`select distinct documento_id from registro_entrega where documento_id = any(${ids})`).map((l) => String(l.documento_id)))
  const mudou = new Set(novos.map((n) => String(n.id)))
  const soltos = docs.filter((x) => mudou.has(String(x.id)))
  const vistos = soltos.filter((d) => d.visivel_ao_cliente || abertos.has(String(d.id)))
  for (const d of soltos) {
    await b.eventos.gravar(tx, ctx, {
      setor: setorDoDocumento(d), nome: 'documento.cliente_mudou', ferramenta: 'documento.confirmar_origem', nivel: 'executar', resultado: 'ok', texto: `${nomeNaTrilha(d)} espera confirmação: a conversa de onde veio passou a outro cliente`,
      cliente_id: d.cliente_id, resultado_ref: d.id, argumentos_resumo: { conversa_id: o.conversa_id, cliente_sugerido: o.cliente_id, estava_visivel: Boolean(d.visivel_ao_cliente), ja_aberto: abertos.has(String(d.id)) },
    })
  }
  if (vistos.length) {
    const n = vistos.filter((d) => abertos.has(String(d.id))).length
    await notificar(tx, {
      id: `nt-dono-${randomUUID()}`, papeis: ['administrador', 'gestor'], titulo: 'Documento pode ter ido ao cliente errado',
      corpo: `Uma conversa mudou de cliente. ${vistos.length} ${vistos.length === 1 ? 'documento dela estava' : 'documentos dela estavam'} à vista do cliente anterior${n ? `, e ${n} já ${n === 1 ? 'foi aberto' : 'foram abertos'}` : ''}. Confirme de quem ${vistos.length === 1 ? 'ele é' : 'é cada um'} em Documentos.`,
    })
  }
  return ids
}

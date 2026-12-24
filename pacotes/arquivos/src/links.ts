import { randomUUID } from 'node:crypto'
import { naoLido } from '@heild/dominio'
import type { Base } from './ambiente.ts'
import { FILAS_ARQUIVOS as F } from './filas.ts'
import { clienteVeDocumento, type AtorCliente } from './nucleo.ts'
import { exigirChaveDoEscritorio } from './objetos/contrato.ts'
import { hashDoToken } from './segredo.ts'
import { em, pedir, sistema, tarefasDe, VALIDADE, type L } from './trabalhador/comum.ts'
import { copiaValida, sendoAtualizado } from './trabalhador/documentos.ts'

export interface LinkAberto {
  escritorio: string
  empresa: string
  destinatario_nome: string
  expira_em: string
  documentos: { nome_arquivo: string; tipo_conteudo: string; tamanho_bytes: number; sha256: string; url: string | null; url_expira_em: string | null; sendo_atualizado: boolean }[]
}

/**
 * Quem recebeu o link compartilhado abre sem conta. O token só leva ao link; cada documento é
 * conferido de novo na hora com o acesso que quem compartilhou tem AGORA: a empresa, a área e, para
 * documento de pessoal, a área de folha. Holerite, nunca. Perdeu o acesso à empresa, o link para de valer. Nulo: não existe, venceu ou foi
 * desligado (a resposta não diz qual). `url` nula: o original está sendo buscado; peça de novo.
 */
export async function abrirLink(b: Base, token: string, espera_ms: number): Promise<LinkAberto | null> {
  const inicio = Date.now()
  const [achado] = await b.sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return tx`select * from heild_interno.link_por_hash(${hashDoToken(token)})`
  })
  if (!achado) return null
  const esc = String(achado.escritorio_id)
  const ler = () =>
    em(b, esc, async (tx) => {
      const [l] = await tx`select l.*, c.nome as empresa, (select coalesce(nullif(e.nome_fantasia, ''), e.razao_social) from escritorio e where e.id = l.escritorio_id) as escritorio 
          from link_compartilhado l join cliente c on c.escritorio_id = l.escritorio_id and c.id = l.cliente_id
        where l.id = ${achado.id} and l.revogado_em is null and l.expira_em > now() and (l.criado_por like 'cliente:%' or exists (
          select 1 from login_cliente g join conta_cliente k on k.escritorio_id = g.escritorio_id and k.login_id = g.id where g.escritorio_id = l.escritorio_id and g.id = l.criado_por and g.situacao = 'ativo' and k.cliente_id = l.cliente_id and k.situacao = 'ativa'))`
      if (!l) return null
      const contas = String(l.criado_por).startsWith('cliente:') ? null : await tx`select areas, papel_cliente from conta_cliente where login_id = ${l.criado_por} and cliente_id = ${l.cliente_id} and situacao = 'ativa'`
      const dono: AtorCliente = { tipo: 'pessoa_cliente', nome: '', cliente_id: l.cliente_id, ...(contas ? { login_id: l.criado_por, areas: contas.flatMap((c) => c.areas), papeis: contas.map((c) => String(c.papel_cliente)) } : {}) }
      const todos = (await tx`select d.id, d.cliente_id, d.tipo, d.origem, d.visivel_ao_cliente, d.extras, d.tarefa_id, d.arquivado_em, d.nome_arquivo, d.mime, d.tamanho_bytes, d.hash_sha256, a.chave_entrega, a.entrega_expira_em, a.chave_processamento, a.processamento_expira_em, a.busca_erro, a.gravacao, a.raiz_id, a.id_externo from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id
        where d.id = any(${l.documento_ids}) and d.cliente_id = ${l.cliente_id} and d.tipo <> 'holerite' and coalesce(d.extras->>'tipo_sugerido', '') <> 'holerite' and a.estado = 'disponivel' order by d.nome_arquivo, d.id`) as unknown as L[]
      const tarefas = await tarefasDe(tx, todos)
      const docs = todos.filter((d) => clienteVeDocumento(dono, d, tarefas.get(d.tarefa_id)) && !naoLido(d))
      return docs.length ? { l: l as L, docs } : null
    })
  let x = await ler()
  if (!x) return null
  const faltam = x.docs.filter((d) => !copiaValida(d) && d.raiz_id && d.id_externo)
  if (faltam.length) {
    await em(b, esc, async (tx) => {
      for (const d of faltam) await pedir(b, tx, F.buscarOrigem, { escritorio_id: esc, documento_id: d.id, para: 'entrega' }, { singleton: d.id, prioridade: 40 })
    })
    while (x && x.docs.some((d) => !copiaValida(d) && !sendoAtualizado(d, d)) && Date.now() - inicio < espera_ms) {
      await new Promise((r) => setTimeout(r, 200))
      x = await ler()
    }
    if (!x) return null
  }
  const { l, docs } = x
  const documentos: LinkAberto['documentos'] = []
  const entregues: L[] = []
  for (const d of docs) {
    const chave = copiaValida(d)
    if (chave) exigirChaveDoEscritorio(chave, esc)
    const u = chave ? await b.objetos.assinarGet({ chave, validade_s: VALIDADE.url_s, nome_arquivo: d.nome_arquivo, tipo_conteudo: d.mime, disposicao: 'attachment' }) : null
    if (u) entregues.push(d)
    documentos.push({ nome_arquivo: d.nome_arquivo, tipo_conteudo: d.mime, tamanho_bytes: Number(d.tamanho_bytes), sha256: d.hash_sha256, url: u?.url ?? null, url_expira_em: u?.expira_em ?? null, sendo_atualizado: sendoAtualizado(d, d) })
  }
  if (entregues.length) {
    await em(b, esc, async (tx) => {
      const quando = new Date().toISOString()
      await tx`insert into registro_entrega ${tx(entregues.map((d) => ({ escritorio_id: esc, id: `re${randomUUID().replaceAll('-', '')}`, documento_id: d.id, acao: 'visto', em: quando, hash_no_momento: d.hash_sha256, extras: tx.json({ nome: l.destinatario_nome, link_id: l.id }) })))}`
      await tx`update link_compartilhado set acessos = acessos + 1, ultimo_acesso_em = ${quando} where id = ${l.id}`
      await b.eventos.gravar(tx, sistema(esc), { nome: 'documento.acesso_externo', ferramenta: 'documento.compartilhar', nivel: 'executar', resultado: 'ok', texto: `${l.destinatario_nome} abriu o link compartilhado`, cliente_id: l.cliente_id, resultado_ref: l.id, argumentos_resumo: { documentos: entregues.map((d) => d.id) } })
    })
  }
  return { escritorio: String(l.escritorio), empresa: String(l.empresa), destinatario_nome: String(l.destinatario_nome), expira_em: new Date(l.expira_em).toISOString(), documentos }
}

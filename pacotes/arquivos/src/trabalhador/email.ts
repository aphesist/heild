import type { Base } from '../ambiente.ts'
import { EmailRecusado } from '../email/envio.ts'
import { montarEmail } from '../email/modelos.ts'
import type { JobEmail } from '../filas.ts'
import { clienteVeDocumento } from '../nucleo.ts'
import { resumo, type Area } from '../regras.ts'
import { tokenDe } from '../segredo.ts'
import { em, sistema, tarefasDe, type L } from './comum.ts'

/**
 * Envia o e-mail pedido na transação do efeito. O link do convite é montado aqui, na hora de sair:
 * não passa pela fila, pelo banco nem pelo log. Entrega ao menos uma vez: `email_enviado` evita a
 * repetição, menos se o processo cair entre o provedor aceitar e a anotação.
 */
export async function enviarEmail(b: Base, j: JobEmail) {
  const alvos = await em(b, j.escritorio_id, async (tx) => {
    const [esc] = await tx`select nome_fantasia, razao_social from escritorio where id = ${j.escritorio_id}`
    const escritorio = String(esc?.nome_fantasia || esc?.razao_social || 'O escritório')
    const empresa = async (id: string) => String((await tx`select nome from cliente where id = ${id}`)[0]?.nome ?? 'sua empresa')
    if (j.modelo === 'convite_app') {
      const [c] = await tx`select c.*, l.nome, l.email from convite_cliente c join login_cliente l on l.escritorio_id = c.escritorio_id and l.id = c.login_id where c.id = ${j.referencia} and c.usado_em is null and c.revogado_em is null and c.expira_em > now() and l.situacao = 'convidado'`
      if (!c) return []
      // No fragmento: o token não chega ao servidor de páginas, ao log nem ao cabeçalho Referer.
      return [{ para: String(c.email), dados: { escritorio, nome: String(c.nome), empresa: await empresa(c.cliente_id), url: `${b.url_app}/convite#${tokenDe('convite', j.escritorio_id, c.id)}` } }]
    }
    if (j.modelo === 'empresa_nova') {
      const [c] = await tx`select l.nome, l.email, c.cliente_id from conta_cliente c join login_cliente l on l.escritorio_id = c.escritorio_id and l.id = c.login_id where c.id = ${j.referencia} and c.situacao = 'ativa' and l.situacao = 'ativo'`
      return c ? [{ para: String(c.email), dados: { escritorio, nome: String(c.nome), empresa: await empresa(c.cliente_id), url: b.url_app } }] : []
    }
    const ids = (j.documento_ids ?? []).slice(0, 20)
    const docs = (await tx`select * from documento where id = any(${ids}) and arquivado_em is null`) as unknown as L[]
    const cliente_id = docs[0]?.cliente_id as string | undefined
    if (!cliente_id) return []
    const pessoas = await tx`select l.id, l.nome, l.email, array_agg(a) as areas, array_agg(distinct c.papel_cliente) as papeis from login_cliente l join conta_cliente c on c.escritorio_id = l.escritorio_id and c.login_id = l.id, unnest(c.areas) a
      where c.cliente_id = ${cliente_id} and c.situacao = 'ativa' and l.situacao = 'ativo' ${j.login_id ? tx`and l.id = ${j.login_id}` : tx``} group by l.id, l.nome, l.email`
    const nomeEmpresa = await empresa(cliente_id)
    const tarefas = await tarefasDe(tx, docs)
    return pessoas.flatMap((p) => {
      // Só quem pode abrir o documento recebe o aviso dele.
      const ve = docs.filter((d) => clienteVeDocumento({ tipo: 'pessoa_cliente', nome: p.nome, cliente_id, login_id: p.id, areas: p.areas as Area[], papeis: p.papeis as string[] }, d, tarefas.get(d.tarefa_id)))
      if (!ve.length) return []
      return [{ para: String(p.email), dados: { escritorio, nome: String(p.nome), empresa: nomeEmpresa, quantidade: ve.length, url: `${b.url_app}/documentos/${encodeURIComponent(ve[0]!.id)}` } }]
    })
  })

  for (const a of alvos) {
    const id = `em${resumo(`${j.modelo}\u0000${j.referencia}\u0000${a.para}`)}`
    const m = montarEmail(j.modelo, a.para, a.dados)
    const segue = await em(b, j.escritorio_id, async (tx) => {
      const [novo] = await tx`insert into email_enviado ${tx({ escritorio_id: j.escritorio_id, id, modelo: j.modelo, destinatario: a.para, assunto: m.assunto, referencia: j.referencia, situacao: 'enviando' })} on conflict (escritorio_id, id) do nothing returning id`
      if (novo) return true
      const [antes] = await tx`select situacao from email_enviado where id = ${id}`
      return antes?.situacao !== 'enviado'
    })
    if (!segue) continue
    try {
      const r = await b.email.enviar(m)
      await em(b, j.escritorio_id, (tx) => tx`update email_enviado set situacao = 'enviado', id_provedor = ${r.id}, erro = null where id = ${id}`)
    } catch (e) {
      await em(b, j.escritorio_id, async (tx) => {
        await tx`update email_enviado set situacao = 'falhou', erro = ${e instanceof EmailRecusado ? e.message : 'O serviço de e-mail não respondeu.'} where id = ${id}`
        if (e instanceof EmailRecusado) await b.eventos.gravar(tx, sistema(j.escritorio_id), { nome: 'email.recusado', ferramenta: 'email.enviar', nivel: 'executar', resultado: 'erro', texto: `O e-mail "${m.assunto}" não saiu`, resultado_ref: id, argumentos_resumo: { modelo: j.modelo } })
      })
      if (!(e instanceof EmailRecusado)) throw e
    }
  }
}

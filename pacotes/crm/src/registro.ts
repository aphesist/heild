import { ErroRegra, type Tx } from '@heild/processos'
import { CategoriaEnvio, dadosDaGuia, documentoLiberado, guiaMudou, guiaMaisNova, lerGuia, VARIAVEIS_DO_SISTEMA, type GuiaLida } from '@heild/integrantes'
import { lerEscritorio } from './canal.ts'

/**
 * De onde sai cada valor da mensagem padronizada que vai sem cartão: do registro daquele cliente, lido
 * aqui, nunca do integrante. O envio lê de novo na saída (`saida.ts`) e só manda se der o mesmo.
 */
export interface DoRegistro {
  tipo: 'documento' | 'tarefa'
  id: string
  valores: Record<string, string>
  /** A guia que o Fiscal conferiu: tributo, competência e valor lidos dos dados dela, não das variáveis de modelo. `guia_aprovada` é a do cartão, e nunca sai sozinha. */
  fonte?: 'guia' | 'guia_aprovada'
  guia?: GuiaLida['guia']
}

const SITUACAO: Record<string, string> = { a_fazer: 'na fila', em_andamento: 'em andamento', aguardando_cliente: 'esperando você', aguardando_terceiro: 'esperando o órgão responsável', em_revisao: 'em revisão', concluida: 'concluído' }
const FERRAMENTAS_QUE_ESCREVEM = [
  'tarefa.criar', 'tarefa.atualizar', 'tarefa.iniciar', 'tarefa.aguardar_cliente', 'tarefa.aguardar_terceiro', 'tarefa.enviar_revisao', 'tarefa.concluir',
  'documento.criar', 'documento.atualizar', 'documento.registrar', 'documento.classificar', 'documento.mover', 'documento.forcar_visibilidade', 'documento.confirmar_origem', 'documento.enviar_cliente',
]
/** Só a tarefa que diz "o eSocial foi transmitido" faz a admissão: receber o pedido ou os documentos ainda não. */
const ADMISSAO_FEITA = ['DP-006']

/**
 * Os valores das variáveis do sistema para um registro, ou o erro que diz por que ele não serve à
 * categoria. O registro que um integrante escreveu tem a sua conferência: `escritoPorIntegrante`.
 */
export async function lerDoRegistro(tx: Tx, p: { categoria: CategoriaEnvio; id: string; cliente_id: string | null; variaveis: readonly string[]; fonte?: 'guia' }): Promise<DoRegistro> {
  const { registro: tipo, variaveis: conhecidas } = VARIAVEIS_DO_SISTEMA[p.categoria]
  const nao = (mensagem: string, codigo = 'REGISTRO_INVALIDO') => new ErroRegra(codigo, mensagem, 'registro_id')
  if (!tipo) throw nao('Esta categoria não usa registro: a resposta vem da base de perguntas.')
  if (!p.cliente_id) throw nao('Confirme de qual cliente é a conversa antes de responder com dado dele.', 'CLIENTE_A_CONFIRMAR')
  const [r] = tipo === 'documento'
    ? await tx`
        select d.nome_arquivo as documento, d.competencia, d.criado_em as recebido_em, d.tipo, d.metadados, ${documentoLiberado(tx)} as liberado, m.direcao, d.origem, cl.nome as cliente, cl.arquivado_em is not null as cliente_arquivado
        from documento d join cliente cl on cl.id = d.cliente_id left join mensagem m on m.id = d.mensagem_id where d.id = ${p.id} and d.cliente_id = ${p.cliente_id} and d.arquivado_em is null`
    : await tx`select t.titulo as servico, t.competencia, t.prazo_legal::text as vencimento, t.status, t.concluida_em, t.atividade_id, cl.nome as cliente, cl.arquivado_em is not null as cliente_arquivado from tarefa t join cliente cl on cl.id = t.cliente_id where t.id = ${p.id} and t.cliente_id = ${p.cliente_id} and t.arquivado_em is null`
  if (!r) throw nao(`${tipo === 'documento' ? 'O documento' : 'A tarefa'} não é deste cliente ou não existe mais.`)
  if (r.cliente_arquivado) throw nao('O cliente foi arquivado: nada mais sai para ele com dado de registro.', 'CLIENTE_ARQUIVADO')
  const recebido = r.direcao === 'entrada' || r.origem === 'upload_cliente_app'
  const servem: Record<CategoriaEnvio, boolean> = {
    guia_emitida: r.liberado === true && r.tipo === 'guia',
    resposta_guia: r.liberado === true,
    resposta_documento: recebido,
    documento_faltando: r.status === 'aguardando_cliente',
    prazo_chegando: r.vencimento !== null && !['concluida', 'cancelada'].includes(String(r.status)),
    resposta_prazo: r.vencimento !== null && !['concluida', 'cancelada'].includes(String(r.status)),
    resposta_andamento: r.status !== 'cancelada',
    tarefa_concluida: r.status === 'concluida',
    admissao_feita: r.status === 'concluida' && ADMISSAO_FEITA.includes(String(r.atividade_id)),
    resposta_factual: false,
    cobranca_honorarios: false,
  }
  if (!servem[p.categoria]) throw nao('Este registro não serve a esta categoria: confira a situação dele e se o cliente já pode vê-lo.')
  const guia = tipo === 'documento' && r.tipo === 'guia' ? dadosDaGuia(r.metadados) : null
  const nova = guia && !recebido ? await guiaMaisNova(tx, { documento_id: p.id, cliente_id: p.cliente_id, tributo: guia.tributo, competencia: guia.competencia.split('/').reverse().join('-') }) : null
  if (nova) throw nao(nova)
  if (p.fonte === 'guia') {
    const valores = guia
    if (!valores) throw nao('A guia não tem o código de receita, ou o valor dela não é o da apuração.')
    return { tipo, id: p.id, valores, fonte: 'guia' }
  }
  const { fuso } = await lerEscritorio(tx)
  const dia = (x: unknown) => (x ? new Intl.DateTimeFormat('pt-BR', { timeZone: fuso }).format(new Date(x as Date)) : null)
  const tudo: Record<string, string | null> = {
    cliente: String(r.cliente),
    documento: (r.documento as string | undefined) ?? null,
    servico: (r.servico as string | undefined) ?? null,
    competencia: r.competencia ? String(r.competencia).replace(/^(\d{4})-(\d{2})$/, '$2/$1') : null,
    recebido_em: dia(r.recebido_em),
    concluido_em: dia(r.concluida_em),
    vencimento: r.vencimento ? String(r.vencimento).split('-').reverse().join('/') : null,
    situacao: SITUACAO[String(r.status)] ?? null,
  }
  const usadas = p.variaveis.filter((v) => conhecidas.includes(v))
  const falta = usadas.find((v) => !tudo[v]?.trim())
  if (falta) throw nao(`O registro não tem {${falta}}.`, 'DADO_FALTANDO')
  return { tipo, id: p.id, valores: Object.fromEntries(usadas.map((v) => [v, tudo[v]!.replace(/[\n\r{}]+/g, ' ').trim().slice(0, 200)])) }
}

/**
 * O registro tem mão de integrante, ou diz algo que não é para o cliente ler? Então vai com cartão:
 *  - um integrante o escreveu ou mudou a situação dele ("concluído" poderia ser palpite);
 *  - o nome do cliente, que a mensagem diz, passou pela mão de um integrante;
 *  - a competência do documento foi escolha do modelo de IA;
 *  - a tarefa nasceu de conversa ou à mão, não de obrigação, trilha ou core.
 * O título da tarefa tem regra própria, em `pedePessoa`.
 */
export async function escritoPorIntegrante(tx: Tx, r: DoRegistro): Promise<boolean> {
  const [x] = await tx`select exists (select 1 from evento where resultado_ref = ${r.id} and ator_tipo = 'integrante' and ferramenta = any(${FERRAMENTAS_QUE_ESCREVEM})) as sim`
  if (x!.sim) return true
  // O nome do cliente vem do cadastro, que o integrante também escreve.
  if ('cliente' in r.valores) {
    const [k] = await tx`select 1 from evento where ator_tipo = 'integrante' and ferramenta in ('cliente.criar', 'cliente.atualizar') and resultado_ref = (select cliente_id from ${r.tipo === 'documento' ? tx`documento` : tx`tarefa`} where id = ${r.id}) limit 1`
    if (k) return true
  }
  if (r.tipo === 'documento') {
    // A guia conferida traz a competência dela, do código de receita.
    if (r.fonte === 'guia' || !('competencia' in r.valores)) return false
    return (await tx`select 1 from documento where id = ${r.id} and metadados->>'competencia_origem' = 'modelo'`).length > 0
  }
  const [t] = await tx`
    select origem not in ('obrigacao', 'trilha', 'core') or concluida_por_tipo is not distinct from 'integrante' as sim from tarefa where id = ${r.id}`
  return !t || Boolean(t.sim)
}

/** Só quem está cadastrado como contato recebe, sozinho, dado do cliente: a conversa ligada à mão não basta. */
export async function ehContato(tx: Tx, pessoa_id: string | null, cliente_id: string | null): Promise<boolean> {
  return (await tx`select 1 from contato_cliente where pessoa_id = ${pessoa_id} and cliente_id = ${cliente_id} and arquivado_em is null`).length > 0
}

const NOME_DO_DADO: Record<string, string> = { cliente: 'o nome do cliente', documento: 'o nome do documento', tarefa: 'o nome da tarefa', servico: 'o serviço', competencia: 'a competência', recebido_em: 'a data de recebimento', concluido_em: 'a data de conclusão', vencimento: 'o vencimento', situacao: 'a situação', tributo: 'o tributo', valor: 'o valor' }
/** O registro, lido agora, diz o mesmo que dizia quando a mensagem foi escrita? Nulo se diz; senão, a frase com o que mudou. */
export async function oQueMudou(tx: Tx, p: { categoria: unknown; registro: DoRegistro; cliente_id: string | null }): Promise<string | null> {
  const categoria = CategoriaEnvio.safeParse(p.categoria)
  if (!categoria.success) return SEM_REGISTRO
  const { id, fonte, valores, guia } = p.registro
  if (fonte === 'guia_aprovada') {
    if (categoria.data !== 'guia_emitida' || !guia || !p.cliente_id) return SEM_REGISTRO
    const antes = { valores: valores as GuiaLida['valores'], guia }
    return guiaMudou(antes, await lerGuia(tx, { documento_id: id, cliente_id: p.cliente_id, tributo: antes.valores.tributo, competencia: antes.valores.competencia.split('/').reverse().join('-') }))
  }
  try {
    const lido = await lerDoRegistro(tx, { categoria: categoria.data, id, cliente_id: p.cliente_id, variaveis: Object.keys(valores), fonte })
    const nomes = Object.keys(valores)
    const v = nomes.find((n) => lido.valores[n] !== valores[n])
    if (v) return `No registro do cliente, ${NOME_DO_DADO[v] ?? v} mudou: a mensagem diz “${valores[v]}” e ele, agora, “${lido.valores[v] ?? 'nada'}”.`
    return Object.keys(lido.valores).length === nomes.length ? null : SEM_REGISTRO
  } catch (e) {
    if (e instanceof ErroRegra) return e.message
    throw e
  }
}

export const SEM_REGISTRO = 'Mensagem com dado do cliente só sai sozinha com o registro de onde ele veio. Confira e responda.'
/**
 * Por que a mensagem do integrante, numa categoria com dado do cliente, não pode sair sem uma pessoa; ou
 * nulo. A mesma conta ao pedir (vira cartão), na porta dos procedimentos e na hora de sair (não sai).
 * Os valores são conferidos à parte, por quem lê o registro.
 */
export async function pedePessoa(tx: Tx, m: { registro?: DoRegistro | null; corpo?: string; documento_ids: readonly string[]; pessoa_id: string | null; cliente_id: string | null }): Promise<{ codigo: string; mensagem: string } | null> {
  const r = m.registro
  if (!r || r.fonte === 'guia_aprovada') return { codigo: 'DADO_MUDOU', mensagem: SEM_REGISTRO }
  // O título da tarefa é texto interno ("Refazer o DAS que erramos"), venha de onde vier: o catálogo ainda não tem o nome do serviço escrito para o cliente.
  if ('servico' in r.valores) return { codigo: 'TITULO_INTERNO', mensagem: 'O título da tarefa é escrito para a equipe: só uma pessoa o manda ao cliente.' }
  if (m.corpo !== undefined && Object.values(r.valores).some((v) => !m.corpo!.includes(v))) return { codigo: 'DADO_MUDOU', mensagem: SEM_REGISTRO }
  if (await escritoPorIntegrante(tx, r)) return { codigo: 'DADO_DE_INTEGRANTE', mensagem: 'Um integrante mexeu no registro de onde veio o dado desta mensagem: só uma pessoa a envia.' }
  // O anexo também é escolha do integrante: sozinho, só o próprio documento do registro, e se o cliente já pode vê-lo.
  if (m.documento_ids.some((id) => r.tipo !== 'documento' || id !== r.id) || (m.documento_ids.length && !(await tx`select 1 from documento where id = ${r.id} and visivel_ao_cliente`).length))
    return { codigo: 'ANEXO_PEDE_PESSOA', mensagem: 'Sozinho, o integrante só anexa o documento de que a mensagem fala, e se o cliente já pode vê-lo.' }
  if (!(await ehContato(tx, m.pessoa_id, m.cliente_id))) return { codigo: 'NAO_E_CONTATO', mensagem: 'Esta pessoa não está cadastrada como contato do cliente: só uma pessoa manda dado dele.' }
  return null
}

/**
 * Este número (ou endereço) fala por mais de um cliente? Conta por ele, não pela pessoa: o mesmo telefone
 * em dois cadastros também é um só remetente. O arquivo dele só tem dono quando alguém diz de qual é.
 */
export async function falaPorVarios(tx: Tx, contato: { pessoa_id: string; identidade_id: string }): Promise<boolean> {
  const l = await tx`
    select distinct k.cliente_id from contato_cliente k where k.arquivado_em is null and (k.pessoa_id = ${contato.pessoa_id} or k.pessoa_id in (
      select o.pessoa_id from identidade i join identidade o on o.escritorio_id = i.escritorio_id and identidade_chave(o.tipo, o.valor) = identidade_chave(i.tipo, i.valor)
      where i.id = ${contato.identidade_id} and o.ativa and o.arquivado_em is null)) limit 2`
  return l.length > 1
}

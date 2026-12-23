import { ErroRegra, type Tx } from '@heild/processos'
import { VARIAVEIS_DO_SISTEMA, type CategoriaEnvio } from '@heild/integrantes'
import { lerEscritorio } from './canal.ts'

/**
 * De onde sai cada valor da mensagem padronizada que vai sem cartão: do registro daquele cliente, lido
 * aqui, nunca do integrante. O envio lê de novo na saída (`saida.ts`) e só manda se der o mesmo.
 */
export interface DoRegistro {
  tipo: 'documento' | 'tarefa'
  id: string
  valores: Record<string, string>
}

const SITUACAO: Record<string, string> = { a_fazer: 'na fila', em_andamento: 'em andamento', aguardando_cliente: 'esperando você', aguardando_terceiro: 'esperando o órgão responsável', em_revisao: 'em revisão', concluida: 'concluído' }
const FERRAMENTAS_QUE_ESCREVEM = ['tarefa.criar', 'tarefa.atualizar', 'documento.criar', 'documento.atualizar', 'documento.registrar']

/**
 * Os valores das variáveis do sistema para um registro, ou o erro que diz por que ele não serve à
 * categoria. O registro que um integrante escreveu tem a sua conferência: `escritoPorIntegrante`.
 */
export async function lerDoRegistro(tx: Tx, p: { categoria: CategoriaEnvio; id: string; cliente_id: string | null; variaveis: readonly string[] }): Promise<DoRegistro> {
  const { registro: tipo, variaveis: conhecidas } = VARIAVEIS_DO_SISTEMA[p.categoria]
  const nao = (mensagem: string, codigo = 'REGISTRO_INVALIDO') => new ErroRegra(codigo, mensagem, 'registro_id')
  if (!tipo) throw nao('Esta categoria não usa registro: a resposta vem da base de perguntas.')
  if (!p.cliente_id) throw nao('Confirme de qual cliente é a conversa antes de responder com dado dele.', 'CLIENTE_A_CONFIRMAR')
  const [r] = tipo === 'documento'
    ? await tx`
        select d.nome_arquivo as documento, d.competencia, d.criado_em as recebido_em, d.visivel_ao_cliente, m.direcao, d.origem, cl.nome as cliente
        from documento d join cliente cl on cl.id = d.cliente_id left join mensagem m on m.id = d.mensagem_id where d.id = ${p.id} and d.cliente_id = ${p.cliente_id} and d.arquivado_em is null`
    : await tx`select t.titulo as servico, t.competencia, t.prazo_legal::text as vencimento, t.status, t.concluida_em, cl.nome as cliente from tarefa t join cliente cl on cl.id = t.cliente_id where t.id = ${p.id} and t.cliente_id = ${p.cliente_id} and t.arquivado_em is null`
  if (!r) throw nao(`${tipo === 'documento' ? 'O documento' : 'A tarefa'} não é deste cliente ou não existe mais.`)
  const recebido = r.direcao === 'entrada' || r.origem === 'upload_cliente_app'
  const servem: Record<CategoriaEnvio, boolean> = {
    guia_emitida: !recebido && r.visivel_ao_cliente === true,
    resposta_guia: !recebido && r.visivel_ao_cliente === true,
    resposta_documento: recebido,
    documento_faltando: r.status === 'aguardando_cliente',
    prazo_chegando: r.vencimento !== null && !['concluida', 'cancelada'].includes(String(r.status)),
    resposta_prazo: r.vencimento !== null && !['concluida', 'cancelada'].includes(String(r.status)),
    resposta_andamento: r.status !== 'cancelada',
    tarefa_concluida: r.status === 'concluida',
    admissao_feita: r.status === 'concluida',
    resposta_factual: false,
  }
  if (!servem[p.categoria]) throw nao('Este registro não serve a esta categoria: confira a situação dele e se o cliente já pode vê-lo.')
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
 * O registro foi escrito por um integrante, ou nasceu de uma conversa? Então o título pode ser frase dele:
 * sem isto, bastaria pôr a frase numa tarefa para ela sair como dado. Vai com cartão.
 */
export async function escritoPorIntegrante(tx: Tx, r: Pick<DoRegistro, 'tipo' | 'id'>): Promise<boolean> {
  const [x] = await tx`select exists (select 1 from evento where resultado_ref = ${r.id} and ator_tipo = 'integrante' and ferramenta = any(${FERRAMENTAS_QUE_ESCREVEM})) as sim`
  if (x!.sim || r.tipo === 'documento') return Boolean(x!.sim)
  const [t] = await tx`select origem in ('integrante', 'conversa', 'pedido_cliente') as sim from tarefa where id = ${r.id}`
  return Boolean(t?.sim)
}

/** Só quem está cadastrado como contato recebe, sozinho, dado do cliente: a conversa ligada à mão não basta. */
export async function ehContato(tx: Tx, pessoa_id: string | null, cliente_id: string | null): Promise<boolean> {
  return (await tx`select 1 from contato_cliente where pessoa_id = ${pessoa_id} and cliente_id = ${cliente_id} and arquivado_em is null`).length > 0
}
/** Quem fala por mais de um cliente: o arquivo dela só tem dono quando alguém diz de qual é. */
export async function falaPorVarios(tx: Tx, pessoa_id: string): Promise<boolean> {
  return (await tx`select 1 from contato_cliente where pessoa_id = ${pessoa_id} and arquivado_em is null limit 2`).length > 1
}

import { z } from 'zod'
import { ErroRegra, pilotosDe, temBasePropria, type Tx } from '@heild/processos'
import { textoTemNumeroOuData } from './texto-com-dado.ts'

/** O modo que vale para um cliente, relido na hora (a mesma regra que o motor usa no cartão). */
export { modoDeEnvioPara } from '@heild/processos'

/**
 * Envio ao cliente, configurável por categoria (subplano 02, adendo "Envio ao cliente: configurável
 * por categoria"; 04, A.11; decisão do Enzo de 15/11/2026). Para cada categoria de mensagem
 * padronizada, o Administrador escolhe:
 *   - `cartao` (padrão de toda categoria, D-33): a IA prepara, uma pessoa aprova no cartão e o
 *     aprovar executa o envio pelo CRM, na conversa do cliente;
 *   - `automatico`: a IA envia sozinha a mensagem padronizada, registrada na conversa. Só para os
 *     clientes-piloto (D-31); sem a lista definida não se liga, e fora dela vale o cartão;
 *   - `desligado`: a IA não envia essa categoria; o aviso fica com a pessoa.
 * Mora em `escritorio.configuracao.envio_ao_cliente` ({ categoria: modo }); o motor lê na aprovação
 * `por_categoria`. A triagem conversando não entra aqui (sai sem aprovação, por ser só triagem), e o
 * que não é padronizado continua sempre com cartão.
 */
export const ModoEnvio = z.enum(['cartao', 'automatico', 'desligado'])
export type ModoEnvio = z.infer<typeof ModoEnvio>

/** As categorias que os planos já têm (04, 8.1 e 8.2), com quem as usa hoje. */
export const CATEGORIAS_DE_ENVIO = {
  guia_emitida: { nome: 'Guia emitida', usada_por: ['FIS-GUIA-CONFERIR'] },
  resposta_factual: { nome: 'Pergunta frequente', usada_por: ['GES-FAQ-RESPONDER'] },
  documento_faltando: { nome: 'Documento faltando', usada_por: [] as string[] },
  prazo_chegando: { nome: 'Prazo chegando', usada_por: [] as string[] },
  tarefa_concluida: { nome: 'Serviço concluído (tarefa visível ao cliente)', usada_por: [] as string[] },
  admissao_feita: { nome: 'Admissão feita', usada_por: [] as string[] },
  cobranca_honorarios: { nome: 'Cobrança de honorários (régua do Financeiro)', usada_por: [] as string[] },
  // As respostas que a tela separa (CRM com número único); todas dependem de dado do cliente. A pergunta
  // frequente (`resposta_factual`) é só o texto fixo do escritório, igual para todos (`pedeDadoDoCliente`).
  resposta_guia: { nome: 'Guia ou documento já emitido', usada_por: [] as string[] },
  resposta_prazo: { nome: 'Data de vencimento', usada_por: [] as string[] },
  resposta_documento: { nome: 'Documento recebido', usada_por: [] as string[] },
  resposta_andamento: { nome: 'Andamento de um serviço', usada_por: [] as string[] },
} as const
export type CategoriaEnvio = keyof typeof CATEGORIAS_DE_ENVIO
export const CategoriaEnvio = z.enum(Object.keys(CATEGORIAS_DE_ENVIO) as [CategoriaEnvio, ...CategoriaEnvio[]])

/**
 * As variáveis que o sistema preenche, lidas do registro do cliente (o documento ou a tarefa) na hora do
 * envio. Só modelo feito inteiro delas sai sem cartão (decisão da coordenação, 23/12/2026): qualquer outra
 * variável é livre, o integrante a escreve, e o que ele escreve passa por uma pessoa em toda categoria.
 */
const DO_DOCUMENTO = { registro: 'documento', variaveis: ['cliente', 'documento', 'competencia', 'recebido_em'] } as const
const DA_TAREFA = { registro: 'tarefa', variaveis: ['cliente', 'servico', 'competencia', 'vencimento', 'situacao', 'concluido_em'] } as const
export const VARIAVEIS_DO_SISTEMA: Record<CategoriaEnvio, { registro: 'documento' | 'tarefa' | null; variaveis: readonly string[] }> = {
  guia_emitida: DO_DOCUMENTO,
  resposta_guia: DO_DOCUMENTO,
  resposta_documento: DO_DOCUMENTO,
  documento_faltando: DA_TAREFA,
  prazo_chegando: DA_TAREFA,
  tarefa_concluida: DA_TAREFA,
  admissao_feita: DA_TAREFA,
  resposta_prazo: DA_TAREFA,
  resposta_andamento: DA_TAREFA,
  resposta_factual: { registro: null, variaveis: [] },
  // Quem a manda é a régua do Financeiro, com o boleto e o Pix da hora: nenhum integrante a manda sozinho por modelo.
  cobranca_honorarios: { registro: null, variaveis: [] },
}
export const variaveisLivres = (categoria: CategoriaEnvio, variaveis: readonly string[]) => variaveis.filter((v) => !VARIAVEIS_DO_SISTEMA[categoria].variaveis.includes(v))
/**
 * As categorias que falam de um cliente: todas, menos a pergunta frequente (texto igual para todos).
 * Sozinhas, só com o registro daquele cliente, mesmo sem variável: "a sua guia já saiu" também afirma algo dele.
 */
export const respondeComDado = (categoria: unknown) => CategoriaEnvio.safeParse(categoria).success && categoria !== 'resposta_factual'

/** Por que este modelo não serve ao envio automático da categoria, ou nulo. A mesma conta ao salvar, ao ligar e ao enviar. */
export function modeloPedePessoa(categoria: CategoriaEnvio, m: { textos: readonly string[]; variaveis: readonly string[]; assunto?: string | null }): { codigo: 'MODELO_COM_VARIAVEL_LIVRE' | 'MODELO_COM_NUMERO'; motivo: string } | null {
  const livres = variaveisLivres(categoria, m.variaveis)
  if (livres.length) return { codigo: 'MODELO_COM_VARIAVEL_LIVRE', motivo: `{${livres.join('}, {')}} seria escrita pelo integrante` }
  if (respondeComDado(categoria) && [...m.textos, m.assunto ?? ''].some(textoTemNumeroOuData)) return { codigo: 'MODELO_COM_NUMERO', motivo: 'o texto fixo diz número, data, valor ou atraso, que nenhum registro confere' }
  return null
}

export async function modosDeEnvio(tx: Tx): Promise<Record<CategoriaEnvio, ModoEnvio>> {
  const [e] = await tx`select configuracao->'envio_ao_cliente' as envio from escritorio where id = escritorio_atual()`
  const salvo = (e?.envio ?? {}) as Record<string, unknown>
  return Object.fromEntries(
    (Object.keys(CATEGORIAS_DE_ENVIO) as CategoriaEnvio[]).map((c) => [c, ModoEnvio.safeParse(salvo[c]).success ? (salvo[c] as ModoEnvio) : 'cartao']),
  ) as Record<CategoriaEnvio, ModoEnvio>
}

export async function pilotosDoEscritorio(tx: Tx): Promise<{ definida: boolean; clientes: { id: string; nome: string }[] }> {
  const [e] = await tx`select configuracao from escritorio where id = escritorio_atual()`
  const ids = pilotosDe(e?.configuracao)
  const clientes = ids.length ? await tx`select id, nome from cliente where id = any(${ids}) and arquivado_em is null order by nome` : []
  return { definida: ids.length > 0, clientes: clientes.map((c) => ({ id: String(c.id), nome: String(c.nome) })) }
}

/** Troca a lista inteira. Lista vazia é "não definida": nenhuma categoria fica automática para ninguém. */
export async function definirPilotos(tx: Tx, cliente_ids: string[]) {
  const ids = [...new Set(cliente_ids)]
  const achados = ids.length ? await tx`select id from cliente where id = any(${ids}) and arquivado_em is null and fundido_em is null` : []
  if (achados.length !== ids.length) throw new ErroRegra('CLIENTE_INEXISTENTE', 'Um dos clientes não existe ou está arquivado.', 'cliente_ids')
  await tx`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${tx.json({ envio_pilotos: ids } as never)} where id = escritorio_atual()`
  return pilotosDoEscritorio(tx)
}

export async function configurarEnvio(tx: Tx, categoria: CategoriaEnvio, modo: ModoEnvio) {
  // A trava é da linha do escritório: a lista não some entre a conferência e a gravação.
  const [e] = await tx`select configuracao from escritorio where id = escritorio_atual() for update`
  if (modo === 'automatico' && !pilotosDe(e?.configuracao).length)
    throw new ErroRegra('SEM_CLIENTES_PILOTO', 'Defina os clientes-piloto antes de ligar o envio automático.', 'modo', 'Escolha os clientes com envio_cliente.definir_pilotos.')
  if (modo === 'automatico' && categoria === 'resposta_factual' && !(await temBasePropria(tx)))
    throw new ErroRegra('SEM_BASE_PROPRIA', 'Aprove ao menos uma pergunta frequente do escritório antes de ligar o envio automático.', 'modo', 'Escreva com base_perguntas.salvar e aprove com base_perguntas.aprovar.')
  if (modo === 'automatico') {
    const ruins = (await tx`select nome, assunto, textos, variaveis from modelo_mensagem where categoria = ${categoria} and arquivado_em is null order by nome`).flatMap((m) => {
      const p = modeloPedePessoa(categoria, m as unknown as { textos: string[]; variaveis: string[]; assunto: string | null })
      return p ? [{ nome: String(m.nome), ...p }] : []
    })
    if (ruins.length)
      throw new ErroRegra(ruins[0]!.codigo, `Nesta categoria há modelo que não pode sair sozinho: ${ruins.slice(0, 5).map((m) => `“${m.nome}” (${m.motivo})`).join(', ')}. No automático, só o que o sistema preenche.`, 'modo', 'Mude o modelo, a categoria dele ou mantenha o cartão.')
  }
  await tx`
    update escritorio set configuracao = jsonb_set(coalesce(configuracao, '{}'::jsonb), '{envio_ao_cliente}',
      coalesce(configuracao->'envio_ao_cliente', '{}'::jsonb) || jsonb_build_object(${categoria}::text, ${modo}::text))
    where id = escritorio_atual()`
  return modosDeEnvio(tx)
}

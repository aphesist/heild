import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ErroRegra, type Tx } from '@heild/processos'
import { BASE_PADRAO, fraseDe, hashDaRedacao, hashDaResposta, pedeDadoDoCliente, respostaPedePessoa } from './setores/atendimento.ts'
import { CATEGORIAS_DE_ENVIO, configurarEnvio, modosDeEnvio } from './envio.ts'

/**
 * A base de perguntas frequentes do escritório (04, A.15): memória do setor `gestao_atendimento`,
 * chave `faq`. Toda pergunta nasce em rascunho; só quem gere o setor ou o Administrador aprova. A aprovação
 * vale para o texto que a pessoa leu, pelo hash dele: mudar o texto volta a rascunho, e voltar ao texto exato
 * devolve a aprovação que ele tinha. O integrante só responde com as aprovadas (`baseDe`, em `atendimento.ts`).
 * A memória genérica (`memoria.propor`) não escreve nesta chave: gravaria a aprovação junto.
 */
/** Sem `hash`, de antes dele existir, ou com o de outro texto, não vale. */
const Aprovacao = z.object({ por: z.string(), nome: z.string(), em: z.string(), hash: z.string().optional() }).strict()
/** As aprovações de textos que esta entrada já teve. */
const Antes = z.array(Aprovacao).optional()
/** Outra redação da mesma pergunta, que o cliente usou ou a equipe escreveu. Só a aprovada dispensa o cartão. */
const Variante = z.object({ texto: z.string(), aprovada: Aprovacao.optional(), aprovada_antes: Antes }).strict()
const Pergunta = z.object({ id: z.string(), pergunta: z.string(), palavras: z.array(z.string()), resposta: z.string(), versao: z.number().int().default(1), aprovada: Aprovacao.optional(), aprovada_antes: Antes, variantes: z.array(Variante).default([]) }).strict()
export type PerguntaDaBase = z.infer<typeof Pergunta>
const MAXIMO = 200
const MAXIMO_DE_VARIANTES = 50
const MAXIMO_DE_ANTES = 20

type ComAprovacao = { aprovada?: z.infer<typeof Aprovacao>; aprovada_antes?: z.infer<typeof Aprovacao>[] }
/** A aprovação que vale é a do texto que está ali agora, tenha ele mudado por esta porta ou por outra. */
function conferida<T extends ComAprovacao>(x: T, hash: string): T {
  const { aprovada, aprovada_antes, ...resto } = x
  const todas = [...(aprovada ? [aprovada] : []), ...(aprovada_antes ?? [])].filter((a) => a.hash)
  const vale = todas.find((a) => a.hash === hash)
  const antes = todas.filter((a) => a !== vale).slice(0, MAXIMO_DE_ANTES)
  return { ...resto, ...(vale ? { aprovada: vale } : {}), ...(antes.length ? { aprovada_antes: antes } : {}) } as T
}
const conferirPergunta = (p: PerguntaDaBase): PerguntaDaBase => ({ ...conferida(p, hashDaResposta(p)), variantes: p.variantes.map((v) => conferida(v, hashDaRedacao(p.pergunta, v.texto))) })

export async function lerBasePerguntas(tx: Tx): Promise<PerguntaDaBase[]> {
  const [m] = await tx`select valor from memoria_setor where setor = 'gestao_atendimento' and chave = 'faq'`
  return m && Array.isArray(m.valor) ? (m.valor as unknown[]).flatMap((x) => { const p = Pergunta.safeParse(x); return p.success ? [conferirPergunta(p.data)] : [] }) : []
}

/** Como a tela lê: a situação de cada uma e se, com o envio em automático, ela ainda pede cartão. */
export const paraTela = (p: PerguntaDaBase) => ({ id: p.id, pergunta: p.pergunta, resposta: p.resposta, versao: p.versao, situacao: p.aprovada ? ('aprovada' as const) : ('rascunho' as const), aprovada: p.aprovada ?? null, pede_dado_do_cliente: pedeDadoDoCliente(p.pergunta), sempre_com_cartao: respostaPedePessoa(p.resposta), variantes: p.variantes.map((v) => ({ texto: v.texto, situacao: v.aprovada ? ('aprovada' as const) : ('rascunho' as const), aprovada: v.aprovada ?? null })) })

const normalizar = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
const soPalavras = (s: string) => normalizar(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const VAZIAS = new Set('como qual quais quando onde para por pra que quem uma umas uns com dos das nos nas voce voces posso podem preciso pego consigo faco fazer ter tem meu minha meus minhas vou nao sim aqui isso esse essa este esta bom boa dia tarde noite ola via'.split(' '))
/** O que aproxima a mensagem do cliente desta pergunta: o começo das palavras que dizem do que ela trata. */
const palavrasDe = (pergunta: string) => [...new Set(soPalavras(pergunta).split(' ').filter((p) => p.length > 2 && !VAZIAS.has(p)).map((p) => p.slice(0, 6)))].slice(0, 12)

/** Troca a base com ela travada. Sem nenhuma aprovada, o envio automático desta categoria volta ao cartão. */
async function mudar(tx: Tx, fazer: (base: PerguntaDaBase[]) => PerguntaDaBase[]) {
  await tx`select pg_advisory_xact_lock(hashtextextended('base_perguntas|' || escritorio_atual(), 0))`
  const nova = fazer(await lerBasePerguntas(tx))
  await tx`
    insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (escritorio_atual(), 'gestao_atendimento', 'faq', ${tx.json(nova as never)}, 1)
    on conflict (escritorio_id, setor, chave) do update set valor = excluded.valor, versao = memoria_setor.versao + 1, origem_cartao_id = null, atualizado_em = now()`
  if (nova.some((p) => p.aprovada) || (await modosDeEnvio(tx)).resposta_factual !== 'automatico') return false
  await configurarEnvio(tx, 'resposta_factual', 'cartao')
  return true
}
/** Os exemplos como se o escritório os tivesse aprovado: só para medir o modelo e para os testes. */
export const exemplosAprovados = (base = BASE_PADRAO) => base.map((p) => ({ ...p, versao: 1, variantes: [], aprovada: { por: 'avaliacao', nome: 'Avaliação', em: '2026-11-15T12:00:00.000Z', hash: hashDaResposta(p) } }))
const achar = (base: PerguntaDaBase[], id: string) => {
  const p = base.find((x) => x.id === id)
  if (!p) throw new ErroRegra('NAO_ENCONTRADO', 'Esta pergunta não está mais na base.', 'id')
  return p
}
export const VOLTOU_AO_CARTAO = `Sem pergunta aprovada, "${CATEGORIAS_DE_ENVIO.resposta_factual.nome}" voltou ao cartão`

/** O texto é, sem contar pontuação e cortesia, esta pergunta ou uma redação dela? */
const ehRedacaoDe = (p: PerguntaDaBase, texto: string) => [p.pergunta, ...p.variantes.map((v) => v.texto)].some((x) => fraseDe(x) === fraseDe(texto))

/**
 * Escreve ou corrige. Texto novo é outro texto: fica em rascunho até alguém aprovar. Mudou a pergunta, as
 * redações dela também voltam a rascunho: podem não dizer mais a mesma coisa. O texto exato que já foi aprovado
 * continua aprovado.
 */
export async function salvarPergunta(tx: Tx, e: { id?: string; pergunta: string; resposta: string }) {
  const id = e.id ?? randomUUID()
  let salva!: PerguntaDaBase
  const voltou = await mudar(tx, (base) => {
    const atual = e.id ? achar(base, e.id) : null
    if (base.some((p) => p.id !== id && (soPalavras(p.pergunta) === soPalavras(e.pergunta) || ehRedacaoDe(p, e.pergunta)))) throw new ErroRegra('PERGUNTA_REPETIDA', 'Esta pergunta já está na base.', 'pergunta')
    if (!atual && base.length >= MAXIMO) throw new ErroRegra('BASE_CHEIA', `A base tem o limite de ${MAXIMO} perguntas.`)
    if (atual && atual.pergunta === e.pergunta && atual.resposta === e.resposta) { salva = atual; return base }
    salva = conferirPergunta({ variantes: [], ...atual, id, pergunta: e.pergunta, palavras: palavrasDe(e.pergunta), resposta: e.resposta, versao: (atual?.versao ?? 0) + 1 })
    return atual ? base.map((p) => (p.id === id ? salva : p)) : [...base, salva]
  })
  return { pergunta: salva, voltou }
}

/** Aprova a versão que a pessoa leu: se o texto mudou enquanto ela lia, recusa. */
export async function aprovarPergunta(tx: Tx, quem: { id: string; nome: string }, e: { id: string; versao: number }) {
  let salva!: PerguntaDaBase
  await mudar(tx, (base) => {
    const p = achar(base, e.id)
    if (p.versao !== e.versao) throw new ErroRegra('TEXTO_MUDOU', 'O texto mudou depois que você abriu. Leia de novo antes de aprovar.', 'versao')
    if (pedeDadoDoCliente(p.pergunta)) throw new ErroRegra('PEDE_DADO_DO_CLIENTE', 'Pergunta que pede data, valor ou situação de um cliente não entra na base: a resposta muda de um para outro.', 'id')
    salva = p.aprovada ? p : { ...p, aprovada: { por: quem.id, nome: quem.nome, em: new Date().toISOString(), hash: hashDaResposta(p) } }
    return base.map((x) => (x.id === p.id ? salva : x))
  })
  return salva
}

export async function tirarPergunta(tx: Tx, id: string) {
  let tirada!: PerguntaDaBase
  const voltou = await mudar(tx, (base) => {
    tirada = achar(base, id)
    return base.filter((p) => p.id !== id)
  })
  return { pergunta: tirada, voltou }
}

/**
 * Guarda outra redação da pergunta, escrita ou vista por uma pessoa. De quem gere o setor, já nasce aprovada; dos
 * outros, espera a aprovação, como as respostas. Não muda a versão da pergunta nem o que um cartão mostra.
 */
export async function guardarVariante(tx: Tx, quem: { id: string; nome: string; aprova: boolean }, e: { id: string; texto: string }) {
  let salva!: PerguntaDaBase
  await mudar(tx, (base) => {
    const p = achar(base, e.id)
    if (fraseDe(e.texto).length < 3) throw new ErroRegra('CAMPO_OBRIGATORIO', 'Escreva a pergunta como o cliente a faz.', 'texto')
    if (pedeDadoDoCliente(e.texto)) throw new ErroRegra('PEDE_DADO_DO_CLIENTE', 'Pergunta que pede data, valor ou situação de um cliente não entra na base: a resposta muda de um para outro.', 'texto')
    const dona = base.find((x) => ehRedacaoDe(x, e.texto))
    if (dona && dona.id !== p.id) throw new ErroRegra('PERGUNTA_REPETIDA', `Esta redação já é da pergunta "${dona.pergunta}".`, 'texto')
    const ja = p.variantes.find((v) => fraseDe(v.texto) === fraseDe(e.texto))
    const aprovada = quem.aprova ? { aprovada: { por: quem.id, nome: quem.nome, em: new Date().toISOString(), hash: hashDaRedacao(p.pergunta, ja?.texto ?? e.texto) } } : {}
    // Guardar de novo é o mesmo gesto: de quem gere, aprova a que esperava.
    if (dona && (!ja || ja.aprovada || !quem.aprova)) { salva = p; return base }
    if (!ja && p.variantes.length >= MAXIMO_DE_VARIANTES) throw new ErroRegra('BASE_CHEIA', `Cada pergunta tem o limite de ${MAXIMO_DE_VARIANTES} redações.`)
    salva = { ...p, variantes: [...p.variantes.filter((v) => v !== ja), { texto: ja?.texto ?? e.texto, ...aprovada }] }
    return base.map((x) => (x.id === p.id ? salva : x))
  })
  return salva
}

export async function tirarVariante(tx: Tx, e: { id: string; texto: string }) {
  let salva!: PerguntaDaBase
  await mudar(tx, (base) => {
    const p = achar(base, e.id)
    salva = { ...p, variantes: p.variantes.filter((v) => fraseDe(v.texto) !== fraseDe(e.texto)) }
    if (salva.variantes.length === p.variantes.length) throw new ErroRegra('NAO_ENCONTRADO', 'Esta redação não está mais na pergunta.', 'texto')
    return base.map((x) => (x.id === p.id ? salva : x))
  })
  return salva
}

/** A resposta que o cartão mostra ainda é a aprovada? Senão, o porquê. */
export async function respostaAindaVale(tx: Tx, id: string, resposta: string): Promise<string | null> {
  const p = (await lerBasePerguntas(tx)).find((x) => x.id === id)
  if (!p) return 'Esta resposta saiu da base de perguntas do escritório.'
  if (!p.aprovada || pedeDadoDoCliente(p.pergunta)) return 'Esta resposta voltou a rascunho na base de perguntas.'
  return p.resposta === resposta ? null : 'O texto desta resposta mudou na base depois deste cartão.'
}

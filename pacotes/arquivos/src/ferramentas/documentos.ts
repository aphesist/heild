import { bancoAtual, CompetenciaEsquema, ErroPermissao, idDoAtor, IdEsquema as Id, mesmoCnpj, naoLido, normalizarCnpj, novoIdPadrao, pedirJob, nomeNaTrilha, podeLerDocumento, regraDoDocumento, setorDoDocumento, tipoIncerto, type Transacao } from '@heild/dominio'
import { z } from 'zod'
import { comSugestao, depoisDaEspera, esperaPorSuspeita, recusaDaTroca, semIdentificacao, setoresDaTroca, suspeitaDePessoal } from '../acesso.ts'
import { FILAS_ARQUIVOS } from '../filas.ts'
import { agora, clienteVeDocumento, clienteVePedido, definirEscrita, dispositivoDe, erro, gravar, naoEncontrei, obter, substituida, tarefaDe, temArea, versaoAssume, deOutroCliente, type ChamadaEscrita, type Linha } from '../nucleo.ts'
import {
  AreaEsquema, competenciaDaTela, competenciaIso, idDaMarca, naPastaDoEscritorio, nomeSeguro, normalizarPasta, PASTA_RECEBIDOS, PastaEsquema, pastaDoTipo, pessoalNoNome, posicao, resumo, TipoDocumentoEsquema, tipoPeloNome,
  ESPERA_DONO, type EstadoDaPosicao, type TipoDocumento,
} from '../regras.ts'
import { avisoSemProva, naTrilha, porAutomacao, RECUSA_SEM_PROVA, semProva, type Suspeita } from '../remetente.ts'
import { hashDoToken, tokenDe } from '../segredo.ts'
import { legivel } from '../trabalhador/leitor.ts'

const Motivo = z.string().trim().min(3).max(280)
const Nome = z.string().trim().min(1).max(200)
const HORA = 3_600_000
/** Como a extensão soube de que cliente é o arquivo. Não há campo de "confirmado": o servidor confere o CNPJ. */
const Identificacao = z.discriminatedUnion('como', [z.object({ como: z.literal('portal'), cnpj: z.string().trim().min(14).max(18) }).strict(), z.object({ como: z.literal('pessoa') }).strict()])
type Identificacao = z.output<typeof Identificacao>
/** Integrante e automação não mudam quem vê o documento (`acesso.ts`). */
const soPessoa = (o: string) => erro('REGRA_DE_NEGOCIO', `${o} é de uma pessoa, na tela.`)

/** A regra de posição, com as marcas lidas do banco do pedido. */
const posicaoAtual = (o: EstadoDaPosicao) => posicao(o, (id) => obter('pasta_visivel', id) as { visivel: boolean; area?: string | null } | undefined)

export const pedirConferencia = (escritorio_id: string, documento_id: string) => pedirJob({ fila: FILAS_ARQUIVOS.conferir, dados: { escritorio_id, documento_id }, singleton: documento_id, prioridade: 30 })

const EnvioEsquema = z
  .object({
    envio_id: Id.describe('Id devolvido por documento.preparar_envio, depois de o arquivo subir.'),
    tipo: TipoDocumentoEsquema.optional(),
    nome_arquivo: Nome.optional(),
    competencia: CompetenciaEsquema.optional(),
  })
  .strict()
export type Envio = z.output<typeof EnvioEsquema>

/** O e-mail não confirmado que trouxe os mesmos bytes, enquanto ninguém confirmar o remetente. */
function suspeitaDe(l: Linha): Suspeita | null {
  const m = l.suspeita_mensagem_id ? obter('mensagem', l.suspeita_mensagem_id) : undefined
  return m && semProva(m.extras) ? { mensagem_id: m.id, conversa_id: m.conversa_id } : null
}

/** A mensagem de que o arquivo veio: da conversa desse cliente, e com o remetente provado se o arquivo entra num. */
function conferirMensagem(id: string, cliente_id: string | null, automatico: boolean) {
  const m = obter('mensagem', id)
  const conversa = m && obter('conversa', m.conversa_id)
  if (!m || !conversa || (conversa.cliente_id ?? null) !== cliente_id) throw naoEncontrei('essa mensagem na conversa desse cliente')
  if (automatico && cliente_id && semProva(m.extras)) throw erro('REGRA_DE_NEGOCIO', RECUSA_SEM_PROVA)
}

function conferirTroca(c: ChamadaEscrita, d: Linha, para: string, cliente_id: string | null) {
  const motivo = recusaDaTroca(c.ctx, d.tipo, para, cliente_id, suspeitaDePessoal(d))
  if (motivo) throw new ErroPermissao('documento.classificar', motivo)
}

/** Liga-se o documento a uma tarefa do mesmo cliente, e a pessoa do cliente só à que ela vê. */
function conferirTarefa(c: ChamadaEscrita, t: Linha | undefined, cliente_id: string | null) {
  if (!t || (t.cliente_id ?? null) !== cliente_id || (c.cliente && !clienteVePedido(c.cliente, t))) throw naoEncontrei('essa tarefa')
}

/** Do envio (bytes já no armazenamento de objetos) ao Documento. Serve a todas as portas de entrada. */
export function registrarEnvio(tx: Transacao, c: ChamadaEscrita, e: Envio & { pasta?: string; tarefa_id?: string; mensagem_id?: string; versao_de?: string; origem_portal?: string }): Linha {
  // Lê pela transação: o mesmo envio duas vezes na mesma chamada já aparece usado na segunda.
  const envio = tx.obter('envio_arquivo' as never, e.envio_id) as Linha | undefined
  // Quem registra é quem pediu a URL, na equipe também: o envio de outra pessoa não vira documento.
  if (!envio || envio.pedido_por !== c.quem || (c.cliente && envio.cliente_id !== c.cliente.cliente_id)) throw naoEncontrei('esse envio')
  if ((envio.dispositivo_id ?? null) !== dispositivoDe(c.ctx)) throw naoEncontrei('esse envio')
  if (envio.documento_id) throw erro('ID_EM_USO', 'Esse envio já virou documento.')
  if (new Date(envio.expira_em).getTime() + HORA < Date.now()) throw erro('REGRA_DE_NEGOCIO', 'O envio venceu. Envie o arquivo de novo.')
  c.autorizar({ cliente_id: envio.cliente_id ?? null })
  const automatico = envio.automatico || porAutomacao(c.ctx)
  const suspeita = suspeitaDe(envio)
  if (suspeita && automatico) throw erro('REGRA_DE_NEGOCIO', RECUSA_SEM_PROVA)
  const anterior = e.versao_de ? c.documento(e.versao_de) : null
  if (anterior && (anterior.cliente_id ?? null) !== (envio.cliente_id ?? null)) throw erro('REGRA_DE_NEGOCIO', 'A versão nova precisa ser do mesmo cliente.')
  if (anterior?.arquivado_em) throw erro('REGRA_DE_NEGOCIO', 'Esse documento já foi arquivado ou substituído.')
  if (anterior) semVersaoNova(anterior)
  // Pela transação: o pedido que nasce na mesma chamada já tem os anexos dele.
  if (e.tarefa_id) conferirTarefa(c, tx.obter('tarefa', e.tarefa_id) as Linha | undefined, envio.cliente_id ?? null)
  const quando = agora()
  const nome = nomeSeguro(e.nome_arquivo ?? envio.nome_arquivo)
  // A versão nova tira a anterior da lista e entra no lugar dela, à vista de quem a via, depois de lida (`versaoAssume`).
  if (anterior && automatico) throw soPessoa('Trocar um documento por uma versão nova')
  if (anterior && e.tipo) conferirTroca(c, anterior, e.tipo, envio.cliente_id ?? null)
  // A versão nova nasce onde a anterior estava, e escondida se ela estava: trocar o arquivo não mostra nada.
  const anteriorArq = anterior ? obter('documento_arquivo', anterior.id) : undefined
  const forcada: boolean | null = !anterior ? null : anteriorArq ? (anteriorArq.visibilidade_forcada ?? null) : anterior.visivel_ao_cliente ? null : false
  const heranca = anteriorArq ? { visibilidade_motivo: anteriorArq.visibilidade_motivo ?? null, visibilidade_por: anteriorArq.visibilidade_por ?? null, ...(anteriorArq.conferencia && anteriorArq.conferencia !== 'conflito' ? { conferencia: anteriorArq.conferencia, conferencia_detalhe: semIdentificacao(anteriorArq.conferencia_detalhe) } : {}), dono_confirmado: anteriorArq.dono_confirmado } : {}
  const tipo = e.tipo ?? (anterior?.tipo as TipoDocumento | undefined) ?? tipoPeloNome(nome)
  // O nome diz holerite, férias ou rescisão e quem registrou disse outra coisa: já nasce fechado, sem esperar a leitura.
  // No formato que o leitor não lê, o nome é a única testemunha: qualquer sinal de pessoal fecha.
  const leGente = legivel(envio.tipo_conteudo)
  const pessoalPeloNome = regraDoDocumento({ tipo }) ? null : leGente ? (regraDoDocumento({ tipo: tipoPeloNome(nome) }) ? tipoPeloNome(nome) : null) : pessoalNoNome(nome)
  // Ele só vale pelo tipo dito se quem disse foi uma pessoa da equipe, que abriu o arquivo. De integrante, automação, captura ou cliente, espera uma.
  const leitura = leGente ? 'pendente' : !automatico && !c.cliente && e.tipo ? 'sem_leitor' : 'a_confirmar'
  const origem = c.cliente ? 'upload_cliente_app' : envio.dispositivo_id ? 'captura_governo' : e.mensagem_id ? 'conversa' : c.ctx.ator.tipo === 'pessoa' ? 'upload_equipe' : 'gerado_plataforma'
  const pasta = normalizarPasta(c.cliente ? PASTA_RECEBIDOS : (e.pasta ?? anteriorArq?.pasta ?? pastaDoTipo(tipo)))
  const v = posicaoAtual({ cliente_id: envio.cliente_id ?? null, tipo, origem, pasta, estado: 'aguardando_conferencia' })
  const id = novoIdPadrao('doc')
  const comum = { id, escritorio_id: bancoAtual().escritorioId ?? '', criado_em: quando, atualizado_em: quando }
  const doc = {
    ...comum,
    cliente_id: envio.cliente_id ?? null, tipo, competencia: competenciaDaTela(competenciaIso(e.competencia)), nome_arquivo: nome, mime: envio.tipo_conteudo, tamanho_bytes: Number(envio.tamanho_bytes),
    // O hash de verdade é o que o worker calcula sobre os bytes; até lá, nada é entregue.
    hash_sha256: 'em_conferencia', origem,
    enviado_por_tipo: c.cliente ? 'pessoa' : c.ctx.ator.tipo === 'integrante' ? 'integrante' : 'usuario', enviado_por_id: idDoAtor(c.ctx.ator),
    backend_id: 'arq:processamento', caminho: pasta ? `${pasta}/${nome}` : nome,
    visivel_ao_cliente: c.cliente ? true : false,
    versao: anterior ? Number(anterior.versao) + 1 : 1, versao_de: anterior?.id ?? null,
    // A versão nova é o mesmo anexo: continua na tarefa, e com o recorte dela.
    tarefa_id: e.tarefa_id ?? anterior?.tarefa_id ?? null,
    // A versão nova de um anexo continua sendo daquela mensagem.
    mensagem_id: e.mensagem_id ?? anterior?.mensagem_id ?? null,
    // `leitura`: até o leitor ler, só a equipe e quem enviou veem (`naoLido`).
    extras: { area: v.area, pasta, leitura, ...(leitura === 'sem_leitor' ? { tipo_confirmado: 'pessoa' } : {}), ...(leitura === 'a_confirmar' ? { triar: true } : {}), ...(e.tipo || anterior ? {} : { tipo_deduzido: true }), ...(!e.tipo && anterior?.extras?.tipo_sugerido ? { tipo_sugerido: anterior.extras.tipo_sugerido, triar: true } : pessoalPeloNome ? { tipo_sugerido: pessoalPeloNome, triar: true } : {}), ...(c.cliente?.login_id ? { enviado_por_login: c.cliente.login_id } : {}), ...(c.cliente ? { enviado_por_nome: c.cliente.nome } : {}), ...(e.origem_portal ? { portal: e.origem_portal } : {}) },
  } as unknown as Linha
  gravar(tx, 'documento', doc)
  if (pessoalPeloNome) avisarSetor(tx, doc, setorDoDocumento({ tipo: pessoalPeloNome })!, 'Documento pode ser de pessoal', 'O nome de um arquivo registrado como outro tipo diz que ele é de pessoal. Só quem é do Departamento Pessoal o vê até alguém de lá dizer se é, em Documentos.')
  if (anterior) gravar(tx, 'documento', { ...anterior, extras: { ...anterior.extras, versao_nova: id }, atualizado_em: quando })
  gravar(tx, 'documento_arquivo', {
    ...comum, cliente_id: envio.cliente_id ?? null, pasta, pasta_fixada: (Boolean(e.pasta) || anteriorArq?.pasta_fixada === true) && !c.cliente, chave_processamento: envio.chave, processamento_expira_em: new Date(Date.now() + 72 * HORA).toISOString(), gravacao: 'pendente',
    ...heranca, visibilidade_forcada: forcada,
  })
  gravar(tx, 'envio_arquivo', { ...envio, documento_id: id, chave: '', automatico })
  pedirConferencia(doc.escritorio_id, id)
  return doc
}

/** Enquanto a versão nova espera a leitura, quem manda é ela: mexer na anterior se perderia na troca. */
function semVersaoNova(d: Linha) {
  if (d.extras?.versao_nova) throw erro('REGRA_DE_NEGOCIO', 'Este documento tem uma versão nova esperando a leitura. Mude ou arquive a versão nova.')
}
/** Depois de mudar a versão nova: a anterior sai, se ela já assumiu, ou volta a ser a única, se ela foi arquivada. */
function trocarAnterior(tx: Transacao, nova: Linha) {
  let de: string | null = nova.versao_de ?? null
  const espera = ESPERA_DONO.includes((tx.obter('documento_arquivo' as never, nova.id) as Linha | undefined)?.conferencia)
  while (de) {
    const a = tx.obter('documento', de) as Linha | undefined
    if (!a || a.arquivado_em) return
    if (nova.arquivado_em) return void gravar(tx, 'documento', { ...a, extras: { ...a.extras, versao_nova: undefined }, atualizado_em: agora() })
    if (!versaoAssume(nova, a, espera)) return
    gravar(tx, 'documento', { ...a, arquivado_em: agora(), visivel_ao_cliente: false, extras: substituida(a.extras, nova.id), atualizado_em: agora() })
    de = a.versao_de ?? null
  }
}

/**
 * A versão nova é de outro cliente: deixa de ser versão desta, e a anterior volta a ser a do cliente dela, mesmo que
 * já tivesse saído da lista. Se a que volta também esperava a leitura, volta junto a que estava à vista antes dela.
 */
function devolverAnterior(tx: Transacao, saiu: Linha) {
  let nova: Linha | null = null
  let de: string | null = saiu.versao_de ?? null
  while (de) {
    const a = tx.obter('documento', de) as Linha | undefined
    const arq = a && (tx.obter('documento_arquivo' as never, a.id) as Linha | undefined)
    if (!a || (a.arquivado_em && a.extras?.substituido_por !== saiu.id)) return
    const { versao_nova: _v, substituido_por: _s, ...resto } = (a.extras ?? {}) as Record<string, unknown>
    void [_v, _s]
    if (nova && versaoAssume(nova, a, false)) return void gravar(tx, 'documento', { ...a, extras: substituida(a.extras, nova.id), atualizado_em: agora() })
    const v = arq ? posicaoAtual({ ...estadoAtual(a, arq), arquivado_em: null }).visivel : Boolean(a.visivel_ao_cliente)
    const volta: Linha = { ...a, arquivado_em: null, visivel_ao_cliente: a.arquivado_em ? v : a.visivel_ao_cliente, extras: { ...resto, ...(nova ? { versao_nova: nova.id } : {}) }, atualizado_em: agora() }
    gravar(tx, 'documento', volta)
    if (!a.arquivado_em) return
    nova = volta
    de = a.versao_de ?? null
  }
}

/**
 * O documento sai do cliente em que era versão de outro. Se era a vigente, a anterior volta (`devolverAnterior`). Se já
 * tinha sido superada, ou arquivada, ninguém volta: a corrente se fecha sem ela, e a mais nova passa a suceder a anterior.
 * `versao_em` guarda o lugar que ela tinha, para o caso de voltar, e `sucessora`, na que ficou, quem saiu, para o caso de ela ir atrás.
 */
function sairDaCorrente(tx: Transacao, saiu: Linha, anterior: Linha | undefined): void {
  const seguinte = saiu.arquivado_em && saiu.extras?.substituido_por ? (tx.obter('documento', String(saiu.extras.substituido_por)) as Linha | undefined) : undefined
  if (seguinte?.versao_de === saiu.id && deOutroCliente(seguinte, saiu)) gravar(tx, 'documento', { ...seguinte, versao_de: anterior?.id ?? null, atualizado_em: agora() })
  if (!anterior) return
  if (!saiu.arquivado_em) {
    devolverAnterior(tx, saiu)
    const ficou = tx.obter('documento', anterior.id) as Linha
    if (!ficou.arquivado_em) gravar(tx, 'documento', { ...ficou, extras: { ...ficou.extras, sucessora: saiu.id } })
  } else if (seguinte && anterior.extras?.substituido_por === saiu.id) gravar(tx, 'documento', { ...anterior, extras: { ...anterior.extras, substituido_por: seguinte.id }, atualizado_em: agora() })
  Object.assign(saiu, { versao: 1, versao_de: null, extras: { ...saiu.extras, versao_em: { de: anterior.id, versao: Number(saiu.versao) } } })
}

/**
 * O documento volta ao cliente em que era versão de outro: a troca foi desfeita, e o vínculo é refeito. Sem isso, o
 * cliente veria as duas lado a lado. Se nesse meio-tempo outra tomou o lugar, é ela que vale, e esta volta superada.
 */
function voltarACorrente(tx: Transacao, volta: Linha): void {
  const lugar = volta.extras?.versao_em as { de: string; versao: number } | undefined
  const anterior = lugar && (tx.obter('documento', lugar.de) as Linha | undefined)
  if (!anterior || volta.versao_de || (anterior.cliente_id ?? null) !== (volta.cliente_id ?? null)) return
  const { versao_em: _l, ...extras } = volta.extras as Record<string, unknown>
  void _l
  const refeito = { versao: lugar.versao, versao_de: anterior.id, extras }
  if (!anterior.arquivado_em) {
    // A que foi arquivada no outro cliente não tira a que está à vista neste.
    if (volta.arquivado_em) return
    semVersaoNova(anterior)
    gravar(tx, 'documento', { ...anterior, extras: { ...anterior.extras, versao_nova: volta.id }, atualizado_em: agora() })
    return void Object.assign(volta, refeito)
  }
  const outra = anterior.extras?.substituido_por && anterior.extras.substituido_por !== volta.id ? (tx.obter('documento', String(anterior.extras.substituido_por)) as Linha | undefined) : undefined
  if (outra && volta.arquivado_em && volta.extras?.substituido_por === outra.id) {
    // Estava no meio da corrente, e volta para lá.
    gravar(tx, 'documento', { ...outra, versao_de: volta.id, atualizado_em: agora() })
    gravar(tx, 'documento', { ...anterior, extras: { ...anterior.extras, substituido_por: volta.id }, atualizado_em: agora() })
  } else if (outra && !volta.arquivado_em) Object.assign(volta, { arquivado_em: agora(), visivel_ao_cliente: false })
  Object.assign(volta, refeito, outra && volta.extras?.substituido_por !== outra.id ? { extras: substituida(extras, outra.id) } : {})
}

/**
 * O documento chegou ao cliente para onde a versão que o sucedia já tinha ido (levaram a vigente primeiro): o
 * vínculo se refaz pelo outro lado, e o cliente não vê a superada ao lado da nova.
 */
function seguirASucessora(tx: Transacao, veio: Linha): void {
  const nova = veio.extras?.sucessora ? (tx.obter('documento', String(veio.extras.sucessora)) as Linha | undefined) : undefined
  const { versao_em, ...extras } = (nova?.extras ?? {}) as { versao_em?: { de: string; versao: number } } & Record<string, unknown>
  if (!nova || nova.versao_de || versao_em?.de !== veio.id || (nova.cliente_id ?? null) !== (veio.cliente_id ?? null)) return
  // A que sucedia pode já ter sido superada neste cliente: vale a ponta. Se a ponta foi arquivada, ninguém tomou o lugar desta.
  let ponta = nova
  while (ponta.arquivado_em) {
    const p = ponta.extras?.substituido_por ? (tx.obter('documento', String(ponta.extras.substituido_por)) as Linha | undefined) : undefined
    if (!p || (p.cliente_id ?? null) !== (veio.cliente_id ?? null)) return
    ponta = p
  }
  const refeita = { ...nova, versao: versao_em.versao, versao_de: veio.id, extras, atualizado_em: agora() } as Linha
  gravar(tx, 'documento', refeita)
  if (nova.arquivado_em) return void gravar(tx, 'documento', { ...veio, arquivado_em: agora(), visivel_ao_cliente: false, extras: substituida(veio.extras, nova.id) })
  gravar(tx, 'documento', { ...veio, extras: { ...veio.extras, versao_nova: nova.id } })
  trocarAnterior(tx, refeita)
}

/** O que uma pessoa mostrou ou escondeu vale para o cliente em que ela o fez. Fica guardado na saída, por cliente, e volta se a troca for desfeita. */
type Forcadas = Record<string, { forcada: boolean; motivo: string | null; por: string }>
function forcaDoCliente(doc: Linha, arq: Linha, cliente_id: string | null) {
  const { [cliente_id ?? '']: volta, ...guardadas } = (doc.extras?.forcada_em ?? {}) as Forcadas
  if (doc.cliente_id) {
    if (arq.visibilidade_forcada != null && arq.visibilidade_por && arq.visibilidade_por !== 'sistema') guardadas[doc.cliente_id] = { forcada: arq.visibilidade_forcada, motivo: arq.visibilidade_motivo ?? null, por: arq.visibilidade_por }
    else delete guardadas[doc.cliente_id]
  }
  return { volta, guardadas }
}

const doArquivo = (id: string): Linha => {
  const a = obter('documento_arquivo', id)
  if (!a) throw erro('REGRA_DE_NEGOCIO', 'Esse documento ainda não está no índice de arquivos.')
  return a
}

/**
 * Muda pasta, tipo, cliente ou força: recalcula a visibilidade e a área e grava os dois lados. Só para uma
 * pessoa na tela, ou para o cartão que ela aprovou (`documento.enviar_cliente`): de integrante, a mudança é
 * sugestão (`sugerir`), e o executor recusa a que passar por aqui.
 */
function reposicionar(tx: Transacao, doc: Linha, arq: Linha, m: { cliente_id?: string | null; tipo?: string; pasta?: string; forcada?: boolean | null; competencia?: string | null; extras?: Record<string, unknown>; arquivo?: Record<string, unknown> }) {
  semVersaoNova(doc)
  const cliente_id = m.cliente_id !== undefined ? m.cliente_id : (doc.cliente_id ?? null)
  const tipo = m.tipo ?? doc.tipo
  const pasta = normalizarPasta(m.pasta ?? arq.pasta)
  const trocou = cliente_id !== (doc.cliente_id ?? null)
  const f = trocou ? forcaDoCliente(doc, arq, cliente_id) : null
  // Quem escolheu a pasta junto escolheu o que aparece.
  const volta = m.forcada == null && m.pasta === undefined ? f?.volta : undefined
  const forcada = volta ? volta.forcada : m.forcada !== undefined ? m.forcada : (arq.visibilidade_forcada ?? null)
  const arquivo = { ...m.arquivo, ...(volta ? { visibilidade_motivo: volta.motivo, visibilidade_por: volta.por } : {}) }
  const fisica = { ...arq, ...arquivo } as Linha
  const v = posicaoAtual({ cliente_id, tipo, origem: doc.origem, pasta, forcada, estado: fisica.estado, conferencia: fisica.conferencia, dono_confirmado: fisica.dono_confirmado, arquivado_em: doc.arquivado_em })
  const novo = {
    ...doc, cliente_id, tipo, visivel_ao_cliente: v.visivel, ...(m.competencia !== undefined ? { competencia: m.competencia } : {}),
    extras: { ...doc.extras, area: v.area, pasta, ...(m.tipo ? { tipo_deduzido: false } : {}), ...(f ? { forcada_em: Object.keys(f.guardadas).length ? f.guardadas : undefined } : {}), ...m.extras }, atualizado_em: agora(),
  } as Linha
  // Virou documento de pessoal: o trecho e o valor lidos saem de `metadados`, que os procedimentos leem.
  if (regraDoDocumento(novo) && novo.metadados) novo.metadados = { ...novo.metadados, texto_extraido: undefined, valor_centavos: undefined }
  if (novo.metadados?.do_escritorio !== undefined && !podeSerDoEscritorio(novo, fisica)) novo.metadados = { ...novo.metadados, do_escritorio: undefined }
  const anterior = novo.versao_de ? (tx.obter('documento', novo.versao_de) as Linha | undefined) : undefined
  if (trocou) {
    if (!anterior || deOutroCliente(novo, anterior)) sairDaCorrente(tx, novo, anterior)
    voltarACorrente(tx, novo)
  }
  gravar(tx, 'documento', novo)
  gravar(tx, 'documento_arquivo', { ...arq, cliente_id, pasta, visibilidade_forcada: forcada, ...arquivo })
  trocarAnterior(tx, novo)
  if (trocou && !novo.arquivado_em) seguirASucessora(tx, novo)
  const visivel = Boolean(tx.obter('documento', doc.id)!.visivel_ao_cliente)
  // Uma pessoa respondeu por um arquivo que está só na pasta do escritório: o hash de agora é o do que ela viu.
  if (doc.extras?.leitura === 'a_confirmar' && novo.extras?.leitura === 'conferida' && arq.raiz_id && arq.id_externo && !/^[0-9a-f]{64}$/.test(doc.hash_sha256)) pedirJob({ fila: FILAS_ARQUIVOS.buscarOrigem, dados: { escritorio_id: doc.escritorio_id, documento_id: doc.id, para: 'entrega' }, singleton: doc.id })
  return { documento_id: doc.id, visivel_ao_cliente: visivel, mudou_visibilidade: visivel !== doc.visivel_ao_cliente, area: v.area, pasta, ...(naoLido(novo) ? { nao_lido: true } : tipoIncerto(novo) ? { tipo_a_confirmar: true } : {}) }
}

/**
 * A mudança que não se aplica agora: fica escrita no documento, e quem a vê continua o mesmo. A de cliente
 * é a exceção: o documento sai da vista dos dois clientes até uma pessoa dizer de quem ele é.
 */
function sugerir(tx: Transacao, c: ChamadaEscrita, d: Linha, s: { tipo?: string; pasta?: string; cliente_id?: string | null; motivo?: string; competencia?: string | null }) {
  const { competencia, ...m } = s
  const suspeita = s.cliente_id !== undefined && Boolean(d.cliente_id)
  const automatico = porAutomacao(c.ctx)
  if (automatico && suspeita && recusadas(d).includes(s.cliente_id ?? SEM_CLIENTE)) throw erro('REGRA_DE_NEGOCIO', 'Uma pessoa já recusou essa troca de cliente. Se houver motivo novo, fale com ela.')
  if (suspeita) {
    const arq = obter('documento_arquivo', d.id) ?? semIndice(d)
    const nova = esperaPorSuspeita(d, arq, { cliente_id: s.cliente_id!, por: c.quem, motivo: s.motivo }) as Linha
    if (nova !== arq) gravar(tx, 'documento_arquivo', nova)
    if (nova !== arq && !ESPERA_DONO.includes(arq.conferencia)) {
      avisarJunto(tx, d, `cliente-errado-${d.cliente_id}`, setorDoDocumento(d) ?? setoresDaTroca(d.tipo, d.tipo)[0]!, 'Documento pode estar no cliente errado',
        (n) => (n === 1
          ? `Um integrante sugeriu trocar o cliente de um documento${d.visivel_ao_cliente ? ' que o cliente atual via' : ''}. Ele está escondido até alguém confirmar de quem é, em Documentos.`
          : `Integrantes sugeriram trocar o cliente de ${n} documentos do mesmo cliente na última hora. Eles estão escondidos até alguém confirmar de quem são, em Documentos.${n >= TETO_SUGESTOES_HORA ? ' Nesta hora, nenhum outro documento deste cliente será escondido por sugestão.' : ''}`),
        TETO_SUGESTOES_HORA)
    }
  }
  // Folha ou holerite: quem não é do DP deixa de ver na hora, e o DP precisa saber que há um para olhar.
  const dePessoal = s.tipo !== undefined && !regraDoDocumento(d) ? setorDoDocumento({ tipo: s.tipo }) : null
  if (dePessoal) avisarSetor(tx, d, dePessoal, 'Documento pode ser de pessoal', 'Um documento foi sugerido como folha ou holerite. Só quem é do Departamento Pessoal o vê até alguém de lá dizer se é, em Documentos.')
  const visivel = suspeita ? false : (d.visivel_ao_cliente as boolean)
  gravar(tx, 'documento', { ...comSugestao(d, { ...m, por: c.quem, em: agora() }), visivel_ao_cliente: visivel, ...(competencia !== undefined ? { competencia } : {}) })
  return { documento_id: d.id as string, visivel_ao_cliente: visivel, ...(s.tipo !== undefined ? { triar: true, tipo_sugerido: s.tipo } : {}), ...(s.pasta !== undefined ? { pasta_sugerida: s.pasta } : {}), ...(s.cliente_id !== undefined ? { cliente_sugerido: s.cliente_id } : {}) }
}

/** O anexo que o CRM guardou por conta própria não tem a parte física, e é nela que a espera fica. */
const semIndice = (d: Linha) => ({ id: d.id, escritorio_id: d.escritorio_id, criado_em: agora(), atualizado_em: agora(), cliente_id: d.cliente_id ?? null, estado: 'disponivel', leitura_estado: 'sem_leitor', pasta: '', conferencia: null, conferencia_detalhe: null }) as unknown as Linha

/** Quantos documentos de um cliente as sugestões de integrante escondem por hora. Mais que isso é um integrante perdido, e uma pessoa precisa olhar. */
const TETO_SUGESTOES_HORA = 10
/** Um aviso só por assunto e por hora, que conta os documentos. A sugestão que passaria do teto é recusada. */
function avisarJunto(tx: Transacao, d: Linha, assunto: string, setor: string, titulo: string, corpo: (n: number) => string, teto: number) {
  const id = `nt-junto-${resumo(`${assunto}\u0000${agora().slice(0, 13)}`)}`
  const antes = obter('notificacao' as never, id) as Linha | undefined
  const n = Number(antes?.extras?.documentos ?? 0) + 1
  if (n > teto) throw erro('REGRA_DE_NEGOCIO', `Já há ${teto} documentos deste cliente escondidos por sugestão nesta hora. Uma pessoa precisa conferir antes de esconder mais.`)
  avisarSetor(tx, d, setor, titulo, corpo(n), { id, antes, n })
}

/** Avisa quem trabalha no setor. Sem ninguém nele, os administradores e gestores; o de pessoal, só os administradores. */
function avisarSetor(tx: Transacao, d: Linha, setor: string, titulo: string, corpo: string, junto?: { id: string; antes?: Linha; n: number }) {
  const banco = bancoAtual()
  const setores = new Set((banco.ler('setor') as unknown as Linha[]).filter((x) => x.codigo === setor).map((x) => x.id))
  const hoje = agora().slice(0, 10)
  const doSetor = new Set((banco.ler('vinculo_setor') as unknown as Linha[]).filter((v) => setores.has(v.setor_id) && (!v.vigente_ate || String(v.vigente_ate).slice(0, 10) >= hoje)).map((v) => v.usuario_id))
  const ativos = (banco.ler('usuario') as unknown as Linha[]).filter((u) => u.situacao === 'ativo')
  const equipe = ativos.filter((u) => doSetor.has(u.id))
  const quem = equipe.length ? equipe : ativos.filter((u) => u.papel === 'administrador' || (u.papel === 'gestor' && setor !== 'dp'))
  if (!quem.length) return
  gravar(tx, 'notificacao', {
    id: junto?.id ?? novoIdPadrao('nt'), escritorio_id: d.escritorio_id, criado_em: junto?.antes?.criado_em ?? agora(), atualizado_em: agora(), ...(junto ? { extras: { documentos: junto.n } } : {}),
    destinatario_tipo: 'usuario', destinatario_ids: [...new Set([...((junto?.antes?.destinatario_ids as string[] | undefined) ?? []), ...quem.map((u) => u.id as string)])].sort(), categoria: 'documento', prioridade: 'alta',
    titulo, corpo,
    publicada_por_tipo: 'sistema', lida_por: [], quando: new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date()),
  })
}

/**
 * O que valia para este cliente volta a valer quando a pessoa confirma que é dele: o que alguém mostrou ou
 * escondeu e, se a dúvida foi de um integrante, também o que ainda esperava alguém mostrar. O anexo do CRM
 * não tem pasta que o mostre: se estava à vista, volta por escolha de quem confirmou.
 */
function forcadaAoConfirmar(d: Linha, arq: Linha, cliente_id: string | null): boolean | null {
  if (cliente_id !== (d.cliente_id ?? null)) return null
  if (arq.visibilidade_forcada != null && arq.visibilidade_por && (arq.visibilidade_por !== 'sistema' || arq.conferencia_detalhe?.sugerido_por)) return arq.visibilidade_forcada
  return arq.conferencia_detalhe?.estava_visivel === true && !String(d.backend_id ?? '').startsWith('arq:') ? true : null
}

/**
 * `metadados.do_escritorio`: o documento é modelo do próprio escritório, e a BE-E6 pode anexá-lo a uma
 * conversa de qualquer cliente. Só nasce em `documento.marcar_do_escritorio`: tirar o cliente de um
 * documento diz que ele não é daquele cliente, e não que serve a todos. Estar em `_escritorio` também não
 * basta, porque lá cai o que chegou sem dono. A marca sai junto com qualquer uma destas condições.
 */
const podeSerDoEscritorio = (doc: Linha, arq: Linha) =>
  !doc.cliente_id && !doc.mensagem_id && !doc.arquivado_em && naPastaDoEscritorio(arq.caminho_origem, arq.raiz_id ? obter('raiz_armazenamento', arq.raiz_id) : undefined)

/* ---------- Registro e cadastro ---------- */

/**
 * O que a extensão capturou espera uma pessoa confirmar de quem é, salvo a guia em que o CNPJ da página do
 * portal é o do cliente e está também dentro do arquivo: essa aparece depois de conferida e lida
 * (`capturaSeConfirma`, no trabalhador). Aqui fica anotado o que foi dito, com o tipo que a extensão
 * mandou, e a resposta diz a ela o que esperar.
 */
function capturado(tx: Transacao, d: Linha, i: Identificacao, tipo: TipoDocumento | undefined) {
  const confere = i.como === 'portal' && mesmoCnpj(i.cnpj, obter('cliente', d.cliente_id)?.documento)
  const identificacao = { como: i.como, ...(i.como === 'portal' ? { cnpj: normalizarCnpj(i.cnpj) } : {}), confere, tipo: tipo ?? null }
  const arq = tx.obter('documento_arquivo' as never, d.id) as unknown as Linha
  gravar(tx, 'documento_arquivo', { ...arq, conferencia_detalhe: { identificacao } })
  const apareceria = posicaoAtual({ ...estadoAtual(d, arq), estado: 'disponivel' }).visivel
  return { identificacao, ao_cliente: !apareceria ? 'nunca' : confere && tipo === 'guia' ? 'apos_conferencia' : 'espera_confirmacao' }
}

definirEscrita({
  nome: 'documento.registrar',
  descricao: 'Registra no índice o arquivo que subiu pela URL de documento.preparar_envio. O worker confere tamanho, tipo e SHA-256, lê o conteúdo e grava o original no armazenamento do escritório.',
  areas: ['documentos', 'guias', 'folha', 'societario', 'bpo'],
  entrada: EnvioEsquema.extend({ pasta: PastaEsquema.optional(), tarefa_id: Id.optional(), mensagem_id: Id.optional(), versao_de: Id.optional(), origem_portal: Id.optional().describe('Só da extensão de navegador: o id do portal de onde o arquivo foi baixado.'), identificacao: Identificacao.optional().describe('Só da extensão: `portal` com o CNPJ que a própria aba do portal mostrava, ou `pessoa` quando alguém escolheu o cliente. Sem ele, vale `pessoa`.') }),
  erros: ['NAO_ENCONTRADO', 'ID_EM_USO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    if (c.cliente && (e.pasta || e.mensagem_id || e.versao_de)) throw erro('ENTRADA_INVALIDA', 'Pasta, mensagem e versão são do escritório.')
    if (dispositivoDe(c.ctx)) {
      if (e.pasta || e.tarefa_id || e.mensagem_id || e.versao_de) throw erro('ENTRADA_INVALIDA', 'A extensão só registra o arquivo; pasta, tarefa, mensagem e versão são da plataforma.')
      if (!e.origem_portal || obter('portal_extensao', e.origem_portal)?.situacao !== 'ativo') throw erro('ENTRADA_INVALIDA', 'Mande em origem_portal um portal ativo da lista do escritório.')
    } else if (e.origem_portal || e.identificacao) throw erro('ENTRADA_INVALIDA', 'origem_portal e identificacao são só da extensão de navegador.')
    return bancoAtual().transacao((tx) => {
      const d = registrarEnvio(tx, c, e)
      const captura = dispositivoDe(c.ctx) ? capturado(tx, d, e.identificacao ?? { como: 'pessoa' }, e.tipo) : null
      const envio = tx.obter('envio_arquivo' as never, e.envio_id) as unknown as Linha
      if (e.mensagem_id) conferirMensagem(e.mensagem_id, d.cliente_id ?? null, envio.automatico)
      const suspeita = suspeitaDe(envio)
      c.evento(tx, { texto: `registrou o documento ${nomeNaTrilha(d)}${suspeita ? `, ${naTrilha(suspeita)}` : ''}`, doc: d.id, cliente_id: d.cliente_id, resumo: { tipo: d.tipo, tamanho_bytes: d.tamanho_bytes, origem: d.origem, ...(e.origem_portal ? { portal: e.origem_portal } : {}), ...(captura ? { identificado_por: captura.identificacao.como, cnpj_confere: captura.identificacao.confere } : {}), ...(suspeita ? { igual_a_email_nao_confirmado: suspeita } : {}) } })
      return { documento_id: d.id, estado: 'aguardando_conferencia', tipo: d.tipo, ...(captura ? { ao_cliente: captura.ao_cliente } : {}), ...(suspeita && !c.cliente ? { aviso: avisoSemProva(suspeita) } : {}) }
    })
  },
})

definirEscrita({
  nome: 'documento.atualizar',
  descricao: 'Muda nome, competência, tarefa ou metadados do documento no índice. Não mexe no arquivo do escritório.',
  entrada: z.object({ documento_id: Id, nome_arquivo: Nome.optional(), competencia: CompetenciaEsquema.nullable().optional(), tarefa_id: Id.nullable().optional(), metadados: z.record(z.string().max(60), z.string().max(500)).refine((m) => Object.keys(m).length <= 40, 'No máximo 40 campos').optional() }),
  erros: ['NAO_ENCONTRADO', 'CAMPO_OBRIGATORIO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    const { documento_id: _i, ...m } = e
    void _i
    if (!Object.values(m).some((v) => v !== undefined)) throw erro('CAMPO_OBRIGATORIO', 'Informe o que mudar.')
    if (e.metadados && 'do_escritorio' in e.metadados) throw erro('REGRA_DE_NEGOCIO', 'Para dizer que o documento é do escritório, use documento.marcar_do_escritorio.')
    if (e.tarefa_id) conferirTarefa(c, obter('tarefa', e.tarefa_id), d.cliente_id ?? null)
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'documento', {
        ...d, ...(e.nome_arquivo ? { nome_arquivo: nomeSeguro(e.nome_arquivo) } : {}), ...(e.competencia !== undefined ? { competencia: competenciaDaTela(competenciaIso(e.competencia)) } : {}),
        ...(e.tarefa_id !== undefined ? { tarefa_id: e.tarefa_id } : {}), ...(e.metadados ? { metadados: { ...d.metadados, ...e.metadados } } : {}), atualizado_em: agora(),
      })
      c.evento(tx, { texto: `atualizou o documento ${nomeNaTrilha(d)}`, doc: d.id, cliente_id: d.cliente_id, resumo: { campos: Object.keys(m) } })
      return { documento_id: d.id }
    })
  },
})

const CONFIANCA_MINIMA = 0.7
const estadoAtual = (d: Linha, arq: Linha): EstadoDaPosicao => ({ cliente_id: d.cliente_id ?? null, tipo: d.tipo, origem: d.origem, pasta: arq.pasta, forcada: arq.visibilidade_forcada ?? null, estado: arq.estado, conferencia: arq.conferencia, dono_confirmado: arq.dono_confirmado, arquivado_em: d.arquivado_em })
/** Uma pessoa mexeu no documento sabendo de quem ele é: o palpite da pasta vira confirmação. */
const CONFIRMADO = { dono_confirmado: true }
/** O que uma pessoa decidiu apaga a sugestão. */
const SEM_TIPO_SUGERIDO = { triar: false, tipo_sugerido: null }
/** Vale como confirmação do tipo o que a equipe diz com a leitura terminada: antes dela, ninguém viu o que o leitor achou. */
const confirmaTipo = (d: Linha, c: ChamadaEscrita) => (d.extras?.leitura !== 'pendente' && !c.cliente && !porAutomacao(c.ctx) ? { tipo_confirmado: 'pessoa' } : {})
/** O tipo que uma pessoa disse. No arquivo que o leitor não leu, é ela quem leu. Se tirou o documento de pessoal, o que o leitor achar no mesmo arquivo não o fecha de novo. */
const tipoDito = (d: Linha, tipo: string, c: ChamadaEscrita) => ({ ...SEM_TIPO_SUGERIDO, ...confirmaTipo(d, c), ...(naoLido(d) && d.extras?.leitura !== 'pendente' ? { leitura: 'conferida' } : {}), ...(regraDoDocumento(d) && !regraDoDocumento({ tipo }) ? { nao_e_pessoal: c.quem } : {}) })
/** No formato que o leitor não lê, mostrar ao cliente, enviar ou confirmar de quem é também é responder por ele. O tipo, ela não disse: a triagem continua, e até lá o cliente que não vê folha não o vê. */
const respondeu = (d: Linha, c: ChamadaEscrita) => (d.extras?.leitura === 'a_confirmar' && !porAutomacao(c.ctx) ? { leitura: 'conferida', triar: true } : {})
/** Sai a chave: `null` nela é a sugestão de deixar o documento sem cliente. */
const SEM_CLIENTE = 'nenhum'
const recusadas = (d: Linha) => (d.extras?.sugestoes_recusadas ?? []) as string[]
/** `cliente_id`: de quem a pessoa disse que é. Se não é o sugerido, a sugestão foi recusada, e não se repete. */
function semClienteSugerido(d: Linha, cliente_id: string | null) {
  const sugerido = d.extras?.cliente_sugerido
  const recusou = sugerido !== undefined && sugerido !== cliente_id
  return { cliente_sugerido: undefined, sugestao_motivo: undefined, triar: Boolean(d.extras?.tipo_sugerido) || (!naoLido(d) && tipoIncerto(d)), ...(recusou ? { sugestoes_recusadas: [...new Set([...recusadas(d), sugerido ?? SEM_CLIENTE])] } : {}) }
}

definirEscrita({
  nome: 'documento.classificar',
  descricao: 'Diz o tipo e a competência do documento. Com confiança abaixo de 0,7, não muda o tipo: o documento fica marcado para uma pessoa triar. De integrante, o tipo novo é sempre sugestão (`tipo_sugerido`), porque ele muda quem vê o documento.',
  entrada: z.object({ documento_id: Id, tipo: TipoDocumentoEsquema, competencia: CompetenciaEsquema.optional(), confianca: z.number().min(0).max(1).optional(), setor_id: Id.optional() }),
  erros: ['NAO_ENCONTRADO'],
  executar: (e, c) => {
    const d = obter('documento', e.documento_id)
    if (!d || !podeLerDocumento(c.ctx, d) || (c.cliente && !clienteVeDocumento(c.cliente, d, tarefaDe(d)))) throw naoEncontrei('esse documento')
    for (const setor_id of setoresDaTroca(d.tipo, e.tipo, e.setor_id, suspeitaDePessoal(d))) c.autorizar({ setor_id, cliente_id: d.cliente_id ?? null })
    const arq = doArquivo(d.id)
    // A pasta acompanha o tipo só enquanto ninguém a escolheu e ela não veio da origem.
    const acompanha = !arq.pasta_fixada && d.origem !== 'nuvem_escritorio' && d.origem !== 'upload_cliente_app'
    const pasta = acompanha ? pastaDoTipo(e.tipo) : arq.pasta
    const competencia = e.competencia ? { competencia: competenciaDaTela(competenciaIso(e.competencia)) } : {}
    // De integrante, o tipo igual ao que está também não mexe em nada: confirmar o que o nome do arquivo
    // sugeriu impediria a leitura de achar um holerite.
    const automatico = porAutomacao(c.ctx)
    const triar = (automatico && (e.tipo !== d.tipo || Boolean(d.extras?.tipo_sugerido))) || (e.confianca !== undefined && e.confianca < CONFIANCA_MINIMA)
    return bancoAtual().transacao((tx) => {
      const r = triar
        ? sugerir(tx, c, d, { tipo: e.tipo, ...(automatico && acompanha && pasta !== arq.pasta ? { pasta } : {}), ...(automatico ? competencia : {}) })
        : automatico
          ? (gravar(tx, 'documento', { ...d, ...competencia, atualizado_em: agora() }), { documento_id: d.id, visivel_ao_cliente: d.visivel_ao_cliente, triar: false })
          : { ...reposicionar(tx, d, arq, { tipo: e.tipo, extras: { ...tipoDito(d, e.tipo, c), pasta_sugerida: null }, ...competencia, ...(acompanha ? { pasta } : {}) }), triar: false }
      c.evento(tx, { texto: triar ? `deixou ${nomeNaTrilha({ ...d, tipo: e.tipo })} para triar` : `classificou ${nomeNaTrilha({ ...d, tipo: e.tipo })} como ${e.tipo}`, doc: d.id, cliente_id: d.cliente_id, resumo: { tipo: e.tipo, confianca: e.confianca ?? null, triar } })
      return r
    })
  },
})

definirEscrita({
  nome: 'documento.mover',
  descricao: 'Muda a pasta, a competência ou o cliente do documento no índice da Heild. A visibilidade no app acompanha a pasta nova. De integrante, a pasta e o cliente novos ficam como sugestão, e só a competência muda; a sugestão de outro cliente esconde o documento dos dois até uma pessoa confirmar de quem é, e `motivo` diz por quê. Com `cliente_id: null`, o documento fica sem cliente. O arquivo do escritório fica onde está.',
  entrada: z.object({ documento_id: Id, pasta: PastaEsquema.optional(), cliente_id: Id.nullable().optional(), competencia: CompetenciaEsquema.nullable().optional(), motivo: Motivo.optional() }),
  erros: ['NAO_ENCONTRADO', 'CAMPO_OBRIGATORIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (e.pasta === undefined && e.cliente_id === undefined && e.competencia === undefined) throw erro('CAMPO_OBRIGATORIO', 'Informe a pasta, o cliente ou a competência.')
    if (e.cliente_id && !obter('cliente', e.cliente_id)) throw naoEncontrei('esse cliente')
    if (e.cliente_id) c.autorizar({ cliente_id: e.cliente_id })
    const trocaCliente = e.cliente_id !== undefined && e.cliente_id !== (d.cliente_id ?? null)
    if (trocaCliente && d.origem === 'upload_cliente_app') throw erro('REGRA_DE_NEGOCIO', 'O que um cliente enviou não muda de cliente: registre uma cópia no outro.')
    const arq = trocaCliente && d.cliente_id && porAutomacao(c.ctx) ? (obter('documento_arquivo', d.id) ?? semIndice(d)) : doArquivo(d.id)
    if (trocaCliente && e.cliente_id && porAutomacao(c.ctx) && suspeitaDe(arq)) throw erro('REGRA_DE_NEGOCIO', RECUSA_SEM_PROVA)
    const competencia = e.competencia !== undefined ? { competencia: competenciaDaTela(competenciaIso(e.competencia)) } : {}
    if (porAutomacao(c.ctx)) {
      const pasta = e.pasta !== undefined && normalizarPasta(e.pasta) !== normalizarPasta(arq.pasta) ? normalizarPasta(e.pasta) : undefined
      const nada = pasta === undefined && !trocaCliente
      return bancoAtual().transacao((tx) => {
        if (nada) gravar(tx, 'documento', { ...d, ...competencia, atualizado_em: agora() })
        const r = nada ? { documento_id: d.id, visivel_ao_cliente: d.visivel_ao_cliente } : sugerir(tx, c, d, { ...(pasta !== undefined ? { pasta } : {}), ...(trocaCliente ? { cliente_id: e.cliente_id, motivo: e.motivo } : {}), ...competencia })
        const oque = [pasta === undefined ? null : `mover ${nomeNaTrilha(d)} para ${pasta || 'a raiz'}`, trocaCliente ? `${pasta === undefined ? `trocar o cliente de ${nomeNaTrilha(d)}` : 'trocar o cliente'}` : null].filter(Boolean).join(' e ')
        c.evento(tx, { texto: nada ? `mudou a competência de ${nomeNaTrilha(d)}` : `sugeriu ${oque}`, doc: d.id, cliente_id: d.cliente_id, resumo: { pasta: arq.pasta, pasta_sugerida: pasta ?? null, ...(trocaCliente ? { cliente_sugerido: e.cliente_id ?? null, estava_visivel: Boolean(d.visivel_ao_cliente) } : {}) } })
        return r
      })
    }
    const troca = trocaCliente || (e.cliente_id !== undefined && ESPERA_DONO.includes(arq.conferencia)) ? depoisDaEspera(arq) : {}
    const daqui = e.cliente_id !== undefined && !trocaCliente && ESPERA_DONO.includes(arq.conferencia) ? forcadaAoConfirmar(d, arq, e.cliente_id) : null
    // A pessoa escolheu a pasta: o que estava escondido só por ter vindo de integrante volta a seguir a pasta.
    const solta = e.pasta !== undefined && arq.visibilidade_por === 'sistema'
    return bancoAtual().transacao((tx) => {
      const r = reposicionar(tx, d, arq, {
        pasta: e.pasta, ...(e.cliente_id !== undefined ? { cliente_id: e.cliente_id } : {}), ...competencia,
        extras: { ...(e.pasta !== undefined ? { pasta_sugerida: null } : {}), ...(e.cliente_id !== undefined ? semClienteSugerido(d, e.cliente_id) : {}) },
        // Trocou de cliente: o que alguém forçou para o anterior não vale para o novo.
        ...(trocaCliente || solta ? { forcada: null } : daqui !== null ? { forcada: daqui } : {}),
        arquivo: { pasta_fixada: true, ...(solta ? { visibilidade_motivo: null, visibilidade_por: null } : {}), ...(e.pasta !== undefined || e.cliente_id !== undefined ? CONFIRMADO : {}), ...troca, ...(daqui && !arq.visibilidade_por ? { visibilidade_por: c.quem, visibilidade_motivo: 'Confirmado como deste cliente' } : {}) },
      })
      c.evento(tx, { texto: `moveu ${nomeNaTrilha(d)}${e.pasta ? ` para ${r.pasta}` : ''}`, doc: d.id, cliente_id: e.cliente_id !== undefined ? e.cliente_id : d.cliente_id, resumo: { de: arq.pasta, para: r.pasta, cliente_de: d.cliente_id ?? null, visivel_ao_cliente: r.visivel_ao_cliente } })
      return r
    })
  },
})

definirEscrita({
  nome: 'documento.marcar_do_escritorio',
  descricao: 'Diz que o documento é modelo do próprio escritório, e que por isso pode ser anexado à conversa de qualquer cliente; ou tira essa marca. Só uma pessoa, na tela. O documento não pode ter cliente, ter vindo de uma mensagem nem estar fora da pasta _escritorio.',
  entrada: z.object({ documento_id: Id, do_escritorio: z.boolean() }),
  meta: { modulo: 'arquivos', nivel: 'executar', setor: 'geral', papel_minimo: 'gestor' },
  so: 'equipe',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (porAutomacao(c.ctx)) throw erro('REGRA_DE_NEGOCIO', 'Quem diz que o documento é do escritório é uma pessoa, na tela.')
    if (e.do_escritorio && regraDoDocumento(d)) throw erro('REGRA_DE_NEGOCIO', 'Documento de pessoal não serve de modelo.')
    if (e.do_escritorio && !podeSerDoEscritorio(d, doArquivo(d.id))) throw erro('REGRA_DE_NEGOCIO', 'Só vale para documento sem cliente, que não veio de uma mensagem e está na pasta _escritorio.')
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'documento', { ...d, metadados: { ...d.metadados, do_escritorio: e.do_escritorio ? true : undefined }, atualizado_em: agora() })
      c.evento(tx, { texto: `${e.do_escritorio ? 'marcou' : 'desmarcou'} ${nomeNaTrilha(d)} como documento do escritório`, doc: d.id, resumo: { do_escritorio: e.do_escritorio } })
      return { documento_id: d.id, do_escritorio: e.do_escritorio }
    })
  },
})

definirEscrita({
  nome: 'documento.arquivar',
  descricao: 'Tira o documento das listas e do app do cliente. O arquivo continua no armazenamento do escritório e o registro de entrega fica.',
  entrada: z.object({ documento_id: Id, motivo: Motivo }),
  erros: ['NAO_ENCONTRADO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (d.arquivado_em) return { documento_id: d.id, arquivado: true }
    if (porAutomacao(c.ctx)) throw soPessoa('Arquivar um documento, que o tira da vista de todos,')
    semVersaoNova(d)
    return bancoAtual().transacao((tx) => {
      const fora = { ...d, arquivado_em: agora(), visivel_ao_cliente: false, atualizado_em: agora() }
      gravar(tx, 'documento', fora)
      trocarAnterior(tx, fora)
      c.evento(tx, { texto: `arquivou ${nomeNaTrilha(d)}: ${e.motivo}`, doc: d.id, cliente_id: d.cliente_id, resumo: { motivo: e.motivo } })
      return { documento_id: d.id, arquivado: true }
    })
  },
})

/* ---------- Visibilidade ---------- */

definirEscrita({
  nome: 'documento.forcar_visibilidade',
  descricao: 'Mostra ou esconde um documento no app do cliente, contra a marca da pasta. Só uma pessoa, na tela. `visivel: null` volta a seguir a pasta.',
  entrada: z.object({ documento_id: Id, visivel: z.boolean().nullable(), motivo: Motivo }),
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (!d.cliente_id && e.visivel) throw erro('REGRA_DE_NEGOCIO', 'Documento do escritório não tem cliente para ver.')
    if (d.arquivado_em) throw erro('REGRA_DE_NEGOCIO', 'Documento arquivado não vai ao app.')
    const arq = doArquivo(d.id)
    if (porAutomacao(c.ctx)) throw erro('REGRA_DE_NEGOCIO', 'Mostrar ou esconder do cliente é de uma pessoa, na tela. Para mostrar, use documento.enviar_cliente, que pede a aprovação.')
    if (e.visivel && ESPERA_DONO.includes(arq.conferencia)) throw erro('REGRA_DE_NEGOCIO', 'Confirme primeiro de quem é esse documento.')
    return bancoAtual().transacao((tx) => {
      const r = reposicionar(tx, d, arq, { forcada: e.visivel, extras: { visibilidade_forcada: e.visivel, ...(e.visivel ? respondeu(d, c) : {}) }, arquivo: { visibilidade_motivo: e.motivo, visibilidade_por: c.quem, ...(e.visivel ? CONFIRMADO : {}) } })
      c.evento(tx, { texto: `${e.visivel === null ? 'devolveu à regra da pasta' : e.visivel ? 'mostrou ao cliente' : 'escondeu do cliente'} ${nomeNaTrilha(d)}: ${e.motivo}`, doc: d.id, cliente_id: d.cliente_id, resumo: { visivel: e.visivel, motivo: e.motivo } })
      return r
    })
  },
})

definirEscrita({
  nome: 'pasta.definir_visibilidade',
  descricao: 'Marca uma pasta como visível ou não no app do cliente. Sem cliente_id, muda a árvore-modelo do escritório; com ele, só naquele cliente. As pastas de dentro herdam.',
  entrada: z.object({ pasta: PastaEsquema, visivel: z.boolean(), cliente_id: Id.nullable().default(null), area: AreaEsquema.nullable().default(null) }),
  meta: { papel_minimo: 'gestor', tela: 'config.armazenamento' },
  so: 'equipe',
  erros: ['NAO_ENCONTRADO', 'ENTRADA_INVALIDA', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    c.autorizar({ cliente_id: e.cliente_id })
    // A marca vale para tudo o que está dentro da pasta.
    if (porAutomacao(c.ctx)) throw soPessoa('Mostrar ou esconder uma pasta do cliente')
    const cli = e.cliente_id ? obter('cliente', e.cliente_id) : null
    if (e.cliente_id && !cli) throw naoEncontrei('esse cliente')
    const pasta = normalizarPasta(e.pasta)
    if (!pasta) throw erro('ENTRADA_INVALIDA', 'Escolha uma pasta dentro da árvore do cliente, sem ano nem competência.')
    const id = idDaMarca(e.cliente_id, pasta)
    const antes = obter('pasta_visivel', id)
    const esc = bancoAtual().escritorioId ?? ''
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'pasta_visivel', { criado_em: agora(), ...antes, id, escritorio_id: esc, cliente_id: e.cliente_id, pasta, visivel: e.visivel, area: e.area, definida_por: c.quem })
      pedirJob({ fila: FILAS_ARQUIVOS.recalcular, dados: { escritorio_id: esc, cliente_id: e.cliente_id } })
      c.evento(tx, { texto: `${e.visivel ? 'mostrou' : 'escondeu'} a pasta ${pasta} no app${cli ? ` de ${cli.nome}` : ' de todos os clientes'}`, ref: id, cliente_id: e.cliente_id, resumo: { pasta, visivel: e.visivel, area: e.area, antes: antes?.visivel ?? null } })
      return { pasta, visivel: e.visivel, cliente_id: e.cliente_id }
    })
  },
})

/* ---------- Conferência da origem ---------- */

definirEscrita({
  nome: 'documento.confirmar_origem',
  descricao: 'Confirma de que cliente é um arquivo achado no armazenamento do escritório (pasta sem dono claro ou que mudou de cliente) ou capturado pela extensão. Confirmado, ele aparece ao cliente se a pasta aparece. De integrante, o cliente e o tipo ficam como sugestão.',
  entrada: z.object({ documento_id: Id, cliente_id: Id.nullable(), tipo: TipoDocumentoEsquema.optional() }),
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    const arq = doArquivo(d.id)
    if (!ESPERA_DONO.includes(arq.conferencia)) throw erro('REGRA_DE_NEGOCIO', 'Esse documento não está esperando confirmação.')
    if (e.cliente_id) {
      if (!obter('cliente', e.cliente_id)) throw naoEncontrei('esse cliente')
      c.autorizar({ cliente_id: e.cliente_id })
    }
    if (e.tipo) conferirTroca(c, d, e.tipo, d.cliente_id ?? null)
    const automatico = porAutomacao(c.ctx)
    if (automatico && e.cliente_id && suspeitaDe(arq)) throw erro('REGRA_DE_NEGOCIO', RECUSA_SEM_PROVA)
    // Quem não é pessoa não desfaz a espera que existe para uma pessoa olhar.
    if (automatico && arq.conferencia === 'captura') throw erro('REGRA_DE_NEGOCIO', 'Só uma pessoa, na plataforma, confirma o cliente de um arquivo que a extensão capturou.')
    if (automatico && arq.conferencia === 'cliente_mudou') throw erro('REGRA_DE_NEGOCIO', 'Só uma pessoa confirma o cliente de um documento que mudou de dono.')
    if (automatico) {
      return bancoAtual().transacao((tx) => {
        const r = sugerir(tx, c, d, { cliente_id: e.cliente_id, ...(e.tipo && e.tipo !== d.tipo ? { tipo: e.tipo } : {}) })
        c.evento(tx, { texto: `sugeriu de quem é ${nomeNaTrilha(d)}`, doc: d.id, cliente_id: d.cliente_id, resumo: { cliente_sugerido: e.cliente_id, tipo_sugerido: e.tipo ?? null } })
        return r
      })
    }
    return bancoAtual().transacao((tx) => {
      // O que uma pessoa mostrou ou escondeu deste cliente continua valendo: aqui só se diz de quem é.
      const forcada = forcadaAoConfirmar(d, arq, e.cliente_id)
      const r = reposicionar(tx, d, arq, { cliente_id: e.cliente_id, tipo: e.tipo, forcada, extras: { ...semClienteSugerido(d, e.cliente_id), ...respondeu(d, c), ...(e.tipo ? tipoDito(d, e.tipo, c) : {}) }, arquivo: { ...depoisDaEspera(arq), ...CONFIRMADO, ...(forcada && !arq.visibilidade_por ? { visibilidade_por: c.quem, visibilidade_motivo: 'Confirmado como deste cliente' } : {}), ...(arq.visibilidade_por === 'sistema' && forcada === null ? { visibilidade_motivo: null, visibilidade_por: null } : {}) } })
      c.evento(tx, { texto: `confirmou de quem é ${nomeNaTrilha(d)}`, doc: d.id, cliente_id: e.cliente_id, resumo: { cliente_id: e.cliente_id, era: arq.conferencia } })
      return r
    })
  },
})

definirEscrita({
  nome: 'documento.resolver_conflito',
  descricao: 'Resolve o caso em que já havia, na pasta do escritório, outro arquivo com o mesmo nome. Nada foi sobrescrito: os dois existem.',
  entrada: z.object({ documento_id: Id, decisao: z.enum(['manter_os_dois', 'arquivar_este']), motivo: Motivo }),
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    const arq = doArquivo(d.id)
    if (arq.conferencia !== 'conflito') throw erro('REGRA_DE_NEGOCIO', 'Esse documento não está em conflito.')
    if (e.decisao === 'arquivar_este' && porAutomacao(c.ctx)) throw soPessoa('Arquivar um documento, que o tira da vista de todos,')
    if (e.decisao === 'arquivar_este') semVersaoNova(d)
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'documento_arquivo', { ...arq, conferencia: null, conferencia_detalhe: null })
      if (e.decisao === 'arquivar_este') {
        const fora = { ...d, arquivado_em: agora(), visivel_ao_cliente: false, atualizado_em: agora() }
        gravar(tx, 'documento', fora)
        trocarAnterior(tx, fora)
      }
      c.evento(tx, { texto: `resolveu o conflito de ${nomeNaTrilha(d)}: ${e.decisao === 'arquivar_este' ? 'arquivou este' : 'manteve os dois'}`, doc: d.id, cliente_id: d.cliente_id, resumo: { decisao: e.decisao, motivo: e.motivo } })
      return { documento_id: d.id, decisao: e.decisao }
    })
  },
})

/* ---------- Entrega ---------- */

/** Nada sai para o cliente ou para fora antes de lido, nem o que a própria pessoa enviou. */
function exigirLido(ds: Linha[]) {
  if (ds.some((d) => d.extras?.leitura === 'pendente')) throw erro('REGRA_DE_NEGOCIO', 'O documento ainda não foi lido. Tente em instantes.')
  if (ds.some(naoLido)) throw erro('REGRA_DE_NEGOCIO', 'O leitor não leu esse arquivo. Alguém do escritório precisa abrir e dizer o tipo dele antes.')
}

export function gravarEntrega(tx: Transacao, c: ChamadaEscrita, d: Linha, acao: string, o: { pessoa_id?: string | null; extras?: Record<string, unknown>; id?: string } = {}): string {
  const id = o.id ?? novoIdPadrao('re')
  gravar(tx, 'registro_entrega', {
    id, escritorio_id: d.escritorio_id, criado_em: agora(), atualizado_em: agora(), documento_id: d.id, pessoa_id: o.pessoa_id ?? null, acao, em: agora(), hash_no_momento: d.hash_sha256,
    extras: { ...o.extras, ...(c.cliente ? { nome: c.cliente.nome, login_id: c.cliente.login_id ?? null } : {}) },
  })
  return id
}
const pessoaDoLogin = (c: ChamadaEscrita) => (c.cliente?.login_id ? (obter('login_cliente', c.cliente.login_id)?.pessoa_id ?? null) : null)

definirEscrita({
  nome: 'documento.registrar_entrega',
  descricao: 'Anota que o documento foi visto, baixado, enviado ou confirmado, com o hash do momento. Abrir pelo app já anota sozinho. `confirmado`, pelo app, é o "recebi"; declarar ciência é `documento.assinar_ciencia`.',
  entrada: z.object({ documento_id: Id, acao: z.enum(['visto', 'baixado', 'enviado_whatsapp', 'enviado_email', 'confirmado']), pessoa_id: Id.optional() }),
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (c.cliente && (e.pessoa_id || e.acao.startsWith('enviado'))) throw erro('ENTRADA_INVALIDA', 'Pelo app, só "visto", "baixado" e "confirmado".')
    if (!/^[0-9a-f]{64}$/.test(d.hash_sha256) && String(d.backend_id).startsWith('arq:')) throw erro('REGRA_DE_NEGOCIO', 'O documento ainda está em conferência.')
    return bancoAtual().transacao((tx) => {
      const id = gravarEntrega(tx, c, d, e.acao, { pessoa_id: c.cliente ? pessoaDoLogin(c) : e.pessoa_id })
      c.evento(tx, { texto: `registrou ${e.acao.replace('_', ' por ')} de ${nomeNaTrilha(d)}`, doc: d.id, cliente_id: d.cliente_id, resumo: { acao: e.acao, hash: d.hash_sha256 } })
      return { entrega_id: id }
    })
  },
})

definirEscrita({
  nome: 'documento.enviar_cliente',
  descricao: 'Publica o documento no app do cliente e avisa por e-mail quem tem acesso à área. Irreversível: feito por integrante, vira cartão de aprovação.',
  entrada: z.object({
    documento_id: Id, avisar_por_email: z.boolean().default(true),
    pedir_ciencia: z.object({ prazo: z.iso.date().optional() }).strict().optional().describe('Pede que a pessoa declare ciência no app. Num documento já enviado, pede de novo a quem recusou.'),
  }),
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO', 'EXIGE_APROVACAO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (!d.cliente_id) throw erro('REGRA_DE_NEGOCIO', 'Esse documento não tem cliente.')
    if (d.arquivado_em) throw erro('REGRA_DE_NEGOCIO', 'Documento arquivado não vai ao cliente.')
    const arq = doArquivo(d.id)
    if (arq.estado !== 'disponivel') throw erro('REGRA_DE_NEGOCIO', 'O documento ainda está em conferência. Tente em instantes.')
    if (ESPERA_DONO.includes(arq.conferencia)) throw erro('REGRA_DE_NEGOCIO', 'Confirme primeiro de quem é esse documento.')
    const resposta = respondeu(d, c)
    exigirLido([{ ...d, extras: { ...d.extras, ...resposta } }])
    const extras = { ...resposta, ...(e.pedir_ciencia ? { ciencia_pedida: { em: agora(), por: c.quem, prazo: e.pedir_ciencia.prazo ?? null } } : {}) }
    return bancoAtual().transacao((tx) => {
      const r = reposicionar(tx, d, arq, { extras, ...(d.visivel_ao_cliente ? {} : { forcada: true, extras: { ...extras, visibilidade_forcada: true }, arquivo: { visibilidade_motivo: 'Enviado ao cliente', visibilidade_por: c.quem, dono_confirmado: true } }) })
      if (e.avisar_por_email) pedirJob({ fila: FILAS_ARQUIVOS.email, dados: { escritorio_id: d.escritorio_id, modelo: 'documento_disponivel', referencia: `${d.id}:${novoIdPadrao('av')}`, documento_ids: [d.id] } })
      c.evento(tx, { texto: `enviou ${nomeNaTrilha(d)} ao cliente${e.pedir_ciencia ? ' e pediu a ciência' : ''}`, doc: d.id, cliente_id: d.cliente_id, resumo: { hash: d.hash_sha256, email: e.avisar_por_email, ...(e.pedir_ciencia ? { ciencia_ate: e.pedir_ciencia.prazo ?? null } : {}) } })
      return { ...r, avisado_por_email: e.avisar_por_email }
    })
  },
})

/* ---------- Do cliente ---------- */

const idDaCiencia = (d: Linha, c: ChamadaEscrita) => `re${resumo(`ciencia\u0000${d.id}\u0000${d.hash_sha256}\u0000${c.quem}`)}`

definirEscrita({
  nome: 'documento.assinar_ciencia',
  descricao: 'A pessoa do cliente declara que leu e está ciente. Fica com a identidade dela, a hora e o hash do documento.',
  entrada: z.object({ documento_id: Id }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (!/^[0-9a-f]{64}$/.test(d.hash_sha256)) throw erro('REGRA_DE_NEGOCIO', 'O documento ainda está em conferência.')
    // Uma ciência por pessoa e versão do conteúdo: repetir devolve a mesma. Quem recusou ainda pode declarar.
    const id = idDaCiencia(d, c)
    const antes = obter('registro_entrega', id)
    if (antes) return { entrega_id: id, em: antes.em, hash: d.hash_sha256 }
    return bancoAtual().transacao((tx) => {
      gravarEntrega(tx, c, d, 'confirmado', { id, pessoa_id: pessoaDoLogin(c), extras: { ciencia: true, declaracao: 'Li e estou ciente' } })
      c.evento(tx, { nome: 'documento.ciencia', texto: `declarou ciência de ${nomeNaTrilha(d)}`, doc: d.id, cliente_id: d.cliente_id, resumo: { hash: d.hash_sha256 } })
      return { entrega_id: id, em: agora(), hash: d.hash_sha256 }
    })
  },
})

definirEscrita({
  nome: 'documento.recusar_ciencia',
  descricao: 'A pessoa do cliente recusa a ciência que o escritório pediu, com o motivo, e o escritório é avisado. Ela ainda pode declarar depois; a ciência já declarada não se recusa. Recusar de novo o mesmo pedido não troca o motivo: a resposta traz `ja_recusada` e o que ficou registrado.',
  entrada: z.object({ documento_id: Id, motivo: z.string().trim().min(3).max(500) }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    const pedida = d.extras?.ciencia_pedida as { em: string } | undefined
    if (!pedida) throw erro('REGRA_DE_NEGOCIO', 'O escritório não pediu ciência deste documento.')
    if (!/^[0-9a-f]{64}$/.test(d.hash_sha256)) throw erro('REGRA_DE_NEGOCIO', 'O documento ainda está em conferência.')
    if (obter('registro_entrega', idDaCiencia(d, c))) throw erro('REGRA_DE_NEGOCIO', 'Você já declarou ciência deste documento.')
    // Uma recusa por pessoa, conteúdo e pedido: se o escritório pede de novo, dá para recusar de novo.
    const id = `re${resumo(`recusa\u0000${d.id}\u0000${d.hash_sha256}\u0000${c.quem}\u0000${pedida.em}`)}`
    const antes = obter('registro_entrega', id)
    // A recusa é prova, e prova não se reescreve: diz que já havia uma, e com que motivo.
    if (antes) return { entrega_id: id, em: antes.em, hash: d.hash_sha256, ja_recusada: true, motivo: antes.extras?.motivo ?? null, ...(antes.extras?.motivo !== e.motivo ? { aviso: 'Você já tinha recusado a ciência deste documento, e vale o motivo dado da primeira vez. Para acrescentar algo, escreva ao escritório pela conversa.' } : {}) }
    return bancoAtual().transacao((tx) => {
      gravarEntrega(tx, c, d, 'ciencia_recusada', { id, pessoa_id: pessoaDoLogin(c), extras: { motivo: e.motivo } })
      avisarSetor(tx, d, setorDoDocumento(d) ?? setoresDaTroca(d.tipo, d.tipo)[0]!, 'Ciência recusada pelo cliente', `${c.cliente!.nome} recusou declarar ciência de ${nomeNaTrilha(d)}. O motivo está nas entregas do documento.`)
      c.evento(tx, { texto: `recusou declarar ciência de ${nomeNaTrilha(d)}`, doc: d.id, cliente_id: d.cliente_id, resumo: { hash: d.hash_sha256 } })
      return { entrega_id: id, em: agora(), hash: d.hash_sha256, ja_recusada: false, motivo: e.motivo }
    })
  },
})

definirEscrita({
  nome: 'documento.enviar_para_mim',
  descricao: 'Manda ao e-mail da própria pessoa o endereço dos documentos no app. O arquivo não vai no e-mail.',
  entrada: z.object({ documento_ids: z.array(Id).min(1).max(20) }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const ds = [...new Set(e.documento_ids)].map((id) => c.documento(id))
    if (!c.cliente!.login_id) throw erro('REGRA_DE_NEGOCIO', 'Essa sessão não tem e-mail cadastrado.')
    return bancoAtual().transacao((tx) => {
      pedirJob({ fila: FILAS_ARQUIVOS.email, dados: { escritorio_id: ds[0]!.escritorio_id, modelo: 'documentos_para_mim', referencia: novoIdPadrao('pm'), login_id: c.cliente!.login_id, documento_ids: ds.map((d) => d.id) } })
      c.evento(tx, { texto: `pediu ${ds.length} ${ds.length === 1 ? 'documento' : 'documentos'} por e-mail`, doc: ds[0]!.id, cliente_id: c.cliente!.cliente_id, resumo: { documentos: ds.map((d) => d.id) } })
      return { documentos: ds.length }
    })
  },
})

definirEscrita({
  nome: 'documento.compartilhar',
  descricao: 'Cria um link com validade (7 dias; no máximo 30) para alguém de fora baixar os documentos. Holerite nunca; documento de pessoal, só por quem tem a área de folha. Cada acesso fica registrado e o link pode ser revogado.',
  entrada: z.object({ documento_ids: z.array(Id).min(1).max(20), destinatario_nome: z.string().trim().min(2).max(120), dias: z.number().int().min(1).max(30).default(7) }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const ds = [...new Set(e.documento_ids)].map((id) => c.documento(id))
    if (ds.some((d) => d.tipo === 'holerite' || d.extras?.tipo_sugerido === 'holerite')) throw erro('REGRA_DE_NEGOCIO', 'Holerite não se compartilha por link.')
    if (ds.some((d) => regraDoDocumento(d)) && !temArea(c.cliente!, 'folha')) throw erro('REGRA_DE_NEGOCIO', 'Documento de pessoal só sai por link de quem cuida da folha.')
    if (ds.some((d) => !/^[0-9a-f]{64}$/.test(d.hash_sha256))) throw erro('REGRA_DE_NEGOCIO', 'Um dos documentos ainda está em conferência.')
    exigirLido(ds)
    if (ds.some(tipoIncerto) && !temArea(c.cliente!, 'folha')) throw erro('REGRA_DE_NEGOCIO', 'O escritório ainda não confirmou o tipo de um dos documentos. Até lá, ele não sai por link.')
    const id = novoIdPadrao('lk')
    const esc = ds[0]!.escritorio_id
    const expira_em = new Date(Date.now() + e.dias * 24 * HORA).toISOString()
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'link_compartilhado', { id, escritorio_id: esc, criado_em: agora(), atualizado_em: agora(), cliente_id: c.cliente!.cliente_id, documento_ids: ds.map((d) => d.id), destinatario_nome: e.destinatario_nome, criado_por: c.quem, token_hash: hashDoToken(tokenDe('link', esc, id)), expira_em })
      c.evento(tx, { texto: `compartilhou ${ds.length} ${ds.length === 1 ? 'documento' : 'documentos'} por link com ${e.destinatario_nome}`, ref: id, cliente_id: c.cliente!.cliente_id, resumo: { documentos: ds.map((d) => d.id), dias: e.dias } })
      // O endereço entra na resposta pela rota (servidor/src/arquivos.ts): aqui ficaria guardado na idempotência.
      return { link_id: id, expira_em }
    })
  },
})

definirEscrita({
  nome: 'documento.revogar_link',
  descricao: 'Desliga um link compartilhado. Vale na hora.',
  entrada: z.object({ link_id: Id }),
  meta: { exposta_ao_cliente: true },
  erros: ['NAO_ENCONTRADO'],
  executar: (e, c) => {
    const l = obter('link_compartilhado', e.link_id)
    if (!l || (c.cliente && (l.cliente_id !== c.cliente.cliente_id || (l.criado_por !== c.quem && !temArea(c.cliente, 'societario'))))) throw naoEncontrei('esse link')
    c.autorizar({ cliente_id: l.cliente_id })
    if (l.revogado_em) return { link_id: l.id, revogado_em: l.revogado_em }
    return bancoAtual().transacao((tx) => {
      const revogado_em = agora()
      gravar(tx, 'link_compartilhado', { ...l, revogado_em })
      c.evento(tx, { texto: `revogou o link enviado a ${l.destinatario_nome}`, ref: l.id, cliente_id: l.cliente_id })
      return { link_id: l.id, revogado_em }
    })
  },
})

definirEscrita({
  nome: 'guia.informar_pagamento',
  areas: ['guias', 'folha'],
  descricao: 'A pessoa do cliente avisa que pagou a guia, com o comprovante se tiver. O Fiscal confere: a guia não muda sozinha.',
  entrada: z.object({ documento_id: Id, pago_em: z.iso.date(), valor_centavos: z.number().int().positive().max(100_000_000_00).optional(), comprovante: EnvioEsquema.optional() }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (d.tipo !== 'guia') throw erro('REGRA_DE_NEGOCIO', 'Só guia tem pagamento para informar.')
    if (e.pago_em > new Date(Date.now() + 14 * HORA).toISOString().slice(0, 10)) throw erro('ENTRADA_INVALIDA', 'A data do pagamento está no futuro.')
    return bancoAtual().transacao((tx) => {
      const comp = e.comprovante ? registrarEnvio(tx, c, { ...e.comprovante, tipo: 'recibo' }) : null
      gravar(tx, 'documento', { ...d, extras: { ...d.extras, pagamento_informado: { em: agora(), pago_em: e.pago_em, valor_centavos: e.valor_centavos ?? null, comprovante_id: comp?.id ?? null, por: c.cliente!.nome } }, atualizado_em: agora() })
      c.evento(tx, { nome: 'guia.pagamento.informado', texto: `informou o pagamento de ${nomeNaTrilha(d)}`, doc: d.id, cliente_id: d.cliente_id, setor_id: 'fiscal', resumo: { pago_em: e.pago_em, valor_centavos: e.valor_centavos ?? null, comprovante_id: comp?.id ?? null } })
      return { documento_id: d.id, comprovante_id: comp?.id ?? null }
    })
  },
})

export { EnvioEsquema }

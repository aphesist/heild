import { bancoAtual, CompetenciaEsquema, idDoAtor, IdEsquema as Id, mesmoCnpj, normalizarCnpj, novoIdPadrao, pedirJob, nomeNaTrilha, podeLerDocumento, regraDoDocumento, type Transacao } from '@heild/dominio'
import { z } from 'zod'
import { FILAS_ARQUIVOS } from '../filas.ts'
import { agora, clienteVeDocumento, definirEscrita, dispositivoDe, erro, gravar, naoEncontrei, obter, temArea, type ChamadaEscrita, type Linha } from '../nucleo.ts'
import {
  AreaEsquema, competenciaDaTela, competenciaIso, idDaMarca, naPastaDoEscritorio, nomeSeguro, normalizarPasta, PASTA_RECEBIDOS, PastaEsquema, pastaDoTipo, posicao, resumo, TipoDocumentoEsquema, tipoPeloNome,
  ESPERA_DONO, ESPERA_PESSOA, type EstadoDaPosicao, type TipoDocumento,
} from '../regras.ts'
import { avisoSemProva, naTrilha, porAutomacao, RECUSA_SEM_PROVA, semProva, type Suspeita } from '../remetente.ts'
import { hashDoToken, tokenDe } from '../segredo.ts'

const Motivo = z.string().trim().min(3).max(280)
const Nome = z.string().trim().min(1).max(200)
const HORA = 3_600_000
/** Como a extensão soube de que cliente é o arquivo. Não há campo de "confirmado": o servidor confere o CNPJ. */
const Identificacao = z.discriminatedUnion('como', [z.object({ como: z.literal('portal'), cnpj: z.string().trim().min(14).max(18) }).strict(), z.object({ como: z.literal('pessoa') }).strict()])
type Identificacao = z.output<typeof Identificacao>
const SO_PESSOA_TIRA_DE_PESSOAL = 'Só uma pessoa, na tela, tira um documento do tipo de pessoal.'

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
  if (e.tarefa_id) {
    const t = obter('tarefa', e.tarefa_id)
    if (!t || (t.cliente_id ?? null) !== (envio.cliente_id ?? null)) throw naoEncontrei('essa tarefa')
  }
  const quando = agora()
  const nome = nomeSeguro(e.nome_arquivo ?? envio.nome_arquivo)
  if (anterior && automatico && e.tipo && regraDoDocumento(anterior) && !regraDoDocumento({ tipo: e.tipo })) throw erro('REGRA_DE_NEGOCIO', SO_PESSOA_TIRA_DE_PESSOAL)
  // A versão nova nasce onde a anterior estava, e escondida se ela estava: trocar o arquivo não mostra nada.
  const anteriorArq = anterior ? obter('documento_arquivo', anterior.id) : undefined
  const forcada: boolean | null = !anterior ? null : anteriorArq ? (anteriorArq.visibilidade_forcada ?? null) : anterior.visivel_ao_cliente ? null : false
  const heranca = anteriorArq ? { visibilidade_motivo: anteriorArq.visibilidade_motivo ?? null, visibilidade_por: anteriorArq.visibilidade_por ?? null, ...(anteriorArq.conferencia && anteriorArq.conferencia !== 'conflito' ? { conferencia: anteriorArq.conferencia, conferencia_detalhe: anteriorArq.conferencia_detalhe ?? null } : {}), dono_confirmado: anteriorArq.dono_confirmado } : {}
  const tipo = e.tipo ?? (anterior?.tipo as TipoDocumento | undefined) ?? tipoPeloNome(nome)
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
    versao: anterior ? Number(anterior.versao) + 1 : 1, versao_de: anterior?.id ?? null, tarefa_id: e.tarefa_id ?? null,
    // A versão nova de um anexo continua sendo daquela mensagem.
    mensagem_id: e.mensagem_id ?? anterior?.mensagem_id ?? null,
    extras: { area: v.area, pasta, ...(e.tipo || anterior ? {} : { tipo_deduzido: true }), ...(!e.tipo && anterior?.extras?.tipo_sugerido ? { tipo_sugerido: anterior.extras.tipo_sugerido, triar: true } : {}), ...(c.cliente?.login_id ? { enviado_por_login: c.cliente.login_id } : {}), ...(c.cliente ? { enviado_por_nome: c.cliente.nome } : {}), ...(e.origem_portal ? { portal: e.origem_portal } : {}) },
  } as unknown as Linha
  gravar(tx, 'documento', doc)
  gravar(tx, 'documento_arquivo', {
    ...comum, cliente_id: envio.cliente_id ?? null, pasta, pasta_fixada: (Boolean(e.pasta) || anteriorArq?.pasta_fixada === true) && !c.cliente, chave_processamento: envio.chave, processamento_expira_em: new Date(Date.now() + 72 * HORA).toISOString(), gravacao: 'pendente',
    // O que uma pessoa mostrou não vale para o arquivo novo que um integrante registra: ele espera.
    ...heranca, visibilidade_forcada: forcada === true && automatico ? null : forcada,
  })
  gravar(tx, 'envio_arquivo', { ...envio, documento_id: id, chave: '', automatico })
  pedirConferencia(doc.escritorio_id, id)
  return doc
}

const doArquivo = (id: string): Linha => {
  const a = obter('documento_arquivo', id)
  if (!a) throw erro('REGRA_DE_NEGOCIO', 'Esse documento ainda não está no índice de arquivos.')
  return a
}

/**
 * Muda pasta, tipo, cliente ou força: recalcula a visibilidade e a área e grava os dois lados. Fora de
 * pessoa na tela, o que o cliente não via continua escondido, seja qual for a mudança; só o envio
 * aprovado (`revelar`) mostra. O arquivo que ainda espera a conferência não aparece a ninguém: o que
 * conta é o que o cliente veria depois dela, e o que passaria a aparecer fica preso até uma pessoa soltar.
 */
function reposicionar(tx: Transacao, c: ChamadaEscrita, doc: Linha, arq: Linha, m: { revelar?: boolean; cliente_id?: string | null; tipo?: string; pasta?: string; forcada?: boolean | null; competencia?: string | null; extras?: Record<string, unknown>; arquivo?: Record<string, unknown> }) {
  const cliente_id = m.cliente_id !== undefined ? m.cliente_id : (doc.cliente_id ?? null)
  const tipo = m.tipo ?? doc.tipo
  const pasta = normalizarPasta(m.pasta ?? arq.pasta)
  let forcada = m.forcada !== undefined ? m.forcada : (arq.visibilidade_forcada ?? null)
  const fisica = { ...arq, ...m.arquivo } as Linha
  const onde = () => ({ cliente_id, tipo, origem: doc.origem, pasta, forcada, conferencia: fisica.conferencia, dono_confirmado: fisica.dono_confirmado, arquivado_em: doc.arquivado_em })
  const via = fisica.estado === 'disponivel' ? Boolean(doc.visivel_ao_cliente) : m.forcada !== true && posicaoAtual({ ...estadoAtual(doc, arq), estado: 'disponivel' }).visivel
  if (porAutomacao(c.ctx) && !m.revelar && !via && posicaoAtual({ ...onde(), estado: 'disponivel' }).visivel) {
    forcada = false
    m = { ...m, arquivo: { ...m.arquivo, visibilidade_motivo: ESPERA_PESSOA, visibilidade_por: 'sistema' } }
  }
  const v = posicaoAtual({ ...onde(), estado: fisica.estado })
  const novo = {
    ...doc, cliente_id, tipo, visivel_ao_cliente: v.visivel, ...(m.competencia !== undefined ? { competencia: m.competencia } : {}),
    extras: { ...doc.extras, area: v.area, pasta, ...(m.tipo ? { tipo_deduzido: false } : {}), ...m.extras }, atualizado_em: agora(),
  } as Linha
  // Virou documento de pessoal: o trecho lido sai de `metadados`, que os procedimentos leem.
  if (regraDoDocumento(novo) && novo.metadados?.texto_extraido) novo.metadados = { ...novo.metadados, texto_extraido: undefined }
  if (novo.metadados?.do_escritorio !== undefined && !podeSerDoEscritorio(novo, fisica)) novo.metadados = { ...novo.metadados, do_escritorio: undefined }
  gravar(tx, 'documento', novo)
  gravar(tx, 'documento_arquivo', { ...arq, cliente_id, pasta, visibilidade_forcada: forcada, ...m.arquivo })
  return { documento_id: doc.id, visivel_ao_cliente: novo.visivel_ao_cliente, mudou_visibilidade: novo.visivel_ao_cliente !== doc.visivel_ao_cliente, area: v.area, pasta }
}

/**
 * `metadados.do_escritorio`: o documento é modelo do próprio escritório, e a BE-E6 pode anexá-lo a uma
 * conversa de qualquer cliente. Só nasce em `documento.marcar_do_escritorio`: tirar o cliente de um
 * documento diz que ele não é daquele cliente, e não que serve a todos. Estar em `_escritorio` também não
 * basta, porque lá cai o que chegou sem dono. A marca sai junto com qualquer uma destas condições.
 */
const podeSerDoEscritorio = (doc: Linha, arq: Linha) =>
  !doc.cliente_id && !doc.mensagem_id && !doc.arquivado_em && naPastaDoEscritorio(arq.caminho_origem, arq.raiz_id ? obter('raiz_armazenamento', arq.raiz_id) : undefined)

/** O que esta mudança mostraria ao cliente (ou a mais gente dele) com o arquivo conferido e o dono confirmado. */
function revelaria(d: Linha, arq: Linha, m: { cliente_id?: string | null; tipo?: string; pasta?: string; forcada?: boolean | null }): boolean {
  const livre = { ...estadoAtual(d, arq), estado: 'disponivel', conferencia: null, dono_confirmado: true }
  const antes = posicaoAtual(livre)
  const depois = posicaoAtual({ ...livre, ...(m.cliente_id !== undefined ? { cliente_id: m.cliente_id } : {}), ...(m.tipo ? { tipo: m.tipo } : {}), ...(m.pasta !== undefined ? { pasta: normalizarPasta(m.pasta) } : {}), ...(m.forcada !== undefined ? { forcada: m.forcada } : {}) })
  return depois.visivel && (!antes.visivel || !d.visivel_ao_cliente || depois.area !== antes.area)
}

/* ---------- Registro e cadastro ---------- */

/**
 * O que a extensão capturou espera uma pessoa confirmar de quem é, salvo a guia em que o CNPJ da página do
 * portal é o do cliente: essa aparece depois de conferida e lida (`capturaSeConfirma`, no trabalhador). Aqui
 * fica anotado o que foi dito, e a resposta diz à extensão o que esperar.
 */
function capturado(tx: Transacao, d: Linha, i: Identificacao) {
  const confere = i.como === 'portal' && mesmoCnpj(i.cnpj, obter('cliente', d.cliente_id)?.documento)
  const identificacao = { como: i.como, ...(i.como === 'portal' ? { cnpj: normalizarCnpj(i.cnpj) } : {}), confere }
  const arq = tx.obter('documento_arquivo' as never, d.id) as unknown as Linha
  gravar(tx, 'documento_arquivo', { ...arq, conferencia_detalhe: { identificacao } })
  const apareceria = posicaoAtual({ ...estadoAtual(d, arq), estado: 'disponivel' }).visivel
  return { identificacao, ao_cliente: !apareceria ? 'nunca' : confere && d.tipo === 'guia' ? 'apos_conferencia' : 'espera_confirmacao' }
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
      const captura = dispositivoDe(c.ctx) ? capturado(tx, d, e.identificacao ?? { como: 'pessoa' }) : null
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
    if (e.tarefa_id) {
      const t = obter('tarefa', e.tarefa_id)
      if (!t || (t.cliente_id ?? null) !== (d.cliente_id ?? null)) throw naoEncontrei('essa tarefa')
    }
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

/** De que setor é cada tipo: classificar pede o vínculo com o dono do tipo que sai e com o do que entra. */
const SETOR_DO_TIPO: Partial<Record<TipoDocumento, string>> = { guia: 'fiscal', recibo: 'fiscal', nfse: 'notas', xml: 'notas', holerite: 'dp', folha: 'dp', contrato: 'societario', procuracao: 'societario', certidao: 'societario', cadastro: 'societario' }
const CONFIANCA_MINIMA = 0.7
const estadoAtual = (d: Linha, arq: Linha): EstadoDaPosicao => ({ cliente_id: d.cliente_id ?? null, tipo: d.tipo, origem: d.origem, pasta: arq.pasta, forcada: arq.visibilidade_forcada ?? null, estado: arq.estado, conferencia: arq.conferencia, dono_confirmado: arq.dono_confirmado, arquivado_em: d.arquivado_em })
/** Uma pessoa mexeu no documento sabendo de quem ele é: o palpite da pasta vira confirmação. */
const confirmado = (c: ChamadaEscrita) => (porAutomacao(c.ctx) ? {} : { dono_confirmado: true })

definirEscrita({
  nome: 'documento.classificar',
  descricao: 'Diz o tipo e a competência do documento. Com confiança abaixo de 0,7, não muda o tipo: o documento fica marcado para uma pessoa triar. De integrante, também é só sugestão o tipo que tiraria o documento de pessoal ou o mostraria a outras pessoas do cliente.',
  entrada: z.object({ documento_id: Id, tipo: TipoDocumentoEsquema, competencia: CompetenciaEsquema.optional(), confianca: z.number().min(0).max(1).optional(), setor_id: Id.optional() }),
  erros: ['NAO_ENCONTRADO'],
  executar: (e, c) => {
    const d = obter('documento', e.documento_id)
    if (!d || !podeLerDocumento(c.ctx, d) || (c.cliente && !clienteVeDocumento(c.cliente, d))) throw naoEncontrei('esse documento')
    const donos = [SETOR_DO_TIPO[d.tipo as TipoDocumento], SETOR_DO_TIPO[e.tipo], e.setor_id].filter((s): s is string => Boolean(s))
    for (const setor_id of new Set(donos.length ? donos : ['contabil'])) c.autorizar({ setor_id, cliente_id: d.cliente_id ?? null })
    const arq = doArquivo(d.id)
    // A pasta acompanha o tipo só enquanto ninguém a escolheu e ela não veio da origem.
    const acompanha = !arq.pasta_fixada && d.origem !== 'nuvem_escritorio' && d.origem !== 'upload_cliente_app'
    const pasta = acompanha ? pastaDoTipo(e.tipo) : arq.pasta
    const automatico = porAutomacao(c.ctx)
    const pessoal = regraDoDocumento({ tipo: e.tipo })
    // Mostrar ao cliente é decisão de uma pessoa, e mostrar a mais gente dele também: a área diz que logins
    // veem. No documento que ele não vê, a classificação de integrante só sugere a pasta; no que ele vê, o
    // tipo que muda a área também é sugestão. Fechar o acesso, para o tipo de pessoal, vale na hora.
    const sugere = acompanha && automatico && !d.visivel_ao_cliente && revelaria(d, arq, { tipo: e.tipo, pasta })
    const abre = automatico && !pessoal && (Boolean(regraDoDocumento(d)) || (Boolean(d.visivel_ao_cliente) && revelaria(d, arq, { tipo: e.tipo, pasta })))
    const triar = abre || (e.confianca !== undefined && e.confianca < CONFIANCA_MINIMA)
    return bancoAtual().transacao((tx) => {
      // Um palpite não tira o documento de pessoal da regra dele: isso é de quem classifica com certeza.
      const sugerido = regraDoDocumento(d) && !regraDoDocumento({ tipo: e.tipo }) ? (d.extras?.tipo_sugerido ?? null) : e.tipo
      if (triar) gravar(tx, 'documento', { ...d, extras: { ...d.extras, triar: true, tipo_sugerido: sugerido }, ...(regraDoDocumento({ tipo: sugerido }) && d.metadados?.texto_extraido ? { metadados: { ...d.metadados, texto_extraido: undefined } } : {}), atualizado_em: agora() })
      const r = triar
        ? { documento_id: d.id, visivel_ao_cliente: d.visivel_ao_cliente }
        : reposicionar(tx, c, d, arq, {
            tipo: e.tipo, extras: { triar: false, tipo_sugerido: null, pasta_sugerida: sugere ? pasta : null }, ...(e.competencia ? { competencia: competenciaDaTela(competenciaIso(e.competencia)) } : {}),
            ...(acompanha && !sugere ? { pasta } : {}),
          })
      c.evento(tx, { texto: triar ? `deixou ${nomeNaTrilha({ ...d, tipo: e.tipo })} para triar` : `classificou ${nomeNaTrilha({ ...d, tipo: e.tipo })} como ${e.tipo}`, doc: d.id, cliente_id: d.cliente_id, resumo: { tipo: e.tipo, confianca: e.confianca ?? null, triar } })
      return { ...r, triar, ...(abre ? { tipo_sugerido: e.tipo } : {}), ...(sugere && !triar ? { pasta_sugerida: pasta } : {}) }
    })
  },
})

definirEscrita({
  nome: 'documento.mover',
  descricao: 'Muda a pasta, a competência ou o cliente do documento no índice da Heild. A visibilidade no app acompanha a pasta nova. De integrante, a pasta que mostraria o documento ao cliente fica como sugestão, e a troca de cliente espera uma pessoa confirmar. Com `cliente_id: null`, o documento fica sem cliente. O arquivo do escritório fica onde está.',
  entrada: z.object({ documento_id: Id, pasta: PastaEsquema.optional(), cliente_id: Id.nullable().optional(), competencia: CompetenciaEsquema.nullable().optional() }),
  erros: ['NAO_ENCONTRADO', 'CAMPO_OBRIGATORIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (e.pasta === undefined && e.cliente_id === undefined && e.competencia === undefined) throw erro('CAMPO_OBRIGATORIO', 'Informe a pasta, o cliente ou a competência.')
    if (e.cliente_id && !obter('cliente', e.cliente_id)) throw naoEncontrei('esse cliente')
    if (e.cliente_id) c.autorizar({ cliente_id: e.cliente_id })
    const arq = doArquivo(d.id)
    const trocaCliente = e.cliente_id !== undefined && e.cliente_id !== (d.cliente_id ?? null)
    if (trocaCliente && d.origem === 'upload_cliente_app') throw erro('REGRA_DE_NEGOCIO', 'O que um cliente enviou não muda de cliente: registre uma cópia no outro.')
    if (trocaCliente && e.cliente_id && porAutomacao(c.ctx) && suspeitaDe(arq)) throw erro('REGRA_DE_NEGOCIO', RECUSA_SEM_PROVA)
    const automatico = porAutomacao(c.ctx)
    const sugerida = automatico && e.pasta !== undefined && revelaria(d, arq, { pasta: e.pasta, ...(e.cliente_id !== undefined ? { cliente_id: e.cliente_id } : {}) }) ? normalizarPasta(e.pasta) : null
    const pasta = sugerida === null ? e.pasta : undefined
    // Fora de pessoa, o cliente novo é palpite: some dos dois até alguém confirmar (`documento.confirmar_origem`).
    const esperavaDono = ESPERA_DONO.includes(arq.conferencia)
    const troca = !trocaCliente && (automatico || e.cliente_id === undefined || !esperavaDono) ? {} : automatico ? { conferencia: 'cliente_mudou', conferencia_detalhe: { cliente_sugerido: e.cliente_id ?? null, cliente_anterior: d.cliente_id ?? null }, dono_confirmado: false } : { conferencia: null, conferencia_detalhe: null }
    // A pessoa escolheu a pasta: o que estava escondido só por ter vindo de integrante volta a seguir a pasta.
    const solta = !automatico && e.pasta !== undefined && arq.visibilidade_por === 'sistema'
    return bancoAtual().transacao((tx) => {
      const r = reposicionar(tx, c, d, arq, {
        pasta, ...(e.cliente_id !== undefined ? { cliente_id: e.cliente_id } : {}), ...(e.competencia !== undefined ? { competencia: competenciaDaTela(competenciaIso(e.competencia)) } : {}),
        ...(e.pasta !== undefined ? { extras: { pasta_sugerida: sugerida } } : {}),
        // Trocou de cliente: o que alguém forçou para o anterior não vale para o novo.
        ...(trocaCliente || solta ? { forcada: null } : {}),
        arquivo: { ...(sugerida === null ? { pasta_fixada: true } : {}), ...(solta ? { visibilidade_motivo: null, visibilidade_por: null } : {}), ...(e.pasta !== undefined || e.cliente_id !== undefined ? confirmado(c) : {}), ...troca },
      })
      c.evento(tx, { texto: sugerida === null ? `moveu ${nomeNaTrilha(d)}${e.pasta ? ` para ${r.pasta}` : ''}` : `sugeriu mover ${nomeNaTrilha(d)} para ${sugerida}`, doc: d.id, cliente_id: e.cliente_id !== undefined ? e.cliente_id : d.cliente_id, resumo: { de: arq.pasta, para: r.pasta, pasta_sugerida: sugerida, cliente_de: d.cliente_id ?? null, visivel_ao_cliente: r.visivel_ao_cliente } })
      return { ...r, ...(sugerida === null ? {} : { pasta_sugerida: sugerida }), ...(trocaCliente && automatico ? { conferencia: 'cliente_mudou' } : {}) }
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
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'documento', { ...d, arquivado_em: agora(), visivel_ao_cliente: false, atualizado_em: agora() })
      c.evento(tx, { texto: `arquivou ${nomeNaTrilha(d)}: ${e.motivo}`, doc: d.id, cliente_id: d.cliente_id, resumo: { motivo: e.motivo } })
      return { documento_id: d.id, arquivado: true }
    })
  },
})

/* ---------- Visibilidade ---------- */

definirEscrita({
  nome: 'documento.forcar_visibilidade',
  descricao: 'Mostra ou esconde um documento no app do cliente, contra a marca da pasta. `visivel: null` volta a seguir a pasta.',
  entrada: z.object({ documento_id: Id, visivel: z.boolean().nullable(), motivo: Motivo }),
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (!d.cliente_id && e.visivel) throw erro('REGRA_DE_NEGOCIO', 'Documento do escritório não tem cliente para ver.')
    if (d.arquivado_em) throw erro('REGRA_DE_NEGOCIO', 'Documento arquivado não vai ao app.')
    const arq = doArquivo(d.id)
    if (e.visivel !== false && porAutomacao(c.ctx) && revelaria(d, arq, { forcada: e.visivel })) throw erro('REGRA_DE_NEGOCIO', 'Mostrar ao cliente é de uma pessoa. Use documento.enviar_cliente, que pede a aprovação.')
    if (e.visivel && (ESPERA_DONO.includes(arq.conferencia) || (arq.dono_confirmado === false && porAutomacao(c.ctx)))) throw erro('REGRA_DE_NEGOCIO', 'Confirme primeiro de quem é esse documento.')
    return bancoAtual().transacao((tx) => {
      const r = reposicionar(tx, c, d, arq, { forcada: e.visivel, extras: { visibilidade_forcada: e.visivel }, arquivo: { visibilidade_motivo: e.motivo, visibilidade_por: c.quem, ...(e.visivel ? confirmado(c) : {}) } })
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
    // Uma pasta visível mostra tudo o que está dentro dela: é de uma pessoa, na tela.
    if (e.visivel && porAutomacao(c.ctx)) throw erro('REGRA_DE_NEGOCIO', 'Mostrar uma pasta ao cliente é de uma pessoa, na tela.')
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
  descricao: 'Confirma de que cliente é um arquivo achado no armazenamento do escritório (pasta sem dono claro ou que mudou de cliente) ou capturado pela extensão. Confirmado, ele aparece ao cliente se a pasta aparece.',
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
    const automatico = porAutomacao(c.ctx)
    if (automatico && e.cliente_id && suspeitaDe(arq)) throw erro('REGRA_DE_NEGOCIO', RECUSA_SEM_PROVA)
    // Quem não é pessoa não desfaz a espera que existe para uma pessoa olhar.
    if (automatico && arq.conferencia === 'captura') throw erro('REGRA_DE_NEGOCIO', 'Só uma pessoa, na plataforma, confirma o cliente de um arquivo que a extensão capturou.')
    if (automatico && arq.conferencia === 'cliente_mudou') throw erro('REGRA_DE_NEGOCIO', 'Só uma pessoa confirma o cliente de um documento que mudou de dono.')
    return bancoAtual().transacao((tx) => {
      // O que uma pessoa escondeu deste cliente continua escondido: aqui só se diz de quem é.
      const escondido = arq.visibilidade_forcada === false && Boolean(arq.visibilidade_por) && arq.visibilidade_por !== 'sistema' && e.cliente_id === (d.cliente_id ?? null)
      const r = reposicionar(tx, c, d, arq, { cliente_id: e.cliente_id, tipo: e.tipo, forcada: escondido ? false : null, arquivo: { conferencia: null, conferencia_detalhe: null, dono_confirmado: !automatico, ...(arq.visibilidade_por === 'sistema' && !automatico ? { visibilidade_motivo: null, visibilidade_por: null } : {}) } })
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
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'documento_arquivo', { ...arq, conferencia: null, conferencia_detalhe: null })
      if (e.decisao === 'arquivar_este') gravar(tx, 'documento', { ...d, arquivado_em: agora(), visivel_ao_cliente: false, atualizado_em: agora() })
      c.evento(tx, { texto: `resolveu o conflito de ${nomeNaTrilha(d)}: ${e.decisao === 'arquivar_este' ? 'arquivou este' : 'manteve os dois'}`, doc: d.id, cliente_id: d.cliente_id, resumo: { decisao: e.decisao, motivo: e.motivo } })
      return { documento_id: d.id, decisao: e.decisao }
    })
  },
})

/* ---------- Entrega ---------- */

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
  descricao: 'Anota que o documento foi visto, baixado, enviado ou confirmado, com o hash do momento. Abrir pelo app já anota sozinho.',
  entrada: z.object({ documento_id: Id, acao: z.enum(['visto', 'baixado', 'enviado_whatsapp', 'enviado_email', 'confirmado']), pessoa_id: Id.optional() }),
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (c.cliente && (e.pessoa_id || (e.acao !== 'visto' && e.acao !== 'baixado'))) throw erro('ENTRADA_INVALIDA', 'Pelo app, só "visto" e "baixado".')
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
  entrada: z.object({ documento_id: Id, avisar_por_email: z.boolean().default(true) }),
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO', 'EXIGE_APROVACAO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (!d.cliente_id) throw erro('REGRA_DE_NEGOCIO', 'Esse documento não tem cliente.')
    if (d.arquivado_em) throw erro('REGRA_DE_NEGOCIO', 'Documento arquivado não vai ao cliente.')
    const arq = doArquivo(d.id)
    if (arq.estado !== 'disponivel') throw erro('REGRA_DE_NEGOCIO', 'O documento ainda está em conferência. Tente em instantes.')
    if (ESPERA_DONO.includes(arq.conferencia)) throw erro('REGRA_DE_NEGOCIO', 'Confirme primeiro de quem é esse documento.')
    return bancoAtual().transacao((tx) => {
      const r = reposicionar(tx, c, d, arq, { revelar: true, ...(d.visivel_ao_cliente ? {} : { forcada: true, extras: { visibilidade_forcada: true }, arquivo: { visibilidade_motivo: 'Enviado ao cliente', visibilidade_por: c.quem, dono_confirmado: true } }) })
      if (e.avisar_por_email) pedirJob({ fila: FILAS_ARQUIVOS.email, dados: { escritorio_id: d.escritorio_id, modelo: 'documento_disponivel', referencia: `${d.id}:${novoIdPadrao('av')}`, documento_ids: [d.id] } })
      c.evento(tx, { texto: `enviou ${nomeNaTrilha(d)} ao cliente`, doc: d.id, cliente_id: d.cliente_id, resumo: { hash: d.hash_sha256, email: e.avisar_por_email } })
      return { ...r, avisado_por_email: e.avisar_por_email }
    })
  },
})

/* ---------- Do cliente ---------- */

definirEscrita({
  nome: 'documento.assinar_ciencia',
  descricao: 'A pessoa do cliente declara que leu e está ciente. Fica com a identidade dela, a hora e o hash do documento.',
  entrada: z.object({ documento_id: Id }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const d = c.documento(e.documento_id)
    if (!/^[0-9a-f]{64}$/.test(d.hash_sha256)) throw erro('REGRA_DE_NEGOCIO', 'O documento ainda está em conferência.')
    // Uma ciência por pessoa e versão do conteúdo: repetir devolve a mesma.
    const id = `re${resumo(`ciencia\u0000${d.id}\u0000${d.hash_sha256}\u0000${c.quem}`)}`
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
    if (ds.some((d) => d.tipo === 'holerite')) throw erro('REGRA_DE_NEGOCIO', 'Holerite não se compartilha por link.')
    if (ds.some((d) => regraDoDocumento(d)) && !temArea(c.cliente!, 'folha')) throw erro('REGRA_DE_NEGOCIO', 'Documento de pessoal só sai por link de quem cuida da folha.')
    if (ds.some((d) => !/^[0-9a-f]{64}$/.test(d.hash_sha256))) throw erro('REGRA_DE_NEGOCIO', 'Um dos documentos ainda está em conferência.')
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

import { randomUUID } from 'node:crypto'
import { autorizarFerramenta, comEscritorioNoPrazo, definirFerramenta, ErroHeild, ErroPermissao, estaNoCatalogo, metadadosDoCatalogo, type Alvo, type BaseExtensao, type ContextoExec, type DefinicaoFerramenta, type Envelope, type ExtensaoProcessos, type Ferramenta, type Tx } from '@heild/processos'
import { NAO_LIDO, naoLido, nomeNaTrilha, podeLerDocumento, QUEM_LE_AREA, QUEM_LE_DOCUMENTO, setorDoDocumento, tipoIncerto } from '@heild/dominio'
import { z } from 'zod'
import type { Base, Recursos } from './ambiente.ts'
import { idDaPendencia, TIPOS_PEDIDO } from './ferramentas/cliente.ts'
import { FILAS_ARQUIVOS as F } from './filas.ts'
import { atorCliente, clienteVeDocumento, clienteVePedido, clienteVeSetor, dispositivoDe, ehSocio, PEDIDOS_DO_SOCIO, quemFez, setoresForaDoCliente, tarefaAVista, temArea, type AtorCliente } from './nucleo.ts'
import { chaveDoObjeto, exigirChaveDoEscritorio } from './objetos/contrato.ts'
import { abreNaAba, AREA_POR_TIPO, type Area, competenciaDaTela, competenciaIso, nomeSeguro, resumo, tipoAceito, TAMANHO_MAXIMO, TipoDocumentoEsquema, type TipoDocumento } from './regras.ts'
import { anexoSemProva, avisoSemProva, porAutomacao, RECUSA_SEM_PROVA, semProva, type Suspeita } from './remetente.ts'
import { copiaValida, sendoAtualizado } from './trabalhador/documentos.ts'
import { avisarSemCopia, HORA, pedir, tarefasDe, VALIDADE, type L } from './trabalhador/comum.ts'
import { criarFilas, iniciarWorkers } from './trabalhador/index.ts'
import { TETO_PACOTE } from './trabalhador/pacote.ts'

/**
 * As ferramentas que não cabem no executor síncrono: leituras com recorte no SQL e o que devolve
 * URL pré-assinada. Servidas pelo registro da B2, na mesma rota `/v1/ferramentas/{nome}`.
 *
 * Nenhuma aceita chave, caminho nem endereço de quem chama: a URL sai só das colunas de
 * `documento_arquivo`, depois de conferir o escritório (RLS), o recorte e o prefixo da chave.
 */

const Id = z.string().min(1).max(80)
const Cursor = z.string().max(400).optional()
const Limite = z.number().int().min(1).max(100).default(30)
const Competencia = z.string().regex(/^(\d{4}-(0[1-9]|1[0-2])|(0[1-9]|1[0-2])\/\d{4})$/, 'AAAA-MM ou MM/AAAA')
const ok = (dados: unknown): Envelope => ({ resultado: 'ok', dados })
const nao = (o: string) => new ErroHeild('NAO_ENCONTRADO', `Não encontrei ${o}.`)
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)

const codificar = (o: unknown[]) => Buffer.from(JSON.stringify(o)).toString('base64url')
function decodificar(c: string | undefined, filtro: string): [string, string] | null {
  if (!c) return null
  try {
    const [f, em, id] = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as string[]
    if (f !== filtro || Number.isNaN(Date.parse(em!)) || typeof id !== 'string') throw new Error()
    return [em!, id]
  } catch {
    throw new ErroHeild('CURSOR_INVALIDO', 'O cursor é de outra consulta. Comece da primeira página.', 'cursor')
  }
}
/** O que a consulta precisa saber para o cursor não servir a outra. */
const assinatura = (nome: string, e: Record<string, unknown>) => resumo(JSON.stringify([nome, Object.entries(e).filter(([k]) => k !== 'cursor' && k !== 'limite').sort()]))
const comCursor = (ls: L[], limite: number, filtro: string) => {
  const mais = ls.length > limite
  const pagina = ls.slice(0, limite)
  const u = pagina.at(-1)
  return { pagina, proxima: { cursor: mais && u ? codificar([filtro, String(u.quando), u.id]) : null, ha_mais: mais } }
}

/** `regraDoDocumento` em SQL: o tipo, a suspeita do leitor ou a área dizem que é de pessoal. */
const dePessoal = (tx: Tx) => tx`(d.tipo = any(${Object.keys(QUEM_LE_DOCUMENTO)}) or coalesce(d.extras->>'tipo_sugerido', '') = any(${Object.keys(QUEM_LE_DOCUMENTO)}) or coalesce(d.extras->>'area', '') = any(${Object.keys(QUEM_LE_AREA)}))`

/** `naoLido` em SQL. */
const lidoOuSemLeitor = (tx: Tx) => tx`not (coalesce(d.extras->>'leitura', '') = any(${[...NAO_LIDO]}))`

/** `tipoIncerto` em SQL. */
const semTipoCerto = (tx: Tx) => tx`(coalesce(d.extras->>'tipo_confirmado', '') not in ('leitor', 'pessoa') and (d.extras->>'leitura' is not null or d.tipo = 'outro'))`

/** O recorte do cliente em SQL: a mesma regra de `clienteVeDocumento`, para a página vir certa. */
function recorteDoCliente(tx: Tx, a: AtorCliente) {
  if (!a.cliente_id) return tx`and false`
  const porArea = new Map<string, string[]>()
  for (const [t, area] of Object.entries(AREA_POR_TIPO)) porArea.set(area, [...(porArea.get(area) ?? []), t])
  const proprio = a.login_id ? tx`coalesce(d.extras->>'enviado_por_login' = ${a.login_id}, false)` : tx`false`
  // O anexo segue a tarefa: some a quem não alcança o setor dela e, no pedido de acesso, a quem não é sócio.
  const tarefa = tx`and (d.tarefa_id is null or ${proprio} or exists (select 1 from tarefa t where t.escritorio_id = d.escritorio_id and t.id = d.tarefa_id and (t.cliente_id is distinct from d.cliente_id
    or (not (coalesce(t.setor_id, '') = any(${setoresForaDoCliente(a)})) ${ehSocio(a) ? tx`` : tx`and coalesce(t.extras -> 'pedido' ->> 'tipo', '') <> all(${[...PEDIDOS_DO_SOCIO]})`}))))`
  if (!a.areas) return tx`and d.cliente_id = ${a.cliente_id} and d.arquivado_em is null and (${proprio} or (${lidoOuSemLeitor(tx)} and (d.visivel_ao_cliente or d.origem = 'upload_cliente_app'))) ${tarefa}`
  const tipos = a.areas.flatMap((x) => porArea.get(x) ?? [])
  const semArea = a.areas.includes('documentos') ? tx`or not (d.tipo = any(${Object.keys(AREA_POR_TIPO)}))` : tx``
  const naArea = tx`(d.extras->>'area' = any(${a.areas}) or (d.extras->>'area' is null and (d.tipo = any(${tipos}) ${semArea})))`
  return tx`and d.cliente_id = ${a.cliente_id} and d.arquivado_em is null and (${proprio} or (${lidoOuSemLeitor(tx)} and (d.visivel_ao_cliente or d.origem = 'upload_cliente_app')
    and case when ${dePessoal(tx)} or ${semTipoCerto(tx)} then ${a.areas.includes('folha')}::boolean else ${naArea} end)) ${tarefa}`
}
/** O recorte da equipe: a carteira e, para folha e holerite, a tabela de quem lê (`podeLerDocumento`). */
function recorteDaEquipe(tx: Tx, ctx: ContextoExec) {
  const a = ctx.ator
  const p = a.tipo === 'pessoa' ? a.perfil : a.tipo === 'integrante' ? a.dono : null
  const tipos = Object.keys(QUEM_LE_DOCUMENTO).filter((tipo) => !podeLerDocumento(ctx as never, { tipo }))
  const areas = Object.keys(QUEM_LE_AREA).filter((area) => !podeLerDocumento(ctx as never, { extras: { area } }))
  return tx`${p?.carteira_ligada && p.papel !== 'administrador' ? tx`and (d.cliente_id is null or d.cliente_id = any(${p.carteira}))` : tx``}
    ${tipos.length + areas.length ? tx`and not (d.tipo = any(${tipos}) or coalesce(d.extras->>'tipo_sugerido', '') = any(${tipos}) or coalesce(d.extras->>'area', '') = any(${areas}))` : tx``}`
}
/** Quanto a Heild guarda para um escritório que ainda não ligou o armazenamento dele. */
export const TETO_SEM_ARMAZENAMENTO = { arquivos: 200, bytes: 1024 ** 3 }

export function extensaoArquivos(recursos: Recursos, o: { relogio?: boolean; espera_ms?: number } = {}): ExtensaoProcessos {
  const montar = (b: BaseExtensao): Base => ({ ...recursos, sql: b.sql, boss: b.boss, eventos: b.eventos })
  return {
    nome: 'arquivos',
    ferramentas: (b) => ferramentasDeArquivos(montar(b), o.espera_ms ?? 6_000),
    criarFilas,
    iniciarWorkers: (b, intervalo) => iniciarWorkers(montar(b), intervalo, { relogio: o.relogio }),
  }
}

export function ferramentasDeArquivos(b: Base, espera_ms: number): DefinicaoFerramenta[] {
  const em = <T>(ctx: ContextoExec, fn: (tx: Tx) => Promise<T>) => comEscritorioNoPrazo(b.sql, ctx.escritorio_id, fn)
  const defs: DefinicaoFerramenta[] = []
  const def = <E extends z.ZodObject>(d: { nome: string; descricao: string; entrada: E; meta?: Partial<Ferramenta>; so?: 'cliente' | 'equipe'; areas?: Area[]; mcp?: boolean; executar: (e: z.output<E>, ctx: ContextoExec, a: AtorCliente | null) => Promise<Envelope> }) => {
    const meta: Ferramenta = metadadosDoCatalogo(d.nome) ?? { nome: d.nome, modulo: 'arquivos', nivel: 'ler', setor: 'geral', ...(d.so !== 'equipe' ? { exposta_ao_cliente: true } : {}), ...d.meta }
    defs.push(
      definirFerramenta({
        nome: d.nome, versao: 1, descricao_modelo: d.descricao, entrada: d.entrada.strict(), meta, exposta_mcp: d.mcp ?? d.so !== 'cliente', recorte: 'geral',
        executar: async (e, ctx) => {
          const a = atorCliente(ctx)
          if (d.so === 'cliente' && !a) throw new ErroPermissao(d.nome, 'Isso é do app do cliente.')
          if (a && d.areas && !temArea(a, ...d.areas)) throw new ErroPermissao(d.nome, 'Seu acesso ao app não inclui isso.')
          return d.executar(e as z.output<E>, ctx, a)
        },
      }) as unknown as DefinicaoFerramenta,
    )
  }
  const exigir = (ctx: ContextoExec, nome: string, alvo: Alvo) => {
    const meta = metadadosDoCatalogo(nome) ?? defs.find((x) => x.nome === nome)!.meta
    const r = autorizarFerramenta(ctx, meta, alvo, estaNoCatalogo(nome) ? 'ler' : undefined)
    if (!r.permitido) throw new ErroPermissao(nome, r.motivo)
  }
  /** Os que a pessoa do cliente vê, pela regra e pela tarefa de cada um. O id da tarefa que ela não vê não sai. */
  async function documentos(tx: Tx, a: AtorCliente | null, ds: L[]): Promise<L[]> {
    if (!a) return ds
    const tarefas = await tarefasDe(tx, ds)
    return ds.filter((d) => clienteVeDocumento(a, d, tarefas.get(d.tarefa_id))).map((d) => (d.tarefa_id && !tarefaAVista(a, tarefas.get(d.tarefa_id)) ? { ...d, tarefa_id: null } : d))
  }
  /** O documento se quem pede pode vê-lo. Para quem não pode, a resposta é a de um id que não existe. */
  async function ver(tx: Tx, ctx: ContextoExec, a: AtorCliente | null, nome: string, id: string): Promise<{ doc: L; arq: L }> {
    const [doc] = await documentos(tx, a, await tx`select * from documento where id = ${id}`)
    if (!doc || !podeLerDocumento(ctx as never, doc)) throw nao('esse documento')
    if (!a) exigir(ctx, nome, { cliente_id: doc.cliente_id })
    const [arq] = await tx`select * from documento_arquivo where id = ${id}`
    if (!arq) throw new ErroHeild('REGRA_DE_NEGOCIO', 'Esse documento ainda não está no índice de arquivos.')
    return { doc, arq }
  }
  /** Antes de conferido, ou recusado, o conteúdo não sai; o estado sai por `documento.obter`. */
  const exigirDisponivel = (arq: L) => {
    if (arq.estado === 'aguardando_conferencia') throw new ErroHeild('REGRA_DE_NEGOCIO', 'O documento ainda está em conferência. Tente em instantes.')
    if (arq.estado === 'recusado') throw new ErroHeild('REGRA_DE_NEGOCIO', String(arq.motivo_recusa ?? 'O arquivo foi recusado.'))
  }
  const assinar = async (esc: string, chave: string, o2: { nome: string; tipo: string; baixar?: boolean }) => {
    exigirChaveDoEscritorio(chave, esc)
    const u = await b.objetos.assinarGet({ chave, validade_s: VALIDADE.url_s, nome_arquivo: o2.nome, tipo_conteudo: o2.tipo, disposicao: !o2.baixar && abreNaAba(o2.tipo) ? 'inline' : 'attachment' })
    return { url: u.url, expira_em: u.expira_em }
  }
  const miniatura = async (esc: string, arq: L) => (arq.chave_miniatura ? (await assinar(esc, arq.chave_miniatura, { nome: 'miniatura.webp', tipo: 'image/webp' })).url : null)

  /* ---------- Enviar ---------- */

  def({
    nome: 'documento.preparar_envio',
    descricao: 'Abre um envio e devolve a URL pré-assinada (5 minutos) para o navegador mandar o arquivo direto ao armazenamento. Depois, documento.registrar com o envio_id.',
    entrada: z.object({
      nome_arquivo: z.string().trim().min(1).max(200), tipo_conteudo: z.string().max(200), tamanho_bytes: z.number().int().min(1).max(TAMANHO_MAXIMO, 'O arquivo passa de 50 MB.'),
      sha256: z.string().regex(/^[0-9a-f]{64}$/).optional().describe('Se vier, o armazenamento recusa qualquer outro conteúdo.'), cliente_id: Id.nullable().optional(),
    }),
    meta: { nivel: 'executar' },
    executar: async (e, ctx, a) => {
      const cliente_id = a ? a.cliente_id! : (e.cliente_id ?? null)
      if (a && e.cliente_id && e.cliente_id !== a.cliente_id) throw nao('esse cliente')
      const dispositivo_id = dispositivoDe(ctx)
      if (dispositivo_id && !(cliente_id && e.sha256)) throw new ErroHeild('ENTRADA_INVALIDA', 'A extensão manda o cliente e o SHA-256 do arquivo.', cliente_id ? 'sha256' : 'cliente_id')
      if (!a) exigir(ctx, 'documento.preparar_envio', { cliente_id })
      const nome = nomeSeguro(e.nome_arquivo)
      const tipo = tipoAceito(nome, e.tipo_conteudo)
      if (!tipo) throw new ErroHeild('ENTRADA_INVALIDA', 'Esse tipo de arquivo não é aceito. Envie PDF, imagem, XML, OFX, CSV, planilha, texto, Word ou zip.', 'tipo_conteudo')
      const id = `en${randomUUID().replaceAll('-', '')}`
      const chave = chaveDoObjeto('processamento', ctx.escritorio_id, `${id}/${randomUUID()}`)
      const envio = await b.objetos.assinarPut({ chave, tipo_conteudo: tipo, tamanho: e.tamanho_bytes, sha256: e.sha256, uma_vez: true, validade_s: VALIDADE.url_s })
      const automatico = porAutomacao(ctx)
      let suspeita: Suspeita | null = null
      await em(ctx, async (tx) => {
        // O hash declarado adianta a resposta; quem decide é o que o worker calcula sobre os bytes.
        suspeita = e.sha256 ? await anexoSemProva(tx, e.sha256) : null
        if (suspeita && automatico) throw new ErroHeild('REGRA_DE_NEGOCIO', RECUSA_SEM_PROVA)
        if (cliente_id && !(await tx`select 1 from cliente where id = ${cliente_id} and arquivado_em is null`).length) throw nao('esse cliente')
        // Sem armazenamento principal, a cópia daqui é o único exemplar e não vence: tem teto.
        const [g] = await tx`select exists (select 1 from raiz_armazenamento r join conexao_armazenamento c on c.escritorio_id = r.escritorio_id and c.id = r.conexao_id where c.principal and c.situacao = 'ativa' and r.situacao = 'ativa') as ligado,
          count(*)::int as arquivos, coalesce(sum(d.tamanho_bytes), 0)::bigint as bytes from documento_arquivo a join documento d on d.escritorio_id = a.escritorio_id and d.id = a.id where a.gravacao in ('pendente', 'falhou') and a.estado <> 'recusado'`
        if (!g!.ligado && (Number(g!.arquivos) >= TETO_SEM_ARMAZENAMENTO.arquivos || Number(g!.bytes) + e.tamanho_bytes > TETO_SEM_ARMAZENAMENTO.bytes))
          throw new ErroHeild('REGRA_DE_NEGOCIO', a ? 'O escritório ainda não consegue receber mais arquivos por aqui. Fale com ele pela conversa.' : 'O armazenamento do escritório não está ligado, e já há arquivos demais esperando. Ligue em Configurações, Armazenamento.')
        // Teto de envios abertos por pessoa: URL assinada não vira depósito.
        const [n] = await tx`select count(*)::int as n from envio_arquivo where pedido_por = ${quemFez(ctx as never)} and documento_id is null and expira_em > now()`
        if (Number(n!.n) >= 60) throw new ErroHeild('LIMITE_TAXA', 'Há envios demais em aberto. Registre os que já subiram ou espere 5 minutos.')
        await tx`insert into envio_arquivo ${tx({ escritorio_id: ctx.escritorio_id, id, cliente_id, nome_arquivo: nome, tipo_conteudo: tipo, tamanho_bytes: e.tamanho_bytes, sha256_declarado: e.sha256 ?? null, chave, origem: a ? 'app_cliente' : dispositivo_id ? 'extensao' : 'equipe', dispositivo_id, automatico, suspeita_mensagem_id: suspeita?.mensagem_id ?? null, pedido_por: quemFez(ctx as never), expira_em: envio.expira_em })}`
      })
      return ok({ envio_id: id, metodo: envio.metodo, url: envio.url, cabecalhos: envio.cabecalhos, expira_em: envio.expira_em, ...(suspeita && !a ? { aviso: avisoSemProva(suspeita) } : {}) })
    },
  })

  /* ---------- Abrir ---------- */

  /** O que é desta pessoa no registro de entrega: o login dela ou, na demonstração sem login, o nome. O que outra pessoa da empresa abriu não vai. */
  const minhas = (tx: Tx, a: AtorCliente) => (a.login_id ? tx`and r.extras ->> 'login_id' = ${a.login_id}` : tx`and r.extras ->> 'login_id' is null and r.extras ->> 'nome' = ${a.nome}`)
  type MinhaEntrega = { visto: string | null; baixado: string | null; confirmado: string | null }
  type MinhaCiencia = { situacao: 'aguardando' | 'declarada' | 'recusada'; pedida_em: string | null; prazo: string | null; respondida_em: string | null; motivo: string | null }
  type DoCliente = { minha_entrega: MinhaEntrega; ciencia: MinhaCiencia | null }
  /**
   * Quando ela viu, baixou e confirmou cada documento, e o que respondeu à ciência que o escritório pediu, no
   * conteúdo de agora: a versão que mudou volta a ser nova. A recusa vale para o pedido que ela respondeu.
   */
  async function doCliente(tx: Tx, a: AtorCliente, ds: L[]): Promise<Map<string, DoCliente>> {
    const ls = ds.length
      ? await tx`select r.documento_id as id, max(r.em) filter (where r.acao = 'visto') as visto, max(r.em) filter (where r.acao = 'baixado') as baixado, max(r.em) filter (where r.acao = 'confirmado') as confirmado,
          max(r.em) filter (where r.extras ->> 'ciencia' = 'true') as declarada, max(r.em) filter (where r.acao = 'ciencia_recusada') as recusada, (array_agg(r.extras ->> 'motivo' order by r.em desc) filter (where r.acao = 'ciencia_recusada'))[1] as motivo
          from registro_entrega r join documento d on d.escritorio_id = r.escritorio_id and d.id = r.documento_id and d.hash_sha256 = r.hash_no_momento where r.documento_id = any(${ds.map((d) => String(d.id))}) ${minhas(tx, a)} group by r.documento_id`
      : []
    const por = new Map(ls.map((l) => [String(l.id), l]))
    return new Map(ds.map((d) => {
      const l = por.get(String(d.id))
      const pedida = d.extras?.ciencia_pedida as { em: string; prazo: string | null } | undefined
      const recusou = Boolean(pedida && l?.recusada && new Date(l.recusada) >= new Date(pedida.em))
      const situacao = l?.declarada ? 'declarada' : recusou ? 'recusada' : 'aguardando'
      return [String(d.id), {
        minha_entrega: { visto: iso(l?.visto), baixado: iso(l?.baixado), confirmado: iso(l?.confirmado) },
        ciencia: pedida || l?.declarada ? { situacao, pedida_em: pedida?.em ?? null, prazo: pedida?.prazo ?? null, respondida_em: iso(l?.declarada ?? (recusou ? l?.recusada : null)), motivo: situacao === 'recusada' ? l!.motivo : null } : null,
      }]
    }))
  }
  /** O que ainda espera a ciência desta pessoa: a mesma conta de `doCliente`, no SQL, para a página vir cheia. */
  const esperaCiencia = (tx: Tx, a: AtorCliente) => tx`and d.extras -> 'ciencia_pedida' ->> 'em' is not null and not exists (select 1 from registro_entrega r where r.escritorio_id = d.escritorio_id and r.documento_id = d.id and r.hash_no_momento = d.hash_sha256 ${minhas(tx, a)}
    and (r.extras ->> 'ciencia' = 'true' or (r.acao = 'ciencia_recusada' and r.em >= (d.extras -> 'ciencia_pedida' ->> 'em')::timestamptz)))`

  /** O cliente abriu ou baixou: fica quem, quando e com qual hash, no registro de entrega e na cadeia. */
  async function anotarEntrega(tx: Tx, ctx: ContextoExec, a: AtorCliente, doc: L, baixou: boolean) {
    const acao = baixou ? 'baixado' : 'visto'
    const [login] = a.login_id ? await tx`select pessoa_id from login_cliente where id = ${a.login_id}` : []
    await tx`insert into registro_entrega ${tx({ escritorio_id: ctx.escritorio_id, id: `re${randomUUID().replaceAll('-', '')}`, documento_id: doc.id, pessoa_id: login?.pessoa_id ?? null, acao, em: new Date().toISOString(), hash_no_momento: doc.hash_sha256, extras: tx.json({ nome: a.nome, login_id: a.login_id ?? null }) })}`
    await b.eventos.gravar(tx, ctx, { nome: 'documento.registrar_entrega', ferramenta: 'documento.obter_link', nivel: 'executar', resultado: 'ok', setor: setorDoDocumento(doc), texto: `${a.nome} ${baixou ? 'baixou' : 'abriu'} ${nomeNaTrilha(doc)}`, cliente_id: doc.cliente_id, resultado_ref: doc.id, argumentos_resumo: { acao, hash: doc.hash_sha256 } })
  }

  def({
    nome: 'documento.obter_link',
    descricao: 'URL de 5 minutos para abrir ou baixar o documento. Sem cópia recente, busca o original no armazenamento do escritório (pode responder em_execucao: chame de novo). Anota a entrega quando é o cliente que abre. Se a versão nova ainda espera a leitura e não há cópia da anterior, o cliente recebe `sendo_atualizado: true`, sem URL.',
    entrada: z.object({ documento_id: Id, baixar: z.boolean().default(false) }),
    executar: async (e, ctx, a) => {
      const inicio = Date.now()
      let x = await em(ctx, (tx) => ver(tx, ctx, a, 'documento.obter_link', e.documento_id))
      exigirDisponivel(x.arq)
      // O conteúdo que ninguém leu pode ser um holerite: integrante e assistente de fora esperam a leitura.
      if (naoLido(x.doc) && porAutomacao(ctx as never)) throw new ErroHeild('REGRA_DE_NEGOCIO', x.doc.extras.leitura === 'pendente' ? 'O documento ainda não foi lido. Tente em instantes.' : 'O leitor não leu esse arquivo. Uma pessoa precisa abrir e dizer o tipo dele, em Documentos.')
      // Nem erro nem a versão nova por engano: o cliente espera a leitura, e a equipe fica sabendo.
      const atualizando = async () => {
        await em(ctx, (tx) => avisarSemCopia(tx, x.doc))
        return ok({ sendo_atualizado: true, mensagem: 'Este documento está sendo atualizado pelo escritório.', nome_arquivo: x.doc.nome_arquivo })
      }
      if (a && sendoAtualizado(x.doc, x.arq)) return atualizando()
      let chave = copiaValida(x.arq)
      if (!chave) {
        const fora = async (arq: L) =>
          new ErroHeild('ORIGEM_INDISPONIVEL', arq.bytes_ausentes_desde ? 'O arquivo não está mais na pasta do escritório.' : 'O servidor do escritório está desligado; tente mais tarde.', null, { miniatura: await miniatura(ctx.escritorio_id, arq), tem_texto: Boolean(arq.chave_texto) })
        if (!x.arq.raiz_id || !x.arq.id_externo) throw await fora(x.arq)
        await em(ctx, (tx) => pedir(b, tx, F.buscarOrigem, { escritorio_id: ctx.escritorio_id, documento_id: x.doc.id, para: 'entrega' }, { singleton: x.doc.id, prioridade: 40 }))
        while (!chave && Date.now() - inicio < espera_ms) {
          await new Promise((r) => setTimeout(r, 150))
          x = await em(ctx, (tx) => ver(tx, ctx, a, 'documento.obter_link', e.documento_id))
          chave = copiaValida(x.arq)
          if (!chave && x.arq.busca_erro_em && new Date(x.arq.busca_erro_em).getTime() >= inicio - 1000) {
            if (a && sendoAtualizado(x.doc, x.arq)) return atualizando()
            throw await fora(x.arq)
          }
        }
        if (!chave) return { resultado: 'em_execucao', execucao_id: `busca:${x.doc.id}`, estado: 'buscando_no_escritorio' }
      }
      const link = await assinar(ctx.escritorio_id, chave, { nome: x.doc.nome_arquivo, tipo: x.doc.mime, baixar: e.baixar })
      await em(ctx, async (tx) => {
        // Confere de novo na hora de entregar: a visibilidade pode ter mudado enquanto a busca corria.
        const v = await ver(tx, ctx, a, 'documento.obter_link', e.documento_id)
        exigirDisponivel(v.arq)
        if (a) await anotarEntrega(tx, ctx, a, v.doc, e.baixar)
      })
      return ok({ ...link, nome_arquivo: x.doc.nome_arquivo, tipo_conteudo: x.doc.mime, tamanho_bytes: Number(x.doc.tamanho_bytes), sha256: x.doc.hash_sha256 })
    },
  })

  def({
    nome: 'documento.obter',
    descricao: 'O documento com o que o leitor achou (campos, extrato), a miniatura e, para a equipe, onde ele está. `texto: true` traz o texto lido, em partes.',
    entrada: z.object({ documento_id: Id, texto: z.boolean().default(false), a_partir_de: z.number().int().min(0).max(5_000_000).default(0) }),
    executar: async (e, ctx, a) => {
      const { doc, arq, suspeita, dele } = await em(ctx, async (tx) => {
        const v = await ver(tx, ctx, a, 'documento.obter', e.documento_id)
        // O cliente não sabe dos e-mails do escritório; e, confirmado o remetente, o aviso some.
        const [m] = !a && v.arq.suspeita_mensagem_id ? await tx`select id as mensagem_id, conversa_id, extras from mensagem where id = ${v.arq.suspeita_mensagem_id}` : []
        return { ...v, suspeita: m && semProva(m.extras) ? (m as unknown as Suspeita) : null, dele: a ? (await doCliente(tx, a, [v.doc])).get(String(v.doc.id)) : null }
      })
      const l = arq.leitura as L | null
      let texto: { trecho: string; proximo: number | null } | null = null
      if (e.texto && arq.chave_texto) {
        exigirChaveDoEscritorio(arq.chave_texto, ctx.escritorio_id)
        const t = Buffer.from((await b.objetos.ler(arq.chave_texto, 20_000_000)) ?? new Uint8Array()).toString('utf8')
        texto = { trecho: t.slice(e.a_partir_de, e.a_partir_de + 20_000), proximo: t.length > e.a_partir_de + 20_000 ? e.a_partir_de + 20_000 : null }
      }
      return ok({
        ...compacto(doc, arq, a), ...dele, motivo_recusa: arq.motivo_recusa ?? null, leitura: arq.leitura_estado, ...situacaoDaLeitura(arq), paginas: l?.paginas ?? null, campos: l?.campos ?? null, avisos: a ? [] : (l?.avisos ?? []),
        extrato: l?.extrato ? { ...l.extrato, lancamentos: l.extrato.lancamentos.slice(0, 500), total_lancamentos: l.extrato.lancamentos.length, a_conferir: l.extrato.lancamentos.filter((x: L) => x.conferir).length } : null,
        miniatura: await miniatura(ctx.escritorio_id, arq), ...(e.texto ? { texto } : {}),
        ...(suspeita ? { aviso: avisoSemProva(suspeita) } : {}),
        ...(a ? {} : { metadados: doc.metadados, espera: arq.conferencia === 'captura' ? [...(arq.conferencia_detalhe?.espera ?? []), ...(arq.conferencia_detalhe?.cnpj_de_outro ? ['cnpj_de_outro'] : [])] : [], origem: { caminho: arq.caminho_origem, raiz_id: arq.raiz_id, gravacao: arq.gravacao, gravacao_erro: arq.gravacao_erro }, visibilidade: { forcada: arq.visibilidade_forcada, motivo: arq.visibilidade_motivo } }),
      })
    },
  })

  /** Por que o texto ainda não veio: o serviço está fora (tenta de novo sozinho) ou o problema é deste arquivo. */
  const situacaoDaLeitura = (arq: L) => {
    const adiada = arq.leitura_estado === 'pendente' && Number(arq.leitura_adiada) > 0
    const indisponivel = adiada || (arq.leitura_estado === 'falhou' && arq.leitura?.indisponivel === true)
    const erro = arq.leitura_estado === 'falhou' ? (arq.leitura?.erro ?? (arq.busca_erro ? 'O arquivo não pôde ser buscado na pasta do escritório.' : 'O arquivo não pôde ser lido.')) : null
    return { leitura_indisponivel: indisponivel, leitura_erro: adiada ? 'O serviço de leitura está fora do ar. A leitura será tentada de novo.' : erro }
  }

  const compacto = (d: L, arq: L | null, a: AtorCliente | null) => ({
    id: d.id, cliente_id: d.cliente_id, tipo: d.tipo, competencia: d.competencia, nome_arquivo: d.nome_arquivo, mime: d.mime, tamanho_bytes: Number(d.tamanho_bytes), versao: d.versao, criado_em: iso(d.criado_em), area: d.extras?.area ?? null, tarefa_id: d.tarefa_id,
    estado: arq?.estado ?? 'disponivel', sem_arquivo_desde: iso(arq?.bytes_ausentes_desde), pagamento_informado: d.extras?.pagamento_informado ?? null, enviado_pelo_cliente: d.origem === 'upload_cliente_app', sendo_atualizado: Boolean(arq && sendoAtualizado(d, arq)),
    ...(a ? {} : { pasta: arq?.pasta ?? null, visivel_ao_cliente: d.visivel_ao_cliente, conferencia: arq?.conferencia ?? null, triar: d.extras?.triar ?? false, nao_lido: naoLido(d), tipo_a_confirmar: !naoLido(d) && tipoIncerto(d), versao_nova: d.extras?.versao_nova ?? null, tipo_sugerido: d.extras?.tipo_sugerido ?? null, pasta_sugerida: d.extras?.pasta_sugerida ?? null, ...(d.extras && 'cliente_sugerido' in d.extras ? { cliente_sugerido: d.extras.cliente_sugerido, sugestao_motivo: d.extras.sugestao_motivo ?? null } : {}), sugerido_por: d.extras?.sugerido_por ?? null, igual_a: d.extras?.igual_a ?? null, arquivado_em: iso(d.arquivado_em) }),
  })

  const Filtros = z.object({ tipo: TipoDocumentoEsquema.optional(), competencia: Competencia.optional(), busca: z.string().trim().min(2).max(200).optional(), tarefa_id: Id.optional(), cursor: Cursor, limite: Limite })
  async function listar(ctx: ContextoExec, a: AtorCliente | null, nome: string, e: z.output<typeof Filtros> & { ciencia?: 'aguardando'; cliente_id?: string; conferencia?: string; arquivados?: boolean }) {
    const filtro = assinatura(nome, e)
    const depois = decodificar(e.cursor, filtro)
    const comp = e.competencia ? competenciaIso(e.competencia)! : null
    const [ls, dele] = await em(ctx, async (tx) => {
      // O filtro pela tarefa que ela não vê não acha nada: nem o arquivo que ela mesma mandou diz a que foi ligado.
      if (a && e.tarefa_id && !tarefaAVista(a, (await tarefasDe(tx, [{ tarefa_id: e.tarefa_id }])).get(e.tarefa_id))) return [[] as L[], null] as const
      const ls = await documentos(tx, a, (await tx`select d.*, to_char(d.criado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as quando, a.estado, a.pasta, a.conferencia, a.bytes_ausentes_desde, a.id_externo, a.chave_entrega, a.entrega_expira_em, a.chave_processamento, a.processamento_expira_em, a.busca_erro, a.gravacao from documento d left join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id
        where true ${a ? recorteDoCliente(tx, a) : recorteDaEquipe(tx, ctx)} ${a || e.arquivados ? tx`` : tx`and d.arquivado_em is null`} ${e.cliente_id ? tx`and d.cliente_id = ${e.cliente_id}` : tx``} ${e.tipo ? tx`and d.tipo = ${e.tipo}` : tx``}
        ${comp ? tx`and d.competencia in (${comp}, ${competenciaDaTela(comp)})` : tx``} ${e.tarefa_id ? tx`and d.tarefa_id = ${e.tarefa_id}` : tx``} ${e.conferencia ? tx`and a.conferencia = ${e.conferencia}` : tx``}
        ${a && e.ciencia ? esperaCiencia(tx, a) : tx``} ${e.busca ? tx`and d.id in (select heild_interno.documentos_com_texto(${e.busca}))` : tx``} ${depois ? tx`and (d.criado_em, d.id) < (${depois[0]}::text::timestamptz, ${depois[1]})` : tx``}
        order by d.criado_em desc, d.id desc limit ${e.limite + 1}`) as unknown as L[])
      return [ls, a ? await doCliente(tx, a, ls) : null] as const
    })
    const { pagina, proxima } = comCursor(ls, e.limite, filtro)
    return ok({ documentos: pagina.map((d) => ({ ...compacto(d, d.estado ? d : null, a), ...dele?.get(String(d.id)) })), ...proxima })
  }
  def({
    nome: 'documento.listar',
    descricao: 'Documentos do escritório por cliente, tipo, competência, tarefa ou busca no nome e no texto lido. `conferencia` traz os que esperam alguém dizer de quem são.',
    entrada: Filtros.extend({ cliente_id: Id.optional(), conferencia: z.enum(['cliente_desconhecido', 'cliente_mudou', 'captura', 'conflito']).optional(), arquivados: z.boolean().optional() }),
    so: 'equipe',
    executar: async (e, ctx) => {
      if (e.cliente_id) exigir(ctx, 'documento.listar', { cliente_id: e.cliente_id })
      return listar(ctx, null, 'documento.listar', e)
    },
  })
  def({ nome: 'documento.listar_no_app', descricao: 'Os documentos que a pessoa do cliente vê: das pastas visíveis, nas áreas dela, e os que ela enviou. `ciencia: aguardando` traz só os que esperam a ciência dela.', entrada: Filtros.extend({ ciencia: z.literal('aguardando').optional() }), so: 'cliente', executar: (e, ctx, a) => listar(ctx, a, 'documento.listar_no_app', e) })

  def({
    nome: 'documento.listar_entregas',
    descricao: 'Quem viu, baixou ou confirmou o documento, quando e com qual hash. Serve de prova da entrega. A pessoa do cliente recebe só o que ela mesma fez.',
    entrada: z.object({ documento_id: Id, cursor: Cursor, limite: Limite }),
    executar: async (e, ctx, a) => {
      const filtro = assinatura('documento.listar_entregas', e)
      const depois = decodificar(e.cursor, filtro)
      const ls = (await em(ctx, async (tx) => {
        const [d] = await documentos(tx, a, await tx`select * from documento where id = ${e.documento_id}`)
        if (!d || !podeLerDocumento(ctx as never, d)) throw nao('esse documento')
        if (!a) exigir(ctx, 'documento.listar_entregas', { cliente_id: d.cliente_id })
        return tx`select r.*, to_char(r.em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as quando from registro_entrega r where r.documento_id = ${e.documento_id} ${a ? minhas(tx, a) : tx``} ${depois ? tx`and (em, id) < (${depois[0]}::text::timestamptz, ${depois[1]})` : tx``} order by em desc, id desc limit ${e.limite + 1}`
      })) as unknown as L[]
      const { pagina, proxima } = comCursor(ls, e.limite, filtro)
      return ok({ entregas: pagina.map((x) => ({ id: x.id, acao: x.acao, em: iso(x.em), pessoa_id: x.pessoa_id, nome: x.extras?.nome ?? null, ciencia: Boolean(x.extras?.ciencia), motivo: x.extras?.motivo ?? null, hash_no_momento: x.hash_no_momento })), ...proxima })
    },
  })

  def({
    nome: 'documento.baixar_mes',
    descricao: 'Zip com os documentos visíveis da competência e um manifesto com o SHA-256 de cada um. Pode responder em_execucao: chame de novo.',
    entrada: z.object({ competencia: Competencia, cliente_id: Id.optional() }),
    executar: async (e, ctx, a) => {
      const inicio = Date.now()
      if (a && e.cliente_id && e.cliente_id !== a.cliente_id) throw nao('esse cliente')
      const cliente_id = a ? a.cliente_id! : e.cliente_id
      if (!cliente_id) throw new ErroHeild('CAMPO_OBRIGATORIO', 'Diga de qual cliente.', 'cliente_id')
      if (!a) exigir(ctx, 'documento.baixar_mes', { cliente_id })
      const comp = competenciaIso(e.competencia)!
      const ler = async (tx: Tx) => {
        const ds = await tx`select d.id, d.hash_sha256 from documento d join documento_arquivo x on x.escritorio_id = d.escritorio_id and x.id = d.id where d.cliente_id = ${cliente_id} and d.competencia in (${comp}, ${competenciaDaTela(comp)}) and x.estado = 'disponivel' and d.visivel_ao_cliente and ${lidoOuSemLeitor(tx)} and d.arquivado_em is null
          ${a ? recorteDoCliente(tx, a) : recorteDaEquipe(tx, ctx)} order by d.id limit ${TETO_PACOTE.documentos + 1}`
        if (!ds.length) throw nao('documentos nesse mês')
        if (ds.length > TETO_PACOTE.documentos) throw new ErroHeild('REGRA_DE_NEGOCIO', 'O mês tem documentos demais para um pacote: baixe por partes.')
        // O id é o conjunto: quem vê outros documentos tem outro pacote.
        const id = `pt${resumo(JSON.stringify([cliente_id, comp, ds.map((d) => [d.id, d.hash_sha256])]))}`
        const [p] = await tx`select * from pacote_documentos where id = ${id}`
        return { id, ids: ds.map((d) => String(d.id)), p: p as L | undefined }
      }
      let x = await em(ctx, async (tx) => {
        const r = await ler(tx)
        const velho = r.p && (r.p.estado === 'falhou' || new Date(r.p.expira_em).getTime() < Date.now() + HORA / 6)
        if (r.p && !velho) return r
        const linha = { escritorio_id: ctx.escritorio_id, id: r.id, cliente_id, competencia: comp, documento_ids: r.ids, estado: 'preparando', erro: null, expira_em: new Date(Date.now() + VALIDADE.pacote).toISOString() }
        await tx`insert into pacote_documentos ${tx(linha)} on conflict (escritorio_id, id) do update set estado = 'preparando', erro = null, expira_em = excluded.expira_em`
        await pedir(b, tx, F.pacote, { escritorio_id: ctx.escritorio_id, pacote_id: r.id }, { prioridade: 30 })
        return { ...r, p: linha as L }
      })
      while (x.p?.estado === 'preparando' && Date.now() - inicio < espera_ms) {
        await new Promise((r) => setTimeout(r, 200))
        const [p] = await em(ctx, (tx) => tx`select * from pacote_documentos where id = ${x.id}`)
        x = { ...x, p }
      }
      if (x.p?.estado === 'falhou') throw new ErroHeild('ORIGEM_INDISPONIVEL', String(x.p.erro))
      if (x.p?.estado !== 'pronto') return { resultado: 'em_execucao', execucao_id: `pacote:${x.id}`, estado: 'montando_o_pacote' }
      const link = await assinar(ctx.escritorio_id, x.p.chave, { nome: `documentos-${comp}.zip`, tipo: 'application/zip', baixar: true })
      if (a) {
        await em(ctx, async (tx) => {
          const agora = new Date().toISOString()
          await tx`insert into registro_entrega (escritorio_id, id, documento_id, acao, em, hash_no_momento, extras) select ${ctx.escritorio_id}, 're' || replace(gen_random_uuid()::text, '-', ''), d.id, 'baixado', ${agora}, d.hash_sha256, ${tx.json({ nome: a.nome, login_id: a.login_id ?? null, pacote: x.id })} from documento d where d.id = any(${x.ids})`
          await b.eventos.gravar(tx, ctx, { nome: 'documento.registrar_entrega', ferramenta: 'documento.baixar_mes', nivel: 'executar', resultado: 'ok', texto: `${a.nome} baixou os documentos de ${competenciaDaTela(comp)}`, cliente_id, resultado_ref: x.id, argumentos_resumo: { competencia: comp, documentos: x.ids.length } })
        })
      }
      return ok({ ...link, documentos: x.ids.length })
    },
  })

  def({
    nome: 'documento.listar_links',
    descricao: 'Os links compartilhados: com quem, até quando, quantos acessos e se já foi revogado.',
    entrada: z.object({ cliente_id: Id.optional(), cursor: Cursor, limite: Limite }),
    executar: async (e, ctx, a) => {
      const cliente_id = a ? a.cliente_id! : e.cliente_id
      if (a && e.cliente_id && e.cliente_id !== a.cliente_id) throw nao('esse cliente')
      if (!cliente_id) throw new ErroHeild('CAMPO_OBRIGATORIO', 'Diga de qual cliente.', 'cliente_id')
      if (!a) exigir(ctx, 'documento.listar_links', { cliente_id })
      const filtro = assinatura('documento.listar_links', e)
      const depois = decodificar(e.cursor, filtro)
      const ls = (await em(ctx, (tx) => tx`select *, to_char(criado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as quando from link_compartilhado where cliente_id = ${cliente_id} ${a && !temArea(a, 'societario') ? tx`and criado_por = ${quemFez(ctx as never)}` : tx``}
        ${depois ? tx`and (criado_em, id) < (${depois[0]}::text::timestamptz, ${depois[1]})` : tx``} order by criado_em desc, id desc limit ${e.limite + 1}`)) as unknown as L[]
      const { pagina, proxima } = comCursor(ls, e.limite, filtro)
      return ok({ links: pagina.map((l) => ({ id: l.id, destinatario_nome: l.destinatario_nome, documentos: l.documento_ids.length, criado_em: iso(l.criado_em), expira_em: iso(l.expira_em), revogado_em: iso(l.revogado_em), acessos: l.acessos, ultimo_acesso_em: iso(l.ultimo_acesso_em) })), ...proxima })
    },
  })

  /* ---------- Pastas, conexão e raio-X ---------- */

  def({
    nome: 'pasta.listar',
    descricao: 'As pastas do cliente (ou da árvore-modelo) com quantos documentos cada uma tem e a marca de visível.',
    entrada: z.object({ cliente_id: Id.optional() }),
    so: 'equipe',
    executar: async (e, ctx) => {
      if (e.cliente_id) exigir(ctx, 'pasta.listar', { cliente_id: e.cliente_id })
      const { marcas, pastas } = await em(ctx, async (tx) => ({
        marcas: await tx`select cliente_id, pasta, visivel, area from pasta_visivel where cliente_id is null ${e.cliente_id ? tx`or cliente_id = ${e.cliente_id}` : tx``} order by pasta limit 2000`,
        pastas: e.cliente_id
          ? await tx`select a.pasta, count(*)::int as documentos, count(*) filter (where d.visivel_ao_cliente)::int as visiveis from documento_arquivo a join documento d on d.escritorio_id = a.escritorio_id and d.id = a.id where d.cliente_id = ${e.cliente_id} and d.arquivado_em is null group by a.pasta order by a.pasta limit 2000`
          : [],
      }))
      return ok({ marcas, pastas })
    },
  })

  const CONFIG = { papel_minimo: 'gestor' as const, tela: 'config.armazenamento' }
  def({
    nome: 'armazenamento.obter',
    descricao: 'As conexões com o armazenamento do escritório, as pastas raiz, quando foram varridas e o que está na fila de gravação.',
    entrada: z.object({}),
    so: 'equipe',
    meta: CONFIG,
    executar: async (_e, ctx) =>
      ok(
        await em(ctx, async (tx) => ({
          conexoes: await tx`select id, tipo, nome, situacao, principal, ultimo_erro, vista_em from conexao_armazenamento order by criado_em, id`,
          raizes: await tx`select id, conexao_id, localizacao, nome, pasta_recebidos, pasta_entregas, situacao, varrida_em from raiz_armazenamento order by criado_em, id`,
          // Falso: o que chega fica aqui até ligarem uma pasta; passou do teto, a Heild para de receber.
          pronto_para_gravar: Boolean((await tx`select 1 from raiz_armazenamento r join conexao_armazenamento c on c.escritorio_id = r.escritorio_id and c.id = r.conexao_id where c.principal and c.situacao = 'ativa' and r.situacao = 'ativa' limit 1`).length),
          teto_sem_armazenamento: TETO_SEM_ARMAZENAMENTO,
          gravacao: (await tx`select count(*) filter (where gravacao = 'pendente')::int as pendentes, count(*) filter (where gravacao = 'falhou')::int as falharam from documento_arquivo where gravacao in ('pendente', 'falhou')`)[0],
        })),
      ),
  })
  def({
    nome: 'raiox.obter',
    descricao: 'O resultado do raio-X: quantos arquivos foram achados, as pastas do primeiro nível sem cliente reconhecido e as ligadas a um cliente só pelo nome ou CNPJ (`a_confirmar`: o cliente não vê nada delas até raiox.decidir).',
    entrada: z.object({ raiz_id: Id }),
    so: 'equipe',
    meta: CONFIG,
    executar: async (e, ctx) =>
      ok(
        await em(ctx, async (tx) => {
          const [r] = await tx`select id, varrida_em from raiz_armazenamento where id = ${e.raiz_id}`
          if (!r) throw nao('essa pasta raiz')
          const [n] = await tx`select count(*)::int as arquivos, count(*) filter (where conferencia is null)::int as com_cliente, count(*) filter (where conferencia is not null)::int as em_conferencia, count(*) filter (where bytes_ausentes_desde is not null)::int as fora_da_pasta from documento_arquivo where raiz_id = ${e.raiz_id}`
          const pastas = await tx`select conferencia_detalhe->>'pasta' as pasta, count(*)::int as arquivos from documento_arquivo a join documento d on d.escritorio_id = a.escritorio_id and d.id = a.id where a.raiz_id = ${e.raiz_id} and a.conferencia = 'cliente_desconhecido' and d.arquivado_em is null group by 1 order by 2 desc, 1 limit 500`
          const palpites = await tx`select conferencia_detalhe->>'pasta' as pasta, d.cliente_id, c.nome as cliente, count(*)::int as arquivos from documento_arquivo a join documento d on d.escritorio_id = a.escritorio_id and d.id = a.id join cliente c on c.escritorio_id = d.escritorio_id and c.id = d.cliente_id
            where a.raiz_id = ${e.raiz_id} and not a.dono_confirmado and a.conferencia is null and d.arquivado_em is null and a.conferencia_detalhe ? 'pasta' group by 1, 2, 3 order by 4 desc, 1 limit 500`
          return { raiz_id: r.id, varrida_em: iso(r.varrida_em), ...n, sem_cliente: pastas, a_confirmar: palpites }
        }),
      ),
  })
  def({
    nome: 'raiox.ver_nomes',
    descricao: 'Os nomes dos arquivos de uma pasta sem cliente, para decidir de quem ela é. Não abre nenhum arquivo.',
    entrada: z.object({ raiz_id: Id, pasta: z.string().max(255).nullable() }),
    so: 'equipe',
    executar: async (e, ctx) => {
      const nomes = await em(ctx, async (tx) => {
        await b.eventos.gravar(tx, ctx, { nome: 'raiox.ver_nomes', ferramenta: 'raiox.ver_nomes', nivel: 'ler', resultado: 'ok', texto: 'Viu os nomes dos arquivos de uma pasta sem cliente', resultado_ref: e.raiz_id })
        return tx`select a.caminho_origem as caminho from documento_arquivo a join documento d on d.escritorio_id = a.escritorio_id and d.id = a.id where a.raiz_id = ${e.raiz_id} and (a.conferencia = 'cliente_desconhecido' or not a.dono_confirmado) and a.conferencia_detalhe->>'pasta' is not distinct from ${e.pasta} ${recorteDaEquipe(tx, ctx)} order by a.caminho_origem limit 100`
      })
      return ok({ nomes: nomes.map((n) => n.caminho) })
    },
  })

  /* ---------- Contas ---------- */

  def({
    nome: 'conta_cliente.listar',
    descricao: 'Quem da empresa tem acesso ao app: papel, áreas, situação e se já aceitou o termo.',
    entrada: z.object({ cliente_id: Id }),
    so: 'equipe',
    meta: { modulo: 'plataforma' },
    executar: async (e, ctx) => {
      exigir(ctx, 'conta_cliente.listar', { cliente_id: e.cliente_id })
      const ls = await em(ctx, (tx) => tx`select c.id, c.login_id, c.servico, c.papel_cliente, c.areas, c.situacao, l.nome, l.email, l.situacao as login_situacao, l.termo_aceito_em, (select max(v.expira_em) from convite_cliente v where v.escritorio_id = l.escritorio_id and v.login_id = l.id and v.usado_em is null) as convite_expira_em
        from conta_cliente c join login_cliente l on l.escritorio_id = c.escritorio_id and l.id = c.login_id where c.cliente_id = ${e.cliente_id} order by l.nome, c.servico limit 500`)
      return ok({ contas: ls.map((c) => ({ ...c, situacao: c.login_situacao === 'revogado' ? 'revogada' : c.situacao })) })
    },
  })
  def({
    nome: 'sessao.empresas',
    descricao: 'As empresas em que a pessoa tem conta neste escritório, com as áreas de cada uma.',
    entrada: z.object({}),
    so: 'cliente',
    executar: async (_e, ctx, a) => {
      const ls = await em(ctx, (tx) => (a!.login_id ? tx`select c.cliente_id, e.nome, array(select distinct x from unnest(array_agg(ar)) x order by x) as areas from conta_cliente c join cliente e on e.escritorio_id = c.escritorio_id and e.id = c.cliente_id, unnest(c.areas) ar where c.login_id = ${a!.login_id} and c.situacao = 'ativa' group by c.cliente_id, e.nome order by e.nome` : tx`select id as cliente_id, nome, null::text[] as areas from cliente where id = ${a!.cliente_id!}`))
      return ok({ empresas: ls.map((x) => ({ ...x, ativa: x.cliente_id === a!.cliente_id })) })
    },
  })

  /* ---------- Pendências e pedidos ---------- */

  def({
    nome: 'pendencia.listar',
    descricao: 'O que o escritório espera do cliente, item por item, com a resposta dada e o motivo quando foi devolvida.',
    entrada: z.object({ cliente_id: Id.optional(), abertas: z.boolean().default(true) }),
    executar: async (e, ctx, a) => {
      if (a && e.cliente_id && e.cliente_id !== a.cliente_id) throw nao('esse cliente')
      const cliente_id = a ? a.cliente_id! : e.cliente_id
      if (!cliente_id) throw new ErroHeild('CAMPO_OBRIGATORIO', 'Diga de qual cliente.', 'cliente_id')
      if (!a) exigir(ctx, 'pendencia.listar', { cliente_id })
      const { tarefas, respostas } = await em(ctx, async (tx) => {
        const ts = await tx`select id, titulo, setor_id, status, prazo_interno, prazo_legal, competencia, aguardando_detalhe, extras from tarefa where cliente_id = ${cliente_id} and arquivado_em is null and aguardando_detalhe is not null and aguardando_detalhe->>'orgao' is null and status not in ('concluida', 'cancelada') ${e.abertas ? tx`and status = 'aguardando_cliente'` : tx``} order by coalesce(prazo_interno, prazo_legal) nulls last, id limit 200`
        return { tarefas: ts, respostas: ts.length ? await tx`select * from pendencia_resposta where tarefa_id = any(${ts.map((t) => String(t.id))})` : [] }
      })
      const por = new Map(respostas.map((r) => [String(r.id), r]))
      const itens = tarefas
        .filter((t) => !a || clienteVePedido(a, t))
        .flatMap((t) =>
          ((t.aguardando_detalhe?.itens ?? []) as string[]).map((item) => {
            const r = por.get(idDaPendencia(t.id, item))
            return { tarefa_id: t.id, titulo: t.titulo, setor_id: t.setor_id, competencia: t.competencia, prazo: t.prazo_interno ?? t.prazo_legal ?? null, item, situacao: r?.situacao ?? 'aberta', motivo: r?.devolvida_motivo ?? null, protocolo: r?.protocolo ?? null, respondida_em: iso(r?.respondida_em), documentos: r?.documento_ids ?? [], ...(a ? {} : { informacao: r?.informacao ?? null, justificativa: r?.justificativa ?? null }) }
          }),
        )
      return ok({ itens: e.abertas ? itens.filter((i) => i.situacao === 'aberta' || i.situacao === 'devolvida') : itens })
    },
  })

  const STATUS_PEDIDO: Record<string, string> = { a_fazer: 'em andamento no escritório', em_andamento: 'em andamento no escritório', aguardando_cliente: 'aguardando você', aguardando_terceiro: 'aguardando órgão ou banco', em_revisao: 'em conferência', concluida: 'concluído', cancelada: 'cancelado' }
  def({
    nome: 'pedido.listar',
    areas: ['pedidos'],
    descricao: 'Os pedidos do cliente com a situação em palavras simples, a previsão e os documentos da resposta.',
    entrada: z.object({ cliente_id: Id.optional(), cursor: Cursor, limite: Limite }),
    executar: async (e, ctx, a) => {
      if (a && e.cliente_id && e.cliente_id !== a.cliente_id) throw nao('esse cliente')
      const cliente_id = a ? a.cliente_id! : e.cliente_id
      if (!cliente_id) throw new ErroHeild('CAMPO_OBRIGATORIO', 'Diga de qual cliente.', 'cliente_id')
      if (!a) exigir(ctx, 'pedido.listar', { cliente_id })
      const filtro = assinatura('pedido.listar', e)
      const depois = decodificar(e.cursor, filtro)
      // O setor de cada área é fixo: o recorte vai no SQL para a página vir cheia.
      const setores = a ? [...new Set(Object.values(TIPOS_PEDIDO).map((t) => t.setor))].filter((s) => clienteVeSetor(a, s)) : null
      const { ls, docs } = await em(ctx, async (tx) => {
        const l = await tx`select *, to_char(criado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as quando from tarefa where cliente_id = ${cliente_id} and origem = 'pedido_cliente' and arquivado_em is null ${setores ? tx`and setor_id = any(${setores})` : tx``}
          ${a && !ehSocio(a) ? tx`and coalesce(extras -> 'pedido' ->> 'tipo', '') <> all(${[...PEDIDOS_DO_SOCIO]})` : tx``}
          ${depois ? tx`and (criado_em, id) < (${depois[0]}::text::timestamptz, ${depois[1]})` : tx``} order by criado_em desc, id desc limit ${e.limite + 1}`
        return { ls: l as unknown as L[], docs: l.length ? await documentos(tx, a, (await tx`select * from documento where tarefa_id = any(${l.map((t) => String(t.id))}) and arquivado_em is null order by criado_em limit 1000`) as unknown as L[]) : [] }
      })
      const { pagina, proxima } = comCursor(ls, e.limite, filtro)
      return ok({
        pedidos: pagina.map((t) => ({
          id: t.id, titulo: t.titulo, tipo: t.extras?.pedido?.tipo ?? null, criado_em: iso(t.criado_em), previsao: t.prazo_interno, situacao: STATUS_PEDIDO[t.status] ?? t.status, pode_cancelar: t.status === 'a_fazer',
          documentos: docs.filter((d) => d.tarefa_id === t.id && podeLerDocumento(ctx as never, d)).map((d) => ({ id: d.id, nome_arquivo: d.nome_arquivo, tipo: d.tipo as TipoDocumento, enviado_pelo_cliente: d.origem === 'upload_cliente_app' })),
        })),
        ...proxima,
      })
    },
  })

  return defs
}

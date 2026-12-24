import { descreverDestinatario, DestinatarioZ, falarAoCliente, paraQuemVai, type Destinatario } from './saida-cliente.ts'
import { CategoriaEnvio, modoDeEnvioPara } from './envio.ts'
import './validadores.ts'
import { temChave, temDisfarce, temTexto } from './texto-com-dado.ts'
import { z } from 'zod'
import { contratoRevisar, definirProcedimento, ErroRegra, linhaDaRevisao, type CartaoVisual, type Contrato, type Estado, type Passo, type Procedimento, type ResolverFerramenta, type Tx } from '@heild/processos'
import { comQuemFala } from './identificacao.ts'

/**
 * Fábrica dos procedimentos "ler e escolher" dos setores (B3). O caminho é sempre o mesmo, em código:
 *   ler o documento do cliente → o código extrai as opções (e decide por regra quando dá) →
 *   operário escolhe ENTRE as opções (só quando a regra não resolve) → validadores (opções,
 *   confiança, regras do setor) → aprovação (cartão ou lista do escritório) → efeito → concluir.
 * O modelo nunca inventa valor: escolhe numa lista que o código montou, e o número vem do dado.
 */

export type ValorEscolha = string | number | null
export type Escolha = Record<string, ValorEscolha>

export interface Lido {
  tipo: string
  /** As opções de cada campo da escolha (o validador confere que o modelo ficou nelas). */
  candidatas: Record<string, ValorEscolha[]>
  /** Decisão por regra (sem modelo), quando o documento já diz. */
  regra: { escolha: Escolha; motivo: string } | null
  /** O que o operário recebe além das opções (o texto vai envelopado como dado externo). */
  trecho: string
  /** Dados do sistema que os validadores e o cartão usam (valores, base de respostas...). */
  contexto: Record<string, unknown>
  /** A quem a mensagem vai, quando o documento veio de uma conversa. Nulo é o chat do app; sem o campo, nada vai a ninguém. */
  para?: Destinatario | null
}

export interface DocumentoLido {
  id: string
  tipo: string
  metadados: Record<string, unknown>
  /** O que o documento diz. No tipo `mensagem`, o que o cliente escreveu na conversa: a cópia no documento não decide. */
  texto: string
  /** A mensagem veio sem texto (áudio, figura): o que se leu é só a cópia do documento. */
  so_copia: boolean
  criado_em: Date
  /** O cliente já pode ver este documento, ele não veio do próprio cliente e não há versão mais nova. */
  liberado: boolean
  visivel: boolean
}

/** De onde a mensagem saiu: o CRM lê de novo na hora de enviar (`DoRegistro`). */
export interface RegistroDaMensagem {
  /** `guia`: só o que o documento diz sozinho. `guia_aprovada`: tributo e competência confirmados por uma pessoa no cartão. */
  fonte: 'guia' | 'guia_aprovada'
  valores: Record<string, string>
  guia?: { codigo_receita: string; competencia: string; visivel: boolean }
}

export interface OpcoesEscolha {
  id: string
  versao: number
  nome: string
  setor: string
  operacao: string
  descricao_modelo: string
  tipos_documento: string[]
  contrato: Contrato
  /** Os campos da escolha, em ordem (a decisão comparável é a junção deles). */
  campos: string[]
  /** Onde o efeito grava a decisão no documento (metadados). */
  chave_metadados: string
  ler: (doc: DocumentoLido, memoria: Readonly<Record<string, unknown>>) => Lido
  /** O que vai ao operário: só as opções e o trecho (contexto vazio). */
  recebe: (lido: Lido) => Record<string, unknown>
  validadores: string[]
  aprovacao: {
    ferramenta: string
    /** `por_categoria`: mensagem padronizada ao cliente, no modo que o escritório escolheu (`envio.ts`). */
    exigida: 'sempre' | 'por_regra' | 'por_categoria'
    categoria?: string
    /** Por que a mensagem desta escolha não vale mais (o texto ou o dado mudou depois do cartão), ou nulo. Conferido ao aprovar e ao enviar. */
    ainda_vale?: (tx: Tx, escolha: Escolha, lido: Lido, entrada: { documento_id: string; cliente_id: string }) => Promise<string | null>
    /** O que fazer quando não vale mais, em frase que continua "Recuse este cartão e". */
    refazer?: string
    /** Com a categoria em automático, a escolha que ainda pede o cartão (pelo que o cliente perguntou ou pelo que a resposta diz). */
    cartao_se?: (escolha: Escolha, lido: Lido) => boolean
    /**
     * A mensagem padronizada ao cliente, escrita pelo SISTEMA (modelo do tema). Com conversa ligada ao
     * documento, o efeito a grava na conversa (o CRM envia), com o prefixo de quem fala, salvo com a
     * categoria desligada. `texto` é o do cartão, com o que a pessoa corrigiu nele.
     */
    mensagem_ao_cliente?: (escolha: Escolha, lido: Lido, texto: string) => string
    /** De onde saiu cada valor da mensagem, com ou sem cartão: o CRM lê de novo no documento na hora de enviar. */
    registro?: (tx: Tx, escolha: Escolha, lido: Lido, entrada: { documento_id: string; cliente_id: string }, automatico: boolean) => Promise<RegistroDaMensagem | null>
    resumo: (escolha: Escolha, lido: Lido) => string
    cartoes?: (escolha: Escolha, lido: Lido) => CartaoVisual[]
    /** O texto que vai ao cliente: aparece no cartão e é o único campo que quem aprova corrige. */
    texto?: (escolha: Escolha, lido: Lido) => string
    /** Campos extras que vão nos argumentos aprovados, só para ler. Mudar isto, ou `texto`, pede versão nova. */
    extras?: (escolha: Escolha, lido: Lido) => Record<string, string>
  }
  /**
   * Revisor de risco (Opus) antes do cartão: só nos procedimentos com ato irreversível (enviar ao
   * cliente, transmitir). Recebe o compacto: o resumo, a decisão, as evidências e o trecho.
   */
  revisor?: { evidencias: (escolha: Escolha, lido: Lido) => { rotulo: string; valor: string }[] }
  memoria?: string[]
  orcamento: { centavos: number; tokens: number }
  resolver?: ResolverFerramenta
}

export interface SaidaEscolha {
  documento_id: string
  decisao: Escolha
  origem: 'regra' | 'modelo' | 'pessoa'
}

const ValorZ = z.union([z.string().max(300), z.number(), z.null()])

/** A decisão final (operário, pessoa no cartão "não consegui", ou regra), com a origem. */
export function escolhida(saidas: Readonly<Record<string, any>>, campos: string[]) {
  const op = saidas.escolher
  const pegar = (o: Record<string, unknown>) => Object.fromEntries(campos.map((c) => [c, (o[c] ?? null) as ValorEscolha]))
  if (op && !op.pulado) return { escolha: pegar(op), origem: (op.origem === 'pessoa' ? 'pessoa' : 'modelo') as 'pessoa' | 'modelo', confianca: (op.confianca ?? null) as number | null, motivo: String(op.motivo ?? '') }
  const r = saidas.ler_documento.regra as { escolha: Escolha; motivo: string }
  return { escolha: pegar(r.escolha), origem: 'regra' as const, confianca: null, motivo: r.motivo }
}

/**
 * O documento pode ser anunciado ao cliente? Só o que o escritório liberou para ele, que não veio dele e
 * que não foi trocado por uma versão mais nova. `d` é o documento e `m`, a mensagem que o trouxe.
 */
export const documentoLiberado = (tx: Tx) => tx`(d.visivel_ao_cliente and d.arquivado_em is null and m.direcao is distinct from 'entrada' and d.origem <> 'upload_cliente_app'
  and not exists (select 1 from documento n where n.versao_de = d.id and n.arquivado_em is null))`

/** Tratado, mas a mensagem ao cliente não saiu, e se sabe por quê: dá para conferir de novo. */
const naoSaiu = (registro: unknown) => {
  const e = (registro as { envio?: { enviada?: boolean; motivo?: string } }).envio
  return e?.enviada === false && Boolean(e.motivo)
}

/**
 * O CRM diz por que a mensagem desta conferência não chegou ao cliente, e o documento volta a poder ser
 * conferido; ou nulo, se chegou depois de dada como perdida. Diz se achou a conferência no documento.
 */
export async function marcarConferencia(tx: Tx, c: { documento_id: string; chave: string }, execucao_id: string, motivo: string | null): Promise<boolean> {
  const l = await tx`
    update documento set metadados = jsonb_set(metadados, ${[c.chave, 'envio']}, metadados->${c.chave}->'envio' || ${tx.json({ enviada: motivo === null, motivo })})
    where id = ${c.documento_id} and metadados->${c.chave}->>'execucao_id' = ${execucao_id} and metadados->${c.chave} ? 'envio' returning id`
  return l.length > 0
}

/** A quem vai, no fim do resumo do cartão, e o que vai, inteiro: quem aprova vários de uma vez só lê o resumo. */
export const vaiPara = (p: Destinatario | null | undefined, mensagem?: string) =>
  (p ? ` Vai para ${descreverDestinatario(p)}${p.assunto ? `, no e-mail “${p.assunto}”` : ''}.` : '') + (p !== undefined && mensagem !== undefined ? ` Mensagem: “${mensagem}”.` : '')

export function procedimentoDeEscolha(o: OpcoesEscolha): Procedimento {
  const campos = o.campos
  const TextoZ = z.string().max(2000).refine(temTexto, 'O texto não pode ficar em branco.').refine((v) => !temChave(v), 'O texto tem campo entre chaves sem preencher.').refine((v) => !temDisfarce(v), 'O texto tem caractere que não se vê ou que troca o sentido da leitura.')
  const Args = z.object({ documento_id: z.string(), ...Object.fromEntries(campos.map((c) => [c, ValorZ])), ...(o.aprovacao.texto ? { texto: TextoZ } : {}), extras: z.record(z.string(), z.string().max(2000)).optional(), para: DestinatarioZ.nullish(), mensagem: z.string().optional() }).strict()
  const refazer = o.aprovacao.refazer ?? 'comece de novo'
  const lido = (s: Estado) => s.saidas.ler_documento as Lido
  /** A escolha que está no cartão. Quem aprova não a troca: errada, recusa e começa de novo. */
  const escolhaDe = (args: Record<string, unknown>): Escolha => Object.fromEntries(campos.map((c) => [c, (args[c] ?? null) as ValorEscolha]))
  const def = definirProcedimento(
    {
      id: o.id,
      versao: o.versao,
      nome: o.nome,
      setor: o.setor,
      nivel_maximo: 'executar',
      operacao: o.operacao,
      descricao_modelo: o.descricao_modelo,
      entrada: z.object({ documento_id: z.string().min(1).max(80), cliente_id: z.string().min(1).max(80) }).strict(),
      saida: z.object({ documento_id: z.string(), decisao: z.record(z.string(), ValorZ), origem: z.enum(['regra', 'modelo', 'pessoa']) }).strict(),
      orcamento: o.orcamento,
      memoria: o.memoria,
      cliente: (e) => e.cliente_id,
      passos: [
        {
          tipo: 'deterministico',
          nome: 'ler_documento',
          executar: async (s, { tx }) => {
            const [d] = await tx`select d.id, d.cliente_id, d.tipo, d.criado_em, d.metadados, d.visivel_ao_cliente, m.direcao, m.corpo, m.conversa_id, ${documentoLiberado(tx)} as liberado from documento d left join mensagem m on m.id = d.mensagem_id where d.id = ${s.entrada.documento_id}`
            if (!d) throw new ErroRegra('DOCUMENTO_INEXISTENTE', 'Documento não encontrado.', 'documento_id')
            if (d.cliente_id !== s.entrada.cliente_id) throw new ErroRegra('DOCUMENTO_DE_OUTRO_CLIENTE', 'O documento é de outro cliente.', 'cliente_id')
            if (!o.tipos_documento.includes(d.tipo)) throw new ErroRegra('TIPO_DE_DOCUMENTO', `Este procedimento lê ${o.tipos_documento.join(', ')}, não ${d.tipo}.`, 'documento_id')
            const m = (d.metadados ?? {}) as Record<string, unknown>
            if (m[o.chave_metadados] && !naoSaiu(m[o.chave_metadados])) throw new ErroRegra('JA_FEITO', 'Este documento já foi tratado por este procedimento.')
            // O que o cliente escreveu está na mensagem. O texto do documento é cópia, e não decide sozinho o que se responde numa conversa.
            const corpo = d.tipo === 'mensagem' && d.direcao === 'entrada' ? String(d.corpo ?? '').trim() : ''
            const texto = (corpo || String(m.texto_extraido ?? '')).slice(0, 2000)
            const l = o.ler({ id: d.id, tipo: d.tipo, metadados: m, texto, so_copia: d.tipo === 'mensagem' && d.conversa_id !== null && !corpo, criado_em: new Date(d.criado_em), liberado: d.liberado === true, visivel: d.visivel_ao_cliente === true }, s.memoria)
            return o.aprovacao.mensagem_ao_cliente && d.conversa_id ? { ...l, para: await paraQuemVai(tx, String(d.conversa_id)) } : l
          },
        },
        {
          tipo: 'operario',
          nome: 'escolher',
          contrato: o.contrato,
          pular_se: (s) => lido(s).regra !== null,
          recebe: (s) => o.recebe(lido(s)),
        },
        {
          tipo: 'validar',
          nome: 'conferir',
          validadores: o.validadores,
          dados: (s) => {
            const e = escolhida(s.saidas, campos)
            return { origem: e.origem, confianca: e.confianca, escolha: e.escolha, candidatas: lido(s).candidatas, contexto: lido(s).contexto, cliente_id: s.entrada.cliente_id }
          },
          sobre: 'escolher',
          ao_falhar: 'escalar',
        },
        ...(o.revisor
          ? ([
              {
                tipo: 'operario' as const,
                nome: 'revisar',
                contrato: contratoRevisar,
                // A decisão de uma pessoa (cartão "não consegui") não volta ao revisor.
                pular_se: (s: Estado) => escolhida(s.saidas, campos).origem === 'pessoa',
                recebe: (s: Estado) => {
                  const e = escolhida(s.saidas, campos)
                  return {
                    ato: o.aprovacao.ferramenta,
                    resumo: o.aprovacao.resumo(e.escolha, lido(s)),
                    decisao: e.escolha,
                    evidencias: [{ rotulo: 'Validadores do procedimento', valor: `todos passaram (${o.validadores.join(', ')})` }, ...o.revisor!.evidencias(e.escolha, lido(s))].slice(0, 30),
                    ...(lido(s).trecho ? { trecho: lido(s).trecho } : {}),
                  }
                },
              },
              {
                tipo: 'validar' as const,
                nome: 'conferir_revisao',
                validadores: ['revisao_aprovou'],
                dados: (s: Estado) => ({ revisao: s.saidas.revisar ?? null }),
                sobre: 'revisar',
                ao_falhar: 'escalar' as const,
              },
            ] satisfies Passo[])
          : []),
        {
          tipo: 'aprovacao',
          nome: 'aprovar',
          ferramenta: o.aprovacao.ferramenta,
          exigida: o.aprovacao.exigida,
          ...(o.aprovacao.categoria ? { categoria: o.aprovacao.categoria } : {}),
          // Endereço ou assunto que um integrante escreveu: nada vai para lá sem uma pessoa ver.
          cartao_se: (s) => Boolean(lido(s).para?.a_confirmar || lido(s).para?.assunto_de_integrante) || (o.aprovacao.cartao_se?.(escolhida(s.saidas, campos).escolha, lido(s)) ?? false),
          ainda_vale: async (tx, s, args) => {
            // Para cliente arquivado nenhum cartão sai; quem aprova fica sabendo aqui, e o envio confere de novo.
            const arquivado = o.aprovacao.mensagem_ao_cliente && (await tx`select 1 from cliente where id = ${s.entrada.cliente_id} and arquivado_em is not null`).length > 0
            const mudou = arquivado ? 'O cliente foi arquivado.' : await o.aprovacao.ainda_vale?.(tx, escolhaDe(args), lido(s), s.entrada)
            return mudou ? `${mudou} Recuse este cartão e ${refazer}.` : null
          },
          esquema: Args,
          // O documento e a escolha dizem sobre o que o ato recai: só o texto se corrige.
          editaveis: o.aprovacao.texto ? ['texto'] : [],
          argumentos: (s) => {
            const e = escolhida(s.saidas, campos).escolha
            const texto = o.aprovacao.texto?.(e, lido(s))
            const extras = o.aprovacao.extras?.(e, lido(s))
            const para = lido(s).para
            // O texto que não se corrige também se lê: junto do destinatário ou, no chat do app, sozinho.
            const mensagem = texto === undefined && para !== undefined ? { mensagem: o.aprovacao.mensagem_ao_cliente!(e, lido(s), '') } : {}
            // A execução que leu o documento antes de o cartão dizer a quem vai não tem o campo.
            return { documento_id: s.entrada.documento_id, ...e, ...(texto === undefined ? {} : { texto }), ...(extras ? { extras } : {}), ...(para ? { para: { ...para, ...mensagem } } : para === null ? { para, ...mensagem } : {}) }
          },
          resumo: (s) => {
            const [e, l] = [escolhida(s.saidas, campos).escolha, lido(s)]
            return o.aprovacao.resumo(e, l) + vaiPara(l.para, o.aprovacao.mensagem_ao_cliente?.(e, l, o.aprovacao.texto?.(e, l) ?? '')) + (o.revisor ? linhaDaRevisao(s.saidas.revisar) : '')
          },
          cartoes: o.aprovacao.cartoes ? (s) => o.aprovacao.cartoes!(escolhida(s.saidas, campos).escolha, lido(s)) : undefined,
        },
        {
          tipo: 'efeito',
          nome: 'registrar',
          ferramenta: o.aprovacao.ferramenta,
          aprovacao: 'aprovar',
          executar: async (s, { tx }) => {
            const { argumentos: args, decidido_por, cartao_id } = s.saidas.aprovar as { argumentos: Record<string, unknown>; decidido_por?: string; cartao_id?: string }
            const decisao = escolhaDe(args)
            const mudou = await o.aprovacao.ainda_vale?.(tx, decisao, lido(s), s.entrada)
            if (mudou) throw new ErroRegra('CARTAO_DESATUALIZADO', `${mudou} Nada foi enviado ao cliente: ${refazer}.`)
            const { texto, extras } = args as { texto?: string; extras?: Record<string, string> }
            const origem = escolhida(s.saidas, campos).origem
            // Envio por categoria: o modo que a aprovação aplicou (cartão quando a pessoa aprovou).
            // Relido agora: a categoria desligada enquanto o cartão esperava não envia.
            const agora = o.aprovacao.exigida === 'por_categoria' ? await modoDeEnvioPara(tx, CategoriaEnvio.parse(o.aprovacao.categoria), s.entrada.cliente_id) : null
            const modo = agora === 'desligado' ? 'desligado' : ((s.saidas.aprovar as { modo?: string }).modo ?? 'cartao')
            let enviada = false
            let motivo: string | null = null
            if (o.aprovacao.mensagem_ao_cliente && modo !== 'desligado') {
              const [cv] = await tx`select m.conversa_id, case when m.direcao = 'entrada' then m.id end as motivada_por from documento d join mensagem m on m.id = d.mensagem_id where d.id = ${s.entrada.documento_id}`
              if (cv) {
                const [integ] = await tx`select id, nome_exibido from integrante where setor = ${o.setor} and tipo = 'padrao_setor' and situacao = 'ativo' order by criado_em limit 1`
                const quem = { tipo: 'integrante' as const, nome: String(integ?.nome_exibido ?? o.setor) }
                const corpo = comQuemFala(quem, o.aprovacao.mensagem_ao_cliente(decisao, lido(s), texto ?? ''))
                const [aprovou] = modo === 'cartao' && decidido_por ? await tx`select id as usuario_id, nome from usuario where id = ${decidido_por}` : []
                const registro = await o.aprovacao.registro?.(tx, decisao, lido(s), s.entrada, modo === 'automatico')
                const r = await falarAoCliente(tx, {
                  escritorio_id: s.execucao.escritorio_id, conversa_id: String(cv.conversa_id), quem, autor: { tipo: 'integrante', id: (integ?.id as string | undefined) ?? null }, corpo, cliente_id: s.entrada.cliente_id, aviso: true, ...(aprovou ? { para: (args.para as Destinatario | undefined) ?? null } : {}),
                  extras: { tipo: 'mensagem_padronizada', categoria: o.aprovacao.categoria ?? null, modo, execucao_id: s.execucao.id, ...(cv.motivada_por ? { motivada_por: String(cv.motivada_por) } : {}), conferencia: { documento_id: s.entrada.documento_id, chave: o.chave_metadados }, ...(aprovou ? { aprovada_por: { ...aprovou, cartao_id } } : {}), ...(registro ? { registro: { tipo: 'documento', id: s.entrada.documento_id, ...registro } } : {}) },
                })
                enviada = r.enviada
                if (!r.enviada) motivo = r.motivo
              }
            }
            const envio = o.aprovacao.exigida === 'por_categoria' ? { envio: { categoria: o.aprovacao.categoria, modo, enviada, ...(motivo ? { motivo } : {}) } } : {}
            const registro = { ...decisao, ...(texto === undefined ? {} : { texto }), ...(extras ? { extras } : {}), origem, execucao_id: s.execucao.id, ...envio }
            const linhas = await tx`
              update documento set metadados = coalesce(metadados, '{}'::jsonb) || ${tx.json({ [o.chave_metadados]: registro } as never)}
              where id = ${s.entrada.documento_id} and (not (coalesce(metadados, '{}'::jsonb) ? ${o.chave_metadados}) or (metadados->${o.chave_metadados}->'envio'->>'enviada' = 'false' and metadados->${o.chave_metadados}->'envio'->>'motivo' is not null)) returning id`
            if (!linhas.length) throw new ErroRegra('JA_FEITO', 'O documento foi tratado por outra via enquanto esta execução rodava.')
            const comoEnviou = o.aprovacao.exigida !== 'por_categoria' ? '' : modo === 'desligado' ? '; envio desligado: o aviso fica com a pessoa' : enviada ? `; mensagem na conversa do cliente (${modo})` : motivo ? `; não enviada: ${motivo}` : `; envio ${modo}, sem conversa ligada`
            return { dados: { decisao, origem, ...envio }, texto_evento: `${o.nome}: ${campos.map((c) => `${c}=${decisao[c] ?? '-'}`).join(', ')} (${origem})${comoEnviou}` }
          },
        },
        {
          tipo: 'concluir',
          nome: 'concluir',
          saida: (s): SaidaEscolha => ({ documento_id: s.entrada.documento_id, decisao: s.saidas.registrar.decisao, origem: s.saidas.registrar.origem }),
          acordar: (s) => ({ titulo: `${o.nome}: concluído`, dados: { documento_id: s.entrada.documento_id, origem: s.saidas.registrar.origem } }),
        },
      ],
    },
    o.resolver,
  )
  return def as unknown as Procedimento
}

/** Decisão comparável de uma execução de escolha: os campos juntos, ou `cartao` quando não decidiu. */
export function decisaoDeEscolha(campos: string[]) {
  return (e: { estado: string; saida: Record<string, unknown> | null; erro: { codigo?: string } | null }) => {
    if (e.estado === 'concluida' && e.saida) {
      const d = e.saida.decisao as Escolha
      return campos.map((c) => String(d[c] ?? '-')).join(':')
    }
    if (e.estado === 'aguardando_cartao' || e.erro?.codigo === 'SOMBRA_NAO_DECIDIU') return 'cartao'
    return `${e.estado}:${e.erro?.codigo ?? ''}`
  }
}

// ── extração por código, comum aos setores ──

const Competencia = /^\d{4}-(0[1-9]|1[0-2])$/

/** Competências citadas no texto (mm/aaaa e dd/mm/aaaa), sem futuras, mais recentes primeiro. */
export function competenciasDoTexto(texto: string, max = 6): string[] {
  const achadas = new Set<string>()
  for (const m of texto.matchAll(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g)) achadas.add(`${m[3]}-${m[2]}`)
  for (const m of texto.matchAll(/(?<![\d/])(\d{2})\/(\d{4})(?!\d)/g)) achadas.add(`${m[2]}-${m[1]}`)
  const agora = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 7)
  return [...achadas].filter((c) => Competencia.test(c) && c <= agora).sort().reverse().slice(0, max)
}

/** Datas dd/mm/aaaa do texto, em ISO. */
export function datasDoTexto(texto: string, max = 6): string[] {
  const achadas = new Set<string>()
  for (const m of texto.matchAll(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g)) {
    const iso = `${m[3]}-${m[2]}-${m[1]}`
    if (!Number.isNaN(Date.parse(iso))) achadas.add(iso)
  }
  return [...achadas].sort().slice(0, max)
}

/** Números citados no texto (inteiros e com vírgula decimal), como texto normalizado. */
export function numerosDoTexto(texto: string, max = 8): string[] {
  const achados = new Set<string>()
  // Ignora as partes de datas e de competências (dd/mm/aaaa, mm/aaaa).
  const semDatas = texto.replace(/\b\d{2}\/\d{2}\/\d{4}\b/g, ' ').replace(/(?<![\d/])\d{2}\/\d{4}(?!\d)/g, ' ')
  for (const m of semDatas.matchAll(/(?<![\w.,])(\d{1,6}(?:,\d{1,2})?)(?![\w])/g)) achados.add(m[1]!.replace(',', '.'))
  return [...achados].slice(0, max)
}

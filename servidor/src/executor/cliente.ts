import { alvoDaLinha, canonizar, motivoParaNaoDecidir, podeLerLinha, REGRAS_DE_LEITURA, type CartaoADecidir, type Contexto, type NomeTabela, type Registro } from '@heild/dominio'
import { itemDaTela } from '@heild/crm'
import type { Tx } from '../banco/pg.ts'
import type { BancoServidor } from './banco-servidor.ts'
import { colunasDe } from './colunas.ts'
import { ErroApi } from './erro.ts'

/**
 * A pessoa do cliente só mexe no que é do cliente dela (BE-SYNC). A autorização confere o alvo que o
 * repositório declara; aqui o servidor confere cada linha que a operação ia gravar, como estava e como
 * fica, inclusive as que ela mexe por dentro, e o registro a que a linha se liga (a conversa da mensagem,
 * o lote da conta). Tabela que diz o cliente leva o dela na linha: a ligação só responde pela que não diz
 * (a mensagem). O trabalho interno sobre a empresa dela, que ela não lê, ela também não muda. Vale para
 * qualquer porta e operação, antes de gravar a primeira linha.
 */

type Linha = Registro & Record<string, unknown>

/** Colunas que ligam a linha a um registro que tem cliente. */
const LIGACOES: Record<string, string | Partial<Record<string, string>>> = {
  conversa_id: 'conversa',
  conversa_anterior_id: 'conversa',
  mensagem_id: 'mensagem',
  tarefa_id: 'tarefa',
  tarefa_pai_id: 'tarefa',
  versao_de: { documento: 'documento' },
  documento_id: { registro_entrega: 'documento', bpo_entrega: 'documento' },
  cobranca_id: 'cobranca',
  contrato_id: 'contrato_honorarios',
  lote_id: { bpo_conta: 'bpo_lote' },
  conta_id: { bpo_documento: 'bpo_conta' },
}
/** Linha que existe e não diz de quem é: só o estado de tela, que o app do cliente também guarda. */
const SEM_CLIENTE = new Set<string>(['registro_tela'])

/**
 * O registro como estava é da vista dela? Na tabela que o app do cliente não recebe, a escrita é a que a
 * operação dela faz por dentro (o cartão do lote), e o cartão só muda se a nomeia.
 */
function podeMexer(ctx: Contexto, tabela: NomeTabela, antes: Linha): boolean {
  if (tabela === 'cartao_aprovacao') return motivoParaNaoDecidir(ctx, antes as CartaoADecidir) === null
  return REGRAS_DE_LEITURA[tabela].cliente === 'nunca' || podeLerLinha({ ctx }, tabela, antes)
}
/** O que muda numa tarefa quando a pessoa do cliente responde, conclui ou cancela. Prazo, setor, responsável e título são do escritório. */
const DA_TAREFA = new Set(['status', 'status_desde', 'aguardando_detalhe', 'concluida_em', 'concluida_por_tipo', 'concluida_por_id', 'cancelada_motivo', 'conversa_id', 'extras', 'atualizado_em', 'ordem', 'versao_linha'])
/**
 * Ela conclui e faz andar só o que o escritório espera dela (mandou o documento, deu ciência). Quem começa um pedido é
 * o escritório: o único que a tela começa é o avulso autorizado, só pelo sócio, e o papel do contato ainda não está
 * no banco para conferir aqui. Autorizar vai pela ferramenta do serviço avulso, que confere.
 */
const esperaPorEla = (t: Linha) => t.status === 'aguardando_cliente'

/**
 * A única linha da conversa que a tela do cliente grava sem ser fala: o separador do dia, igual a este e sem mais nada
 * preenchido. Só vale na conversa que nasce no mesmo pedido, um por conversa.
 */
const SEPARADOR = { direcao: 'saida', canal: 'sistema', autor_tipo: 'sistema', corpo: 'Hoje', origem_externa: false, extras: { item: { tipo: 'dia', texto: 'Hoje' } } }
const DA_LINHA = new Set(['id', 'escritorio_id', 'conversa_id', 'ordem', 'criado_em', 'atualizado_em', 'versao_linha'])
const ehSeparador = (m: Linha) => canonizar(Object.fromEntries(Object.entries(m).filter(([c, v]) => !DA_LINHA.has(c) && v != null))) === canonizar(SEPARADOR)

const textoDe = (v: unknown) => (typeof v === 'string' ? v : undefined)
type Anexo = { documento_id: string; nome: string; tipo: string }
/**
 * O item que as telas desenham (`extras.item`) sai daqui, não de quem chama: senão o cliente gravaria uma nota de colega ou um
 * cartão aprovado, com o nome e a hora que quisesse. Dele, só valem o anexo e o áudio; o arquivo que já está nos documentos
 * vai com o nome que tem lá.
 */
export function itemDoCliente(m: Linha, nome: string | null, documentos: Anexo[] = []) {
  const veio = ((m.extras as Linha | null | undefined)?.item ?? null) as Record<string, unknown> | null
  if (veio !== null && (veio.tipo !== 'mensagem' || veio.de !== 'cliente')) throw new ErroApi('NEGADO', { campo: 'mensagem.extras.item', mensagem: 'Pelo app, só se grava a mensagem de quem entrou nele.' })
  const audio = veio?.audio as Record<string, unknown> | undefined
  return itemDaTela({ id: String(m.id), conversa_id: String(m.conversa_id) }, {
    de: 'cliente',
    autor: nome?.split(' ')[0],
    texto: textoDe(m.corpo),
    anexos: documentos.length ? documentos.map(({ nome, tipo }) => ({ nome, tipo })) : Array.isArray(veio?.anexos) ? veio.anexos.map((a: Record<string, unknown> | null) => ({ nome: textoDe(a?.nome) ?? 'arquivo', tipo: textoDe(a?.tipo) ?? '' })) : undefined,
    audio: audio ? { duracao: textoDe(audio.duracao) ?? '', transcricao: textoDe(audio.transcricao) ?? '' } : undefined,
  })
}

/** Recusa a coluna preenchida que não está na lista. O vazio (nulo, falso, lista sem nada) não diz nada, e a tela o manda. */
function soEstas(tabela: string, linha: Record<string, unknown>, lista: Set<string>) {
  const fora = Object.keys(linha).find((c) => !lista.has(c) && linha[c] != null && linha[c] !== false && !(Array.isArray(linha[c]) && !linha[c].length))
  if (fora) throw new ErroApi('NEGADO', { campo: `${tabela}.${fora}`, mensagem: 'Isso quem preenche é o escritório.' })
}
/** Do que o cliente manda na mensagem, valem a conversa, o texto e, em `extras`, o item e os anexos. O resto da lista o servidor escreve por cima. */
const DA_MENSAGEM = new Set([...DA_LINHA, 'direcao', 'canal', 'autor_tipo', 'autor_id', 'autor_nome', 'corpo', 'transcricao', 'origem_externa', 'enviada_em', 'extras'])
const DOS_EXTRAS = new Set(['item', 'anexos', 'autor_nome', 'cliente_id', 'cliente_certo'])
/** Na conversa que nasce dele, valem o setor e o pedido a que ela se liga. O resto da lista o servidor escreve por cima. */
const DA_CONVERSA = new Set(['id', 'escritorio_id', 'cliente_id', 'setor_id', 'tarefa_id', 'pessoa_id', 'pessoa_nome', 'pessoa_nome_cliente', 'status', 'canal_resposta_atual', 'ultima_mensagem_em', 'ordem', 'criado_em', 'atualizado_em', 'versao_linha', 'extras'])

/** Os setores que atendem o cliente: os que o app dele abre (`setoresDas`, em `app/src/cliente/contexto.ts`). Financeiro do escritório e os outros internos, não. */
const ATENDEM_O_CLIENTE = ['fiscal', 'notas', 'contabil', 'dp', 'societario', 'consultor', 'bpo_financeiro', 'gestao_atendimento']
/**
 * Do documento que ele manda, valem o arquivo (nome, tipo, tamanho, competência) e a que ele se liga. Quem enviou, a origem,
 * se está visível, os dados e a ficha o servidor escreve por cima; outra coluna preenchida é recusada.
 */
const DO_DOCUMENTO = new Set(['id', 'escritorio_id', 'cliente_id', 'tipo', 'competencia', 'nome_arquivo', 'mime', 'tamanho_bytes', 'hash_sha256', 'origem', 'enviado_por_tipo', 'enviado_por_id', 'backend_id', 'caminho', 'visivel_ao_cliente', 'versao', 'versao_de', 'tarefa_id', 'mensagem_id', 'metadados', 'extras', 'ordem', 'criado_em', 'atualizado_em', 'versao_linha'])
const QUEM_ENVIOU = ['origem', 'enviado_por_tipo', 'enviado_por_id'] as const

export async function conferirCliente(tx: Tx, bs: BancoServidor, ctx: Contexto, escritas: { tabela: NomeTabela; id: string; linha: Registro | null }[]): Promise<void> {
  if (ctx.ator.tipo !== 'pessoa_cliente') return
  const eu = ctx.ator
  const meu = eu.cliente_id
  const recusar = (tabela: string): never => {
    throw new ErroApi('NEGADO', { campo: tabela, mensagem: 'Este registro não é da sua empresa.' })
  }
  if (!meu) return recusar('cliente_id')
  const colunas = await colunasDe(tx)
  const comSeparador = new Set<unknown>()
  // A data é a do banco, a mesma das mensagens do escritório, e cada linha do pedido fica depois da anterior.
  let ultima = 0
  const agora = async () => {
    const [r] = await tx`select clock_timestamp() as agora`
    ultima = Math.max(new Date(r!.agora as string).getTime(), ultima + 1)
    return new Date(ultima).toISOString()
  }
  const ordens = new Map<unknown, number>()
  const proximaOrdem = async (conversa_id: unknown) => {
    const n = ordens.get(conversa_id) ?? Number((await tx`select coalesce(max(ordem), 0) as n from mensagem where conversa_id = ${conversa_id as string}`)[0]!.n)
    ordens.set(conversa_id, n + 1)
    return n + 1
  }
  const nomeDoLogin = async () => {
    const [p] = eu.pessoa_id ? await tx`select nome from pessoa where id = ${eu.pessoa_id}` : []
    return (p?.nome as string | undefined) ?? null
  }
  const nasce = (t: string, v: unknown) => escritas.find((e) => e.tabela === t && e.id === v)?.linha as Linha | null | undefined
  /** De que cliente é o registro a que a linha se liga. O que nasce no mesmo pedido ainda não está no banco, e passa por esta mesma conferência. A mensagem é do cliente da conversa dela. */
  const dono = async (alvo: string, v: string): Promise<unknown> => {
    if (alvo === 'mensagem') {
      const m = (await tx`select conversa_id from mensagem where id = ${v}`)[0] ?? nasce(alvo, v)
      return m ? dono('conversa', String(m.conversa_id)) : undefined
    }
    return ((await tx`select cliente_id from ${tx(alvo)} where id = ${v}`)[0] ?? nasce(alvo, v))?.cliente_id
  }
  /** O arquivo que a mensagem dele leva é um documento que ele vê, com o nome do cadastro. */
  const documentosDe = async (anexos: unknown) => {
    const l: Anexo[] = []
    for (const a of Array.isArray(anexos) ? (anexos as ({ documento_id?: unknown } | null)[]) : []) {
      const id = textoDe(a?.documento_id)
      const doc = id ? (((await tx`select * from documento where id = ${id}`)[0] ?? nasce('documento', id)) as Linha | undefined) : undefined
      if (!doc || !podeLerLinha({ ctx }, 'documento', doc)) recusar('mensagem.extras.anexos')
      l.push({ documento_id: id!, nome: String(doc!.nome_arquivo), tipo: String(doc!.tipo ?? '') })
    }
    return l
  }
  for (const { tabela, id, linha } of escritas) {
    if (tabela === 'evento') continue
    const antes = bs.antes(tabela, id) as Linha | undefined
    const doCliente = (l: Linha | null | undefined) => (l ? alvoDaLinha(tabela, l).cliente_id : null)
    let dele = false
    for (const l of [antes, linha as Linha | null]) {
      const cliente = doCliente(l)
      if (cliente && cliente !== meu) recusar(tabela)
      if (cliente) dele = true
    }
    // A linha nova diz de quem é, e a que dizia não deixa de dizer.
    const dizCliente = colunas.get(tabela)?.has('cliente_id') || colunas.get(tabela)?.has('titular_cliente_id')
    if (linha && dizCliente && !doCliente(linha as Linha) && (!antes || doCliente(antes))) recusar(tabela)
    for (const [coluna, destino] of Object.entries(LIGACOES)) {
      const alvo = typeof destino === 'string' ? destino : destino[tabela]
      if (!alvo) continue
      const valores = new Set([antes?.[coluna], (linha as Linha | null)?.[coluna]].filter((v): v is string => typeof v === 'string' && !!v))
      // Na linha dele, a ligação que já estava lá não é escolha de quem chama.
      if (dele && antes && canonizar(antes[coluna] ?? null) === canonizar((linha as Linha | null)?.[coluna] ?? null)) continue
      for (const v of valores) {
        if ((await dono(alvo, v)) !== meu) recusar(`${tabela}.${coluna}`)
        dele = true
      }
    }
    if (!dele && !SEM_CLIENTE.has(tabela)) recusar(tabela)
    if (antes && !podeMexer(ctx, tabela, antes)) recusar(tabela)
    // Quem fala é a pessoa do login, e o nome dela sai do cadastro: ninguém escreve por outro, nem como o escritório.
    if (tabela === 'mensagem' && linha && !antes) {
      const m = linha as Linha
      const nasceu = escritas.some((e) => e.tabela === 'conversa' && e.id === m.conversa_id && e.linha && !bs.antes('conversa', e.id))
      if (nasceu && !comSeparador.has(m.conversa_id) && ehSeparador(m)) {
        comSeparador.add(m.conversa_id)
        m.criado_em = m.atualizado_em = await agora()
        m.ordem = await proximaOrdem(m.conversa_id)
      } else {
        if (m.direcao !== 'entrada' || m.autor_tipo !== 'pessoa') throw new ErroApi('NEGADO', { campo: 'mensagem.autor_tipo', mensagem: 'Pelo app, a mensagem é de quem entrou nele.' })
        const extras = (m.extras ?? {}) as Record<string, unknown>
        soEstas('mensagem', m, DA_MENSAGEM)
        soEstas('mensagem.extras', extras, DOS_EXTRAS)
        const anexos = await documentosDe(extras.anexos)
        const item = itemDoCliente(m, await nomeDoLogin(), anexos)
        // A mensagem diz algo no próprio texto. O texto que veio só no item seria perdido: quem o lê é a equipe, pela coluna.
        const texto = textoDe(m.corpo)?.trim()
        const so_no_item = textoDe((extras.item as Linha | null | undefined)?.texto)?.trim()
        if (!texto && (so_no_item || !(item.anexos?.length || item.audio))) throw new ErroApi('CAMPO_OBRIGATORIO', { campo: 'mensagem.corpo', mensagem: 'Escreva a mensagem ou anexe um arquivo.' })
        // O que o áudio diz é o que o app dele ouviu, o mesmo do item: sem áudio, não há o que transcrever.
        if (m.transcricao && m.transcricao !== item.audio?.transcricao) throw new ErroApi('NEGADO', { campo: 'mensagem.transcricao', mensagem: 'Isso quem preenche é o escritório.' })
        Object.assign(m, {
          canal: 'chat_app', autor_id: eu.pessoa_id ?? null, autor_nome: null, origem_externa: true, enviada_em: null,
          transcricao: item.audio?.transcricao || null,
          ordem: await proximaOrdem(m.conversa_id),
          extras: { item, ...(anexos.length ? { anexos: anexos.map(({ documento_id, nome }) => ({ documento_id, nome })) } : {}) },
        })
        m.criado_em = m.atualizado_em = await agora()
      }
    }
    // A conversa que nasce pelo app: quem a atende, o resumo e a ficha são do escritório. Com a primeira mensagem, ela entra na fila; sem nenhuma, espera por ele.
    if (tabela === 'conversa' && linha && !antes) {
      const c = linha as Linha
      soEstas('conversa', c, DA_CONVERSA)
      const [setor] = await tx`select 1 from setor where codigo = ${textoDe(c.setor_id) ?? ''} and codigo = any(${ATENDEM_O_CLIENTE}) and ativo and arquivado_em is null`
      if (!setor) throw new ErroApi('NEGADO', { campo: 'conversa.setor_id', mensagem: 'Este setor não atende pelo app.' })
      const [x] = await tx`select (select nome from cliente where id = ${meu}) as cliente, (select least(min(ordem), 0) - 1 from conversa) as ordem`
      const nome = (await nomeDoLogin()) ?? ''
      const falou = escritas.some((e) => e.tabela === 'mensagem' && e.linha && !bs.antes('mensagem', e.id) && (e.linha as Linha).conversa_id === c.id && (e.linha as Linha).direcao === 'entrada')
      Object.assign(c, {
        pessoa_id: eu.pessoa_id ?? null, pessoa_nome: null, pessoa_nome_cliente: null, status: falou ? 'nova' : 'aguardando_cliente', canal_resposta_atual: 'chat_app', ordem: Number(x!.ordem),
        extras: { pessoa_nome: nome, tela: { cliente: x!.cliente, pessoa: { nome, papel: 'contato', contato: 'app' }, canal: 'app', prazoMin: null, previa: '', janelaAberta: false } },
      })
      c.criado_em = c.atualizado_em = c.ultima_mensagem_em = await agora()
    }
    // Quem mandou o arquivo é quem entrou no app: ele não envia por alguém do escritório, nem troca depois quem enviou.
    if (tabela === 'documento' && linha && antes) for (const c of QUEM_ENVIOU) (linha as Linha)[c] = antes[c]
    if (tabela === 'documento' && linha && !antes) {
      const doc = linha as Linha
      soEstas('documento', doc, DO_DOCUMENTO)
      const { pasta, quando, tamanho } = (doc.extras ?? {}) as Record<string, unknown>
      Object.assign(doc, {
        origem: 'upload_cliente_app', enviado_por_tipo: 'pessoa', enviado_por_id: eu.pessoa_id ?? null, visivel_ao_cliente: true, versao: doc.versao_de ? doc.versao : 1, metadados: null,
        // O caminho é o do armazenamento, e quem guarda o arquivo é o servidor: daqui ele apontaria para o de outra empresa.
        caminho: '',
        extras: { pasta, quando, tamanho, por: `${(await nomeDoLogin()) ?? 'Pessoa'} (cliente)` },
      })
      doc.criado_em = doc.atualizado_em = await agora()
    }
    if (tabela === 'tarefa' && antes?.arquivado_em) throw new ErroApi('NEGADO', { campo: 'tarefa.arquivado_em', mensagem: 'Esta tarefa foi arquivada pelo escritório: escreva na conversa.' })
    if (tabela === 'tarefa' && linha && antes) {
      const fora = Object.keys(linha).find((c) => !DA_TAREFA.has(c) && canonizar(antes[c] ?? null) !== canonizar((linha as Linha)[c] ?? null))
      if (fora) throw new ErroApi('NEGADO', { campo: `tarefa.${fora}`, mensagem: 'Isso quem muda é o escritório: escreva na conversa.' })
    }
    // O aviso de sistema é o que a pessoa não pode apagar (segurança da conta): não nasce do lado do cliente.
    if (tabela === 'notificacao' && linha && (linha as Linha).categoria === 'sistema' && antes?.categoria !== 'sistema') throw new ErroApi('NEGADO', { campo: 'notificacao.categoria', mensagem: 'O aviso de sistema é do escritório.' })
    if (tabela === 'tarefa' && linha && (linha as Linha).status === 'concluida' && antes?.status !== 'concluida' && !(antes && esperaPorEla(antes)))
      throw new ErroApi('NEGADO', { campo: 'tarefa.status', mensagem: 'Só dá para concluir o que o escritório está esperando da sua empresa.' })
    if (tabela === 'tarefa' && linha && antes && (linha as Linha).status === 'em_andamento' && antes.status !== 'em_andamento' && !esperaPorEla(antes))
      throw new ErroApi('NEGADO', { campo: 'tarefa.status', mensagem: 'Isso quem muda é o escritório: escreva na conversa.' })
  }
}

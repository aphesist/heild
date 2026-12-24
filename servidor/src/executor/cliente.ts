import { alvoDaLinha, canonizar, motivoParaNaoDecidir, podeLerLinha, REGRAS_DE_LEITURA, type CartaoADecidir, type Contexto, type NomeTabela, type Registro } from '@heild/dominio'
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
  tarefa_id: 'tarefa',
  tarefa_pai_id: 'tarefa',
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
  // A tabela que só existe no servidor não tem regra de leitura: também não vai ao app dele.
  return (REGRAS_DE_LEITURA[tabela]?.cliente ?? 'nunca') === 'nunca' || podeLerLinha({ ctx }, tabela, antes)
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
/**
 * O item que as telas desenham (`extras.item`) sai daqui, não de quem chama: senão o cliente gravaria uma nota de colega ou um
 * cartão aprovado, com o nome e a hora que quisesse. Dele, só valem o anexo e o áudio.
 */
function itemDoCliente(m: Linha, nome: string | null) {
  const veio = ((m.extras as Linha | null | undefined)?.item ?? null) as Record<string, unknown> | null
  if (veio !== null && (veio.tipo !== 'mensagem' || veio.de !== 'cliente')) throw new ErroApi('NEGADO', { campo: 'mensagem.extras.item', mensagem: 'Pelo app, só se grava a mensagem de quem entrou nele.' })
  const prefixo = `${String(m.conversa_id)}:`
  const audio = veio?.audio as Record<string, unknown> | undefined
  const item = {
    tipo: 'mensagem',
    id: String(m.id).startsWith(prefixo) ? String(m.id).slice(prefixo.length) : String(m.id),
    de: 'cliente',
    autor: nome?.split(' ')[0],
    hora: new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }),
    canal: 'app',
    texto: textoDe(m.corpo),
    anexos: Array.isArray(veio?.anexos) ? veio.anexos.map((a: Record<string, unknown> | null) => ({ nome: textoDe(a?.nome) ?? 'arquivo', tipo: textoDe(a?.tipo) ?? '' })) : undefined,
    audio: audio ? { duracao: textoDe(audio.duracao) ?? '', transcricao: textoDe(audio.transcricao) ?? '' } : undefined,
  }
  return Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined))
}

export async function conferirCliente(tx: Tx, bs: BancoServidor, ctx: Contexto, escritas: { tabela: NomeTabela; id: string; linha: Registro | null }[]): Promise<void> {
  if (ctx.ator.tipo !== 'pessoa_cliente') return
  const meu = ctx.ator.cliente_id
  const recusar = (tabela: string): never => {
    throw new ErroApi('NEGADO', { campo: tabela, mensagem: 'Este registro não é da sua empresa.' })
  }
  if (!meu) return recusar('cliente_id')
  const colunas = await colunasDe(tx)
  const comSeparador = new Set<unknown>()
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
        const [gravado] = await tx`select cliente_id from ${tx(alvo)} where id = ${v}`
        // O que nasce no mesmo pedido (a conversa, com a primeira mensagem dela) ainda não está no banco, e passa por esta mesma conferência.
        const r = gravado ?? (escritas.find((e) => e.tabela === alvo && e.id === v)?.linha as Linha | undefined)
        if (!r || r.cliente_id !== meu) recusar(`${tabela}.${coluna}`)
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
        m.criado_em = m.atualizado_em = new Date().toISOString()
        m.ordem = 1
      } else {
        if (m.direcao !== 'entrada' || m.autor_tipo !== 'pessoa') throw new ErroApi('NEGADO', { campo: 'mensagem.autor_tipo', mensagem: 'Pelo app, a mensagem é de quem entrou nele.' })
        m.autor_id = ctx.ator.pessoa_id ?? null
        const [p] = m.autor_id ? await tx`select nome from pessoa where id = ${m.autor_id as string}` : []
        m.extras = { ...(m.extras as Linha | null | undefined), item: itemDoCliente(m, (p?.nome as string | undefined) ?? null) }
      }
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

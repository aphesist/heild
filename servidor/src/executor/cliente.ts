import { alvoDaLinha, canonizar, motivoParaNaoDecidir, REGRAS_DE_LEITURA, type CartaoADecidir, type Contexto, type NomeTabela, type Registro } from '@heild/dominio'
import { atorCliente, clienteVeDocumento, clienteVePedido, notaDaTransferencia } from '@heild/arquivos'
import type { Tx } from '../banco/pg.ts'
import type { BancoServidor } from './banco-servidor.ts'
import { colunasDe } from './colunas.ts'
import { ErroApi } from './erro.ts'
import { podeLer, projetar, tarefasDoCliente, type Escopo } from './recorte.ts'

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
  documento_id: { registro_entrega: 'documento', bpo_entrega: 'documento', documento_arquivo: 'documento', pendencia_resposta: 'documento', link_compartilhado: 'documento' },
  cobranca_id: 'cobranca',
  contrato_id: 'contrato_honorarios',
  lote_id: { bpo_conta: 'bpo_lote' },
  conta_id: { bpo_documento: 'bpo_conta' },
}
/** Linha que existe e não diz de quem é: só o estado de tela, que o app do cliente também guarda. */
const SEM_CLIENTE = new Set<string>(['registro_tela'])
/**
 * As tabelas em que a tela do cliente grava por uma porta genérica. Só existe na demonstração: com login
 * próprio ele só usa as ferramentas da E2 (`conferirPorta`), que gravam também nas tabelas delas.
 */
const GRAVA = new Set<string>([
  'registro_tela', 'notificacao', 'tarefa', 'conversa', 'mensagem', 'pessoa', 'identidade', 'documento', 'registro_entrega', 'cliente', 'nota_emitida', 'servico_avulso',
  'bpo_lote', 'bpo_conta', 'bpo_alcada', 'bpo_perfil', 'bpo_item_fila', 'bpo_conexao_erp', 'bpo_volume',
])

const objeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/**
 * O navegador regrava a linha que recebeu, já cortada: o que ele não vê fica como estava. `antes` é o do
 * banco, `visto` o que ele recebeu e `novo` o que mandou.
 */
function devolver(antes: unknown, visto: unknown, novo: unknown): unknown {
  if (canonizar(antes ?? null) === canonizar(visto ?? null)) return novo
  if (canonizar(novo ?? null) === canonizar(visto ?? null)) return antes
  if (!objeto(antes) || !objeto(novo)) return novo
  const v = objeto(visto) ? visto : {}
  const r: Record<string, unknown> = { ...novo }
  for (const k of Object.keys(antes)) {
    const x = devolver(antes[k], v[k], novo[k])
    if (x !== undefined) r[k] = x
  }
  return r
}

/**
 * O registro como estava é da vista dela? Na tabela que o app do cliente não recebe, a escrita é a que a
 * operação dela faz por dentro (o cartão do lote), e o cartão só muda se a nomeia.
 */
function podeMexer(e: Escopo, tabela: NomeTabela, antes: Linha): boolean {
  if (tabela === 'cartao_aprovacao') return motivoParaNaoDecidir(e.ctx, antes as CartaoADecidir) === null
  return (REGRAS_DE_LEITURA[tabela]?.cliente ?? 'nunca') === 'nunca' || podeLer(e, tabela, antes)
}
/** O que muda numa tarefa quando a pessoa do cliente responde, conclui ou cancela. Prazo, setor, responsável e título são do escritório. */
const DA_TAREFA = new Set(['status', 'status_desde', 'aguardando_detalhe', 'concluida_em', 'concluida_por_tipo', 'concluida_por_id', 'cancelada_motivo', 'conversa_id', 'extras', 'atualizado_em', 'ordem', 'versao_linha'])
/**
 * Ela conclui e faz andar só o que o escritório espera dela (mandou o documento, deu ciência). Quem começa um pedido é
 * o escritório: o único que ela começa é o do avulso que autoriza no mesmo comando, pela ferramenta do serviço avulso, que confere
 * o sócio.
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

export async function conferirCliente(tx: Tx, bs: BancoServidor, ctx: Contexto, escritas: { tabela: NomeTabela; id: string; linha: Registro | null }[], por: { daE2: boolean; ferramenta: string; linhas: boolean }): Promise<void> {
  if (ctx.ator.tipo !== 'pessoa_cliente') return
  const meu = ctx.ator.cliente_id
  const recusar = (tabela: string): never => {
    throw new ErroApi('NEGADO', { campo: tabela, mensagem: 'Este registro não é da sua empresa.' })
  }
  if (!meu) return recusar('cliente_id')
  const login = atorCliente(ctx)!
  const colunas = await colunasDe(tx)
  const escopo: Escopo = { ctx, ...(await tarefasDoCliente(tx, ctx)) }
  const buscar = async (tabela: string, id: string) => {
    const [gravado] = await tx`select * from ${tx(tabela)} where id = ${id}`
    // O que nasce no mesmo pedido (a conversa, com a primeira mensagem dela) ainda não está no banco, e passa por esta mesma conferência.
    return (gravado ?? escritas.find((e) => e.tabela === tabela && e.id === id)?.linha) as Linha | undefined
  }
  /** O avulso deste pedido, que o sócio aceita neste mesmo comando. */
  const autorizaOAvulso = (tarefa: string) => escritas.some((x) => x.tabela === 'servico_avulso' && (x.linha as Linha | null)?.tarefa_id === tarefa && (x.linha as Linha).situacao === 'aceito' && (bs.antes('servico_avulso', x.id) as Linha | undefined)?.situacao === 'proposto')
  /**
   * A única nota que nasce da sessão do cliente: `conversa.escrever_no_app` avisa a equipe de que o assunto foi transferido. Quem diz que é a
   * ferramenta é o servidor (`daE2`), e a linha tem de ser igual à que o servidor monta das conversas gravadas. Ela não chega ao cliente.
   */
  const ehNotaDaTransferencia = async (m: Linha) => {
    if (!por.daE2 || por.ferramenta !== 'conversa.escrever_no_app' || m.direcao !== 'nota_interna') return false
    const t = ((m.extras as Linha | null | undefined)?.transferida ?? {}) as { de?: unknown; para?: unknown }
    const [cv, de, para] = await Promise.all([m.conversa_id, t.de, t.para].map((id) => (typeof id === 'string' ? buscar('conversa', id) : undefined)))
    if (!cv || !de || !para || cv.cliente_id !== meu || de.cliente_id !== meu) return false
    // Pelo elo que o banco põe na transferência, e que ninguém muda depois: o motivo se perde quando a conversa reabre.
    for (let c: Linha | undefined = para, i = 0; c?.id !== de.id; i++) {
      if (!c?.transferida_de || i > 50) return false
      c = await buscar('conversa', String(c.transferida_de))
    }
    const [setor] = await tx`select nome_exibido from setor where id = ${String(para.setor_id)}`
    const so = (l: Linha) => canonizar(Object.fromEntries(Object.entries(l).filter(([c, v]) => v != null && c !== 'versao_linha')))
    return so(m) === so(notaDaTransferencia(cv, de, para, setor?.nome_exibido, m.criado_em) as Linha)
  }
  const comSeparador = new Set<unknown>()
  for (const { tabela, id, linha } of escritas) {
    if (tabela === 'evento') continue
    const antes = bs.antes(tabela, id) as Linha | undefined
    if (!por.daE2 && !GRAVA.has(tabela) && !(tabela === 'cartao_aprovacao' && escritas.some((x) => x.tabela === 'bpo_lote'))) recusar(tabela)
    // A linha inteira que a tela regravou; na operação, só o `extras`, que ela também monta do que recebeu.
    if (!por.daE2 && antes && linha) {
      const visto = projetar(escopo, tabela, antes)
      if (por.linhas) Object.assign(linha, devolver(antes, visto, linha))
      else if ('extras' in antes) (linha as Linha).extras = devolver(antes.extras, visto.extras, (linha as Linha).extras) as Linha['extras']
    }
    // O aviso que a ferramenta da E2 dá à equipe (o arquivo enviado pelo app tem nome de holerite) não é de cliente nenhum.
    if (por.daE2 && tabela === 'notificacao' && !antes && (linha as Linha | null)?.destinatario_tipo === 'usuario' && (linha as Linha).publicada_por_tipo === 'sistema') continue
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
        const r = await buscar(alvo, v)
        if (!r || r.cliente_id !== meu) return recusar(`${tabela}.${coluna}`)
        if (alvo === 'documento' && !clienteVeDocumento(login, r, r.tarefa_id ? await buscar('tarefa', String(r.tarefa_id)) : null)) recusar(`${tabela}.${coluna}`)
        // Só anexa quem vê a tarefa.
        if (alvo === 'tarefa' && tabela === 'documento' && !clienteVePedido(login, r)) recusar(`${tabela}.${coluna}`)
        dele = true
      }
    }
    // O próprio login não é de uma empresa só: é da pessoa.
    if (!dele && !SEM_CLIENTE.has(tabela) && !(por.daE2 && (tabela as string) === 'login_cliente' && id === login.login_id)) recusar(tabela)
    if (antes && !podeMexer(escopo, tabela, antes)) recusar(tabela)
    // O envio dele vai para a pasta interna do escritório, e ele o vê assim mesmo (`clienteVeDocumento`).
    if (!por.daE2 && tabela === 'documento' && !antes && linha && (linha as Linha).origem !== 'upload_cliente_app') recusar('documento')
    // Quem fala é a pessoa do login, e o nome dela sai do cadastro: ninguém escreve por outro, nem como o escritório.
    if (tabela === 'mensagem' && linha && !antes && !(await ehNotaDaTransferencia(linha as Linha))) {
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
    if (tabela === 'tarefa' && linha && antes && (linha as Linha).status === 'em_andamento' && antes.status !== 'em_andamento' && !esperaPorEla(antes) && !(por.daE2 && autorizaOAvulso(id)))
      throw new ErroApi('NEGADO', { campo: 'tarefa.status', mensagem: 'Isso quem muda é o escritório: escreva na conversa.' })
  }
}

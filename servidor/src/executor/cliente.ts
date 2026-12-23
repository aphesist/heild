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
  return REGRAS_DE_LEITURA[tabela].cliente === 'nunca' || podeLerLinha({ ctx }, tabela, antes)
}
/** Ela conclui só o que o escritório espera dela. */
const esperaPorEla = (t: Linha) => t.status === 'aguardando_cliente'

export async function conferirCliente(tx: Tx, bs: BancoServidor, ctx: Contexto, escritas: { tabela: NomeTabela; id: string; linha: Registro | null }[]): Promise<void> {
  if (ctx.ator.tipo !== 'pessoa_cliente') return
  const meu = ctx.ator.cliente_id
  const recusar = (tabela: string): never => {
    throw new ErroApi('NEGADO', { campo: tabela, mensagem: 'Este registro não é da sua empresa.' })
  }
  if (!meu) return recusar('cliente_id')
  const colunas = await colunasDe(tx)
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
        const [r] = await tx`select cliente_id from ${tx(alvo)} where id = ${v}`
        if (!r || r.cliente_id !== meu) recusar(`${tabela}.${coluna}`)
        dele = true
      }
    }
    if (!dele && !SEM_CLIENTE.has(tabela)) recusar(tabela)
    if (antes && !podeMexer(ctx, tabela, antes)) recusar(tabela)
    if (tabela === 'tarefa' && linha && (linha as Linha).status === 'concluida' && antes?.status !== 'concluida' && !(antes && esperaPorEla(antes)))
      throw new ErroApi('NEGADO', { campo: 'tarefa.status', mensagem: 'Só dá para concluir o que o escritório está esperando da sua empresa.' })
  }
}

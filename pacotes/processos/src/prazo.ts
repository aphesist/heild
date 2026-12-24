import { AsyncLocalStorage } from 'node:async_hooks'
import type { Sql, Tx } from './banco.ts'
import { ErroHeild } from './contexto.ts'

/**
 * O prazo de um pedido. O servidor corta a conexão parada, e a transação cortada continuaria: a pessoa leria um
 * erro e o dado mudaria depois. Por isso ela desiste antes, com tempo de responder.
 *
 * Três regras, para a resposta nunca dizer "nada foi gravado" com algo gravado:
 *  1. a transação lembra que desistiu e não confirma mais, mesmo que alguém no meio engula o erro;
 *  2. o que ficaria para o commit (gatilho adiado) roda antes da última conferência, dentro do prazo;
 *  3. o pedido lembra que uma transação dele já confirmou, e a frase muda.
 */
export interface PrazoDoPedido {
  /** Depois disto, a transação não faz mais consulta: volta tudo e o pedido responde. */
  ate: number
  /** O teto de uma consulta: a que começou no prazo ainda pode levar isto. */
  consulta_ms: number
  /** A resposta já começou (ou a conexão não tem corte, como o SSE): não há o que proteger. */
  livre: () => boolean
  /** Uma transação deste pedido já confirmou uma escrita. */
  gravou?: boolean
  /** Chamado quando uma transação deste pedido confirma uma escrita. */
  aoGravar?: (p: PrazoDoPedido) => void
}
const atual = new AsyncLocalStorage<PrazoDoPedido>()
export const comPrazoDoPedido = (p: PrazoDoPedido, fazer: () => void) => atual.run(p, fazer)
export const prazoDoPedido = () => atual.getStore()

/** O pedido não coube no tempo. A API responde 503. */
export class ErroDePrazo extends ErroHeild {
  constructor() {
    super(
      'SERVICO_INDISPONIVEL',
      atual.getStore()?.gravou
        ? 'Isto demorou mais do que o servidor espera, e só uma parte ficou gravada: confira o que entrou antes de repetir.'
        : 'Isto demorou mais do que o servidor espera, e nada foi gravado: tente de novo.',
    )
  }
}

/** A consulta que o banco interrompeu pelo teto de tempo. */
export const passouDoTeto = (e: unknown) => e instanceof ErroDePrazo || (e as { code?: string } | null)?.code === '57014'

const GRAVOU = 'select pg_current_xact_id_if_assigned() is not null as gravou'
const anotar = (p: PrazoDoPedido, gravou: boolean | undefined) => {
  if (!gravou) return
  p.gravou = true
  p.aoGravar?.(p)
}

/**
 * Uma transação do pedido que o prazo não corta: o registro do que já saiu para fora (o envio ao órgão, o gasto do
 * modelo) tem de ser gravado mesmo atrasado. O pedido lembra que ela gravou.
 */
export async function transacaoSemCorte<T>(sql: Sql, fazer: (tx: Tx) => Promise<T>): Promise<T> {
  const p = atual.getStore()
  if (!p) return (await sql.begin(fazer)) as T
  let gravou: boolean | undefined
  const r = await sql.begin(async (tx) => {
    const r = await fazer(tx)
    gravou = (await tx.unsafe(GRAVOU))[0]!.gravou as boolean
    return r
  })
  anotar(p, gravou)
  return r as T
}

/** Uma transação do pedido, com as três regras. Fora de um pedido (worker, relógio), é a transação de sempre. */
export async function transacaoNoPrazo<T>(sql: Sql, fazer: (tx: Tx) => Promise<T>): Promise<T> {
  const p = atual.getStore()
  if (!p) return (await sql.begin(fazer)) as T
  let desistiu = false
  let gravou: boolean | undefined
  const conferir = (folga = 0) => {
    if (!desistiu && Date.now() > p.ate + folga && !p.livre()) desistiu = true
    if (desistiu) throw new ErroDePrazo()
  }
  const vigiar = (tx: Tx): Tx =>
    new Proxy(tx, {
      apply(alvo, _isto, args) {
        conferir()
        return Reflect.apply(alvo as never, undefined, args)
      },
      get(alvo, nome) {
        const v = Reflect.get(alvo, nome) as unknown
        if (nome === 'unsafe') return (...args: unknown[]) => (conferir(), (v as (...a: unknown[]) => unknown)(...args))
        if (nome === 'savepoint')
          return async (...args: unknown[]) => {
            conferir()
            const dentro = args.pop() as (sp: Tx) => unknown
            try {
              return await (v as (...a: unknown[]) => Promise<unknown>)(...args, (sp: Tx) => dentro(vigiar(sp)))
            } catch (e) {
              // O ponto de retorno salva a transação, mas não o tempo: quem engolir este erro não confirma o resto.
              if (passouDoTeto(e)) desistiu = true
              throw e
            }
          }
        return v
      },
    })
  const r = await sql.begin(async (crua) => {
    const r = await fazer(vigiar(crua))
    conferir()
    // O teto por consulta não vale dentro do COMMIT: o gatilho adiado roda aqui, onde vale.
    const fim = (await crua.unsafe(`set constraints all immediate; ${GRAVOU}`)) as unknown as { gravou: boolean }[][]
    conferir(p.consulta_ms)
    gravou = fim[1]![0]!.gravou
    return r
  })
  anotar(p, gravou)
  return r as T
}

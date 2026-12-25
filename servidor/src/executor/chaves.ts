import { comBanco, nomeDoAtor, registrarEvento, sha256Hex, type Registro } from '@heild/dominio'
import { z } from 'zod'
import { gravarNoEscritorio, type Sql, type Tx } from '../banco/pg.ts'
import type { Sessao } from '../auth/sessao.ts'
import { BancoServidor } from './banco-servidor.ts'
import { gravarEventos } from './cadeia.ts'
import { ErroApi } from './erro.ts'

/** O cabeçalho `Idempotency-Key`: uma chave por comando, dita por quem pede. */
export const ChaveIdempotencia = z.string().min(8).max(200).regex(/^[A-Za-z0-9_.:-]+$/)

export const EntradaEncerrarPedido = z.strictObject({ chave: ChaveIdempotencia })

const ENCERRAR = 'pedidos.encerrar'
/** Quanto o encerramento fica guardado: o prazo da fila da tela. Mais que isso, nenhum pedido ainda está a caminho. */
const ENCERRADO_POR = '7 days'

/**
 * O encerramento é da conta que o pediu, e não da chave: outra conta que use a mesma chave não é afetada nem fica
 * sabendo. A barra não cabe numa `Idempotency-Key`, então nenhum pedido ocupa este lugar.
 */
const encerramentoDe = (s: Sessao, chave: string) => `encerrado/${sha256Hex(JSON.stringify([s.claims.sub, chave]))}`

/** O pedido de uma conta e a pergunta dela por ele passam um de cada vez, até o fim da transação. */
const travar = (tx: Tx, s: Sessao, chave: string) => tx`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([s.claims.escritorio_id, s.claims.sub, chave])}, 0))`

const emAndamento = (e: { code?: string }) => {
  // A primeira tentativa ainda não terminou, e pode gravar: quem repete, ou pergunta, não pode ler uma recusa.
  if (e.code === '55P03') throw new ErroApi('PEDIDO_EM_ANDAMENTO')
  throw e
}

/** Ocupa a chave na transação do pedido. `false`: ela já era de outro pedido, que terminou (a trava e o insert esperam por ele). */
export async function ocuparChave(tx: Tx, s: Sessao, chave: string, ferramenta: string, hash: string): Promise<boolean> {
  const { escritorio_id, sub } = s.claims
  // Numa ida só, mas em comandos separados: o que vem depois da trava enxerga o que a outra transação confirmou.
  const [, encerrado, novo] = await Promise.all([
    travar(tx, s, chave),
    tx`select 1 from idempotencia where escritorio_id = ${escritorio_id} and chave = ${encerramentoDe(s, chave)}`,
    tx`insert into idempotencia (escritorio_id, chave, ferramenta, hash_argumentos, usuario_id)
      values (${escritorio_id}, ${chave}, ${ferramenta}, ${hash}, ${sub}) on conflict do nothing returning chave`,
  ]).catch(emAndamento)
  if (encerrado.length) throw new ErroApi('CHAVE_REUSADA', { campo: 'Idempotency-Key', mensagem: 'Este pedido foi encerrado por quem o fez antes de chegar: nada foi gravado.' })
  return novo.length > 0
}

/**
 * A resposta de um pedido se perdeu, e quem pediu não quer repeti-lo: ele gravou? Se não gravou, fica encerrado na mesma
 * transação, e o pedido que ainda estivesse a caminho é recusado (`CHAVE_REUSADA`). Assim o "não gravou" continua
 * verdade depois. Se ele ainda está gravando, espera; passado o limite, a resposta é "ainda não sei"
 * (`PEDIDO_EM_ANDAMENTO`). A chave de outra conta é, para esta, uma chave que o servidor nunca viu.
 */
export async function encerrarPedido(sql: Sql, s: Sessao, chave: string): Promise<{ gravado: boolean }> {
  const { escritorio_id, sub, sid } = s.claims
  return gravarNoEscritorio(sql, { sub, escritorio_id }, async (tx) => {
    const [, antes] = await Promise.all([travar(tx, s, chave), tx`select status_http from idempotencia where escritorio_id = ${escritorio_id} and chave = ${chave} and usuario_id = ${sub}`]).catch(emAndamento)
    if (antes.length) return { gravado: Number(antes[0].status_http) === 200 }
    const encerrou = await tx`insert into idempotencia (escritorio_id, chave, ferramenta, hash_argumentos, usuario_id)
      values (${escritorio_id}, ${encerramentoDe(s, chave)}, ${ENCERRAR}, 'encerrado', ${sub}) on conflict do nothing returning chave`
    if (!encerrou.length) return { gravado: false }
    await tx`delete from idempotencia where escritorio_id = ${escritorio_id} and ferramenta = ${ENCERRAR} and criado_em < now() - ${ENCERRADO_POR}::interval`
    const bs = new BancoServidor(escritorio_id)
    comBanco(bs, () =>
      bs.transacao((t) =>
        registrarEvento(t, s.ctx, {
          nome: ENCERRAR,
          ferramenta: ENCERRAR,
          texto: `${nomeDoAtor(s.ctx.ator)} encerrou um pedido que ficou sem resposta: ele não tinha gravado, e não grava mais`,
          argumentos_resumo: { chave },
          visivel_na_linha_do_tempo: false,
        }),
      ),
    )
    await gravarEventos(tx, escritorio_id, bs.escritas.flatMap((x) => (x.tabela === 'evento' && x.linha ? [x.linha as Registro] : [])), { sessao_auth_id: sid ?? null, idempotencia_chave: chave })
    return { gravado: false }
  })
}

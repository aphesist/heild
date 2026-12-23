import { createHash, timingSafeEqual } from 'node:crypto'
import { comEscritorio, enfileirar } from '@heild/processos'
import { FILAS_FIN, novoId } from './banco-pedido.ts'
import { emDemonstracao } from './regras.ts'
import { provedores, type AvisoRecebido } from './provedores/index.ts'
import type { Base } from './trabalho.ts'

/**
 * A porta dos avisos do provedor. Confere quem é, guarda o que veio e responde: nada é processado
 * aqui (o provedor tem pressa e repete o aviso que demora). Recusa sempre com a mesma resposta,
 * para o endereço não servir de adivinhação.
 */
export type RespostaWebhook = { status: 200 | 400 | 401 | 413; corpo: { recebido: boolean } }
const nao = (status: 400 | 401 | 413): RespostaWebhook => ({ status, corpo: { recebido: false } })
export const TETO_CORPO = 256 * 1024
const sha = (s: string) => createHash('sha256').update(s).digest()

export async function receberWebhook(b: Pick<Base, 'sql' | 'boss'>, p: { endereco: string; cabecalhos: Record<string, string | string[] | undefined>; corpo: string; tipo: string }): Promise<RespostaWebhook> {
  if (!/^[0-9a-f]{64}$/.test(p.endereco)) return nao(401)
  if (Buffer.byteLength(p.corpo) > TETO_CORPO) return nao(413)
  const [c] = await b.sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return tx`select * from heild_interno.conexao_do_webhook(${p.endereco})`
  })
  // Conexão pausada continua ouvindo: o cliente ainda pode pagar o boleto que já saiu.
  // A desligada também: não emite mais nada, mas o pagamento que ela recebeu ainda pode ser devolvido.
  if (!c) return nao(401)
  // Conexão de teste só existe na demonstração: o aviso dela não baixa cobrança de verdade.
  if (c.ambiente !== 'producao' && !emDemonstracao()) return nao(401)
  const prov = provedores[c.provedor]!
  if (prov.cabecalho_segredo) {
    const veio = p.cabecalhos[prov.cabecalho_segredo]
    if (!c.webhook_segredo_hash || typeof veio !== 'string' || !timingSafeEqual(sha(veio), Buffer.from(c.webhook_segredo_hash, 'hex'))) return nao(401)
  }
  let avisos: AvisoRecebido[]
  try {
    avisos = prov.receber(p.corpo, p.tipo)
  } catch {
    return nao(400)
  }
  if (avisos.length > 200) return nao(413)
  if (avisos.length)
    await comEscritorio(b.sql, c.escritorio_id, async (tx) => {
      for (const a of avisos) {
        // O mesmo aviso de novo não cria outro. A Efí repete o token a cada mudança: por isso reabre.
        const repete = a.id.startsWith('aviso:')
        const [e] = await tx`
          insert into evento_provedor (escritorio_id, id, conexao_id, id_externo, tipo, corpo) values (${c.escritorio_id}, ${novoId('wh')}, ${c.id}, ${a.id}, ${a.tipo.slice(0, 80)}, ${tx.json(a.corpo as never)})
          on conflict (escritorio_id, conexao_id, id_externo) do update set vezes = evento_provedor.vezes + 1, situacao = case when ${repete} then 'recebido' else evento_provedor.situacao end returning id, situacao`
        if (e!.situacao === 'recebido') await enfileirar(b.boss, tx, FILAS_FIN.aviso, { escritorio_id: c.escritorio_id, evento_id: e!.id }, { prioridade: 30 })
      }
    })
  return { status: 200, corpo: { recebido: true } }
}

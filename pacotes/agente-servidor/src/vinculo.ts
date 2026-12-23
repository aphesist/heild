import type { z } from 'zod'
import { hashDoCodigo, normalizarCodigo } from './codigo.ts'
import { ErroAgente, type Portas } from './portas.ts'
import { limpar, PedidoVinculo, VERSAO_PROTOCOLO } from './protocolo.ts'
import { conferirProva, seloDe } from './token.ts'

/**
 * Vínculo: o agente chega sem credencial, com o código de uso único e a chave pública que ele
 * acabou de gerar. Daqui em diante, só a assinatura com a chave privada (que não saiu da
 * máquina) vale.
 */
export async function vincular(portas: Portas, segredo: string, p: z.output<typeof PedidoVinculo>, hostsDeArquivo: string[] = []) {
  const invalido = () => new ErroAgente(401, 'CODIGO_INVALIDO', 'O código não vale (errado, vencido ou já usado). Gere outro na tela de Armazenamento.')
  if (!conferirProva(p.chave_publica, `heild-vinculo:${normalizarCodigo(p.codigo)}:${p.chave_publica}`, p.prova))
    throw new ErroAgente(401, 'PROVA_INVALIDA', 'A assinatura não confere com a chave pública enviada.')
  const hash = hashDoCodigo(segredo, p.codigo)
  // Único passo que atravessa escritórios: a função devolve só a linha deste hash.
  const [c] = await portas.sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return tx`select * from heild_interno.codigo_agente_por_hash(${hash})`
  })
  if (!c || c.usado_em || c.revogado_em || Date.parse(String(c.expira_em)) < Date.now()) throw invalido()
  const escritorio_id = String(c.escritorio_id)
  return portas.noEscritorio({ sub: 'vinculo', escritorio_id }, async (tx) => {
    // A condição no update é o que torna o código de uso único mesmo com dois pedidos juntos.
    const [usado] = await tx`update codigo_agente set usado_em = now(), atualizado_em = now() where id = ${c.id} and usado_em is null and revogado_em is null and expira_em > now() returning extras`
    if (!usado) throw invalido()
    const extras = usado.extras as { nome?: string; canal_atualizacao?: string } | null
    const nome = limpar(extras?.nome ?? p.nome_dispositivo)
    const canal = extras?.canal_atualizacao ?? 'estavel'
    const [d] = await tx`insert into dispositivo_agente (escritorio_id, nome, sistema, arquitetura, versao_agente, chave_publica, pareado_por, canal_atualizacao)
      values (${escritorio_id}, ${nome}, ${p.sistema}, ${p.arquitetura}, ${p.versao_agente}, ${p.chave_publica}, ${String(c.criado_por)}, ${canal}) returning id`
    await tx`update codigo_agente set dispositivo_id = ${d.id} where id = ${c.id}`
    await portas.evento(tx, escritorio_id, { nome: 'agente.vinculado', texto: `O agente do servidor "${nome}" (${p.sistema === 'windows' ? 'Windows' : 'Linux'}) foi vinculado ao escritório`, ref: String(d.id) })
    // O agente grava o selo, os hosts e o canal; o servidor não os troca depois.
    const selo = seloDe(segredo, escritorio_id, String(d.id), p.chave_publica)
    return { dispositivo_id: String(d.id), escritorio_id, nome, selo, hosts_de_arquivo: hostsDeArquivo, canal_atualizacao: canal, protocolo: VERSAO_PROTOCOLO, hora: new Date().toISOString() }
  })
}

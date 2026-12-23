import { EventEmitter } from 'node:events'
import { ErroConector } from '@heild/arquivos/contrato'
import type { Portas, Tx } from './portas.ts'
import { limpar, naPastaPedida } from './protocolo.ts'
import type { Mensagem, ResultadoComando } from './protocolo.ts'

/**
 * A fila de comandos fica no banco: quem pede (o worker que vai ler um documento, a API que
 * atende um download) pode não ser o processo que segura o canal daquele agente. O emissor só
 * encurta a espera quando é o mesmo processo; o banco é a verdade.
 */
export const avisos = new EventEmitter()
avisos.setMaxListeners(0)

export const ONLINE_ATE_MS = 90_000
const ESPERA_PASSO_MS = 100

export const chaveConexao = (escritorioId: string, dispositivoId: string) => `${escritorioId}/${dispositivoId}`

export async function enfileirarComando(
  portas: Portas,
  alvo: { escritorio_id: string; dispositivo_id: string },
  comando: { tipo: 'buscar' | 'gravar' | 'varrer'; dados: Record<string, unknown>; prazo_ms: number },
): Promise<string> {
  const [c] = await portas.noEscritorio({ sub: 'sistema', escritorio_id: alvo.escritorio_id }, async (tx) => {
    const [d] = await tx`select nome, revogado_em, ultimo_contato_em from dispositivo_agente where id = ${alvo.dispositivo_id}`
    if (!d) throw new ErroConector('ORIGEM_INDISPONIVEL', 'O servidor do escritório não está mais vinculado.')
    exigirDisponivel(d)
    return tx`insert into agente_comando (escritorio_id, dispositivo_id, tipo, dados, expira_em)
      values (${alvo.escritorio_id}, ${alvo.dispositivo_id}, ${comando.tipo}, ${tx.json(comando.dados as never)}, ${new Date(Date.now() + comando.prazo_ms).toISOString()}) returning id`
  })
  avisos.emit(`novo:${chaveConexao(alvo.escritorio_id, alvo.dispositivo_id)}`)
  return String(c.id)
}

export function exigirDisponivel(d: Record<string, unknown>) {
  if (d.revogado_em) throw new ErroConector('CREDENCIAL_RECUSADA', 'O agente do servidor do escritório foi revogado: vincule de novo.')
  const contato = d.ultimo_contato_em ? Date.parse(String(d.ultimo_contato_em)) : 0
  if (Date.now() - contato > ONLINE_ATE_MS) throw new ErroConector('ORIGEM_INDISPONIVEL', 'O servidor do escritório está desligado ou sem rede; tente mais tarde.')
}

/** Pega os comandos pendentes dos dispositivos pedidos (um só processo leva cada um). */
export async function pegarComandos(tx: Tx, dispositivos: string[]): Promise<{ dispositivo_id: string; mensagem: Mensagem }[]> {
  if (!dispositivos.length) return []
  const linhas = await tx`
    update agente_comando set estado = 'entregue', entregue_em = now(), atualizado_em = now()
    where id in (
      select id from agente_comando where dispositivo_id in ${tx(dispositivos)} and estado = 'pendente' and expira_em > now()
      order by criado_em limit 50 for update skip locked)
    returning id, dispositivo_id, tipo, dados, expira_em, criado_em`
  return [...linhas]
    .sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em)))
    .map((c) => ({ dispositivo_id: String(c.dispositivo_id), mensagem: { tipo: 'comando', id: String(c.id), comando: c.tipo as 'buscar', dados: c.dados as Record<string, unknown>, expira_em: String(c.expira_em) } }))
}

/** O canal caiu antes de o agente responder: o que foi entregue e não voltou é entregue de novo. */
export async function devolverEntregues(tx: Tx, dispositivoId: string) {
  await tx`update agente_comando set estado = 'pendente', atualizado_em = now() where dispositivo_id = ${dispositivoId} and estado = 'entregue' and expira_em > now()`
}

function partesDe(caminho: string) {
  const corte = caminho.lastIndexOf('/')
  return { pasta: caminho.slice(0, Math.max(corte, 0)), nome: caminho.slice(corte + 1) }
}

export async function concluirComando(portas: Portas, alvo: { escritorio_id: string; dispositivo_id: string }, comandoId: string, r: ResultadoComando): Promise<boolean> {
  const feito = await portas.noEscritorio({ sub: `agente:${alvo.dispositivo_id}`, escritorio_id: alvo.escritorio_id }, async (tx) => {
    const [c] = await tx`update agente_comando set estado = ${r.ok ? 'concluido' : 'falhou'}, resultado = ${tx.json(r as never)}, concluido_em = now(), atualizado_em = now()
      where id = ${comandoId} and dispositivo_id = ${alvo.dispositivo_id}
        and (estado in ('pendente', 'entregue') or (estado = 'expirado' and tipo in ('gravar', 'buscar') and ${r.ok})) returning id, tipo, dados`
    // Documento de cliente que saiu do servidor do escritório, ou que foi gravado nele, fica na
    // trilha, mesmo que a resposta chegue depois de quem pediu ter desistido. O endereço
    // temporário do envio não vai: ele dá acesso ao arquivo.
    if (c && c.tipo === 'buscar' && r.ok) {
      const { pasta, nome } = partesDe(limpar((c.dados as { chave: string }).chave))
      await portas.evento(tx, alvo.escritorio_id, { nome: 'agente.arquivo.lido', texto: `O agente enviou "${nome}" de "${pasta}" do servidor do escritório`, ref: alvo.dispositivo_id })
    }
    if (c && c.tipo === 'gravar' && r.ok && r.dados?.situacao !== 'ja_existia') {
      // O nome que ficou no disco (com sufixo, se já havia outro com o pedido).
      // O agente não escreve na trilha o caminho que quiser: fora da pasta pedida, vale o pedido.
      const pedida = (c.dados as { chave: string }).chave
      const caminho = limpar(r.dados?.chave && naPastaPedida(pedida, r.dados.chave) ? r.dados.chave : pedida)
      const { pasta, nome } = partesDe(caminho)
      await portas.evento(tx, alvo.escritorio_id, { nome: 'agente.arquivo.gravado', texto: `O agente gravou "${nome}" em "${pasta}" no servidor do escritório`, ref: alvo.dispositivo_id })
    }
    return Boolean(c)
  })
  avisos.emit(`fim:${comandoId}`)
  return feito
}

/**
 * Espera o resultado enquanto o sinal de quem pediu não abortar. Sem resposta, o comando expira
 * e a origem conta como indisponível.
 */
export async function aguardarResultado(portas: Portas, escritorioId: string, comandoId: string, sinal: AbortSignal): Promise<ResultadoComando> {
  const claims = { sub: 'sistema', escritorio_id: escritorioId }
  let acordar: (() => void) | null = null
  let chegou = false
  const aviso = () => {
    chegou = true
    acordar?.()
  }
  avisos.on(`fim:${comandoId}`, aviso)
  sinal.addEventListener('abort', aviso)
  try {
    for (;;) {
      const [c] = await portas.noEscritorio(claims, (tx) => tx`select estado, resultado from agente_comando where id = ${comandoId}`)
      if (c && (c.estado === 'concluido' || c.estado === 'falhou')) return c.resultado as ResultadoComando
      if (sinal.aborted) {
        await portas.noEscritorio(claims, (tx) => tx`update agente_comando set estado = 'expirado', atualizado_em = now() where id = ${comandoId} and estado in ('pendente', 'entregue')`)
        throw new ErroConector('ORIGEM_INDISPONIVEL', 'O servidor do escritório não respondeu no prazo; tente mais tarde.')
      }
      if (!chegou)
        await new Promise<void>((r) => {
          const t = setTimeout(r, ESPERA_PASSO_MS)
          acordar = () => {
            clearTimeout(t)
            r()
          }
        })
      chegou = false
    }
  } finally {
    avisos.off(`fim:${comandoId}`, aviso)
    sinal.removeEventListener('abort', aviso)
  }
}

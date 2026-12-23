import { createHash, createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto'
import { ErroAgente, type Portas } from './portas.ts'

/**
 * A credencial é do dispositivo e vale para UM pedido: o agente assina método, caminho, hash do
 * corpo, hora e um número de uso único com a chave que só ele tem. Não há token que se roube e
 * use de novo.
 *
 * O `selo` é a marca do servidor sobre (escritório, dispositivo, chave pública), entregue no
 * vínculo. Com ele, o pedido é conferido por inteiro antes de qualquer consulta ao banco: quem
 * não foi vinculado não faz o banco trabalhar.
 */
export const ESQUEMA = 'Heild-Agente'
export const TOLERANCIA_MS = 5 * 60_000
/** O canal aberto dura isto; depois o agente volta com um pedido novo. */
export const DURACAO_CANAL_MS = 15 * 60_000

export interface Dispositivo {
  escritorio_id: string
  id: string
  nome: string
  canal_vence_em: number
}

export interface Credencial {
  escritorio_id: string
  id: string
  chave_publica: string
  ms: number
  nonce: string
  assinatura: string
}

const jwkDe = (chavePublica: string) => ({ kty: 'OKP', crv: 'Ed25519', x: chavePublica })

export function conferirProva(chavePublica: string, mensagem: string, prova: string): boolean {
  try {
    const chave = createPublicKey({ key: jwkDe(chavePublica), format: 'jwk' })
    return verify(null, Buffer.from(mensagem), chave, Buffer.from(prova, 'base64url'))
  } catch {
    return false
  }
}

export const seloDe = (segredo: string, escritorioId: string, dispositivoId: string, chavePublica: string) =>
  createHmac('sha256', segredo).update(['heild-agente-selo-v1', escritorioId, dispositivoId, chavePublica].join('\n')).digest('base64url')

export const textoAssinado = (metodo: string, caminho: string, corpo: Buffer, c: Pick<Credencial, 'ms' | 'nonce' | 'escritorio_id' | 'id'>) =>
  ['heild-pedido-v1', metodo, caminho, createHash('sha256').update(corpo).digest('hex'), String(c.ms), c.nonce, c.escritorio_id, c.id].join('\n')

const recusar = () => new ErroAgente(401, 'CREDENCIAL_INVALIDA', 'A credencial do dispositivo não vale.')

const CABECALHO = /^Heild-Agente esc=([\w-]{2,160}),id=([\w-]{2,160}),pk=([\w-]{43}),selo=([\w-]{43}),ts=(\d{13}),n=([\w-]{22}),sig=([\w-]{86})$/

/** Só o cabeçalho, o selo e a hora: nada de banco, nada do corpo. */
export function lerCredencial(segredo: string, autorizacao: string | undefined, agora = Date.now()): Credencial {
  const m = CABECALHO.exec(autorizacao ?? '')
  if (!m) throw recusar()
  const [, esc, id, pk, selo, ts, nonce, assinatura] = m as unknown as string[]
  const c = { escritorio_id: Buffer.from(esc!, 'base64url').toString(), id: Buffer.from(id!, 'base64url').toString(), chave_publica: pk!, ms: Number(ts), nonce: nonce!, assinatura: assinatura! }
  const esperado = Buffer.from(seloDe(segredo, c.escritorio_id, c.id, c.chave_publica))
  if (!timingSafeEqual(esperado, Buffer.from(selo!)) || Math.abs(agora - c.ms) > TOLERANCIA_MS) throw recusar()
  return c
}

export function conferirAssinatura(c: Credencial, metodo: string, caminho: string, corpo: Buffer) {
  if (!conferirProva(c.chave_publica, textoAssinado(metodo, caminho, corpo, c), c.assinatura)) throw recusar()
}

/** O que só o banco sabe: se o dispositivo ainda vale e se o número já foi usado. */
export async function autenticarDispositivo(portas: Portas, c: Credencial): Promise<Dispositivo> {
  return portas.noEscritorio({ sub: `agente:${c.id}`, escritorio_id: c.escritorio_id }, async (tx) => {
    const [d] = await tx`select nome, chave_publica, revogado_em from dispositivo_agente where id = ${c.id}`
    if (!d || d.chave_publica !== c.chave_publica) throw recusar()
    if (d.revogado_em) throw new ErroAgente(403, 'DISPOSITIVO_REVOGADO', 'Este dispositivo foi revogado pelo escritório.')
    // A chave primária é o que impede o mesmo pedido de valer duas vezes, em qualquer réplica.
    const [novo] = await tx`insert into agente_nonce (escritorio_id, dispositivo_id, nonce, expira_em)
      values (${c.escritorio_id}, ${c.id}, ${c.nonce}, ${new Date(c.ms + 2 * TOLERANCIA_MS).toISOString()}) on conflict do nothing returning nonce`
    if (!novo) throw recusar()
    if (Math.random() < 0.05) await tx`delete from agente_nonce where dispositivo_id = ${c.id} and expira_em < now()`
    return { escritorio_id: c.escritorio_id, id: c.id, nome: String(d.nome), canal_vence_em: Date.now() + DURACAO_CANAL_MS }
  })
}

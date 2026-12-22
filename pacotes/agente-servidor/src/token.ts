import { createPublicKey, verify } from 'node:crypto'
import { decodeJwt, importJWK, jwtVerify } from 'jose'
import { ErroAgente, type Portas } from './portas.ts'
import { PUBLICO_TOKEN, VALIDADE_TOKEN_S } from './protocolo.ts'

/**
 * A credencial é do dispositivo: o agente assina um JWT curto (EdDSA, 15 min) com a chave que
 * só ele tem. O `esc` do token só diz em que escritório procurar; quem prova é a assinatura
 * conferida contra a chave pública guardada naquele escritório.
 */
export interface Dispositivo {
  escritorio_id: string
  id: string
  nome: string
  /** Quando este token vence (o canal cai e o agente volta com um novo). */
  token_vence_em: number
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

export async function autenticarDispositivo(portas: Portas, autorizacao: string | undefined): Promise<Dispositivo> {
  const recusar = () => new ErroAgente(401, 'TOKEN_INVALIDO', 'O token do dispositivo não vale.')
  if (!autorizacao?.startsWith('Bearer ')) throw recusar()
  const token = autorizacao.slice(7)
  let esc: unknown, sub: unknown
  try {
    ;({ esc, sub } = decodeJwt(token))
  } catch {
    throw recusar()
  }
  if (typeof esc !== 'string' || typeof sub !== 'string' || !esc || !sub || esc.length > 120 || sub.length > 120) throw recusar()
  const [d] = await portas.noEscritorio({ sub: `agente:${sub}`, escritorio_id: esc }, (tx) => tx`select id, nome, chave_publica, revogado_em from dispositivo_agente where id = ${sub}`)
  if (!d) throw recusar()
  let exp: number
  try {
    const { payload } = await jwtVerify(token, await importJWK(jwkDe(String(d.chave_publica)), 'EdDSA'), { algorithms: ['EdDSA'], audience: PUBLICO_TOKEN, issuer: sub, subject: sub, clockTolerance: 60, requiredClaims: ['exp', 'iat'], maxTokenAge: VALIDADE_TOKEN_S })
    if (payload.exp! - payload.iat! > VALIDADE_TOKEN_S) throw new Error('validade longa demais')
    exp = payload.exp!
  } catch {
    throw recusar()
  }
  // Só depois de a assinatura conferir: quem não tem a chave não descobre que foi revogado.
  if (d.revogado_em) throw new ErroAgente(403, 'DISPOSITIVO_REVOGADO', 'Este dispositivo foi revogado pelo escritório.')
  return { escritorio_id: esc, id: sub, nome: String(d.nome), token_vence_em: exp * 1000 }
}

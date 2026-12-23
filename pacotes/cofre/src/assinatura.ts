import { X509Certificate } from 'node:crypto'
import { SignedXml } from 'xml-crypto'
import { ErroCofre } from './contrato.ts'
import type { CertificadoAberto } from './pfx.ts'

const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature'
const ALGORITMOS = {
  // O leiaute da NF-e e do CT-e fixa RSA-SHA1 no próprio esquema (xmldsig-core-schema_v1.01).
  'rsa-sha1': { assinatura: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1', resumo: 'http://www.w3.org/2000/09/xmldsig#sha1' },
  'rsa-sha256': { assinatura: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', resumo: 'http://www.w3.org/2001/04/xmlenc#sha256' },
} as const

/** Assinatura do elemento com o `Id` dado, posta logo depois dele (NF-e, CT-e, NFS-e). */
export function assinarXml(xml: string, id: string, aberto: CertificadoAberto, algoritmo: 'rsa-sha1' | 'rsa-sha256' = 'rsa-sha1'): string {
  if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,120}$/.test(id)) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'O Id do elemento a assinar é inválido.')
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'O XML a assinar não pode ter DOCTYPE.')
  const certificado = new X509Certificate(aberto.certificados_pem[0]!).raw.toString('base64')
  const alvo = `//*[@Id='${id}']`
  try {
    const s = new SignedXml({ privateKey: aberto.chave_pem, signatureAlgorithm: ALGORITMOS[algoritmo].assinatura, canonicalizationAlgorithm: C14N, getKeyInfoContent: () => `<X509Data><X509Certificate>${certificado}</X509Certificate></X509Data>` })
    s.addReference({ xpath: alvo, transforms: [ENVELOPED, C14N], digestAlgorithm: ALGORITMOS[algoritmo].resumo })
    s.computeSignature(xml, { location: { reference: alvo, action: 'after' } })
    return s.getSignedXml()
  } catch {
    throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Não deu para assinar o XML: o elemento pedido não foi encontrado ou o XML está malformado.')
  }
}

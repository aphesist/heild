import { createHash } from 'node:crypto'
import forge from 'node-forge'
import { normalizarCnpj } from '@heild/dominio'
import { ErroCofre } from './contrato.ts'

export interface CertificadoAberto {
  chave_pem: string
  /** O certificado do titular primeiro, depois a cadeia que veio no arquivo. */
  certificados_pem: string[]
}

export interface DadosDoCertificado {
  titular_nome: string
  /** CNPJ ou CPF do titular, só letras e números. */
  titular_documento: string
  emissor: string
  valido_de: Date
  valido_ate: Date
  /** SHA-256 do certificado: dado público. */
  impressao: string
}

/** ICP-Brasil (DOC-ICP-04): o CNPJ e o CPF do titular vão no nome alternativo, com estes códigos. */
const OID_CNPJ = '2.16.76.1.3.3'
const OID_PESSOA_FISICA = '2.16.76.1.3.1'

/** O CNPJ passou a aceitar letras em julho de 2026: normaliza sem jogá-las fora. */
export const soDocumento = (s: string) => normalizarCnpj(s) ?? s.toUpperCase().replaceAll(/[^0-9A-Z]/g, '')

function documentoDoTitular(cert: forge.pki.Certificate): string | null {
  const san = cert.getExtension('subjectAltName') as { altNames?: { type: number; value: unknown }[] } | null
  let cpf: string | null = null
  for (const nome of san?.altNames ?? []) {
    // otherName: SEQUENCE { OID, [0] valor }.
    if (nome.type !== 0 || !Array.isArray(nome.value)) continue
    const [oid, embrulho] = nome.value as forge.asn1.Asn1[]
    if (!oid || typeof oid.value !== 'string') continue
    const codigo = forge.asn1.derToOid(oid.value)
    let v: unknown = embrulho?.value
    while (Array.isArray(v)) v = (v[0] as forge.asn1.Asn1 | undefined)?.value
    if (typeof v !== 'string') continue
    if (codigo === OID_CNPJ) return soDocumento(v).slice(0, 14)
    // Nascimento (8), CPF (11), NIS, RG...
    if (codigo === OID_PESSOA_FISICA) cpf = v.slice(8, 19)
  }
  if (cpf && /^\d{11}$/.test(cpf)) return cpf
  // Certificado antigo: "RAZAO SOCIAL:12345678000199" no nome comum.
  const cn = String(cert.subject.getField('CN')?.value ?? '')
  const m = /:([0-9A-Z]{12}\d{2}|\d{11})$/.exec(cn)
  return m ? m[1]! : null
}

/**
 * Abre o arquivo .pfx ou .p12 em memória. Usa o node-forge, e não o OpenSSL do Node, porque boa
 * parte dos A1 da ICP-Brasil vem com RC2 ou 3DES, que o OpenSSL 3 recusa. Nenhum erro daqui leva a
 * causa junto: a mensagem da biblioteca pode citar conteúdo do arquivo.
 */
export function abrirPfx(pfx: Buffer, senha: string): { aberto: CertificadoAberto; dados: DadosDoCertificado } {
  if (pfx.length === 0 || pfx.length > 100_000) throw new ErroCofre('PFX_INVALIDO', 'O arquivo não parece um certificado A1 (.pfx ou .p12).')
  let asn1: forge.asn1.Asn1
  try {
    asn1 = forge.asn1.fromDer(pfx.toString('binary'))
  } catch {
    throw new ErroCofre('PFX_INVALIDO', 'O arquivo não parece um certificado A1 (.pfx ou .p12).')
  }
  let p12: forge.pkcs12.Pkcs12Pfx
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, senha)
  } catch (e) {
    const texto = String((e as Error)?.message ?? '')
    if (/mac|password|decrypt/i.test(texto)) throw new ErroCofre('SENHA_INCORRETA', 'A senha não abre este certificado.')
    throw new ErroCofre('PFX_INVALIDO', 'Não deu para ler o certificado. Exporte o A1 de novo, com a chave privada, e envie.')
  }
  const sacos = (oid: string) => p12.getBags({ bagType: oid })[oid] ?? []
  const chave = [...sacos(forge.pki.oids.pkcs8ShroudedKeyBag!), ...sacos(forge.pki.oids.keyBag!)].find((b) => b.key)?.key as forge.pki.rsa.PrivateKey | undefined
  const certs = sacos(forge.pki.oids.certBag!).flatMap((b) => (b.cert ? [b.cert] : []))
  // O titular é o certificado cuja chave pública casa com a privada; os outros são a cadeia.
  const titular = chave && certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n.equals(chave.n))
  if (!chave || !titular) throw new ErroCofre('PFX_INVALIDO', 'O arquivo não traz a chave privada. Exporte o A1 de novo marcando "exportar a chave privada".')
  const documento = documentoDoTitular(titular)
  if (!documento) throw new ErroCofre('CERTIFICADO_NAO_E_ICP', 'O certificado não identifica um CNPJ ou CPF como a ICP-Brasil exige.')
  const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(titular)).getBytes(), 'binary')
  return {
    aberto: { chave_pem: forge.pki.privateKeyToPem(chave), certificados_pem: [titular, ...certs.filter((c) => c !== titular)].map((c) => forge.pki.certificateToPem(c)) },
    dados: {
      titular_nome: String(titular.subject.getField('CN')?.value ?? '').replace(/:[0-9A-Z]{11,14}$/, ''),
      titular_documento: documento,
      emissor: String(titular.issuer.getField('CN')?.value ?? titular.issuer.getField('O')?.value ?? ''),
      valido_de: titular.validity.notBefore,
      valido_ate: titular.validity.notAfter,
      impressao: createHash('sha256').update(der).digest('hex'),
    },
  }
}

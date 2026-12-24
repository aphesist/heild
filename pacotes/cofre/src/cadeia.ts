import { X509Certificate } from 'node:crypto'
import forge from 'node-forge'

const vale = (c: X509Certificate, agora: Date) => new Date(c.validFrom) <= agora && new Date(c.validTo) > agora
const ler = (pem: string) => {
  try {
    return [new X509Certificate(pem)]
  } catch {
    return []
  }
}

const SEM_FORCA = new Set(['1.2.840.113549.1.1.2', '1.2.840.113549.1.1.3', '1.2.840.113549.1.1.4', '1.2.840.113549.1.1.5', '1.3.14.3.2.29', '1.2.840.10045.4.1', '1.2.840.10040.4.3'])
const SHA2 = /^2\.16\.840\.1\.101\.3\.4\.2\.[1-6]$/
/** Assinado com MD2, MD5 ou SHA-1: dá para fabricar outro certificado com a mesma assinatura, e ela não prova quem emitiu. */
function assinaturaFraca(c: X509Certificate): boolean {
  try {
    return fraca(c)
  } catch {
    return true
  }
}
function fraca(c: X509Certificate): boolean {
  const { asn1 } = forge
  const [oid, parametros] = (asn1.fromDer(c.raw.toString('binary')).value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[]
  const nome = asn1.derToOid(oid!.value as string)
  if (nome !== '1.2.840.113549.1.1.10') return SEM_FORCA.has(nome)
  // Na RSA-PSS o resumo vem nos parâmetros; sem ele, é SHA-1.
  const resumo = (Array.isArray(parametros?.value) ? parametros.value : []).find((x) => x.tagClass === asn1.Class.CONTEXT_SPECIFIC && (x.type as number) === 0)
  const qual = ((resumo?.value as forge.asn1.Asn1[] | undefined)?.[0]?.value as forge.asn1.Asn1[] | undefined)?.[0]
  return !qual || !SHA2.test(asn1.derToOid(qual.value as string))
}

/**
 * O certificado foi emitido por uma autoridade da lista (as raízes e intermediárias da ICP-Brasil)?
 * Sobe a cadeia conferindo cada assinatura; as intermediárias que vieram no arquivo ajudam a subir,
 * mas só a lista encerra. Sem isto, qualquer um faz um certificado com o CNPJ de outra empresa.
 */
export function conferirCadeia(certificados_pem: string[], confiaveis_pem: string[], agora: Date): 'ok' | 'sem_autoridade' | 'assinatura_fraca' {
  const [titular, ...doArquivo] = certificados_pem.flatMap(ler)
  if (!titular) return 'sem_autoridade'
  const confiaveis = confiaveis_pem.flatMap(ler)
  const marcas = new Set(confiaveis.map((c) => c.fingerprint256))
  let atual = titular
  for (let altura = 0; altura < 6; altura++) {
    if (assinaturaFraca(atual)) return 'assinatura_fraca'
    const pai = [...confiaveis, ...doArquivo].find((c) => c.ca && vale(c, agora) && atual.checkIssued(c) && atual.verify(c.publicKey))
    if (!pai) return 'sem_autoridade'
    if (marcas.has(pai.fingerprint256)) return 'ok'
    if (pai.fingerprint256 === atual.fingerprint256) return 'sem_autoridade'
    atual = pai
  }
  return 'sem_autoridade'
}

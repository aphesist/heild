import { X509Certificate } from 'node:crypto'

const vale = (c: X509Certificate, agora: Date) => new Date(c.validFrom) <= agora && new Date(c.validTo) > agora
const ler = (pem: string) => {
  try {
    return [new X509Certificate(pem)]
  } catch {
    return []
  }
}

/**
 * O certificado foi emitido por uma autoridade da lista (as raízes e intermediárias da ICP-Brasil)?
 * Sobe a cadeia conferindo cada assinatura; as intermediárias que vieram no arquivo ajudam a subir,
 * mas só a lista encerra. Sem isto, qualquer um faz um certificado com o CNPJ de outra empresa.
 */
export function cadeiaConfiavel(certificados_pem: string[], confiaveis_pem: string[], agora: Date): boolean {
  const [titular, ...doArquivo] = certificados_pem.flatMap(ler)
  if (!titular) return false
  const confiaveis = confiaveis_pem.flatMap(ler)
  const marcas = new Set(confiaveis.map((c) => c.fingerprint256))
  let atual = titular
  for (let altura = 0; altura < 6; altura++) {
    const pai = [...confiaveis, ...doArquivo].find((c) => c.ca && vale(c, agora) && atual.checkIssued(c) && atual.verify(c.publicKey))
    if (!pai) return false
    if (marcas.has(pai.fingerprint256)) return true
    if (pai.fingerprint256 === atual.fingerprint256) return false
    atual = pai
  }
  return false
}

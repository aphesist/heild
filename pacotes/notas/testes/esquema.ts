import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validateXML } from 'xmllint-wasm'

/** Os XSD oficiais: NF-e PL_010, CT-e PL_CTe_400 (portal da NF-e e do CT-e) e NFS-e Nacional 1.01 (gov.br/nfse). */
const PASTA = path.resolve(import.meta.dirname, 'esquemas')
/** O XSD da NFS-e usa `^` e `$` como âncora, que em XSD são letras comuns; aqui elas saem na leitura. */
const vistos = new Map<string, string>()
const ler = (arquivo: string) => {
  if (!vistos.has(arquivo)) vistos.set(arquivo, readFileSync(path.join(PASTA, arquivo), 'utf8').replace(/^\uFEFF/, '').replaceAll(/(<xs:pattern value=")\^([^"]*)\$"/g, '$1$2"'))
  return vistos.get(arquivo)!
}

function dependencias(pasta: string, raiz: string, achados = new Set<string>()): Set<string> {
  for (const [, f] of ler(`${pasta}/${raiz}`).matchAll(/schemaLocation="([^"]+)"/g))
    if (!achados.has(f!)) {
      achados.add(f!)
      dependencias(pasta, f!, achados)
    }
  return achados
}

/** Erros do XML contra o XSD oficial (vazio: válido). Aceita vários documentos do mesmo leiaute de uma vez. */
export async function errosDoEsquema(xsd: string, xmls: string[]): Promise<string[]> {
  const [pasta, raiz] = xsd.split('/') as [string, string]
  const r = await validateXML({
    xml: xmls.map((contents, i) => ({ fileName: `doc${i}.xml`, contents })),
    schema: [{ fileName: raiz, contents: ler(xsd) }],
    preload: [...dependencias(pasta, raiz)].map((f) => ({ fileName: f, contents: ler(`${pasta}/${f}`) })),
    initialMemoryPages: 1024, maxMemoryPages: 8192,
  })
  return r.valid ? [] : r.errors.map((e) => e.rawMessage)
}

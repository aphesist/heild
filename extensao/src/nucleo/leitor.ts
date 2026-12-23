/**
 * Lê, no próprio navegador, o CNPJ que está no arquivo, para o aviso mostrar antes de guardar
 * (EXTENSAO, 2.1). É o melhor esforço: PDF com fonte sem mapa de texto não é lido, e aí o aviso
 * diz isso. Só o CNPJ sai daqui; quem confirma o conteúdo é o leitor de documentos no servidor.
 */
import { acharCnpjs } from './cnpj.ts'

const latin1 = (b: Uint8Array) => {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return s
}

const LIMITE_ABERTO = 8 * 1024 * 1024

async function inflar(b: Uint8Array): Promise<string> {
  const leitor = new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  let saida = ''
  try {
    for (;;) {
      const { done, value } = await leitor.read()
      if (done || saida.length > LIMITE_ABERTO) break
      saida += latin1(value)
    }
  } catch {
    // fluxo cortado ou que não é deflate: fica com o que saiu
  }
  return saida
}

/** Os textos dos operadores de um fluxo de conteúdo PDF: `(texto) Tj` e `[(te) 3 (xto)] TJ`. */
function textoDoFluxo(fluxo: string): string {
  let saida = ''
  for (const m of fluxo.matchAll(/\[((?:[^\]\\]|\\.)*)\]\s*TJ|\(((?:[^)\\]|\\.)*)\)\s*(?:Tj|'|")/g)) {
    const partes = m[1] !== undefined ? [...m[1].matchAll(/\(((?:[^)\\]|\\.)*)\)/g)].map((x) => x[1]!) : [m[2]!]
    saida += `${partes.join('').replace(/\\([()\\])/g, '$1')} `
  }
  return saida
}

export async function textoDoPdf(dados: Uint8Array): Promise<string> {
  const bruto = latin1(dados)
  let saida = ''
  for (const m of bruto.matchAll(/stream\r?\n/g)) {
    const inicio = m.index + m[0].length
    const fim = bruto.indexOf('endstream', inicio)
    if (fim < 0) continue
    const cabeca = bruto.slice(Math.max(0, m.index - 300), m.index)
    const dicionario = cabeca.slice(cabeca.lastIndexOf('obj'))
    const fluxo = dicionario.includes('FlateDecode') ? await inflar(dados.subarray(inicio, fim)) : bruto.slice(inicio, fim)
    saida += textoDoFluxo(fluxo)
    if (saida.length > LIMITE_ABERTO) break
  }
  return saida
}

export async function cnpjsDoArquivo(dados: Uint8Array, nome: string): Promise<string[]> {
  const cabeca = latin1(dados.subarray(0, 1024))
  if (cabeca.startsWith('%PDF')) return acharCnpjs((await textoDoPdf(dados)).toUpperCase())
  if (/\.(xml|txt|csv)$/i.test(nome)) return acharCnpjs(new TextDecoder().decode(dados.subarray(0, LIMITE_ABERTO)).toUpperCase())
  return []
}

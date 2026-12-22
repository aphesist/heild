/**
 * Quem é o cliente neste portal (subplano 05, 3.3): CNPJ ou IE na URL, CNPJ no título,
 * depois o elemento de identificação. Roda dentro da página; só o identificador sai.
 */
import type { MetodoDeteccao, Portal } from '../contrato.ts'
import { acharCnpjs } from './cnpj.ts'

export interface Identificacao {
  metodo_deteccao: MetodoDeteccao
  cnpj_detectado?: string
  inscricao_detectada?: string
}

const decodificar = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export function daUrl(url: string): Identificacao | null {
  const u = new URL(url)
  const [cnpj] = acharCnpjs(decodificar(`${u.pathname} ${u.search} ${u.hash}`).toUpperCase())
  if (cnpj) return { metodo_deteccao: 'url', cnpj_detectado: cnpj }
  for (const [nome, valor] of u.searchParams) {
    const d = valor.replace(/[.\-/]/g, '')
    if (/^(ie|inscricao|inscricaoestadual|nrie|cdie)$/i.test(nome.replace(/_/g, '')) && /^\d{8,14}$/.test(d))
      return { metodo_deteccao: 'url', inscricao_detectada: d }
  }
  return null
}

export function doTitulo(titulo: string): Identificacao | null {
  const [cnpj] = acharCnpjs(titulo.toUpperCase())
  return cnpj ? { metodo_deteccao: 'titulo', cnpj_detectado: cnpj } : null
}

/**
 * Do texto da página: o primeiro CNPJ logo depois de um dos rótulos do portal. Sem rótulo
 * não se adivinha: uma lista de empresas tem muitos CNPJ e nenhum é "o cliente".
 */
export function doTexto(texto: string, rotulos: string[]): string | null {
  const baixo = texto.toLowerCase()
  const achados = new Set<string>()
  for (const r of rotulos) {
    const alvo = r.toLowerCase()
    for (let i = baixo.indexOf(alvo); i >= 0; i = baixo.indexOf(alvo, i + 1)) {
      const [c] = acharCnpjs(texto.slice(i + alvo.length, i + alvo.length + 120).toUpperCase())
      if (c) achados.add(c)
    }
  }
  return achados.size === 1 ? [...achados][0]! : null
}

const FORA_DA_LEITURA = 'input,textarea,select,option,[contenteditable]:not([contenteditable="false"]),script,style,noscript,[type="password"]'

/** O texto visível de um elemento, sem nenhum campo de formulário. */
export function textoSemCampos(raiz: Element, limite = 200_000): string {
  if (raiz.closest(FORA_DA_LEITURA)) return ''
  const andar = raiz.ownerDocument.createTreeWalker(raiz, 0x4 /* SHOW_TEXT */)
  let saida = ''
  for (let n = andar.nextNode(); n && saida.length < limite; n = andar.nextNode())
    if (!n.parentElement?.closest(FORA_DA_LEITURA)) saida += `${n.nodeValue} `
  return saida
}

export function daPagina(doc: Document, portal: Pick<Portal, 'identificacao'>): Identificacao | null {
  for (const seletor of portal.identificacao.seletores) {
    let el: Element | null = null
    try {
      el = doc.querySelector(seletor)
    } catch {
      continue // seletor ruim vindo da lista: ignora e segue
    }
    const [c] = el ? acharCnpjs(textoSemCampos(el).toUpperCase()) : []
    if (c) return { metodo_deteccao: 'identificacao', cnpj_detectado: c }
  }
  if (!portal.identificacao.rotulos.length || !doc.body) return null
  const c = doTexto(textoSemCampos(doc.body), portal.identificacao.rotulos)
  return c ? { metodo_deteccao: 'identificacao', cnpj_detectado: c } : null
}

export function identificar(url: string, doc: Document, portal: Pick<Portal, 'identificacao'>): Identificacao {
  return daUrl(url) ?? doTitulo(doc.title) ?? daPagina(doc, portal) ?? { metodo_deteccao: 'nenhum' }
}

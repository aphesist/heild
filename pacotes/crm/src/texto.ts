import { cnpjValido, normalizarCnpj } from '@heild/dominio'
import { semEmoji, temAlgoVisivel, temChave, temDisfarce, temTexto } from '@heild/integrantes'
import { ErroRegra } from '@heild/processos'
/** Texto e números: normalização usada na entrada, no fluxo e nas regras de envio. */

export const normal = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

export const cortar = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** O valor já diz de que país é? O "+" diz, e o endereço do WhatsApp ("5541…@c.us") sempre traz o país. */
const temPais = (valor: string) => /^\s*\+|@/.test(valor)

/** A mesma regra da função `identidade_chave` do banco (migração da entrada única): sem o nono dígito e, no número digitado sem o país, com o 55. */
export function chaveTelefone(valor: string): string {
  const n = valor.split('@')[0]!.replace(/\D/g, '')
  if (/^55[1-9]\d9\d{8}$/.test(n)) return n.slice(0, 4) + n.slice(5)
  if (temPais(valor)) return n
  if (/^[1-9]\d9\d{8}$/.test(n)) return `55${n.slice(0, 2)}${n.slice(3)}`
  if (/^[1-9]\d[2-9]\d{7}$/.test(n)) return `55${n}`
  return n
}

/** A chave de um número que vem do fornecedor, em dígitos e já com o país. */
export const chaveDoFornecedor = (n: string) => chaveTelefone(`+${n.split('@')[0]!}`)

/**
 * O número do cadastro com o país, em dígitos: o antigo guarda "41 99277-4581", que sem o 55 se lê (e se disca) como da
 * Suíça. Só para o que alguém digitou: o que vem do fornecedor já traz o país, e o 55 na frente dele seria outro número.
 */
export function comPais(valor: string): string {
  const n = valor.split('@')[0]!.replace(/\D/g, '')
  if (temPais(valor)) return n
  return /^[1-9]\d(9\d{8}|[2-9]\d{7})$/.test(n) ? `55${n}` : n
}
const CELULAR = /^\+55[1-9]\d9?[6-9]\d{7}$/
/** Os dois são o mesmo celular do Brasil, um com e outro sem o nono dígito? Telefone fixo não tem nono dígito. */
export const soMudaONono = (a: string, b: string) => CELULAR.test(a) && CELULAR.test(b) && a.length !== b.length && chaveTelefone(a) === chaveTelefone(b)

export const ehTelefone = (n: string) => /^\d{10,15}$/.test(n.replace(/[\s()+.-]/g, ''))

/** O CNPJ normalizado, quando os dígitos conferem (a regra é a do domínio). */
export const cnpjCerto = (bruto: string): string | null => (cnpjValido(bruto) ? normalizarCnpj(bruto) : null)

/** "SAIR" e "PARAR" (WHATSAPP.md, 3): só a mensagem inteira conta; "parar de emitir nota" não é descadastro. */
export const ehOptOut = (texto: string) => /^(sair|parar|pare|stop|descadastrar|descadastro)$/.test(normal(texto))
/** No e-mail vale a primeira linha: embaixo vêm a assinatura e a citação. */
export const pedeParaSair = (texto: string, email: boolean) => ehOptOut(email ? texto.trim().split('\n')[0]! : texto)

const ENCURTADORES = /(^|\.)(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|cutt\.ly|encurtador\.com\.br|rebrand\.ly|shorturl\.at)$/i
/** Links só HTTPS e sem encurtador (WHATSAPP.md, 3). Devolve o primeiro problema. */
export function problemaDeLink(texto: string): string | null {
  // O que não se vê no meio do endereço não o esconde da trava.
  for (const [url] of texto.replace(/\p{Default_Ignorable_Code_Point}/gu, '').matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi)) {
    if (!/^https:\/\//i.test(url)) return `O link ${cortar(url, 80)} precisa começar com https://.`
    let host = ''
    try {
      host = new URL(url).hostname
    } catch {
      return `O link ${cortar(url, 80)} não é válido.`
    }
    if (ENCURTADORES.test(host)) return `Link encurtado (${host}) não sai: use o endereço completo.`
  }
  return null
}

/** Lacuna sem preencher (04, A.13): pontilhado, sublinhado longo ou {{campo}}. O cliente nunca recebe. */
export const temLacuna = (texto: string) => /[·•]{3,}|_{4,}|\{\{[^}]*\}\}|\[\[[^\]]*\]\]/.test(texto)

/**
 * Por que este texto não pode chegar a um cliente (vazio, lacuna, disfarce, link), ou nulo. A mesma régua para pessoa,
 * integrante, cartão editado, modelo e chatbot, ao escrever e na hora de sair.
 * `modelo`: o texto ainda por preencher, em que `{variavel}` é o lugar do dado, não lacuna.
 */
export function problemaDoTexto(texto: string, modelo = false): { codigo: 'TEXTO_VAZIO' | 'TEXTO_COM_LACUNA' | 'TEXTO_DISFARCADO' | 'LINK_RECUSADO'; mensagem: string } | null {
  if (!temAlgoVisivel(texto)) return { codigo: 'TEXTO_VAZIO', mensagem: 'O texto não tem nada que se veja: o cliente receberia um balão vazio.' }
  if (temLacuna(texto) || temChave(modelo ? texto.replace(/\{[a-z][a-z0-9_]*\}/g, '') : texto)) return { codigo: 'TEXTO_COM_LACUNA', mensagem: 'O texto tem campo sem preencher. Complete antes de enviar.' }
  if (temDisfarce(texto)) return { codigo: 'TEXTO_DISFARCADO', mensagem: 'O texto tem caractere que não se vê ou que troca o sentido da leitura. Escreva de novo, ou cole como texto simples.' }
  const link = problemaDeLink(texto)
  return link ? { codigo: 'LINK_RECUSADO', mensagem: link } : null
}
export function conferirTexto(texto: string, modelo = false) {
  const p = problemaDoTexto(texto, modelo)
  if (p) throw new ErroRegra(p.codigo, p.mensagem, 'texto')
}
/** O texto do escritório que não se sustenta depois de preenchido ("{nome}" de quem não tem nome) dá lugar ao fixo. */
export const textoOu = (texto: string, fixo: string) => (!temTexto(texto) || problemaDoTexto(texto) ? fixo : texto)

/** Por que este assunto não pode ir num e-mail, ou nulo: a régua do corpo, numa linha só e com letra ou número. */
export function problemaDoAssunto(assunto: string): string | null {
  if (!temTexto(assunto)) return 'O assunto não pode ficar em branco.'
  if (/[\n\r\u2028\u2029]/.test(assunto)) return 'O assunto é uma linha só.'
  // O ZWJ e o seletor de variação só valem dentro de um emoji.
  if (/[\p{C}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}]/u.test(semEmoji(assunto))) return 'O assunto tem caractere que não se vê ou que troca o sentido da leitura. Escreva de novo, sem colar.'
  return problemaDoTexto(assunto)?.mensagem.replace(/^O texto/, 'O assunto') ?? null
}
export const ASSUNTO_PADRAO = 'Mensagem do seu escritório de contabilidade'
/**
 * O assunto que o cliente lê: na conversa em que ele já escreveu, é resposta. O que ele mesmo escreveu e não
 * passa na régua dá lugar ao padrão, para não travar a resposta; o que o escritório escreveu é recusado na saída.
 */
export function assuntoDe(a: string | null, resposta: boolean): string {
  const assunto = !a || (resposta && problemaDoAssunto(a)) ? ASSUNTO_PADRAO : a
  return resposta && !/^(re|res|fwd?|enc):/i.test(assunto) ? `Re: ${assunto}` : assunto
}
/** O cliente que responde enquanto o cartão espera faz do assunto um "Re:": é o mesmo assunto. */
export const semRe = (a = '') => a.replace(/^re: /i, '')

/** O nome com que o arquivo chega ao cliente, também como texto da mensagem que o leva: o que não serve de texto dá lugar a "Documento". */
export const nomeComoTexto = (nome: string) => textoOu(nome, `Documento${/\.[a-z0-9]{1,5}$/i.exec(nome)?.[0] ?? ''}`)

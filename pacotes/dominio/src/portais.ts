/**
 * Que domínio pode ser portal da extensão (subplano 05, 3.2 e 10.4; EXTENSAO.md). O servidor é
 * quem valida: a extensão recusa de novo do lado dela, mas não é a única a ler a lista.
 *
 * Só `host` ou `*.host`, com um nome antes do sufixo público (nada de `*.com.br` ou
 * `*.sp.gov.br`), nunca banco, e-mail, mensageiro ou nuvem de arquivos. Curinga só no que os
 * portais do plano já cobrem: portal acrescentado é host exato.
 */
import { getDomain } from 'tldts'

/** Os endereços dos portais da primeira versão (05, 3.2): os mesmos que a extensão traz embutidos. */
export const DOMINIOS_DAS_SEFAZ: Record<string, string> = { SP: '*.fazenda.sp.gov.br', MG: '*.fazenda.mg.gov.br', PR: '*.fazenda.pr.gov.br', SC: '*.sef.sc.gov.br', RS: '*.sefaz.rs.gov.br' }
export const DOMINIO_DA_NFSE = '*.nfse.gov.br'
const EMBUTIDOS = [
  'cav.receita.fazenda.gov.br', 'www8.receita.fazenda.gov.br', 'login.esocial.gov.br', 'www.esocial.gov.br', 'fgtsdigital.sistema.gov.br',
  ...Object.values(DOMINIOS_DAS_SEFAZ), DOMINIO_DA_NFSE, '*.onvio.com.br',
]

/** Nunca são portal, mesmo que o Administrador os escreva. */
const BLOQUEADOS = [
  'itau.com.br', 'bradesco.com.br', 'bb.com.br', 'santander.com.br', 'internetbanking.caixa.gov.br', 'nubank.com.br', 'sicoob.com.br', 'sicredi.com.br',
  'btgpactual.com', 'safra.com.br', 'c6bank.com.br', 'bancopan.com.br', 'itau.com', 'bancodobrasil.com.br', 'neon.com.br', 'pagbank.com.br', 'stone.com.br', 'cora.com.br', 'asaas.com', 'picpay.com', 'wise.com',
  // O login do gov.br nunca é portal.
  'acesso.gov.br', 'hotmail.com', 'skype.com', 'banrisul.com.br', 'bancointer.com.br', 'mercadopago.com.br', 'paypal.com',
  'google.com', 'gmail.com', 'outlook.com', 'live.com', 'office.com', 'office365.com', 'microsoft.com', 'microsoftonline.com', 'sharepoint.com', 'yahoo.com',
  'yahoo.com.br', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'icloud.com', 'dropbox.com', 'amazonaws.com',
  'whatsapp.com', 'whatsapp.net', 'telegram.org', 'facebook.com', 'messenger.com', 'instagram.com', 'linkedin.com', 'slack.com', 'discord.com',
  'caixa.gov.br', 'itaubba.com.br', 'zoho.com', 'zohomail.com', 'box.com', 'wetransfer.com',
  // Todo `.b.br` é banco.
  'b.br',
  'bnb.gov.br', 'brb.com.br', 'banestes.com.br', 'banese.com.br', 'bancoamazonia.com.br', 'daycoval.com.br', 'bmg.com.br', 'bv.com.br', 'btgpactual.com.br', 'c6bank.com', 'nubank.com', 'pagbank.com', 'pagseguro.com.br',
  'mercadopago.com', 'asaas.com.br', 'santandernegocioseempresas.com.br', 'safraempresas.com.br',
  'onedrive.com', 'mediafire.com', 'pcloud.com', 'mail.protonmail.com', 'webmail.locaweb.com.br', 'zoho.com.br',
]

/**
 * As cooperativas de crédito, pelo nome (cada uma tem vários endereços, em `.com.br` e `.coop.br`).
 * O nome inteiro, entre pontos ou hífens; só Sicoob, Sicredi e Unicred valem também como começo.
 */
const COOPERATIVAS_DE_CREDITO = new Set(['cresol', 'cresolbaser', 'ailos', 'viacredi', 'cecred', 'credicoamo', 'primacredi', 'uniprime', 'credisis', 'sisprime', 'sisprimedobrasil'])
const COMECO_DE_COOPERATIVA = /^(sicoob|sicredi|unicred)/

/** A exceção ao bloqueio da Caixa: as páginas do FGTS, o endereço exato (a confirmar com o contador do piloto). */
const FGTS_DA_CAIXA = new Set(['conectividadesocial.caixa.gov.br', 'conectividade.caixa.gov.br', 'empregador.caixa.gov.br', 'consulta-crf.caixa.gov.br'])

const FORMATO = /^(\*\.)?([a-z0-9-]+\.)+(br|com|net|org)$/

const casa = (host: string, dominio: string) => (dominio.startsWith('*.') ? host === dominio.slice(2) || host.endsWith(dominio.slice(1)) : host === dominio)

export function dominioDePortalAceito(d: string): boolean {
  if (d.length > 253 || !FORMATO.test(d)) return false
  const host = d.replace(/^\*\./, '')
  // Nome com acento ou letra de outro alfabeto imita endereço conhecido: fica de fora.
  if (host.split('.').some((r) => r.startsWith('xn--'))) return false
  if (getDomain(host, { allowPrivateDomains: true }) === null) return false
  if (FGTS_DA_CAIXA.has(d)) return true
  if (BLOQUEADOS.some((b) => host === b || host.endsWith(`.${b}`))) return false
  if (host.split(/[.-]/).some((r) => COOPERATIVAS_DE_CREDITO.has(r) || COMECO_DE_COOPERATIVA.test(r))) return false
  if (!d.startsWith('*.')) return true
  return EMBUTIDOS.some((b) => b.startsWith('*.') && casa(host, b))
}

/** O campo do portal é texto do Administrador ("a.gov.br, b.gov.br e outros"): os endereços e as palavras. */
export function pedacosDoDominio(texto: string): { dominios: string[]; palavras: string[] } {
  const todos = [...new Set(texto.toLowerCase().split(/[\s,;]+/).filter(Boolean))]
  return { dominios: todos.filter((p) => p.includes('.')), palavras: todos.filter((p) => !p.includes('.')) }
}

import { normalizarCnpj } from '@heild/dominio'
import { assinarXml } from './assinatura.ts'
import { ErroCofre, type Ambiente, type EventoNfe, type NomeEventoNfe } from './contrato.ts'
import type { CertificadoAberto } from './pfx.ts'

export const NS_NFE = 'http://www.portalfiscal.inf.br/nfe'

/** Manifestação do destinatário (NT 2012.002): o código e a descrição que o leiaute fixa. */
export const EVENTOS_NFE: Record<NomeEventoNfe, { tipo: string; descricao: string }> = {
  ciencia: { tipo: '210210', descricao: 'Ciencia da Operacao' },
  confirmada: { tipo: '210200', descricao: 'Confirmacao da Operacao' },
  desconhecida: { tipo: '210220', descricao: 'Desconhecimento da Operacao' },
  nao_realizada: { tipo: '210240', descricao: 'Operacao nao Realizada' },
}
export const CHAVE_NFE = /^[0-9]{6}[0-9A-Z]{12}[0-9]{26}$/

const escapar = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')
/** Hora local de Brasília com o fuso escrito, como o leiaute pede. */
const horaDeBrasilia = (d: Date) => `${new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 19)}-03:00`
const invalido = (m: string) => new ErroCofre('CREDENCIAL_INCOMPATIVEL', m)

/** Monta e assina o evento. O XML nasce aqui: quem pede só escolhe a nota, o evento e a justificativa. */
export function assinarEventoNfe(e: EventoNfe, o: { documento: string; aberto: CertificadoAberto; agora: Date; ambiente: Ambiente }): string {
  if (!CHAVE_NFE.test(e.chave)) throw invalido('A chave da nota é inválida.')
  const cnpj = normalizarCnpj(o.documento)
  const cpf = o.documento.replaceAll(/\D/g, '')
  const quem = cnpj ? `<CNPJ>${cnpj}</CNPJ>` : /^\d{11}$/.test(cpf) ? `<CPF>${cpf}</CPF>` : null
  if (!quem) throw invalido('O cadastro do cliente está sem CNPJ ou CPF.')
  const just = e.nome === 'nao_realizada' ? (e.justificativa ?? '').trim() : null
  if (just !== null && (just.length < 15 || just.length > 255)) throw invalido('Operação não realizada pede uma justificativa de 15 a 255 letras.')
  const { tipo, descricao } = EVENTOS_NFE[e.nome]
  const id = `ID${tipo}${e.chave}01`
  const xml = `<evento xmlns="${NS_NFE}" versao="1.00"><infEvento Id="${id}"><cOrgao>91</cOrgao><tpAmb>${o.ambiente === 'producao' ? 1 : 2}</tpAmb>${quem}<chNFe>${e.chave}</chNFe><dhEvento>${horaDeBrasilia(o.agora)}</dhEvento><tpEvento>${tipo}</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>${descricao}</descEvento>${just === null ? '' : `<xJust>${escapar(just)}</xJust>`}</detEvento></infEvento></evento>`
  return assinarXml(xml, id, o.aberto).replace(/^<\?xml[^>]*\?>/, '')
}

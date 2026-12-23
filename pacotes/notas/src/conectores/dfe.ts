import type { PedidoPermitido } from '@heild/cofre/contrato'
import { ErroConector, type ContextoConector, type ItemBruto, type PaginaCaptura } from '@heild/conectores'
import { CODIGO_DA_UF } from '../uf.ts'
import { descomprimir, foraDoFormato, lerXml, texto, type No } from '../xml.ts'

/** O que a NF-e e o CT-e têm em comum no Ambiente Nacional: SOAP 1.2, distribuição por NSU e códigos de retorno. */
export interface ServicoDistribuicao {
  sigla: 'NF-e' | 'CT-e'
  url: { producao: string; teste: string }
  namespace: string
  wsdl: string
  operacao: string
  dados: string
  versao: string
  /** O leiaute exige a UF de quem pergunta (`cUFAutor`), pelo código do IBGE. */
  uf_obrigatoria?: boolean
}

/** Uma hora é a espera que o manual manda depois de alcançar o fim da fila (137, ou ultNSU = maxNSU) e do 656. */
export const ESPERA_MS = 3_600_000
/** Folga sobre a hora do órgão: perguntar um segundo antes reinicia o bloqueio dele. */
const FOLGA_MS = 60_000
const LEITURA = { 'content-type': 'application/soap+xml; charset=utf-8' }

const CERTIFICADO = new Set(['280', '281', '282', '283', '284', '285', '286', '593'])
const PARADO = new Set(['108', '109', '999'])

/** O pedido com o certificado na conexão, como o cofre o confere. */
export const comCertificado = (metodo: PedidoPermitido['metodo'], url: string, consulta?: string[]): PedidoPermitido => ({ metodo, url, ...(consulta ? { consulta } : {}), autenticacao: [{ forma: 'mtls' }] })
export const pedidosDaDistribuicao = (s: ServicoDistribuicao) => [comCertificado('POST', s.url.producao), comCertificado('POST', s.url.teste)]

/** Envelope SOAP 1.2, chamada com o certificado e o corpo da resposta já lido. */
export async function chamarSoap(x: ContextoConector, p: { url: string; acao: string; corpo: string; sigla: string }): Promise<No> {
  const r = await x.http({
    metodo: 'POST', url: p.url, credencial: true, cabecalhos: { ...LEITURA, 'content-type': `${LEITURA['content-type']}; action="${p.acao}"` },
    corpo: `<?xml version="1.0" encoding="UTF-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>${p.corpo}</soap12:Body></soap12:Envelope>`,
  })
  const codigo_externo = `HTTP ${r.status}`
  if (r.status === 401 || r.status === 403) throw new ErroConector('CREDENCIAL', `A SEFAZ recusou o certificado na consulta de ${p.sigla}.`, { codigo_externo })
  if (r.status === 429) throw new ErroConector('LIMITE_EXTERNO', `A SEFAZ pediu para esperar na consulta de ${p.sigla}.`, { codigo_externo, tentar_de_novo_em: daquiAUmaHora(x) })
  if (r.status === 404) throw new ErroConector('ESQUEMA_EXTERNO', `O endereço do serviço de ${p.sigla} mudou.`, { codigo_externo })
  if (r.status !== 200) throw new ErroConector('INDISPONIVEL', `O serviço de ${p.sigla} está fora do ar.`, { codigo_externo })
  const corpo = lerXml(Buffer.from(r.corpo).toString('utf8'), `A resposta de ${p.sigla}`).Envelope?.Body as No | undefined
  if (!corpo) throw foraDoFormato(`A resposta de ${p.sigla}`)
  if (corpo.Fault) throw new ErroConector('INDISPONIVEL', `O serviço de ${p.sigla} respondeu com falha.`, { codigo_externo: 'SOAP Fault' })
  return corpo
}

export const daquiAUmaHora = (x: { agora(): Date }) => new Date(x.agora().getTime() + ESPERA_MS + FOLGA_MS)

/** Traduz a recusa da SEFAZ. O código dela sempre vai junto para o diagnóstico. */
export function recusaDaSefaz(cStat: string, xMotivo: string | null, x: { agora(): Date }): ErroConector {
  const motivo = (xMotivo ?? 'sem motivo').slice(0, 300)
  if (cStat === '656') return new ErroConector('LIMITE_EXTERNO', 'A SEFAZ bloqueou as consultas deste CNPJ por uma hora (consumo indevido).', { codigo_externo: cStat, tentar_de_novo_em: daquiAUmaHora(x) })
  if (CERTIFICADO.has(cStat)) return new ErroConector('CREDENCIAL', `A SEFAZ recusou o certificado: ${motivo}`, { codigo_externo: cStat })
  if (PARADO.has(cStat)) return new ErroConector('INDISPONIVEL', `A SEFAZ está fora do ar: ${motivo}`, { codigo_externo: cStat })
  // Evento fora do prazo: é resposta, e não há o que repetir. O prazo do estado pode ser menor que o nacional.
  if (cStat === '596') return new ErroConector('PRAZO_ENCERRADO', 'O prazo para este evento já terminou na SEFAZ. Procure a SEFAZ do estado para saber o que ainda cabe.', { codigo_externo: cStat })
  return new ErroConector('RECUSADO', `A SEFAZ recusou: ${motivo}`, { codigo_externo: cStat })
}

const nsu15 = (n: string) => n.padStart(15, '0')
const semZeros = (n: string) => String(BigInt(n))
const eNsu = (v: unknown): v is string => typeof v === 'string' && /^\d{1,15}$/.test(v)

/** O órgão aceita 20 consultas por hora de cada CNPJ (NT 2014.002). A folga é para a captura do dia. */
export const LACUNAS_POR_HORA = 18
/** A distribuição devolve o que foi recebido nos últimos 90 dias (NT 2014.002). */
export const GUARDA_DIAS = 90

function codigoDaUf(x: ContextoConector): string {
  const codigo = x.cliente?.uf ? CODIGO_DA_UF[x.cliente.uf.trim().toUpperCase()] : undefined
  if (!codigo) throw new ErroConector('ENTRADA_INVALIDA', 'O cadastro do cliente está sem a UF no perfil fiscal, e a SEFAZ exige a UF nesta consulta.')
  return codigo
}

/** Pergunta à distribuição e devolve o retorno já lido, com o código. */
async function perguntar(s: ServicoDistribuicao, documento: string, x: ContextoConector, pergunta: string): Promise<{ ret: No; cStat: string }> {
  const quem = documento.length === 11 ? `<CPF>${documento}</CPF>` : `<CNPJ>${documento}</CNPJ>`
  const uf = s.uf_obrigatoria ? `<cUFAutor>${codigoDaUf(x)}</cUFAutor>` : ''
  const pedido = `<distDFeInt xmlns="${s.namespace}" versao="${s.versao}"><tpAmb>${x.ambiente === 'producao' ? 1 : 2}</tpAmb>${uf}${quem}${pergunta}</distDFeInt>`
  const corpo = await chamarSoap(x, { url: s.url[x.ambiente], acao: `${s.wsdl}/${s.operacao}`, sigla: s.sigla, corpo: `<${s.operacao} xmlns="${s.wsdl}"><${s.dados}>${pedido}</${s.dados}></${s.operacao}>` })
  const ret = corpo[`${s.operacao}Response`]?.[`${s.operacao}Result`]?.retDistDFeInt as No | undefined
  const cStat = texto(ret?.cStat)
  if (!ret || !cStat) throw foraDoFormato(`A resposta da distribuição de ${s.sigla}`)
  return { ret, cStat }
}

/** Um NSU só, para preencher o que passou sem ser lido. `null`: o órgão não tem (ou não guarda mais). */
export async function buscarNsu(s: ServicoDistribuicao, documento: string, nsu: number, x: ContextoConector): Promise<ItemBruto | null> {
  const { ret, cStat } = await perguntar(s, documento, x, `<consNSU><NSU>${nsu15(String(nsu))}</NSU></consNSU>`)
  if (cStat === '137') return null
  if (cStat !== '138') throw recusaDaSefaz(cStat, texto(ret.xMotivo), x)
  const d = ((ret.loteDistDFeInt?.docZip ?? []) as No[])[0]
  return d ? itemDe(d, s.sigla) : null
}

/** Uma página da distribuição: até 50 documentos depois do último NSU que já temos. */
export async function distribuir(s: ServicoDistribuicao, documento: string, cursor: Record<string, unknown>, x: ContextoConector): Promise<PaginaCaptura> {
  const ultimo = eNsu(cursor.ult_nsu) ? cursor.ult_nsu : '0'
  const { ret, cStat } = await perguntar(s, documento, x, `<distNSU><ultNSU>${nsu15(ultimo)}</ultNSU></distNSU>`)

  const informado = eNsu(ret.ultNSU) ? semZeros(ret.ultNSU) : null
  const maximo = eNsu(ret.maxNSU) ? semZeros(ret.maxNSU) : null
  const adiante = informado !== null && BigInt(informado) > BigInt(ultimo)
  if (cStat === '656' && adiante) {
    // O órgão diz onde a fila está para ele: alguém leu este trecho e não fomos nós, ou a resposta se perdeu.
    const base = recusaDaSefaz(cStat, null, x)
    throw new ErroConector(base.codigo, base.message, { codigo_externo: cStat, tentar_de_novo_em: base.tentar_de_novo_em, andou: { cursor: { ...cursor, ult_nsu: informado }, de: Number(ultimo) + 1, ate: Number(informado) } })
  }
  if (cStat !== '137' && cStat !== '138') throw recusaDaSefaz(cStat, texto(ret.xMotivo), x)

  const itens = ((ret.loteDistDFeInt?.docZip ?? []) as No[]).map((d) => itemDe(d, s.sigla))
  const chegou = adiante ? informado! : ultimo
  const ha_mais = cStat === '138' && adiante && maximo !== null && BigInt(chegou) < BigInt(maximo)
  return { itens, cursor: { ...cursor, ult_nsu: chegou, max_nsu: maximo ?? chegou }, ha_mais, ...(ha_mais ? {} : { proxima_em: daquiAUmaHora(x) }) }
}

function itemDe(d: No, sigla: string): ItemBruto {
  const nsu = d['@NSU'], schema = texto(d['@schema']), zip = texto(d['#text'])
  if (!eNsu(nsu) || !schema || !zip) throw foraDoFormato(`Um documento da distribuição de ${sigla}`)
  let conteudo = zip
  try {
    conteudo = descomprimir(zip, sigla)
  } catch {
    // Um documento estragado não segura os outros 49: entra como veio e para sozinho no processamento.
  }
  return { id_externo: semZeros(nsu), tipo: schema.split('_v')[0]!, conteudo, metadados: { schema } }
}

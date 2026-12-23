import { X509Certificate } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { SignedXml } from 'xml-crypto'
import { AC_TESTE_PEM, servidorHttps, type PedidoRecebido, type RespostaSimulada } from '../../cofre/testes/a1.ts'
import { conectoresDeNotas } from '../src/index.ts'
import { lerXml } from '../src/xml.ts'

const NFE = 'http://www.portalfiscal.inf.br/nfe'
const CTE = 'http://www.portalfiscal.inf.br/cte'
const HORA = 3_600_000
const nsu = (n: number) => String(n).padStart(15, '0')
const zip = (t: string) => gzipSync(Buffer.from(t)).toString('base64')
const brasilia = (d: Date) => `${new Date(d.getTime() - 3 * HORA).toISOString().slice(0, 19)}-03:00`

interface Fila {
  docs: { nsu: number; tipo: string; xml: string }[]
  /** O último NSU que o órgão entregou: consultar de antes dele é consumo indevido. */
  entregue: number
  /** Quando a fila acabou (137, ou o fim dela): nova consulta só uma hora depois. */
  acabou_em: number | null
  bloqueada_ate: number
  /** Hora de cada consulta por NSU: mais de 20 numa hora é consumo indevido. */
  por_numero: number[]
}

/**
 * O governo de mentira: distribuição de NF-e e CT-e, recepção de eventos, ADN e SERPRO, cada um num
 * servidor HTTPS local com o certificado do cliente exigido na conexão. As regras do manual valem de
 * verdade: lote de 50, uma hora depois do fim da fila, bloqueio de uma hora no consumo indevido que
 * recomeça a cada insistência, evento repetido (573) e assinatura conferida.
 */
export async function simulador() {
  const conectores = conectoresDeNotas()
  const filas = new Map<string, Fila>()
  const eventos = new Map<string, { tipo: string; documento: string; justificativa: string | null }>()
  const cadastros = new Map<string, Record<string, unknown>>()
  const xmls = { distDFeInt: new Set<string>(), retDistDFeInt: new Set<string>(), envEvento: new Set<string>(), retEnvEvento: new Set<string>(), distCTe: new Set<string>(), retDistCTe: new Set<string>(), consSitNFe: new Set<string>(), retConsSitNFe: new Set<string>() }
  /** Os eventos de cada nota, como a SEFAZ da UF os devolve na consulta de protocolo. */
  const daNota = new Map<string, string[]>()
  const estado = {
    agora: () => new Date(),
    /** Resposta que atravessa tudo (fora do ar, recusa), `null` para o serviço responder, ou só um atraso para ele responder depois. */
    antes: (_p: PedidoRecebido): RespostaSimulada | null => null,
    recusa_evento: null as { cStat: string; xMotivo: string } | null,
    /** O evento entra e a resposta se perde. */
    derrubar_evento: false,
    /** O evento entra e a resposta fica presa: quem pediu morre esperando. */
    segurar_evento: false,
    /** O evento está no Ambiente Nacional e ainda não chegou à SEFAZ da UF. */
    uf_atrasada: false,
    /** O que a consulta de protocolo diz da nota: outra situação, ou uma recusa. */
    consulta: { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' },
  }
  const fila = (servico: 'nfe' | 'cte' | 'nfse', documento: string) => {
    const k = `${servico}:${documento}`
    if (!filas.has(k)) filas.set(k, { docs: [], entregue: 0, acabou_em: null, bloqueada_ate: 0, por_numero: [] })
    return filas.get(k)!
  }
  const titular = (p: PedidoRecebido) => /:([0-9A-Z]{14})$/.exec(p.certificado ?? '')?.[1] ?? null

  const soap = (servico: 'nfe' | 'cte', ret: string): RespostaSimulada => {
    const [ns, op] = servico === 'nfe' ? [`${NFE}/wsdl/NFeDistribuicaoDFe`, 'nfeDistDFeInteresse'] : [`${CTE}/wsdl/CTeDistribuicaoDFe`, 'cteDistDFeInteresse']
    return { corpo: `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><${op}Response xmlns="${ns}"><${op}Result>${ret}</${op}Result></${op}Response></soap:Body></soap:Envelope>`, cabecalhos: { 'content-type': 'application/soap+xml' } }
  }

  function distribuicao(servico: 'nfe' | 'cte', p: PedidoRecebido): RespostaSimulada {
    const corpo = p.corpo.toString()
    const ns = servico === 'nfe' ? NFE : CTE
    const pedido = /<distDFeInt[\s\S]*<\/distDFeInt>/.exec(corpo)?.[0] ?? ''
    xmls[servico === 'nfe' ? 'distDFeInt' : 'distCTe'].add(pedido)
    const d = lerXml(pedido, 'pedido').distDFeInt
    const documento = (d.CNPJ ?? d.CPF) as string
    const ult = Number(d.distNSU?.ultNSU ?? 0)
    const f = fila(servico, documento)
    const agora = estado.agora().getTime()
    const maximo = f.docs.at(-1)?.nsu ?? 0
    const responder = (cStat: string, xMotivo: string, ultNSU: number, lote = '') => {
      const ret = `<retDistDFeInt xmlns="${ns}" versao="${servico === 'nfe' ? '1.01' : '1.00'}"><tpAmb>${d.tpAmb}</tpAmb><verAplic>1.7.6</verAplic><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo><dhResp>${servico === 'nfe' ? brasilia(estado.agora()) : brasilia(estado.agora()).slice(0, 19)}</dhResp><ultNSU>${nsu(ultNSU)}</ultNSU><maxNSU>${nsu(maximo)}</maxNSU>${lote}</retDistDFeInt>`
      xmls[servico === 'nfe' ? 'retDistDFeInt' : 'retDistCTe'].add(ret)
      return soap(servico, ret)
    }
    if (servico === 'cte' && !d.cUFAutor) return responder('215', 'Rejeicao: Falha no schema XML', 0)
    if (documento.slice(0, 8) !== titular(p)?.slice(0, 8)) return responder('593', 'Rejeicao: CNPJ-Base consultado difere do CNPJ-Base do Certificado Digital', 0)
    const indevido = () => {
      f.bloqueada_ate = agora + HORA
      return responder('656', 'Rejeicao: Consumo Indevido (Deve ser utilizado o ultNSU nas solicitacoes subsequentes. Tente apos 1 hora)', f.entregue)
    }
    if (d.consNSU) {
      f.por_numero = [...f.por_numero.filter((t) => t > agora - HORA), agora]
      if (agora < f.bloqueada_ate || f.por_numero.length > 20) return indevido()
      const x = f.docs.find((y) => y.nsu === Number(d.consNSU.NSU))
      return x ? responder('138', 'Documento localizado', x.nsu, `<loteDistDFeInt><docZip NSU="${nsu(x.nsu)}" schema="${x.tipo}">${zip(x.xml)}</docZip></loteDistDFeInt>`) : responder('137', 'Nenhum documento localizado', 0)
    }
    if (agora < f.bloqueada_ate || ult < f.entregue || (f.acabou_em !== null && agora < f.acabou_em + HORA)) return indevido()
    f.acabou_em = null
    const lote = f.docs.filter((x) => x.nsu > ult).slice(0, 50)
    const ultimo = lote.at(-1)?.nsu ?? maximo
    f.entregue = ultimo
    if (ultimo >= maximo) f.acabou_em = agora
    if (!lote.length) return responder('137', 'Nenhum documento localizado', ultimo)
    return responder('138', 'Documento localizado', ultimo, `<loteDistDFeInt>${lote.map((x) => `<docZip NSU="${nsu(x.nsu)}" schema="${x.tipo}">${x.xml.startsWith('CRU:') ? x.xml.slice(4) : zip(x.xml)}</docZip>`).join('')}</loteDistDFeInt>`)
  }

  function recepcao(p: PedidoRecebido): RespostaSimulada {
    const env = /<envEvento[\s\S]*<\/envEvento>/.exec(p.corpo.toString())?.[0] ?? ''
    xmls.envEvento.add(env)
    const evento = /<evento[\s\S]*<\/evento>/.exec(env)![0]
    const inf = lerXml(evento, 'evento').evento.infEvento
    const cert = /<X509Certificate>([^<]+)</.exec(evento)![1]!
    const s = new SignedXml({ publicCert: new X509Certificate(Buffer.from(cert, 'base64')).toString(), getCertFromKeyInfo: () => null })
    s.loadSignature(/<Signature[\s\S]*<\/Signature>/.exec(evento)![0])
    const responder = (cStat: string, xMotivo: string, registrado: boolean): RespostaSimulada => {
      const ret = `<retEnvEvento xmlns="${NFE}" versao="1.00"><idLote>1</idLote><tpAmb>1</tpAmb><verAplic>AN_1.4.3</verAplic><cOrgao>91</cOrgao><cStat>128</cStat><xMotivo>Lote de evento processado</xMotivo><retEvento versao="1.00"><infEvento><tpAmb>1</tpAmb><verAplic>AN_1.4.3</verAplic><cOrgao>91</cOrgao><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo><chNFe>${inf.chNFe}</chNFe><tpEvento>${inf.tpEvento}</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${brasilia(estado.agora())}</dhRegEvento>${registrado ? `<nProt>891${String(eventos.size).padStart(12, '0')}</nProt>` : ''}</infEvento></retEvento></retEnvEvento>`
      xmls.retEnvEvento.add(ret)
      return { corpo: `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="${NFE}/wsdl/NFeRecepcaoEvento4">${ret}</nfeResultMsg></soap:Body></soap:Envelope>` }
    }
    if (!s.checkSignature(evento)) return responder('297', 'Rejeicao: Assinatura difere do calculado', false)
    if (inf.CNPJ !== titular(p)) return responder('213', 'Rejeicao: CNPJ-Base do Autor difere do CNPJ-Base do Certificado Digital', false)
    if (estado.recusa_evento) return responder(estado.recusa_evento.cStat, estado.recusa_evento.xMotivo, false)
    const k = inf['@Id'] as string
    if (eventos.has(k)) return responder('573', 'Rejeicao: Duplicidade de evento', false)
    eventos.set(k, { tipo: inf.tpEvento, documento: inf.CNPJ, justificativa: inf.detEvento.xJust ?? null })
    const registro = responder('135', 'Evento registrado e vinculado a NF-e', true)
    registrar(inf.chNFe, `<procEventoNFe xmlns="${NFE}" versao="1.00">${evento}${/<retEvento[\s\S]*<\/retEvento>/.exec(String(registro.corpo))![0]}</procEventoNFe>`)
    if (estado.derrubar_evento) return { derrubar: true }
    if (estado.segurar_evento) return { ...registro, atraso_ms: 60_000 }
    return registro
  }

  const registrar = (chave: string, proc: string) => void daNota.set(chave, [...(daNota.get(chave) ?? []), proc])

  function protocolo(p: PedidoRecebido): RespostaSimulada {
    const pedido = /<consSitNFe[\s\S]*<\/consSitNFe>/.exec(p.corpo.toString())![0]
    xmls.consSitNFe.add(pedido)
    const { chNFe, tpAmb } = lerXml(pedido, 'pedido').consSitNFe
    const ret = `<retConsSitNFe xmlns="${NFE}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><verAplic>UF_1.0</verAplic><cStat>${estado.consulta.cStat}</cStat><xMotivo>${estado.consulta.xMotivo}</xMotivo><cUF>${chNFe.slice(0, 2)}</cUF><dhRecbto>${brasilia(estado.agora())}</dhRecbto><chNFe>${chNFe}</chNFe>${estado.uf_atrasada ? '' : (daNota.get(chNFe) ?? []).join('')}</retConsSitNFe>`
    xmls.retConsSitNFe.add(ret)
    return { corpo: `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="${NFE}/wsdl/NFeConsultaProtocolo4">${ret}</nfeResultMsg></soap:Body></soap:Envelope>` }
  }

  function adn(p: PedidoRecebido): RespostaSimulada {
    const u = new URL(p.caminho, 'https://x')
    const documento = u.searchParams.get('cnpjConsulta')!
    const base = { TipoAmbiente: 'PRODUCAO', VersaoAplicativo: '1.0.0', DataHoraProcessamento: estado.agora().toISOString() }
    const json = (status: number, corpo: object): RespostaSimulada => ({ status, corpo: JSON.stringify({ ...corpo, ...base }), cabecalhos: { 'content-type': 'application/json' } })
    if (documento.slice(0, 8) !== titular(p)?.slice(0, 8)) return json(400, { StatusProcessamento: 'REJEICAO', LoteDFe: null, Alertas: null, Erros: [{ Codigo: 'E2220', Descricao: 'CNPJ sem permissão para o certificado.', Complemento: null }] })
    const lote = fila('nfse', documento).docs.filter((x) => x.nsu > Number(u.pathname.split('/').at(-1))).slice(0, 50)
    if (!lote.length) return json(404, { StatusProcessamento: 'NENHUM_DOCUMENTO_LOCALIZADO', LoteDFe: [], Alertas: null, Erros: [{ Codigo: 'E2220', Descricao: 'Nenhum documento localizado', Complemento: null }] })
    return json(200, { StatusProcessamento: 'DOCUMENTOS_LOCALIZADOS', LoteDFe: lote.map((x) => ({ NSU: x.nsu, ChaveAcesso: /(?:NFS|EVT)(\d{50})/.exec(x.xml)?.[1] ?? null, TipoDocumento: x.tipo, TipoEvento: x.tipo === 'EVENTO' ? 'CANCELAMENTO' : null, ArquivoXml: zip(x.xml), DataHoraGeracao: base.DataHoraProcessamento })), Alertas: null, Erros: null })
  }

  function serpro(p: PedidoRecebido): RespostaSimulada {
    if (p.caminho === '/token') return { corpo: JSON.stringify({ access_token: 'token-de-teste', token_type: 'Bearer', expires_in: 3600 }) }
    if (p.cabecalhos.authorization !== 'Bearer token-de-teste') return { status: 401, corpo: '{}' }
    const c = cadastros.get(p.caminho.split('/').at(-1)!)
    return c ? { corpo: JSON.stringify(c) } : { status: 404, corpo: '{"mensagem":"nao encontrado"}' }
  }

  const passar = (f: (p: PedidoRecebido) => RespostaSimulada) => (p: PedidoRecebido) => {
    const r = estado.antes(p)
    return r && Object.keys(r).join() !== 'atraso_ms' ? r : { ...f(p), ...r }
  }
  const [nfeSrv, cteSrv, adnSrv, serproSrv] = await Promise.all([
    servidorHttps([...conectores[0]!.hosts, ...conectores[0]!.hosts_teste!], passar((p) => (p.caminho.includes('RecepcaoEvento') ? recepcao(p) : /nfeconsulta/i.test(p.caminho) ? protocolo(p) : distribuicao('nfe', p))), { mtls: true }),
    servidorHttps([...conectores[1]!.hosts, ...conectores[1]!.hosts_teste!], passar((p) => distribuicao('cte', p)), { mtls: true }),
    servidorHttps([...conectores[2]!.hosts, ...conectores[2]!.hosts_teste!], passar(adn), { mtls: true }),
    servidorHttps(conectores[3]!.hosts, passar(serpro)),
  ])
  const todos = [nfeSrv, cteSrv, adnSrv, serproSrv]
  let sequencia = 0
  return {
    estado, eventos, cadastros, xmls, fila, registrar,
    /** Põe um documento na fila do CNPJ, com o próximo NSU (a numeração tem saltos, como a de verdade). */
    publicar(servico: 'nfe' | 'cte' | 'nfse', documento: string, tipo: string, xml: string) {
      const n = (sequencia += 1 + (sequencia % 3))
      fila(servico, documento).docs.push({ nsu: n, tipo, xml })
      return n
    },
    pedidos: (servico: 'nfe' | 'cte' | 'nfse' | 'serpro') => ({ nfe: nfeSrv, cte: cteSrv, nfse: adnSrv, serpro: serproSrv })[servico].recebidos,
    /** A SEFAZ da UF não mostra evento nenhum da nota, embora o Ambiente Nacional tenha. */
    ufSemEventos: (chave: string) => void daNota.delete(chave),
    limpar() {
      for (const s of todos) s.recebidos.length = 0
      filas.clear()
      eventos.clear()
      daNota.clear()
      cadastros.clear()
      Object.assign(estado, { antes: () => null, recusa_evento: null, derrubar_evento: false, segurar_evento: false, uf_atrasada: false, consulta: { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' } })
    },
    rede: { ca: [AC_TESTE_PEM], resolver: (h: string) => todos.map((s) => s.resolver(h)).find((r) => r !== null) ?? null },
    fechar: () => Promise.all(todos.map((s) => s.fechar())),
  }
}
export type Simulador = Awaited<ReturnType<typeof simulador>>

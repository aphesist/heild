import type { ContextoConector } from '@heild/conectores'
import { NS_NFE as NS } from '@heild/cofre'
import { dataHora, documentoDe, foraDoFormato, texto, type No } from '../xml.ts'
import { CODIGO_DA_UF } from '../uf.ts'
import { chamarSoap, comCertificado, recusaDaSefaz } from './dfe.ts'

/**
 * A consulta de protocolo (NFeConsultaProtocolo4), na SEFAZ que autorizou a nota. Endereços da "Relação
 * de Serviços Web" do portal da NF-e, produção e homologação, lidos em 23/12/2026.
 */
const WSDL = `${NS}/wsdl/NFeConsultaProtocolo4`

type Enderecos = { producao: string; teste: string }
const PROPRIOS: Record<string, Enderecos> = {
  AM: { producao: 'https://nfe.sefaz.am.gov.br/services2/services/NfeConsulta4', teste: 'https://homnfe.sefaz.am.gov.br/services2/services/NfeConsulta4' },
  BA: { producao: 'https://nfe.sefaz.ba.gov.br/webservices/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx', teste: 'https://hnfe.sefaz.ba.gov.br/webservices/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx' },
  GO: { producao: 'https://nfe.sefaz.go.gov.br/nfe/services/NFeConsultaProtocolo4', teste: 'https://homolog.sefaz.go.gov.br/nfe/services/NFeConsultaProtocolo4' },
  MG: { producao: 'https://nfe.fazenda.mg.gov.br/nfe2/services/NFeConsultaProtocolo4', teste: 'https://hnfe.fazenda.mg.gov.br/nfe2/services/NFeConsultaProtocolo4' },
  MS: { producao: 'https://nfe.sefaz.ms.gov.br/ws/NFeConsultaProtocolo4', teste: 'https://hom.nfe.sefaz.ms.gov.br/ws/NFeConsultaProtocolo4' },
  MT: { producao: 'https://nfe.sefaz.mt.gov.br/nfews/v2/services/NfeConsulta4', teste: 'https://homologacao.sefaz.mt.gov.br/nfews/v2/services/NfeConsulta4' },
  PE: { producao: 'https://nfe.sefaz.pe.gov.br/nfe-service/services/NFeConsultaProtocolo4', teste: 'https://nfehomolog.sefaz.pe.gov.br/nfe-service/services/NFeConsultaProtocolo4' },
  PR: { producao: 'https://nfe.sefa.pr.gov.br/nfe/NFeConsultaProtocolo4', teste: 'https://homologacao.nfe.sefa.pr.gov.br/nfe/NFeConsultaProtocolo4' },
  RS: { producao: 'https://nfe.sefazrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx', teste: 'https://nfe-homologacao.sefazrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx' },
  SP: { producao: 'https://nfe.fazenda.sp.gov.br/ws/nfeconsultaprotocolo4.asmx', teste: 'https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeconsultaprotocolo4.asmx' },
  // SEFAZ Virtual do Ambiente Nacional.
  MA: { producao: 'https://www.sefazvirtual.fazenda.gov.br/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx', teste: 'https://hom.sefazvirtual.fazenda.gov.br/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx' },
}
/** SEFAZ Virtual do RS: todas as outras UF. */
const SVRS: Enderecos = { producao: 'https://nfe.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx', teste: 'https://nfe-homologacao.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx' }

const POR_CODIGO = new Map(Object.entries(CODIGO_DA_UF).map(([uf, codigo]) => [codigo, PROPRIOS[uf] ?? SVRS]))
const TODOS = [...Object.values(PROPRIOS), SVRS]
const hosts = (a: 'producao' | 'teste') => TODOS.map((e) => new URL(e[a]).hostname)

export const HOSTS_CONSULTA = { producao: hosts('producao'), teste: hosts('teste') }
export const PEDIDOS_CONSULTA = TODOS.flatMap((e) => [comCertificado('POST', e.producao), comCertificado('POST', e.teste)])
/** O endereço que responde pela chave: a UF são os dois primeiros algarismos. */
export const enderecoDaConsulta = (chave: string, ambiente: 'producao' | 'teste') => POR_CODIGO.get(chave.slice(0, 2))?.[ambiente] ?? null

/** Autorizada, cancelada, denegada e as variações fora do prazo: a nota foi achada e os eventos vêm juntos. */
const ACHADA = new Set(['100', '101', '110', '150', '151', '155', '301', '302', '303'])

export interface EventoNaSefaz {
  tipo: string
  sequencia: number
  documento: string | null
  protocolo: string | null
  registrado_em: Date | null
}

/** Os eventos que a SEFAZ autorizadora tem desta nota. */
export async function eventosNaSefaz(x: ContextoConector, chave: string): Promise<EventoNaSefaz[]> {
  const url = enderecoDaConsulta(chave, x.ambiente)
  if (!url) throw foraDoFormato('A UF da chave de acesso')
  const corpo = await chamarSoap(x, { url, acao: `${WSDL}/nfeConsultaNF`, sigla: 'NF-e', corpo: `<nfeDadosMsg xmlns="${WSDL}"><consSitNFe xmlns="${NS}" versao="4.00"><tpAmb>${x.ambiente === 'producao' ? 1 : 2}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${chave}</chNFe></consSitNFe></nfeDadosMsg>` })
  const ret = corpo.nfeResultMsg?.retConsSitNFe as No | undefined
  const cStat = texto(ret?.cStat)
  if (!ret || !cStat) throw foraDoFormato('A resposta da consulta de protocolo')
  if (!ACHADA.has(cStat)) throw recusaDaSefaz(cStat, texto(ret.xMotivo), x)
  return ([ret.procEventoNFe ?? []].flat() as No[]).map((p) => {
    const pedido = p.evento?.infEvento as No | undefined
    const resposta = p.retEvento?.[0]?.infEvento as No | undefined
    return { tipo: texto(pedido?.tpEvento) ?? '', sequencia: Number(texto(pedido?.nSeqEvento) ?? 0), documento: documentoDe(pedido), protocolo: texto(resposta?.nProt), registrado_em: dataHora(resposta?.dhRegEvento) }
  })
}

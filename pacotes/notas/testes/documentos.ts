/** Documentos fiscais de teste no leiaute oficial (conferidos contra o XSD em `formatos.test.ts`). */

const NFE = 'http://www.portalfiscal.inf.br/nfe'
const CTE = 'http://www.portalfiscal.inf.br/cte'
const NFSE = 'http://www.sped.fazenda.gov.br/nfse'

export const FORNECEDOR = '11222333000181'
export const TRANSPORTADORA = '44555666000181'
const reais = (centavos: number) => (centavos / 100).toFixed(2)
const nome = (d: string) => `Empresa ${d}`

/** Chave de acesso com dígito: UF, ano e mês, emitente, modelo, série, número, tipo, código. */
export function chaveDe(o: { emitente: string; modelo: '55' | '57'; numero: number; serie?: number; em: string }) {
  const c = `35${o.em.slice(2, 4)}${o.em.slice(5, 7)}${o.emitente}${o.modelo}${String(o.serie ?? 1).padStart(3, '0')}${String(o.numero).padStart(9, '0')}1${String((o.numero * 7919) % 100_000_000).padStart(8, '0')}`
  let soma = 0
  for (let i = c.length - 1, p = 2; i >= 0; i--, p = p === 9 ? 2 : p + 1) soma += (c.charCodeAt(i) - 48) * p
  return c + (soma % 11 < 2 ? 0 : 11 - (soma % 11))
}

/** A assinatura do fornecedor não é conferida na captura: aqui ela só tem a forma do leiaute. */
const assinatura = (id: string) => {
  const c14n = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315', ds = 'http://www.w3.org/2000/09/xmldsig#'
  return `<Signature xmlns="${ds}"><SignedInfo><CanonicalizationMethod Algorithm="${c14n}"/><SignatureMethod Algorithm="${ds}rsa-sha1"/><Reference URI="#${id}"><Transforms><Transform Algorithm="${ds}enveloped-signature"/><Transform Algorithm="${c14n}"/></Transforms><DigestMethod Algorithm="${ds}sha1"/><DigestValue>MDEyMzQ1Njc4OTAxMjM0NTY3ODk=</DigestValue></Reference></SignedInfo><SignatureValue>AAAA</SignatureValue><KeyInfo><X509Data><X509Certificate>AAAA</X509Certificate></X509Data></KeyInfo></Signature>`
}

export interface NotaDeTeste {
  emitente?: string
  destinatario: string
  numero: number
  serie?: number
  /** `AAAA-MM-DDTHH:MM:SS-03:00`. */
  em: string
  valor?: number
  autxml?: string
  tpNF?: '0' | '1'
}
const daNota = (n: NotaDeTeste) => ({ emitente: FORNECEDOR, serie: 1, valor: 10_000, tpNF: '1' as const, ...n })
export const chaveNFe = (n: NotaDeTeste) => chaveDe({ emitente: n.emitente ?? FORNECEDOR, modelo: '55', numero: n.numero, serie: n.serie, em: n.em })
const protocolo = (n: number) => `135${String(n).padStart(12, '0')}`

export function resNFe(n: NotaDeTeste, o: { situacao?: '1' | '2' | '3' } = {}) {
  const x = daNota(n)
  return `<?xml version="1.0" encoding="UTF-8"?><resNFe xmlns="${NFE}" versao="1.01"><chNFe>${chaveNFe(x)}</chNFe><CNPJ>${x.emitente}</CNPJ><xNome>${nome(x.emitente)}</xNome><IE>123456789</IE><dhEmi>${x.em}</dhEmi><tpNF>${x.tpNF}</tpNF><vNF>${reais(x.valor)}</vNF><digVal>MDEyMzQ1Njc4OTAxMjM0NTY3ODk=</digVal><dhRecbto>${x.em}</dhRecbto><nProt>${protocolo(x.numero)}</nProt><cSitNFe>${o.situacao ?? '1'}</cSitNFe></resNFe>`
}

const endereco = (tag: string) => `<${tag}><xLgr>Rua Um</xLgr><nro>10</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><xMun>Sao Paulo</xMun><UF>SP</UF><CEP>01001000</CEP></${tag}>`

export function procNFe(n: NotaDeTeste) {
  const x = daNota(n), chave = chaveNFe(x), v = reais(x.valor), icms = reais(Math.round(x.valor * 0.18)), pis = reais(Math.round(x.valor * 0.0165)), cofins = reais(Math.round(x.valor * 0.076))
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="${NFE}" versao="4.00"><NFe xmlns="${NFE}"><infNFe versao="4.00" Id="NFe${chave}"><ide><cUF>35</cUF><cNF>${chave.slice(35, 43)}</cNF><natOp>Venda de mercadoria</natOp><mod>55</mod><serie>${x.serie}</serie><nNF>${x.numero}</nNF><dhEmi>${x.em}</dhEmi><tpNF>${x.tpNF}</tpNF><idDest>1</idDest><cMunFG>3550308</cMunFG><tpImp>1</tpImp><tpEmis>1</tpEmis><cDV>${chave.at(-1)}</cDV><tpAmb>1</tpAmb><finNFe>1</finNFe><indFinal>0</indFinal><indPres>1</indPres><procEmi>0</procEmi><verProc>1.0</verProc></ide>` +
    `<emit><CNPJ>${x.emitente}</CNPJ><xNome>${nome(x.emitente)}</xNome>${endereco('enderEmit')}<IE>123456789</IE><CRT>3</CRT></emit><dest><CNPJ>${x.destinatario}</CNPJ><xNome>${nome(x.destinatario)}</xNome>${endereco('enderDest')}<indIEDest>9</indIEDest></dest>${x.autxml ? `<autXML><CNPJ>${x.autxml}</CNPJ></autXML>` : ''}` +
    `<det nItem="1"><prod><cProd>001</cProd><cEAN>SEM GTIN</cEAN><xProd>Farinha &amp; fermento</xProd><NCM>11010010</NCM><CFOP>5102</CFOP><uCom>KG</uCom><qCom>1.0000</qCom><vUnCom>${v}</vUnCom><vProd>${v}</vProd><cEANTrib>SEM GTIN</cEANTrib><uTrib>KG</uTrib><qTrib>1.0000</qTrib><vUnTrib>${v}</vUnTrib><indTot>1</indTot></prod><imposto><ICMS><ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>${v}</vBC><pICMS>18.00</pICMS><vICMS>${icms}</vICMS></ICMS00></ICMS><PIS><PISAliq><CST>01</CST><vBC>${v}</vBC><pPIS>1.65</pPIS><vPIS>${pis}</vPIS></PISAliq></PIS><COFINS><COFINSAliq><CST>01</CST><vBC>${v}</vBC><pCOFINS>7.60</pCOFINS><vCOFINS>${cofins}</vCOFINS></COFINSAliq></COFINS></imposto></det>` +
    `<total><ICMSTot><vBC>${v}</vBC><vICMS>${icms}</vICMS><vICMSDeson>0.00</vICMSDeson><vFCP>0.00</vFCP><vBCST>0.00</vBCST><vST>0.00</vST><vFCPST>0.00</vFCPST><vFCPSTRet>0.00</vFCPSTRet><vProd>${v}</vProd><vFrete>0.00</vFrete><vSeg>0.00</vSeg><vDesc>0.00</vDesc><vII>0.00</vII><vIPI>0.00</vIPI><vIPIDevol>0.00</vIPIDevol><vPIS>${pis}</vPIS><vCOFINS>${cofins}</vCOFINS><vOutro>0.00</vOutro><vNF>${v}</vNF></ICMSTot></total><transp><modFrete>9</modFrete></transp><pag><detPag><tPag>01</tPag><vPag>${v}</vPag></detPag></pag></infNFe>${assinatura(`NFe${chave}`)}</NFe>` +
    `<protNFe versao="4.00"><infProt><tpAmb>1</tpAmb><verAplic>SP_NFE_PL009</verAplic><chNFe>${chave}</chNFe><dhRecbto>${x.em}</dhRecbto><nProt>${protocolo(x.numero)}</nProt><digVal>MDEyMzQ1Njc4OTAxMjM0NTY3ODk=</digVal><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe></nfeProc>`
}

export function resEvento(n: NotaDeTeste, tipo: string, descricao: string, em = n.em) {
  return `<?xml version="1.0" encoding="UTF-8"?><resEvento xmlns="${NFE}" versao="1.01"><cOrgao>35</cOrgao><CNPJ>${n.emitente ?? FORNECEDOR}</CNPJ><chNFe>${chaveNFe(n)}</chNFe><dhEvento>${em}</dhEvento><tpEvento>${tipo}</tpEvento><nSeqEvento>1</nSeqEvento><xEvento>${descricao}</xEvento><dhRecbto>${em}</dhRecbto><nProt>${protocolo(n.numero + 500_000)}</nProt></resEvento>`
}

export function procEventoNFe(n: NotaDeTeste, em = n.em) {
  const chave = chaveNFe(n), id = `ID110111${chave}01`, quem = n.emitente ?? FORNECEDOR
  return `<?xml version="1.0" encoding="UTF-8"?><procEventoNFe xmlns="${NFE}" versao="1.00"><evento versao="1.00"><infEvento Id="${id}"><cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${quem}</CNPJ><chNFe>${chave}</chNFe><dhEvento>${em}</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>${protocolo(n.numero)}</nProt><xJust>Pedido cancelado pelo comprador</xJust></detEvento></infEvento>${assinatura(id)}</evento><retEvento versao="1.00"><infEvento><tpAmb>1</tpAmb><verAplic>1</verAplic><cOrgao>35</cOrgao><cStat>135</cStat><xMotivo>Evento registrado e vinculado a NF-e</xMotivo><chNFe>${chave}</chNFe><tpEvento>110111</tpEvento><xEvento>Cancelamento registrado</xEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${em}</dhRegEvento><nProt>${protocolo(n.numero + 500_000)}</nProt></infEvento></retEvento></procEventoNFe>`
}

export interface FreteDeTeste {
  remetente: string
  destinatario: string
  /** 0 remetente, 3 destinatário. */
  toma: '0' | '3'
  numero: number
  em: string
  valor?: number
}
export const chaveCTe = (f: FreteDeTeste) => chaveDe({ emitente: TRANSPORTADORA, modelo: '57', numero: f.numero, em: f.em })
const enderecoCTe = (tag: string) => `<${tag}><xLgr>Rua Um</xLgr><nro>10</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><xMun>Sao Paulo</xMun><CEP>01001000</CEP><UF>SP</UF></${tag}>`

export function procCTe(f: FreteDeTeste) {
  const chave = chaveCTe(f), v = reais(f.valor ?? 5_000)
  return `<?xml version="1.0" encoding="UTF-8"?><cteProc xmlns="${CTE}" versao="4.00"><CTe xmlns="${CTE}"><infCte versao="4.00" Id="CTe${chave}"><ide><cUF>35</cUF><cCT>${chave.slice(35, 43)}</cCT><CFOP>5353</CFOP><natOp>Transporte de cargas</natOp><mod>57</mod><serie>1</serie><nCT>${f.numero}</nCT><dhEmi>${f.em}</dhEmi><tpImp>1</tpImp><tpEmis>1</tpEmis><cDV>${chave.at(-1)}</cDV><tpAmb>1</tpAmb><tpCTe>0</tpCTe><procEmi>0</procEmi><verProc>1.0</verProc><cMunEnv>3550308</cMunEnv><xMunEnv>Sao Paulo</xMunEnv><UFEnv>SP</UFEnv><modal>01</modal><tpServ>0</tpServ><cMunIni>3550308</cMunIni><xMunIni>Sao Paulo</xMunIni><UFIni>SP</UFIni><cMunFim>3550308</cMunFim><xMunFim>Sao Paulo</xMunFim><UFFim>SP</UFFim><retira>1</retira><indIEToma>9</indIEToma><toma3><toma>${f.toma}</toma></toma3></ide>` +
    `<emit><CNPJ>${TRANSPORTADORA}</CNPJ><IE>123456789</IE><xNome>${nome(TRANSPORTADORA)}</xNome>${enderecoCTe('enderEmit')}<CRT>3</CRT></emit><rem><CNPJ>${f.remetente}</CNPJ><xNome>${nome(f.remetente)}</xNome>${enderecoCTe('enderReme')}</rem><dest><CNPJ>${f.destinatario}</CNPJ><xNome>${nome(f.destinatario)}</xNome>${enderecoCTe('enderDest')}</dest><vPrest><vTPrest>${v}</vTPrest><vRec>${v}</vRec></vPrest><imp><ICMS><ICMS00><CST>00</CST><vBC>${v}</vBC><pICMS>12.00</pICMS><vICMS>${reais(Math.round((f.valor ?? 5_000) * 0.12))}</vICMS></ICMS00></ICMS></imp>` +
    `<infCTeNorm><infCarga><vCarga>1000.00</vCarga><proPred>Farinha</proPred><infQ><cUnid>01</cUnid><tpMed>PESO BRUTO</tpMed><qCarga>100.0000</qCarga></infQ></infCarga><infModal versaoModal="4.00"><rodo><RNTRC>12345678</RNTRC></rodo></infModal></infCTeNorm></infCte><infCTeSupl><qrCodCTe>https://nfe.fazenda.sp.gov.br/CTeConsulta/qrCode?chCTe=${chave}&amp;tpAmb=1</qrCodCTe></infCTeSupl>${assinatura(`CTe${chave}`)}</CTe>` +
    `<protCTe versao="4.00"><infProt><tpAmb>1</tpAmb><verAplic>1</verAplic><chCTe>${chave}</chCTe><dhRecbto>${f.em}</dhRecbto><nProt>${protocolo(f.numero)}</nProt><digVal>MDEyMzQ1Njc4OTAxMjM0NTY3ODk=</digVal><cStat>100</cStat><xMotivo>Autorizado o uso do CT-e</xMotivo></infProt></protCTe></cteProc>`
}

export function procEventoCTe(f: FreteDeTeste) {
  const chave = chaveCTe(f), id = `ID110111${chave}001`
  return `<?xml version="1.0" encoding="UTF-8"?><procEventoCTe xmlns="${CTE}" versao="4.00"><eventoCTe versao="4.00"><infEvento Id="${id}"><cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${TRANSPORTADORA}</CNPJ><chCTe>${chave}</chCTe><dhEvento>${f.em}</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><detEvento versaoEvento="4.00"><evCancCTe><descEvento>Cancelamento</descEvento><nProt>${protocolo(f.numero)}</nProt><xJust>Carga nao embarcada no prazo</xJust></evCancCTe></detEvento></infEvento>${assinatura(id)}</eventoCTe><retEventoCTe versao="4.00"><infEvento><tpAmb>1</tpAmb><verAplic>1</verAplic><cOrgao>35</cOrgao><cStat>135</cStat><xMotivo>Evento registrado e vinculado a CT-e</xMotivo><chCTe>${chave}</chCTe><tpEvento>110111</tpEvento><xEvento>Cancelamento</xEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${f.em}</dhRegEvento><nProt>${protocolo(f.numero + 500_000)}</nProt></infEvento></retEventoCTe></procEventoCTe>`
}

export interface ServicoDeTeste {
  prestador: string
  tomador: string
  numero: number
  em: string
  competencia?: string
  valor?: number
  iss_retido?: boolean
}
/** Município, ambiente, tipo de inscrição, inscrição, número, ano e mês, código e dígito: 50 posições. */
export const chaveNFSe = (n: ServicoDeTeste) => `355030822${n.prestador}${String(n.numero).padStart(13, '0')}${n.em.slice(2, 4)}${n.em.slice(5, 7)}${String(n.numero % 1_000_000_000).padStart(9, '0')}7`

export function nfse(n: ServicoDeTeste) {
  const valor = n.valor ?? 100_000, iss = Math.round(valor * 0.05), chave = chaveNFSe(n), idDps = `DPS35503082${n.prestador}00001${String(n.numero).padStart(15, '0')}`
  return `<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="${NFSE}" versao="1.01"><infNFSe Id="NFS${chave}"><xLocEmi>Sao Paulo</xLocEmi><xLocPrestacao>Sao Paulo</xLocPrestacao><nNFSe>${n.numero}</nNFSe><cLocIncid>3550308</cLocIncid><xLocIncid>Sao Paulo</xLocIncid><xTribNac>Contabilidade</xTribNac><verAplic>SefinNac_1.0</verAplic><ambGer>2</ambGer><tpEmis>1</tpEmis><cStat>100</cStat><dhProc>${n.em}</dhProc><nDFSe>${n.numero}</nDFSe><emit><CNPJ>${n.prestador}</CNPJ><xNome>${nome(n.prestador)}</xNome><enderNac><xLgr>Rua Um</xLgr><nro>10</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><UF>SP</UF><CEP>01001000</CEP></enderNac></emit><valores><vBC>${reais(valor)}</vBC><pAliqAplic>5.00</pAliqAplic><vISSQN>${reais(iss)}</vISSQN>${n.iss_retido ? `<vTotalRet>${reais(iss)}</vTotalRet>` : ''}<vLiq>${reais(n.iss_retido ? valor - iss : valor)}</vLiq></valores>` +
    `<DPS versao="1.01"><infDPS Id="${idDps}"><tpAmb>1</tpAmb><dhEmi>${n.em}</dhEmi><verAplic>teste</verAplic><serie>1</serie><nDPS>${n.numero}</nDPS><dCompet>${n.competencia ?? n.em.slice(0, 10)}</dCompet><tpEmit>1</tpEmit><cLocEmi>3550308</cLocEmi><prest><CNPJ>${n.prestador}</CNPJ><regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib></prest><toma><CNPJ>${n.tomador}</CNPJ><xNome>${nome(n.tomador)}</xNome></toma><serv><locPrest><cLocPrestacao>3550308</cLocPrestacao></locPrest><cServ><cTribNac>171901</cTribNac><xDescServ>Servico de contabilidade</xDescServ></cServ></serv><valores><vServPrest><vServ>${reais(valor)}</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>${n.iss_retido ? 2 : 1}</tpRetISSQN></tribMun><totTrib><indTotTrib>0</indTotTrib></totTrib></trib></valores></infDPS></DPS></infNFSe>${assinatura(`NFS${chave}`)}</NFSe>`
}

export function eventoNFSe(n: ServicoDeTeste) {
  const chave = chaveNFSe(n), pre = `PRE${chave}101101`, evt = `EVT${chave}101101001`
  return `<?xml version="1.0" encoding="UTF-8"?><evento xmlns="${NFSE}" versao="1.01"><infEvento Id="${evt}"><verAplic>SefinNac_1.0</verAplic><ambGer>2</ambGer><nSeqEvento>1</nSeqEvento><dhProc>${n.em}</dhProc><nDFSe>${n.numero + 1}</nDFSe><pedRegEvento versao="1.01"><infPedReg Id="${pre}"><tpAmb>1</tpAmb><verAplic>teste</verAplic><dhEvento>${n.em}</dhEvento><CNPJAutor>${n.prestador}</CNPJAutor><chNFSe>${chave}</chNFSe><e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo><xMotivo>Servico lancado em duplicidade</xMotivo></e101101></infPedReg>${assinatura(pre)}</pedRegEvento></infEvento>${assinatura(evt)}</evento>`
}

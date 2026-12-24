import { centavos, competenciaDe, dataHora, digestDe, documentoDe, foraDoFormato, lerXml, texto, type No } from './xml.ts'

/**
 * Do XML oficial ao dado da plataforma. Um leitor por leiaute; o que falta no leiaute mínimo (chave,
 * emissão, emitente) é erro de formato, e não um campo vazio que ninguém nota.
 */
export type Modelo = 'nfe' | 'cte' | 'nfse'
export type Manifestacao = 'ciencia' | 'confirmada' | 'desconhecida' | 'nao_realizada'

export interface NotaLida {
  oque: 'nota'
  modelo: Modelo
  chave: string
  completude: 'resumo' | 'completa'
  situacao: 'autorizada' | 'cancelada' | 'denegada'
  numero: string | null
  serie: string | null
  emitida_em: Date
  /** Quando o fisco autorizou: é daqui que correm os prazos da manifestação. */
  autorizada_em: Date | null
  competencia: string
  emitente: Parte
  destinatario: Parte
  valor_centavos: number
  tributos: Record<string, number | boolean>
  detalhe: Record<string, unknown>
  protocolo: string | null
  /** Documento de quem participa, e em que papel. O primeiro papel que casa com o cliente vale. */
  partes: { papel: string; documento: string }[]
  /** NF-e de entrada emitida pelo próprio dono da mercadoria (`tpNF` 0): inverte quem compra e quem vende. */
  invertida: boolean
}

export interface EventoLido {
  oque: 'evento'
  modelo: Modelo
  chave: string
  tipo: string
  sequencia: number
  descricao: string | null
  registrado_em: Date | null
  protocolo: string | null
  situacao: 'cancelada' | 'substituida' | null
  manifestacao: Manifestacao | null
  /** Só no evento inteiro: o digest da assinatura, que diz qual envio é este, e a justificativa. */
  marca: string | null
  justificativa: string | null
}

interface Parte {
  documento: string | null
  nome: string | null
}

const CHAVE_DFE = /^[0-9]{6}[0-9A-Z]{12}[0-9]{26}$/
const CHAVE_NFSE = /^[0-9A-Z]{50}$/
const parte = (n: No | undefined): Parte => ({ documento: documentoDe(n), nome: texto(n?.xNome) })
const partesDe = (...l: [string, string | null][]) => l.flatMap(([papel, documento]) => (documento ? [{ papel, documento }] : []))

export const EVENTOS_MANIFESTACAO: Record<string, Manifestacao> = { '210210': 'ciencia', '210200': 'confirmada', '210220': 'desconhecida', '210240': 'nao_realizada' }
const CANCELA_DFE = new Set(['110111', '110112'])

function exigir(oque: string, chave: string | null | undefined, forma: RegExp, emissao: unknown): { chave: string; emitida_em: Date; competencia: string } {
  const emitida_em = dataHora(emissao)
  const competencia = competenciaDe(emissao)
  if (!chave || !forma.test(chave) || !emitida_em || !competencia) throw foraDoFormato(oque)
  return { chave, emitida_em, competencia }
}

/** Número e série saem da própria chave (44 posições), iguais no resumo e no documento inteiro. */
export const daChave = (chave: string) => ({ serie: String(Number(chave.slice(22, 25))), numero: String(Number(chave.slice(25, 34))) })

function resumoNFe(r: No): NotaLida {
  const b = exigir('O resumo da NF-e', texto(r.chNFe), CHAVE_DFE, r.dhEmi)
  const emitente = parte(r)
  if (!emitente.documento) throw foraDoFormato('O resumo da NF-e')
  return {
    oque: 'nota', modelo: 'nfe', ...b, ...daChave(b.chave), completude: 'resumo', autorizada_em: dataHora(r.dhRecbto), situacao: r.cSitNFe === '3' ? 'cancelada' : r.cSitNFe === '2' ? 'denegada' : 'autorizada',
    emitente, destinatario: { documento: null, nome: null }, valor_centavos: centavos(r.vNF), tributos: {}, detalhe: {}, protocolo: texto(r.nProt), partes: partesDe(['emitente', emitente.documento]), invertida: r.tpNF === '0',
  }
}

function notaNFe(raiz: No): NotaLida {
  const inf = raiz.NFe?.infNFe as No | undefined
  const b = exigir('A NF-e', texto(inf?.['@Id'])?.replace(/^NFe/, ''), CHAVE_DFE, inf?.ide?.dhEmi ?? inf?.ide?.dEmi)
  const emitente = parte(inf!.emit)
  if (!emitente.documento) throw foraDoFormato('A NF-e')
  const destinatario = parte(inf!.dest)
  const t = (inf!.total?.ICMSTot ?? {}) as No
  const ibs = inf!.total?.IBSCBSTot as No | undefined
  const itens = (inf!.det ?? []) as No[]
  return {
    oque: 'nota', modelo: 'nfe', ...b, ...daChave(b.chave), completude: 'completa', autorizada_em: dataHora(raiz.protNFe?.infProt?.dhRecbto), situacao: ['110', '301', '302', '303'].includes(raiz.protNFe?.infProt?.cStat) ? 'denegada' : 'autorizada',
    emitente, destinatario, valor_centavos: centavos(t.vNF),
    tributos: {
      produtos: centavos(t.vProd), icms: centavos(t.vICMS), icms_st: centavos(t.vST), ipi: centavos(t.vIPI), pis: centavos(t.vPIS), cofins: centavos(t.vCOFINS),
      ...(ibs ? { ibs: centavos(ibs.gIBS?.vIBS), cbs: centavos(ibs.gCBS?.vCBS) } : {}),
    },
    detalhe: { natureza: texto(inf!.ide?.natOp), itens: itens.length, cfops: [...new Set(itens.map((d) => texto(d.prod?.CFOP)).filter(Boolean))].slice(0, 30), uf_emitente: texto(inf!.emit?.enderEmit?.UF) },
    protocolo: texto(raiz.protNFe?.infProt?.nProt),
    partes: partesDe(['emitente', emitente.documento], ['destinatario', destinatario.documento], ['transportador', documentoDe(inf!.transp?.transporta)]),
    invertida: inf!.ide?.tpNF === '0',
  }
}

function notaCTe(raiz: No): NotaLida {
  const inf = (raiz.CTe ?? raiz.CTeOS ?? raiz.CTeSimp)?.infCte as No | undefined
  const b = exigir('O CT-e', texto(inf?.['@Id'])?.replace(/^CTe/, ''), CHAVE_DFE, inf?.ide?.dhEmi)
  const i = inf!
  const emitente = parte(i.emit)
  if (!emitente.documento) throw foraDoFormato('O CT-e')
  const tomador = parte(i.ide.toma4 ?? i.toma ?? [i.rem, i.exped, i.receb, i.dest][Number(i.ide.toma3?.toma ?? NaN)])
  const icms = Object.values((i.imp?.ICMS ?? {}) as No)[0] as No | undefined
  return {
    oque: 'nota', modelo: 'cte', ...b, ...daChave(b.chave), completude: 'completa', autorizada_em: dataHora((raiz.protCTe ?? raiz.protCTeOS)?.infProt?.dhRecbto), situacao: 'autorizada', emitente,
    // Quem paga o frete é a outra ponta da operação; sem tomador, o destinatário da carga.
    destinatario: tomador.documento ? tomador : parte(i.dest), valor_centavos: centavos(i.vPrest?.vTPrest ?? i.total?.vTPrest),
    tributos: { icms: centavos(icms?.vICMS) },
    detalhe: { natureza: texto(i.ide.natOp), cfops: [texto(i.ide.CFOP)].filter(Boolean), remetente: parte(i.rem), destinatario_da_carga: parte(i.dest) },
    protocolo: texto((raiz.protCTe ?? raiz.protCTeOS)?.infProt?.nProt),
    partes: partesDe(['emitente', emitente.documento], ['tomador', tomador.documento], ['destinatario', documentoDe(i.dest)], ['remetente', documentoDe(i.rem)], ['recebedor', documentoDe(i.receb)], ['expedidor', documentoDe(i.exped)]),
    invertida: false,
  }
}

function eventoDFe(modelo: 'nfe' | 'cte', inf: No | undefined, ret: No | undefined, assinado?: No): EventoLido {
  const chave = texto(inf?.chNFe ?? inf?.chCTe)
  const tipo = texto(inf?.tpEvento)
  if (!chave || !CHAVE_DFE.test(chave) || !tipo) throw foraDoFormato('O evento')
  return {
    oque: 'evento', modelo, chave, tipo, sequencia: Number(inf!.nSeqEvento ?? 1),
    descricao: texto(inf!.xEvento) ?? texto(ret?.xEvento) ?? texto(inf!.detEvento?.descEvento) ?? texto((Object.values((inf!.detEvento ?? {}) as No).find((v) => typeof v === 'object') as No | undefined)?.descEvento),
    registrado_em: dataHora(ret?.dhRegEvento ?? inf!.dhRecbto ?? inf!.dhEvento), protocolo: texto(ret?.nProt ?? inf!.nProt),
    situacao: CANCELA_DFE.has(tipo) ? 'cancelada' : null, manifestacao: modelo === 'nfe' ? (EVENTOS_MANIFESTACAO[tipo] ?? null) : null,
    marca: digestDe(assinado), justificativa: texto(inf!.detEvento?.xJust),
  }
}

function notaNFSe(n: No): NotaLida {
  const inf = n.infNFSe as No | undefined
  const dps = inf?.DPS?.infDPS as No | undefined
  const b = exigir('A NFS-e', texto(inf?.['@Id'])?.replace(/^NFS/, ''), CHAVE_NFSE, dps?.dhEmi)
  const emit = parte(inf!.emit)
  const prestador: Parte = { documento: documentoDe(dps!.prest) ?? emit.documento, nome: texto(dps!.prest?.xNome) ?? emit.nome }
  if (!prestador.documento) throw foraDoFormato('A NFS-e')
  const tomador = parte(dps!.toma)
  const v = (inf!.valores ?? {}) as No
  const trib = (dps!.valores?.trib ?? {}) as No
  const fed = (trib.tribFed ?? {}) as No
  const ibs = inf!.IBSCBS?.totCIBS as No | undefined
  return {
    oque: 'nota', modelo: 'nfse', ...b, autorizada_em: dataHora(inf!.dhProc), completude: 'completa', situacao: 'autorizada', numero: texto(inf!.nNFSe), serie: null,
    // A competência da NFS-e é declarada, e pode ser de outro mês que o da emissão.
    competencia: competenciaDe(dps!.dCompet) ?? b.competencia,
    emitente: prestador, destinatario: tomador, valor_centavos: centavos(dps!.valores?.vServPrest?.vServ),
    tributos: {
      iss: centavos(v.vISSQN), iss_retido: trib.tribMun?.tpRetISSQN === '2' || trib.tribMun?.tpRetISSQN === '3', total_retido: centavos(v.vTotalRet), liquido: centavos(v.vLiq),
      ret_previdencia: centavos(fed.vRetCP), ret_irrf: centavos(fed.vRetIRRF), ret_csll: centavos(fed.vRetCSLL), pis: centavos(fed.piscofins?.vPis), cofins: centavos(fed.piscofins?.vCofins),
      ...(ibs ? { ibs: centavos(ibs.gIBS?.vIBSTot), cbs: centavos(ibs.gCBS?.vCBS) } : {}),
    },
    detalhe: { servico: texto(dps!.serv?.cServ?.cTribNac), descricao: texto(dps!.serv?.cServ?.xDescServ)?.slice(0, 500) ?? null, municipio_incidencia: texto(inf!.cLocIncid), dps: { serie: texto(dps!.serie), numero: texto(dps!.nDPS) } },
    protocolo: texto(inf!.nDFSe),
    partes: partesDe(['prestador', prestador.documento], ['tomador', tomador.documento], ['intermediario', documentoDe(dps!.interm)]),
    invertida: false,
  }
}

const EVENTO_NFSE: Record<string, EventoLido['situacao']> = { '101101': 'cancelada', '105102': 'substituida', '105104': 'cancelada', '305101': 'cancelada' }

function eventoNFSe(e: No): EventoLido {
  const inf = e.infEvento as No | undefined
  const ped = inf?.pedRegEvento?.infPedReg as No | undefined
  const chave = texto(ped?.chNFSe)
  const nome = Object.keys(ped ?? {}).find((k) => /^e\d{6}$/.test(k))
  if (!chave || !CHAVE_NFSE.test(chave) || !nome) throw foraDoFormato('O evento da NFS-e')
  const tipo = nome.slice(1)
  return { oque: 'evento', modelo: 'nfse', chave, tipo, sequencia: Number(inf!.nSeqEvento ?? 1), descricao: texto(ped![nome]?.xDesc), registrado_em: dataHora(inf!.dhProc ?? ped!.dhEvento), protocolo: texto(inf!.nDFSe), situacao: EVENTO_NFSE[tipo] ?? null, manifestacao: null, marca: null, justificativa: null }
}

/** Lê pelo rótulo do leiaute que o órgão mandou junto. `null`: leiaute conhecido que não nos interessa. */
export function lerDocumento(tipo: string, xml: string): NotaLida | EventoLido | null {
  const x = lerXml(xml, 'O documento fiscal')
  switch (tipo) {
    case 'resNFe': return resumoNFe(x.resNFe ?? {})
    case 'procNFe': return notaNFe(x.nfeProc ?? {})
    case 'resEvento': return eventoDFe('nfe', x.resEvento, undefined)
    case 'procEventoNFe': return eventoDFe('nfe', x.procEventoNFe?.evento?.infEvento, retornoDe(x.procEventoNFe?.retEvento), x.procEventoNFe?.evento)
    case 'procCTe': return notaCTe(x.cteProc ?? {})
    case 'procCTeOS': return notaCTe(x.cteOSProc ?? {})
    case 'procCTeSimp': return notaCTe(x.cteSimpProc ?? {})
    case 'procEventoCTe': return eventoDFe('cte', x.procEventoCTe?.eventoCTe?.infEvento, retornoDe(x.procEventoCTe?.retEventoCTe))
    case 'NFSE': return notaNFSe(x.NFSe ?? {})
    case 'EVENTO': return eventoNFSe(x.evento ?? {})
    // Guia de transporte de valores, DPS avulsa, pedido de evento e cadastro: não são nota do cliente.
    case 'procGTVe': case 'DPS': case 'PEDIDO_REGISTRO_EVENTO': case 'CNC': return null
    default: throw foraDoFormato(`Um documento do tipo ${tipo.slice(0, 40)}`)
  }
}

const retornoDe = (r: unknown) => ((Array.isArray(r) ? r[0] : r) as No | undefined)?.infEvento as No | undefined

import { describe, expect, it } from 'vitest'
import { conectoresDeNotas, lerDocumento, type NotaLida } from '../src/index.ts'
import { enderecoDaConsulta, PEDIDOS_CONSULTA } from '../src/conectores/protocolo.ts'
import { CODIGO_DA_UF } from '../src/uf.ts'
import { chaveCTe, chaveNFe, chaveNFSe, eventoNFSe, FORNECEDOR, nfse, procCTe, procEventoCTe, procEventoNFe, procNFe, resEvento, resNFe } from './documentos.ts'
import { errosDoEsquema } from './esquema.ts'

const CLIENTE = '12345678000195'
const nota = { destinatario: CLIENTE, numero: 42, em: '2026-11-30T23:30:00-03:00', valor: 123_456, autxml: '99888777000166' }
const frete = { remetente: FORNECEDOR, destinatario: CLIENTE, toma: '3' as const, numero: 7, em: '2026-11-10T08:00:00-03:00' }
const servico = { prestador: CLIENTE, tomador: FORNECEDOR, numero: 9, em: '2026-12-02T10:00:00-03:00', competencia: '2026-11-30', valor: 250_000, iss_retido: true }
const ALFANUMERICO = '12ABC34501DE35'
const comLetra = { ...nota, emitente: ALFANUMERICO }
const em102 = (xml: string) => xml.replaceAll('versao="1.01"', 'versao="1.02"')
const nfse102 = (n: Parameters<typeof nfse>[0]) => em102(nfse(n)).replace('</tpEmit>', '</tpEmit><finNFSe>0</finNFSe>').replace('</toma>', '</toma><indDest>0</indDest>')

describe('os documentos do simulador são o leiaute oficial', () => {
  it.each([
    ['nfe/resNFe_v1.01.xsd', [resNFe(nota), resNFe(nota, { situacao: '3' })]],
    ['nfe/procNFe_v4.00.xsd', [procNFe(nota), procNFe({ ...nota, tpNF: '0' })]],
    ['nfe/resEvento_v1.01.xsd', [resEvento(nota, '110111', 'Cancelamento')]],
    ['nfe/procEventoNFe_v1.00.xsd', [procEventoNFe(nota)]],
    ['cte/procCTe_v4.00.xsd', [procCTe(frete)]],
    ['cte/procEventoCTe_v4.00.xsd', [procEventoCTe(frete)]],
    ['nfse/NFSe_v1.01.xsd', [nfse(servico), nfse({ ...servico, iss_retido: false })]],
    ['nfse/evento_v1.01.xsd', [eventoNFSe(servico)]],
    // Com letra no CNPJ: NF-e e CT-e já em produção; a NFS-e só no leiaute 1.02, da produção restrita.
    ['nfe/resNFe_v1.01.xsd', [resNFe(comLetra)]],
    ['nfe/procNFe_v4.00.xsd', [procNFe(comLetra)]],
    ['nfe/procEventoNFe_v1.00.xsd', [procEventoNFe(comLetra)]],
    ['cte/procCTe_v4.00.xsd', [procCTe({ ...frete, remetente: ALFANUMERICO })]],
    ['nfse-1.02/NFSe_v1.02.xsd', [nfse102(servico), nfse102({ ...servico, prestador: ALFANUMERICO })]],
    ['nfse-1.02/evento_v1.02.xsd', [em102(eventoNFSe({ ...servico, prestador: ALFANUMERICO }))]],
  ])('%s', async (xsd, xmls) => {
    expect(await errosDoEsquema(xsd, xmls)).toEqual([])
  })
})

describe('consulta de protocolo', () => {
  it('toda UF tem um endereço, e só o endereço declarado leva o certificado', () => {
    const codigos = Object.values(CODIGO_DA_UF)
    expect(new Set(codigos).size).toBe(27)
    const nfe = conectoresDeNotas()[0]!
    for (const ambiente of ['producao', 'teste'] as const)
      for (const c of codigos) {
        const url = enderecoDaConsulta(`${c}${'0'.repeat(42)}`, ambiente)!
        expect(PEDIDOS_CONSULTA.some((p) => p.url === url), url).toBe(true)
        expect(ambiente === 'producao' ? nfe.hosts : nfe.hosts_teste, url).toContain(new URL(url).hostname)
      }
    expect(enderecoDaConsulta(`21${'0'.repeat(42)}`, 'producao')).toContain('www.sefazvirtual.fazenda.gov.br')
    expect(enderecoDaConsulta(`33${'0'.repeat(42)}`, 'producao')).toContain('nfe.svrs.rs.gov.br')
    expect(enderecoDaConsulta(`99${'0'.repeat(42)}`, 'producao')).toBeNull()
  })
})

describe('leitura', () => {
  it('NF-e: valores em centavos, tributos, CFOP e competência pelo relógio de quem emitiu', () => {
    // 23:30 de 30/11 em Brasília já é dezembro em UTC: a competência é novembro.
    expect(lerDocumento('procNFe', procNFe(nota))).toMatchObject({
      modelo: 'nfe', chave: chaveNFe(nota), completude: 'completa', situacao: 'autorizada', numero: '42', serie: '1', competencia: '2026-11', valor_centavos: 123_456,
      emitente: { documento: FORNECEDOR }, destinatario: { documento: CLIENTE }, tributos: { produtos: 123_456, icms: 22_222, pis: 2_037, cofins: 9_383 }, detalhe: { itens: 1, cfops: ['5102'] }, protocolo: '135000000000042',
    })
    expect(lerDocumento('resNFe', resNFe(nota, { situacao: '3' }))).toMatchObject({ completude: 'resumo', situacao: 'cancelada', numero: '42', valor_centavos: 123_456 })
  })
  it('CT-e: a outra parte é quem paga o frete', () => {
    expect(lerDocumento('procCTe', procCTe(frete))).toMatchObject({ modelo: 'cte', chave: chaveCTe(frete), valor_centavos: 5_000, destinatario: { documento: CLIENTE }, tributos: { icms: 600 } })
    expect((lerDocumento('procCTe', procCTe({ ...frete, toma: '0' })) as NotaLida).destinatario.documento).toBe(FORNECEDOR)
    expect(lerDocumento('procEventoCTe', procEventoCTe(frete))).toMatchObject({ chave: chaveCTe(frete), tipo: '110111', situacao: 'cancelada' })
  })
  it('NFS-e: competência declarada, ISS retido e líquido', () => {
    expect(lerDocumento('NFSE', nfse(servico))).toMatchObject({ modelo: 'nfse', chave: chaveNFSe(servico), competencia: '2026-11', valor_centavos: 250_000, tributos: { iss: 12_500, iss_retido: true, total_retido: 12_500, liquido: 237_500 }, detalhe: { servico: '171901' } })
    expect(lerDocumento('EVENTO', eventoNFSe(servico))).toMatchObject({ chave: chaveNFSe(servico), tipo: '101101', descricao: 'Cancelamento de NFS-e', situacao: 'cancelada' })
  })
  it('NFS-e 1.02 com letra no CNPJ e na chave', () => {
    const n = { ...servico, prestador: ALFANUMERICO }
    expect(lerDocumento('NFSE', nfse102(n))).toMatchObject({ chave: expect.stringContaining(ALFANUMERICO), emitente: { documento: ALFANUMERICO }, valor_centavos: 250_000 })
    expect(lerDocumento('EVENTO', em102(eventoNFSe(n)))).toMatchObject({ chave: chaveNFSe(n), situacao: 'cancelada' })
  })
  it('eventos da NF-e', () => {
    expect(lerDocumento('procEventoNFe', procEventoNFe(nota))).toMatchObject({ chave: chaveNFe(nota), tipo: '110111', situacao: 'cancelada', manifestacao: null })
    expect(lerDocumento('resEvento', resEvento(nota, '210200', 'Confirmacao da Operacao'))).toMatchObject({ manifestacao: 'confirmada', situacao: null })
  })
  it.each([
    ['tipo que não existe', 'resXPTO', '<a/>'],
    ['sem chave', 'procNFe', '<nfeProc><NFe><infNFe Id="NFe123"/></NFe></nfeProc>'],
    ['entidade externa', 'resNFe', '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><resNFe>&x;</resNFe>'],
    ['não é XML', 'procNFe', 'H4sIAAAA'],
    ['vazio', 'NFSE', ''],
  ])('recusa: %s', (_n, tipo, xml) => {
    expect(() => lerDocumento(tipo, xml)).toThrow(/formato que não conhecemos/)
  })
})

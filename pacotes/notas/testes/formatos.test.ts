import { describe, expect, it } from 'vitest'
import { lerDocumento, type NotaLida } from '../src/index.ts'
import { chaveCTe, chaveNFe, chaveNFSe, eventoNFSe, FORNECEDOR, nfse, procCTe, procEventoCTe, procEventoNFe, procNFe, resEvento, resNFe } from './documentos.ts'
import { errosDoEsquema } from './esquema.ts'

const CLIENTE = '12345678000195'
const nota = { destinatario: CLIENTE, numero: 42, em: '2026-11-30T23:30:00-03:00', valor: 123_456, autxml: '99888777000166' }
const frete = { remetente: FORNECEDOR, destinatario: CLIENTE, toma: '3' as const, numero: 7, em: '2026-11-10T08:00:00-03:00' }
const servico = { prestador: CLIENTE, tomador: FORNECEDOR, numero: 9, em: '2026-12-02T10:00:00-03:00', competencia: '2026-11-30', valor: 250_000, iss_retido: true }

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
  ])('%s', async (xsd, xmls) => {
    expect(await errosDoEsquema(xsd, xmls)).toEqual([])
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

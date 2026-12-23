import { describe, expect, it } from 'vitest'
import { acharCnpjs, cnpjValido, digitosDoCnpj, formatarCnpj, localizarCnpjs, mesmaRaizDeCnpj, mesmoCnpj, normalizarCnpj, raizDoCnpj } from '@heild/dominio'

/** O exemplo da Receita para o CNPJ alfanumérico: 12.ABC.345/01DE-35. */
const ALFA = '12ABC34501DE35'

describe('CNPJ numérico e alfanumérico', () => {
  it('normaliza sem tirar as letras', () => {
    expect(normalizarCnpj('12.ABC.345/01DE-35')).toBe(ALFA)
    expect(normalizarCnpj(' 12.abc.345/01de-35 ')).toBe(ALFA)
    expect(normalizarCnpj('11.222.333/0001-81')).toBe('11222333000181')
    expect(normalizarCnpj('11222333000181')).toBe('11222333000181')
  })

  it('recusa o que não tem a forma de um CNPJ', () => {
    for (const ruim of ['', null, undefined, '1122233300018', '112223330001811', '12ABC34501DE3X', '12ABC34501DEAB', '11.222.333/0001_81', '12ÃBC34501DE35'])
      expect(normalizarCnpj(ruim)).toBeNull()
  })

  it('calcula os dígitos verificadores com letra valendo o código ASCII menos 48', () => {
    expect(digitosDoCnpj('12ABC34501DE')).toBe('35')
    expect(digitosDoCnpj('12.ABC.345/01DE')).toBe('35')
    expect(digitosDoCnpj('112223330001')).toBe('81')
    expect(digitosDoCnpj('000000000001')).toBe('91')
    expect(digitosDoCnpj('12ABC34501D')).toBeNull()
  })

  it('valida os dois formatos', () => {
    for (const bom of [ALFA, '12.ABC.345/01DE-35', '12.abc.345/01de-35', '11.222.333/0001-81', '00.000.000/0001-91']) expect(cnpjValido(bom)).toBe(true)
    for (const ruim of ['12ABC34501DE36', '12ABD34501DE35', '11.222.333/0001-82', '00000000000000', '11111111111111', 'AAAAAAAAAAAA00', '', null])
      expect(cnpjValido(ruim)).toBe(false)
  })

  it('tirar as letras daria outro CNPJ, e é por isso que ninguém tira', () => {
    expect(ALFA.replace(/\D/g, '')).not.toHaveLength(14)
    expect(cnpjValido(ALFA.replace(/\D/g, ''))).toBe(false)
  })

  it('formata, e devolve como veio o que não é CNPJ', () => {
    expect(formatarCnpj(ALFA)).toBe('12.ABC.345/01DE-35')
    expect(formatarCnpj('11222333000181')).toBe('11.222.333/0001-81')
    expect(formatarCnpj(' 123 ')).toBe('123')
    expect(formatarCnpj(null)).toBe('')
  })

  it('compara por CNPJ e por raiz', () => {
    expect(mesmoCnpj('12.abc.345/01de-35', ALFA)).toBe(true)
    expect(mesmoCnpj('11.222.333/0001-81', '11222333000181')).toBe(true)
    expect(mesmoCnpj('abc', 'abc')).toBe(false)
    expect(mesmoCnpj(null, null)).toBe(false)
    expect(raizDoCnpj(ALFA)).toBe('12ABC345')
    expect(mesmaRaizDeCnpj('11.222.333/0001-81', `112223330002${digitosDoCnpj('112223330002')}`)).toBe(true)
    expect(mesmaRaizDeCnpj('11.222.333/0001-81', ALFA)).toBe(false)
  })

  it('acha os CNPJ válidos num texto corrido, sem confundir palavra com CNPJ', () => {
    const texto = 'Tomador: Padaria Pão Quente Ltda, CNPJ 11.222.333/0001-81. Prestador 12.abc.345/01de-35 (filial). Protocolo 11222333000182; RESPONSABILIDADE; de novo 11222333000181.'
    expect(acharCnpjs(texto)).toEqual(['11222333000181', ALFA])
    expect(acharCnpjs('https://portal.exemplo.gov.br/empresa/12ABC34501DE35/guias?ie=123456789')).toEqual([ALFA])
    expect(acharCnpjs('sem nada aqui')).toEqual([])
    expect(acharCnpjs(null)).toEqual([])
  })

  it('localiza no texto tudo o que tem a forma de um CNPJ, com a posição, valha ou não nos dígitos', () => {
    const texto = 'Straße ß: lançar para 12.345.678/0001-90 hoje e para 12.abc.345/01de-35 amanhã'
    const achados = localizarCnpjs(texto)
    expect(achados.map((a) => [a.cnpj, a.valido])).toEqual([
      ['12345678000190', false],
      [ALFA, true],
    ])
    // A posição é a do texto original: serve para sublinhar o trecho na tela.
    expect(texto.slice(achados[0]!.ini, achados[0]!.fim)).toBe('12.345.678/0001-90')
    expect(texto.slice(achados[1]!.ini, achados[1]!.fim)).toBe('12.abc.345/01de-35')
    // Para casar com um cadastro conhecido a forma basta; para tirar de texto solto, só o que confere.
    expect(mesmoCnpj(achados[0]!.cnpj, '12.345.678/0001-90')).toBe(true)
    expect(acharCnpjs(texto)).toEqual([ALFA])
    expect(localizarCnpjs(null)).toEqual([])
  })
})

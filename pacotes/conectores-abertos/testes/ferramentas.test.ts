import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Calendario } from '../src/calculo/calendario.ts'
import { mensais } from '../src/calculo/selic.ts'
import { criarFontes } from '../src/fontes/todas.ts'
import { CacheMemoria } from '../src/nucleo/cache.ts'
import { ambiente, caiu, ferramentas, gravada, json, rotasGravadas, type Rota } from './ajuda.ts'

describe('definições', () => {
  it('são todas de leitura, estritas e sem acesso pelo app do cliente', () => {
    const { defs } = ferramentas()
    expect(defs.length).toBe(14)
    for (const d of defs) {
      expect(d.meta).toMatchObject({ nivel: 'ler', setor: 'geral' })
      expect(d.meta.exposta_ao_cliente).toBeUndefined()
      expect((z.toJSONSchema(d.entrada, { io: 'input' }) as { additionalProperties?: unknown }).additionalProperties).toBe(false)
    }
  })
})

describe('calculo.*', () => {
  const multa = (vencimento: string, pagamento: string, regra_vencimento: string, valor_centavos = 1_000_000) =>
    ferramentas().chamar('calculo.multa_juros', { valor_centavos, vencimento, pagamento, regra_vencimento })

  it('vencimento em domingo: antecipando há multa, prorrogando não', async () => {
    // INSS de R$ 10.000,00 com dia 20/12/2026 (domingo), pago na segunda: Lei 8.212, art. 30, §2º.
    expect(await multa('2026-12-20', '2026-12-21', 'antecipa')).toMatchObject({ vencimento_util: '2026-12-18', regra_vencimento: 'antecipa', dias_de_atraso: 3, multa_percentual: '0.99', multa_centavos: 9_900, juros_centavos: 0, total_centavos: 1_009_900 })
    expect(await multa('2026-12-20', '2026-12-21', 'prorroga')).toMatchObject({ vencimento_util: '2026-12-21', dias_de_atraso: 0, multa_centavos: 0, total_centavos: 1_000_000 })
  })

  it('vencimento em sábado no fim do mês: a regra muda a multa e o juro', async () => {
    expect(await multa('2026-10-31', '2026-11-20', 'antecipa')).toMatchObject({ vencimento_util: '2026-10-30', dias_de_atraso: 21, multa_percentual: '6.93', juros_percentual: '1.000000' })
    expect(await multa('2026-10-31', '2026-11-20', 'prorroga')).toMatchObject({ vencimento_util: '2026-11-03', dias_de_atraso: 17, multa_percentual: '5.61', juros_percentual: '0.000000' })
  })

  it('soma a Selic dos meses cheios e 1% no mês do pagamento', async () => {
    const r = await multa('2026-09-20', '2026-11-10', 'prorroga', 100_000)
    // 50 dias corridos × 0,33% = 16,5%; juros: Selic de outubro (1,07%) + 1% em novembro.
    expect(r).toMatchObject({ vencimento_util: '2026-09-21', dias_de_atraso: 50, multa_percentual: '16.50', multa_centavos: 16_500, juros_percentual: '2.070000', juros_centavos: 2_070, total_centavos: 118_570 })
    expect(r.marca).toMatch(/^k-[0-9a-f]{12}$/)
    expect(r.memoria.join(' ')).toContain('2026-10 1.07%')
    expect(r.fontes.map((f: { fonte: string }) => f.fonte).sort()).toEqual(['bcb_sgs', 'calendario_calculado'])
  })

  it('31/12 não tem expediente bancário para vencimento, mas tem Selic', async () => {
    expect(await multa('2026-12-31', '2026-12-31', 'antecipa')).toMatchObject({ vencimento_util: '2026-12-30', dias_de_atraso: 1 })
    expect((await ferramentas().chamar('calculo.dias_uteis', { operacao: 'ajustar', data: '2026-12-31' }))).toMatchObject({ util: false, resultado: '2027-01-04' })
    expect(new Calendario('selic').util('2026-12-31')).toBe(true)
  })

  it('a regra do vencimento é obrigatória, e `ja_ajustado` não aceita dia sem expediente', async () => {
    const { defs } = ferramentas()
    expect(defs.find((d) => d.nome === 'calculo.multa_juros')!.entrada.safeParse({ valor_centavos: 1, vencimento: '2026-09-21', pagamento: '2026-09-22' }).success).toBe(false)
    await expect(multa('2026-12-20', '2026-12-21', 'ja_ajustado')).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    expect(await multa('2026-12-18', '2026-12-21', 'ja_ajustado')).toMatchObject({ vencimento_util: '2026-12-18', dias_de_atraso: 3 })
  })

  it('declara o arredondamento, onde truncar daria um centavo a menos', async () => {
    // 10.070 centavos × 0,99% = 99,693: ao centavo mais próximo é 100; truncando seria 99.
    const r = await multa('2026-12-18', '2026-12-21', 'ja_ajustado', 10_070)
    expect(r.multa_centavos).toBe(100)
    expect(r.arredondamento).toEqual({ regra: 'centavo_mais_proximo_por_parcela', conferido_com_sicalc: false })
    expect(r.memoria.join(' ')).toContain('Não conferido contra o Sicalc')
  })

  it('a multa para em 20%', async () => {
    expect((await multa('2026-02-20', '2026-12-10', 'antecipa', 100_000)).multa_percentual).toBe('20.00')
  })

  it('a marca é a mesma para o mesmo cálculo e muda com a entrada', async () => {
    const { chamar } = ferramentas()
    const e = { valor_centavos: 100_000, data_inicial: '2026-09-20', data_final: '2026-11-10', metodo: 'mora_federal' }
    const a = await chamar('calculo.correcao_selic', e)
    expect((await chamar('calculo.correcao_selic', e)).marca).toBe(a.marca)
    expect((await chamar('calculo.correcao_selic', { ...e, valor_centavos: 1 })).marca).not.toBe(a.marca)
    expect(a.corrigido_centavos).toBe(102_070)
  })

  it('compõe a Selic diária com aritmética exata', async () => {
    const r = await ferramentas().chamar('calculo.correcao_selic', { valor_centavos: 100_000_000, data_inicial: '2026-12-14', data_final: '2026-12-18' })
    // (1,00050788)^4
    expect(r).toMatchObject({ dias_uteis: 4, fator: '1.002033068177', corrigido_centavos: 100_203_307 })
  })

  it('não inventa Selic que ainda não saiu', async () => {
    const { chamar } = ferramentas()
    await expect(chamar('calculo.correcao_selic', { valor_centavos: 100, data_inicial: '2026-12-01', data_final: '2027-03-01' })).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
    // Dezembro está em curso: o SGS publica parcial, que não vale.
    await expect(chamar('calculo.multa_juros', { valor_centavos: 100, vencimento: '2026-11-20', regra_vencimento: 'antecipa', pagamento: '2027-01-15' })).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
  })

  it('acumula o IPCA e reajusta', async () => {
    const r = await ferramentas().chamar('calculo.indice_acumulado', { indice: 'ipca', competencia_inicial: '2026-09', competencia_final: '2026-11', valor_centavos: 100_000 })
    expect(r).toMatchObject({ meses: 3, fator: '1.013246081328', acumulado_percentual: '1.324608', reajustado_centavos: 101_325 })
    await expect(ferramentas().chamar('calculo.indice_acumulado', { indice: 'ipca', competencia_inicial: '2026-11', competencia_final: '2026-12' })).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
  })

  it('câmbio no sábado usa o fechamento de sexta e converte', async () => {
    const r = await ferramentas().chamar('calculo.cambio', { moeda: 'USD', data: '2026-12-19', valor_centavos: 10_000 })
    expect(r).toMatchObject({ data_da_cotacao: '2026-12-18', data_pedida: '2026-12-19' })
    expect(r.cotacao).toMatch(/^\d\.\d{3,5}$/)
    const [inteiro, fracao = ''] = String(r.cotacao).split('.')
    expect(r.reais_centavos).toBe(Math.round((10_000 * Number(inteiro + fracao)) / 10 ** fracao.length))
    expect(r.memoria.join(' ')).toContain('último anterior')
  })

  it('dias úteis: bancário pula Carnaval, o nacional não', async () => {
    const { chamar } = ferramentas()
    const contar = { operacao: 'contar', data: '2026-02-13', ate: '2026-02-18' }
    expect((await chamar('calculo.dias_uteis', contar)).dias_uteis).toBe(1)
    expect((await chamar('calculo.dias_uteis', { ...contar, calendario: 'nacional' })).dias_uteis).toBe(3)
    expect((await chamar('calculo.dias_uteis', { operacao: 'somar', data: '2026-12-23', dias: 2 })).resultado).toBe('2026-12-28')
    expect(await chamar('calculo.dias_uteis', { operacao: 'ajustar', data: '2026-12-25' })).toMatchObject({ util: false, motivo: 'Natal', resultado: '2026-12-28' })
    expect((await chamar('calculo.dias_uteis', { operacao: 'ajustar', data: '2026-12-28', feriados_adicionais: ['2026-12-28'], sentido: 'anterior' })).resultado).toBe('2026-12-24')
  })

  it('o calendário dos cálculos não depende de fonte: funciona com a de feriados fora', async () => {
    const t = ferramentas([[/feriados/, caiu() as never], ...rotasGravadas()])
    const r = await t.chamar('calculo.dias_uteis', { operacao: 'ajustar', data: '2026-12-25' })
    expect(r.resultado).toBe('2026-12-28')
    expect(r.fontes).toMatchObject([{ fonte: 'calendario_calculado', degradado: null }])
    expect(t.chamadas).toHaveLength(0)
  })
})

/**
 * O achado da revisão: dado lido antes e servido depois (virada de mês, buraco no período,
 * fonte fora) nunca vira número.
 */
describe('cache velho não entra em conta', () => {
  const selic = (ate: string, valor: string) => json(JSON.stringify(ate.split(' ').map((d, i, l) => ({ data: d, valor: i === l.length - 1 ? valor : '1.00' }))))
  const meses = Array.from({ length: 11 }, (_, i) => `01/${String(i + 1).padStart(2, '0')}/2026`).join(' ')
  for (const [nome, antes, depois] of [
    ['de mês', '2026-11-30T22:00:00-03:00', '2026-12-01T09:00:00-03:00'],
    ['de ano', '2026-12-31T22:00:00-03:00', '2027-01-04T09:00:00-03:00'],
  ] as const)
    it(`na virada ${nome}, a Selic parcial guardada vence e a fechada é buscada de novo`, async () => {
      const ano = nome === 'de ano'
      const lista = ano ? `${meses} 01/12/2026` : meses
      let publicado = selic(lista, '0.90')
      const a = ambiente([[/bcdata\.sgs\.4390\/.*2026$/, () => publicado()], ...rotasGravadas()], antes)
      const fontes = criarFontes(new CacheMemoria(), a.amb)
      const serie = () => mensais(fontes.bcb_sgs, 'selic_mensal', ano ? '2026-11' : '2026-10', ano ? '2026-11' : '2026-10')
      await serie()
      publicado = selic(lista, '1.00')
      a.passar(Date.parse(depois) - Date.parse(antes))
      const r = await mensais(fontes.bcb_sgs, 'selic_mensal', ano ? '2026-12' : '2026-11', ano ? '2026-12' : '2026-11')
      expect(r.meses.map((m) => m.taxa)).toEqual(['1.00'])
    })

  it('na virada com a fonte fora, é erro e não a Selic parcial', async () => {
    let fora = false
    const a = ambiente([[/bcdata\.sgs\.4390\/.*2026$/, () => (fora ? caiu()() : selic(meses, '0.90')())], ...rotasGravadas()], '2026-11-30T22:00:00-03:00')
    const fontes = criarFontes(new CacheMemoria(), a.amb)
    await mensais(fontes.bcb_sgs, 'selic_mensal', '2026-10', '2026-10')
    fora = true
    a.passar(11 * 3_600_000)
    await expect(mensais(fontes.bcb_sgs, 'selic_mensal', '2026-11', '2026-11')).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
  })

  it('a série marca como parcial o mês que ainda corria', async () => {
    const r = await ferramentas().chamar('bcb.serie', { indice: 'selic_mensal', de: '2026-11-01', ate: '2026-12-31' })
    expect(r.pontos).toEqual([{ data: '2026-11-01', valor: '0.97' }, { data: '2026-12-01', valor: '0.82', parcial: true }])
  })

  it('buraco no meio da Selic diária é erro, não um fator menor', async () => {
    const com = (JSON.parse(gravada('sgs-11-2026.json')) as { data: string }[]).filter((p) => p.data !== '16/12/2026')
    const t = ferramentas([[/bcdata\.sgs\.11\//, json(JSON.stringify(com))], ...rotasGravadas()])
    await expect(t.chamar('calculo.correcao_selic', { valor_centavos: 100, data_inicial: '2026-12-14', data_final: '2026-12-18' })).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO', message: expect.stringContaining('16/12/2026') })
  })

  it('ano passado sem resposta do SGS é falha, não lista vazia', async () => {
    await expect(ferramentas().chamar('calculo.correcao_selic', { valor_centavos: 100, data_inicial: '2025-06-02', data_final: '2026-03-02' })).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
  })

  it('câmbio e índice com dado vencido não calculam', async () => {
    let fora = false
    const rotas = rotasGravadas().map(([r, f]): Rota => [r, () => (fora ? caiu()() : f())])
    const t = ferramentas(rotas)
    const cambio = { moeda: 'USD', data: '2026-12-18' }
    const indice = { indice: 'ipca', competencia_inicial: '2026-09', competencia_final: '2026-11' }
    await t.chamar('calculo.cambio', cambio)
    await t.chamar('calculo.indice_acumulado', indice)
    fora = true
    t.passar(40 * 86_400_000)
    await expect(t.chamar('calculo.cambio', cambio)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    await expect(t.chamar('calculo.indice_acumulado', indice)).rejects.toMatchObject({ codigo: 'INDISPONIVEL', message: expect.stringContaining('Tente de novo') })
  })
})

describe('cadastro, tabelas, reforma e legislação', () => {
  it('CNPJ sem base local vem da reserva, marcado; o nível decide o que volta', async () => {
    const { chamar } = ferramentas()
    const basico = await chamar('cadastro.consultar_cnpj', { cnpj: '00.000.000/0001-91' })
    expect(basico).toMatchObject({ origem: 'brasilapi', cadastro: { cnpj: '00000000000191', matriz: true } })
    expect(basico.cadastro.socios).toBeUndefined()
    const completo = await chamar('cadastro.consultar_cnpj', { cnpj: '00000000000191', nivel: 'empresa' })
    expect(completo.cadastro.socios).toHaveLength(2)
    expect(completo.cadastro.cnaes_secundarios).toEqual([{ codigo: '6499999', descricao: expect.any(String) }])
  })

  it('CNPJ alfanumérico mantém as letras até a fonte', async () => {
    const resposta = gravada('brasilapi-cnpj-00000000000191.json').replace('00000000000191', '12ABC34501DE35')
    const t = ferramentas([[/api\/cnpj\/v1\/12ABC34501DE35$/, json(resposta)], ...rotasGravadas()])
    const r = await t.chamar('cadastro.consultar_cnpj', { cnpj: '12.abc.345/01de-35' })
    expect(r.cadastro.cnpj).toBe('12ABC34501DE35')
    expect(t.chamadas.map((c) => c.url)).toEqual(['https://brasilapi.com.br/api/cnpj/v1/12ABC34501DE35'])
  })

  it('CNPJ com dígito errado não sai da casa', async () => {
    const t = ferramentas()
    await expect(t.chamar('cadastro.consultar_cnpj', { cnpj: '00000000000192' })).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    expect(t.chamadas).toHaveLength(0)
  })

  it('sem reserva e sem base, diz que a base não foi carregada', async () => {
    const t = ferramentas(rotasGravadas(), { reservaCnpj: false })
    await expect(t.chamar('cadastro.consultar_cnpj', { cnpj: '00000000000191' })).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    expect(t.chamadas).toHaveLength(0)
  })

  it('CEP cai para o ViaCEP quando a BrasilAPI falha', async () => {
    const t = ferramentas([
      [/brasilapi.*cep/, caiu() as never],
      [/viacep/, json('{"cep":"01001-000","uf":"SP","localidade":"São Paulo","bairro":"Sé","logradouro":"Praça da Sé","ibge":"3550308"}')],
      ...rotasGravadas(),
    ])
    const r = await t.chamar('cadastro.consultar_cep', { cep: '01001-000' })
    expect(r).toMatchObject({ cep: '01001000', municipio: 'São Paulo', codigo_ibge: '3550308', fontes: [{ fonte: 'viacep' }] })
  })

  it('CEP inexistente é NAO_ENCONTRADO mesmo com a reserva fora', async () => {
    const t = ferramentas([[/viacep/, caiu() as never], ...rotasGravadas()])
    await expect(t.chamar('cadastro.consultar_cep', { cep: '99999999' })).rejects.toMatchObject({ codigo: 'NAO_ENCONTRADO' })
  })

  it('municípios, CNAE e NCM por código e por palavra, sem acento', async () => {
    const { chamar } = ferramentas()
    expect((await chamar('cadastro.buscar_municipio', { nome: 'acegua' })).municipios).toEqual([{ codigo_ibge: '4300034', nome: 'Aceguá', uf: 'RS' }])
    expect((await chamar('cadastro.consultar_cnae', { codigo: '6920-6/01' })).cnaes[0]).toMatchObject({ codigo: '6920601', descricao: 'ATIVIDADES DE CONTABILIDADE' })
    expect((await chamar('cadastro.consultar_cnae', { texto: 'contabilidade' })).total).toBe(1)
    const n = await chamar('fiscal.consultar_ncm', { codigo: '4820.20.00' })
    expect(n.itens).toHaveLength(1)
    expect(n.hierarquia.map((h: { codigo: string }) => h.codigo)).toContain('4820')
  })

  it('simula na Calculadora com o valor decimal exato no pedido e a versão na resposta', async () => {
    const t = ferramentas()
    const r = await t.chamar('reforma.simular', { data_hora_fato_gerador: '2026-12-10T10:00:00-03:00', codigo_municipio: '4314902', uf: 'RS', itens: [{ numero: 1, ncm: '48202000', cst: '000', cclasstrib: '000001', base_calculo_centavos: 123_456 }] })
    const post = t.chamadas.find((c) => c.metodo === 'POST')!
    expect(post.corpo).toContain('"baseCalculo":1234.56')
    expect(r).toMatchObject({ versao_db: expect.stringMatching(/^V/), calculo: { total: expect.anything() } })
    expect(r.calculo.total.tribCalc.IBSCBSTot.gCBS.vCBS).toBe('138.27')
  })

  it('a recusa da Calculadora chega com o motivo dela e não vira falha da fonte', async () => {
    const t = ferramentas([[/regime-geral/, json('{"detail":"Dados do Imposto Seletivo devem ser informados","status":422}', 422)], ...rotasGravadas()])
    const e = { data_hora_fato_gerador: '2026-12-10T10:00:00-03:00', codigo_municipio: '4314902', uf: 'RS', itens: [{ numero: 1, ncm: '24021000', cst: '000', cclasstrib: '000001', base_calculo_centavos: 100 }] }
    await expect(t.chamar('reforma.simular', e)).rejects.toMatchObject({ codigo: 'RECUSADO', message: 'Dados do Imposto Seletivo devem ser informados' })
  })

  it('identifica norma federal', async () => {
    const r = await ferramentas().chamar('legislacao.norma_federal', { tipo: 'LCP', numero: 123, ano: 2006 })
    expect(r.normas[0]).toMatchObject({ urn: 'LCP-123-2006-12-14', ano: '2006' })
    expect(r.normas[0].apelidos.join(' ')).toContain('Simples Nacional')
  })

  it('série do BCB por período', async () => {
    const r = await ferramentas().chamar('bcb.serie', { indice: 'selic_mensal', de: '2026-09-01', ate: '2026-10-31' })
    expect(r.pontos).toEqual([{ data: '2026-09-01', valor: '1.08' }, { data: '2026-10-01', valor: '1.07' }])
  })

  it('a ferramenta inteira tem teto de tempo', async () => {
    const t = ferramentas([[/./, () => new Promise<Response>(() => {})]], { tempoMs: 50 })
    await expect(t.chamar('legislacao.norma_federal', { tipo: 'LEI', numero: 1, ano: 2000 })).rejects.toMatchObject({ codigo: 'INDISPONIVEL', message: expect.stringContaining('Tente de novo') })
  })

  it('com a fonte fora e sem cache, o cálculo não devolve número: erro que manda tentar de novo', async () => {
    const t = ferramentas([[/bcdata/, caiu() as never], ...rotasGravadas()])
    await expect(t.chamar('calculo.multa_juros', { valor_centavos: 100_000, vencimento: '2026-09-20', regra_vencimento: 'prorroga', pagamento: '2026-11-10' })).rejects.toMatchObject({ codigo: 'INDISPONIVEL', message: expect.stringContaining('Tente de novo') })
  })
})

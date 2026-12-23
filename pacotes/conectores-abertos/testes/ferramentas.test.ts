import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Calendario } from '../src/calculo/calendario.ts'
import { mensais } from '../src/calculo/selic.ts'
import { criarFontes } from '../src/fontes/todas.ts'
import { CacheMemoria } from '../src/nucleo/cache.ts'
import { somarDias } from '../src/nucleo/datas.ts'
import { ambiente, caiu, ferramentas, gravada, json, rotasGravadas, type Rota } from './ajuda.ts'

describe('definições', () => {
  it('são todas de leitura, estritas e sem acesso pelo app do cliente', () => {
    const { defs } = ferramentas()
    expect(defs.length).toBe(13)
    // A consulta de CNPJ é ferramenta da BE-E4A; aqui fica só a porta (nome repetido derruba o servidor).
    expect(defs.map((d) => d.nome)).not.toContain('cadastro.consultar_cnpj')
    for (const d of defs) {
      expect(d.meta).toMatchObject({ nivel: 'ler', setor: 'geral' })
      expect(d.meta.exposta_ao_cliente).toBeUndefined()
      expect((z.toJSONSchema(d.entrada, { io: 'input' }) as { additionalProperties?: unknown }).additionalProperties).toBe(false)
    }
  })
})

describe('calculo.*', () => {
  const multa = (tributo: string, vencimento: string, pagamento: string, valor_centavos = 1_000_000, mais: object = {}) =>
    ferramentas().chamar('calculo.multa_juros', { tributo, valor_centavos, vencimento, pagamento, ...mais })

  it('o tributo decide a regra: vencimento em domingo antecipa o INSS e prorroga o DAS', async () => {
    // INSS de R$ 10.000,00 com dia 20/12/2026 (domingo), pago na segunda: Lei 8.212, art. 30, §2º.
    expect(await multa('inss_dctfweb', '2026-12-20', '2026-12-21')).toMatchObject({
      vencimento_util: '2026-12-18', regra_vencimento: 'antecipa', dias_de_atraso: 1, multa_percentual: '0.33', total_centavos: 1_003_300,
      contagem_literal_da_lei: { dias_de_atraso: 3, multa_percentual: '0.99', multa_centavos: 9_900, total_centavos: 1_009_900 },
    })
    expect(await multa('das', '2026-12-20', '2026-12-21')).toMatchObject({ vencimento_util: '2026-12-21', regra_vencimento: 'prorroga', dias_de_atraso: 0, multa_centavos: 0, contagem_literal_da_lei: null, total_centavos: 1_000_000 })
  })

  it('a regra de cada tributo muda o vencimento efetivo', async () => {
    // 20/12/2026 é domingo: quem antecipa vence na sexta 18, quem prorroga na segunda 21.
    const efetivo = async (tributo: string) => (await multa(tributo, '2026-12-20', '2026-12-18', 100, tributo === 'irpj' || tributo === 'csll' ? { quota: 'estimativa' } : {})).vencimento_util
    for (const t of ['inss_dctfweb', 'pis_cofins', 'ipi', 'irpj', 'csll', 'irrf_mensal', 'retencoes_pis_cofins_csll']) expect(await efetivo(t), t).toBe('2026-12-18')
    for (const t of ['das', 'contribuinte_individual_por_conta_propria']) expect(await efetivo(t), t).toBe('2026-12-21')
    expect(await multa('iof', '2026-12-18', '2026-12-21')).toMatchObject({ regra_vencimento: 'dia_util', vencimento_util: '2026-12-18', dias_de_atraso: 1 })
  })

  it('o que a conta não cobre é recusado com o motivo: ISS, ICMS, FGTS, DAE, quotas com juros e ajuste anual', async () => {
    for (const t of ['iss', 'icms', 'fgts']) await expect(multa(t, '2026-09-21', '2026-09-22'), t).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    for (const t of ['empregador_domestico', 'dae_mei_empregado']) await expect(multa(t, '2026-09-18', '2026-09-22'), t).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA', message: expect.stringContaining('eSocial') })
    for (const t of ['irpj', 'csll'])
      for (const quota of ['2', '3', 'ajuste_anual']) await expect(multa(t, '2026-03-31', '2026-03-31', 1_000_000, { quota }), `${t} ${quota}`).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA', message: expect.stringContaining('mesmo') })
    for (const quota of ['trimestral_unica', 'estimativa', '1']) expect((await multa('irpj', '2026-12-30', '2026-12-30', 100, { quota })).total_centavos).toBe(100)
    await expect(multa('csll', '2026-09-21', '2026-09-22')).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    await expect(multa('das', '2026-09-21', '2026-09-22', 100, { quota: '1' })).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    await expect(multa('iof', '2026-12-20', '2026-12-21')).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    const d = ferramentas().defs.find((x) => x.nome === 'calculo.multa_juros')!
    const base = { valor_centavos: 1, vencimento: '2026-09-21', pagamento: '2026-09-22' }
    expect(d.entrada.safeParse(base).success).toBe(false)
    expect(d.entrada.safeParse({ ...base, tributo: 'das', regra_vencimento: 'antecipa' }).success).toBe(false)
  })

  it('feriado informado muda o vencimento, e a memória diz qual dia útil foi usado', async () => {
    const sem = await multa('pis_cofins', '2026-09-18', '2026-09-22')
    const com = await multa('pis_cofins', '2026-09-18', '2026-09-22', 1_000_000, { feriados_adicionais: ['2026-09-18'] })
    expect([sem.vencimento_util, com.vencimento_util]).toEqual(['2026-09-18', '2026-09-17'])
    expect(sem.memoria.join(' ')).toContain('Feriado municipal ou estadual não informado')
    expect(sem.memoria.join(' ')).toContain('calendário bancário nacional')
    expect(com.memoria.join(' ')).not.toContain('não informado')
  })

  it('pagamento em dia sem expediente conta no dia útil seguinte', async () => {
    // Venceu na terça 20/10, pago no sábado 31/10: 02/11 é Finados, a arrecadação é de 03/11.
    expect(await multa('pis_cofins', '2026-10-20', '2026-10-31')).toMatchObject({ pagamento_considerado: '2026-11-03', dias_de_atraso: 14, multa_percentual: '4.62', juros_percentual: '1.000000', total_centavos: 1_056_200, contagem_literal_da_lei: null })
  })

  it('vencimento em sábado no fim do mês: a regra muda a multa e o juro', async () => {
    // 20/11 é feriado: o pagamento vale em 23/11.
    expect(await multa('pis_cofins', '2026-10-31', '2026-11-20')).toMatchObject({ vencimento_util: '2026-10-30', pagamento_considerado: '2026-11-23', dias_de_atraso: 21, multa_percentual: '6.93', juros_percentual: '1.000000', contagem_literal_da_lei: { dias_de_atraso: 24 } })
    expect(await multa('das', '2026-10-31', '2026-11-20')).toMatchObject({ vencimento_util: '2026-11-03', dias_de_atraso: 20, multa_percentual: '6.60', juros_percentual: '0.000000' })
  })

  it('soma a Selic dos meses cheios e 1% no mês do pagamento', async () => {
    const r = await multa('contribuinte_individual_por_conta_propria', '2026-09-15', '2026-11-10', 100_000)
    // 56 dias corridos × 0,33% = 18,48%; juros: Selic de outubro (1,07%) + 1% em novembro.
    expect(r).toMatchObject({ vencimento_util: '2026-09-15', dias_de_atraso: 56, multa_percentual: '18.48', multa_centavos: 18_480, juros_percentual: '2.070000', juros_centavos: 2_070, total_centavos: 120_550 })
    expect(r.marca).toMatch(/^k-[0-9a-f]{12}$/)
    expect(r.memoria.join(' ')).toContain('2026-10 1.07%')
    expect(r.fontes.map((f: { fonte: string }) => f.fonte).sort()).toEqual(['bcb_sgs', 'calendario_calculado'])
  })

  it('o último dia útil do ano não tem expediente bancário, mas tem Selic', async () => {
    const cal = new Calendario('bancario')
    // 31/12 no fim de semana leva para a sexta (2022, 2023 e 2028).
    for (const d of ['2022-12-30', '2023-12-29', '2026-12-31', '2028-12-29']) {
      expect(cal.util(d), d).toBe(false)
      expect(new Calendario('selic').util(d), d).toBe(true)
    }
    expect(cal.util('2028-12-28')).toBe(true)
    expect(await ferramentas().chamar('calculo.dias_uteis', { operacao: 'ajustar', data: '2026-12-31' })).toMatchObject({ util: false, resultado: '2027-01-04' })
    // IRPJ de 31/12/2023 (domingo) vence em 28/12; pago em 10/01/2024.
    const t = ferramentas([[/bcdata\.sgs\.4390\/.*(2023|2024)$/, json('[{"data":"01/01/2024","valor":"0.97"}]')], ...rotasGravadas()])
    expect(await t.chamar('calculo.multa_juros', { tributo: 'irpj', quota: 'trimestral_unica', valor_centavos: 1_000_000, vencimento: '2023-12-31', pagamento: '2024-01-10' })).toMatchObject({ vencimento_util: '2023-12-28', dias_de_atraso: 9, contagem_literal_da_lei: { dias_de_atraso: 13, multa_percentual: '4.29' } })
  })

  it('declara o arredondamento, onde truncar daria um centavo a menos', async () => {
    // 10.070 centavos × 0,99% = 99,693: ao centavo mais próximo é 100; truncando seria 99.
    const r = await multa('inss_dctfweb', '2026-12-15', '2026-12-18', 10_070)
    expect(r).toMatchObject({ dias_de_atraso: 3, multa_centavos: 100 })
    expect(r.arredondamento).toEqual({ regra: 'centavo_mais_proximo_por_parcela', conferido_com_sicalc: false })
    expect(r.memoria.join(' ')).toContain('Não conferido contra o Sicalc')
    expect(r.memoria.join(' ')).not.toContain('1 centavo')
  })

  it('a multa para em 20%', async () => {
    expect((await multa('inss_dctfweb', '2026-02-20', '2026-12-10', 100_000)).multa_percentual).toBe('20.00')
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
    await expect(chamar('calculo.multa_juros', { tributo: 'das', valor_centavos: 100, vencimento: '2026-11-20', pagamento: '2027-01-15' })).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
  })

  it('acumula o IPCA e reajusta', async () => {
    const r = await ferramentas().chamar('calculo.indice_acumulado', { indice: 'ipca', competencia_inicial: '2026-09', competencia_final: '2026-11', valor_centavos: 100_000 })
    expect(r).toMatchObject({ meses: 3, fator: '1.013246081328', acumulado_percentual: '1.324608', reajustado_centavos: 101_325, arredondamento: 'centavo_mais_proximo' })
    await expect(ferramentas().chamar('calculo.indice_acumulado', { indice: 'ipca', competencia_inicial: '2026-11', competencia_final: '2026-12' })).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
  })

  it('câmbio no sábado usa o fechamento de sexta e converte', async () => {
    const r = await ferramentas().chamar('calculo.cambio', { moeda: 'USD', data: '2026-12-19', valor_centavos: 10_000 })
    expect(r).toMatchObject({ data_da_cotacao: '2026-12-18', data_pedida: '2026-12-19' })
    expect(r.cotacao).toMatch(/^\d\.\d{3,5}$/)
    const [inteiro, fracao = ''] = String(r.cotacao).split('.')
    expect(r.reais_centavos).toBe(Math.round((10_000 * Number(inteiro + fracao)) / 10 ** fracao.length))
    expect(r.memoria.join(' ')).toContain('último fechamento anterior')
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
  /** Diárias cuja composição dá exatamente o mensal: a taxa toda no primeiro dia útil do mês. */
  const diarias = (porMes: Record<string, string>) => {
    const cal = new Calendario('selic')
    const pontos = Object.entries(porMes).flatMap(([mes, taxa]) => {
      const uteis: string[] = []
      for (let d = `${mes}-01`; d.startsWith(mes); d = somarDias(d, 1)) if (cal.util(d)) uteis.push(d)
      return uteis.map((d, i) => ({ data: d.split('-').reverse().join('/'), valor: i === 0 ? taxa : '0' }))
    })
    return json(JSON.stringify(pontos))
  }
  const DIARIAS: Rota = [/bcdata\.sgs\.11\/.*2026$/, diarias({ '2026-10': '1.00', '2026-11': '1.00', '2026-12': '1.00' })]

  for (const [nome, antes, depois, lida, pedida] of [
    ['de mês', '2026-11-30T22:00:00-03:00', '2026-12-01T09:00:00-03:00', '2026-10', '2026-11'],
    ['de ano', '2026-12-31T22:00:00-03:00', '2027-01-01T01:00:00-03:00', '2026-11', '2026-12'],
  ] as const)
    it(`na virada ${nome}, a Selic parcial guardada vence e a fechada é buscada de novo`, async () => {
      const lista = nome === 'de ano' ? `${meses} 01/12/2026` : meses
      let publicado = selic(lista, '0.90')
      // Na leitura de antes, o mês anterior já estava fechado com 1,00 (ou 0,90 no último da lista).
      const a = ambiente([[/bcdata\.sgs\.4390\/.*2026$/, () => publicado()], DIARIAS, ...rotasGravadas()], antes)
      const fontes = criarFontes(new CacheMemoria(), a.amb)
      await mensais(fontes.bcb_sgs, 'selic_mensal', lida, lida).catch(() => {})
      publicado = selic(lista, '1.00')
      a.passar(Date.parse(depois) - Date.parse(antes))
      const r = await mensais(fontes.bcb_sgs, 'selic_mensal', pedida, pedida)
      expect(r.meses.map((m) => m.taxa)).toEqual(['1.00'])
    })

  it('na virada com a fonte fora, é erro e não a Selic parcial', async () => {
    let fora = false
    const a = ambiente([[/bcdata\.sgs\.4390\/.*2026$/, () => (fora ? caiu()() : selic(meses, '0.90')())], DIARIAS, ...rotasGravadas()], '2026-11-30T22:00:00-03:00')
    const fontes = criarFontes(new CacheMemoria(), a.amb)
    await mensais(fontes.bcb_sgs, 'selic_mensal', '2026-10', '2026-10')
    fora = true
    a.passar(11 * 3_600_000)
    await expect(mensais(fontes.bcb_sgs, 'selic_mensal', '2026-11', '2026-11')).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
  })

  it('guardado antes do fim do mês não vale, mesmo com a validade em dia', async () => {
    const a = ambiente([DIARIAS], '2027-03-01T12:00:00Z')
    const cache = new CacheMemoria()
    await cache.gravar('bcb_sgs', 'sgs:4390:2026', { dados: [{ data: '2026-11-01', valor: '0.90' }], obtido_em: '2026-11-20T12:00:00.000Z', expira_em: '2030-01-01T00:00:00.000Z' })
    await expect(mensais(criarFontes(cache, a.amb).bcb_sgs, 'selic_mensal', '2026-11', '2026-11')).rejects.toMatchObject({ codigo: 'INDISPONIVEL', message: expect.stringContaining('antes de o mês fechar') })
  })

  it('mês encerrado que a fonte ainda publica pela metade não entra', async () => {
    const a = ambiente([[/bcdata\.sgs\.4390\/.*2026$/, selic(meses, '0.90')], DIARIAS], '2026-12-01T12:00:00Z')
    await expect(mensais(criarFontes(new CacheMemoria(), a.amb).bcb_sgs, 'selic_mensal', '2026-11', '2026-11')).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO', message: expect.stringContaining('não bate') })
  })

  it('a conferência com as diárias ainda vale semanas depois da virada', async () => {
    const a = ambiente([[/bcdata\.sgs\.4390\/.*2026$/, selic(meses, '0.90')], DIARIAS], '2026-12-31T12:00:00Z')
    await expect(mensais(criarFontes(new CacheMemoria(), a.amb).bcb_sgs, 'selic_mensal', '2026-11', '2026-11')).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
  })

  it('o índice acumulado mostra todos os meses na memória, sem cortar', async () => {
    const ano = (url: string) => Number(url.slice(-4))
    const cheio = (a: number) => JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ data: `01/${String(i + 1).padStart(2, '0')}/${a}`, valor: '0.10' })))
    const t = ferramentas([2022, 2023, 2024, 2025].map((a): Rota => [new RegExp(`bcdata\\.sgs\\.433/.*${ano(String(a))}$`), json(cheio(a))]))
    const r = await t.chamar('calculo.indice_acumulado', { indice: 'ipca', competencia_inicial: '2022-01', competencia_final: '2025-12' })
    expect(r.meses).toBe(48)
    expect(r.memoria).toHaveLength(49)
    expect(r.memoria[1]).toBe('2022-01: 0.10%')
  })

  it('dia útil ainda sem fechamento da PTAX não vira a cotação da véspera', async () => {
    const t = ferramentas()
    await expect(t.chamar('calculo.cambio', { moeda: 'USD', data: '2026-12-21' })).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
    // E não fica 30 dias guardado assim.
    t.passar(11 * 60_000)
    await expect(t.chamar('calculo.cambio', { moeda: 'USD', data: '2026-12-21' })).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
    expect(t.chamadas).toHaveLength(2)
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

describe('calendário contra o que o Banco Central publicou', () => {
  it('os dias sem Selic de 1996 a 21/12/2026 são exatamente os do calendário', () => {
    // Segunda a sexta sem ponto na série 11 do SGS, lida em 23/12/2026.
    const semSelic = new Set(JSON.parse(gravada('sgs-11-dias-sem-selic-1996-2026.json')) as string[])
    const cal = new Calendario('selic')
    const diferentes: string[] = []
    for (let d = '1996-01-01'; d <= '2026-12-21'; d = somarDias(d, 1)) {
      const semana = new Date(`${d}T00:00:00Z`).getUTCDay()
      if (semana % 6 !== 0 && cal.util(d) === semSelic.has(d)) diferentes.push(d)
    }
    expect(diferentes).toEqual([])
    for (const d of ['1996-04-04', '1996-10-03', '1997-03-27', '1998-04-09', '1999-04-01']) expect(cal.util(d), d).toBe(false)
    expect([cal.util('2023-11-20'), cal.util('2024-11-20')]).toEqual([true, false])
  })
})

describe('cadastro, tabelas, reforma e legislação', () => {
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
    await expect(t.chamar('calculo.multa_juros', { tributo: 'contribuinte_individual_por_conta_propria', valor_centavos: 100_000, vencimento: '2026-09-15', pagamento: '2026-11-10' })).rejects.toMatchObject({ codigo: 'INDISPONIVEL', message: expect.stringContaining('Tente de novo') })
  })
})

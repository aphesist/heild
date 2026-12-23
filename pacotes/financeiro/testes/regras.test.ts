import { describe, expect, it } from 'vitest'
import { arredondar, deReais, paraReais, percentual, atrasadoAntesDe, comPrazo, definirRelogio, diaLocal, diaUtil, ratear, somarDiasUteis, somarMeses } from '../src/dinheiro.ts'
import { alcadaDaConta, alcadaQueFalta, chaveDeEmissao, definirDemonstracao, documentoNormalizado, documentoServe, encargos, grupoDeAlcada, comDadosParaPagar, descontoDoAditivo, mesmasLinhas, repeteHonorario, somaNaAlcada, gruposDeNota, montarFatura, normalizarDocumento, passoDeHoje, planejarBaixa, planejarEstorno, sugerir, textoDoPasso, type Aprovador, type PassoRegua } from '../src/regras.ts'
import { lerOfx } from '../src/extrato.ts'

const politica = { juros_mes: 1, multa: 2 }
const parcela = (l: Partial<{ id: string; numero: number; vencimento: string; valor: number; pago: number; situacao: string }> = {}) => ({ id: 'p1', numero: 1, vencimento: '2026-11-20', valor: 100_000, pago: 0, situacao: 'aberta', ...l })
const baixar = (valor: number, pago_em = '2026-11-20', ps = [parcela()], acordo = false) => planejarBaixa({ parcelas: ps, acordo, valor, pago_em, politica })

describe('dinheiro em centavos inteiros', () => {
  it('arredonda meio centavo para longe do zero e recusa fração', () => {
    expect([arredondar(0.5), arredondar(-0.5), arredondar(1.4999), arredondar(-2.5)]).toEqual([1, -1, 1, -3])
    expect(deReais('1.005')).toBe(101)
    expect(deReais(0.1 + 0.2)).toBe(30)
    expect(() => paraReais(1.5)).toThrow()
    expect(percentual(333, 1.5)).toBe(5)
  })
  it('rateia sem perder nem criar centavo', () => {
    for (const [t, n] of [[10_000, 3], [1, 4], [99_999, 7], [335_001, 12]] as const) {
      const r = ratear(t, n)
      expect(r.reduce((a, b) => a + b, 0)).toBe(t)
      expect(Math.max(...r) - Math.min(...r)).toBeLessThanOrEqual(1)
    }
  })
  it('soma dias úteis e meses', () => {
    expect(somarDiasUteis('2026-11-16', 3)).toBe('2026-11-19')
    // 20/11 é feriado nacional e cai na sexta.
    expect(somarDiasUteis('2026-11-19', 1)).toBe('2026-11-23')
    expect(somarMeses('2026-11', 2)).toBe('2027-01')
  })
  it('conhece os feriados nacionais, os que mudam de data também', () => {
    for (const d of ['2026-01-01', '2026-02-16', '2026-02-17', '2026-04-03', '2026-06-04', '2026-09-07', '2026-11-20', '2026-12-25', '2027-03-26']) expect(diaUtil(d), d).toBe(false)
    for (const d of ['2026-02-18', '2026-11-19', '2026-11-23']) expect(diaUtil(d), d).toBe(true)
    // Na segunda, o que venceu no sábado (ou na sexta de feriado) ainda não está atrasado.
    expect([atrasadoAntesDe('2026-11-23'), atrasadoAntesDe('2026-11-24')]).toEqual(['2026-11-20', '2026-11-24'])
  })
  it('hora com fuso vira o dia daqui; data sem hora fica como está', () => {
    expect([diaLocal('2026-11-24T01:30:00Z'), diaLocal('2026-11-24'), diaLocal('2026-11-24 10:00:00')]).toEqual(['2026-11-23', '2026-11-24', '2026-11-24'])
  })
  it('o vencimento dá ao menos cinco dias a contar de hoje', () => {
    definirRelogio(() => new Date('2027-01-12T15:00:00Z'))
    expect([comPrazo('2027-01-10'), comPrazo('2027-01-14'), comPrazo('2027-01-20')]).toEqual(['2027-01-17', '2027-01-17', '2027-01-20'])
    definirRelogio()
  })
})

describe('baixa', () => {
  it('valor certo, parcial, a maior e com encargos', () => {
    expect(baixar(100_000)).toMatchObject({ situacao: 'paga', excedente: 0, encargos: 0 })
    expect(baixar(40_000)).toMatchObject({ situacao: 'paga_parcial', pago_total: 40_000, excedente: 0 })
    expect(baixar(120_000)).toMatchObject({ situacao: 'paga', principal: 100_000, excedente: 20_000 })
    // 30 dias de atraso: 2% de multa e 1% de juros. O que passar disso é excedente.
    expect(encargos(100_000, '2026-11-20', '2026-12-20', politica)).toMatchObject({ multa: 2000, juros: 1000, total: 3000 })
    expect(baixar(103_500, '2026-12-20')).toMatchObject({ situacao: 'paga', encargos: 3000, excedente: 500 })
  })
  it('vence em dia sem banco: paga no dia útil seguinte sem encargos; depois conta desde o vencimento', () => {
    // 21/11/2026 é sábado.
    expect(encargos(100_000, '2026-11-21', '2026-11-23', politica).total).toBe(0)
    expect(baixar(100_000, '2026-11-23', [parcela({ vencimento: '2026-11-21' })])).toMatchObject({ situacao: 'paga', encargos: 0, excedente: 0 })
    expect(encargos(100_000, '2026-11-21', '2026-11-24', politica)).toMatchObject({ multa: 2000, juros: 100 })
  })
  it('a 2ª via já traz os encargos: paga antes da data dela, a diferença não é dinheiro a mais', () => {
    const o = { parcelas: [parcela()], acordo: false, valor: 103_000, pago_em: '2026-11-23', politica }
    expect(planejarBaixa({ ...o, encargos_da_via: 3000 })).toMatchObject({ encargos: 3000, excedente: 0, encargos_faltando: 0 })
    // Paga depois da data dela: quita, e diz quanto faltou (10 dias a mais de juros de 1% ao mês).
    expect(planejarBaixa({ ...o, pago_em: '2026-12-30', encargos_da_via: 3000 })).toMatchObject({ situacao: 'paga', encargos: 3000, encargos_faltando: 333 })
  })
  it('sem parcela aberta não há baixa: vira recebimento sem cobrança', () => {
    expect(baixar(100_000, '2026-11-20', [parcela({ situacao: 'paga', pago: 100_000 })])).toBeNull()
    expect(baixar(0)).toBeNull()
  })
  it('acordo: um pagamento quita a parcela, e o estorno devolve só o que ele pagou', () => {
    const ps = [parcela(), parcela({ id: 'p2', numero: 2, vencimento: '2026-12-20' })]
    const b = baixar(100_000, '2026-11-20', ps, true)!
    expect(b).toMatchObject({ situacao: 'em_acordo', alocacao: [{ parcela_id: 'p1', centavos: 100_000 }] })
    const depois = ps.map((p) => ({ ...p, ...b.parcelas.find((x) => x.id === p.id)! }))
    expect(planejarEstorno({ parcelas: depois, alocacao: b.alocacao, acordo: true })).toMatchObject({ situacao: 'em_acordo', pago_total: 0 })
    expect(planejarEstorno({ parcelas: [parcela({ pago: 100_000, situacao: 'paga' })], alocacao: [{ parcela_id: 'p1', centavos: 60_000 }], acordo: false })).toMatchObject({ situacao: 'paga_parcial', pago_total: 40_000 })
  })
})

describe('fatura e nota', () => {
  const item = (l: object) => ({ id: 'i', servico: 'contabil', descricao: 'Contabilidade', valor: 1000.01, vigente_de: '2026-01', vigente_ate: null, ...l })
  it('só o item vigente entra; 13º em duas parcelas fecha no centavo; reembolso fica fora da nota', () => {
    const itens = [item({}), item({ id: 'v', valor: 900, vigente_ate: '2026-11' }), item({ id: 'b', servico: 'bpo_financeiro', valor: 500 })]
    const nov = montarFatura({ competencia: '2026-11', itens, politica_13o: 'duas_parcelas', avulsos: [], despesas: [{ id: 'd', descricao: 'Taxa', valor: 50 }] })
    const dez = montarFatura({ competencia: '2026-12', itens, politica_13o: 'duas_parcelas', avulsos: [], despesas: [] })
    expect(nov.total).toBe(100_001 + 50_000 + 50_000 + 5000)
    expect(nov.total - 5000 + dez.total).toBe(2 * 150_001 + 100_001)
    expect(gruposDeNota(nov.linhas).map((g) => [g.codigo, g.valor])).toEqual([['17.19', 150_001], ['17.02', 50_000]])
  })
  it('13º diluído: R$ 1.200 por mês viram R$ 1.300, e o ano fecha em 13 honorários', () => {
    const meses = Array.from({ length: 12 }, (_, i) => montarFatura({ competencia: `2026-${String(i + 1).padStart(2, '0')}`, itens: [item({ valor: 1200 })], politica_13o: 'diluido', avulsos: [], despesas: [] }).total)
    expect(new Set(meses)).toEqual(new Set([130_000]))
    expect(meses.reduce((a, b) => a + b, 0)).toBe(13 * 120_000)
  })
  it('13º no ano em que o contrato começou: por avos, ou inteiro se o contrato disser; os centavos vão na última parcela', () => {
    const doAno = (vigente_de: string, politica_13o: string, regra = 'proporcional', ano = '2026') => {
      const de = vigente_de.startsWith(ano) ? Number(vigente_de.slice(5)) : 1
      return Array.from({ length: 13 - de }, (_, i) => {
        const competencia = `${ano}-${String(de + i).padStart(2, '0')}`
        return montarFatura({ competencia, itens: [item({ valor: 1000, vigente_de })], politica_13o, entrada: { vigente_de, regra }, avulsos: [], despesas: [] }).total - 100_000
      })
    }
    expect(doAno('2026-11', 'dezembro')).toEqual([0, 16_667])
    expect(doAno('2026-11', 'dezembro', 'integral')).toEqual([0, 100_000])
    expect(doAno('2026-11', 'duas_parcelas')).toEqual([8333, 8334])
    expect(doAno('2026-12', 'duas_parcelas')).toEqual([8333])
    expect(doAno('2026-07', 'diluido')).toEqual([8333, 8333, 8333, 8333, 8333, 8335])
    expect(doAno('2026-01', 'dezembro').at(-1)).toBe(100_000)
    // No ano seguinte, inteiro.
    expect(doAno('2026-11', 'dezembro', 'proporcional', '2027').at(-1)).toBe(100_000)
  })
  it('a mesma cobrança: o honorário digitado à mão é o do contrato; outro serviço avulso não é', () => {
    const l = (x: object) => ({ id: 'l', tipo: 'item', descricao: 'Contabilidade', valor: 1000, servico: 'contabil', ...x }) as never
    expect(mesmasLinhas([l({ ref_id: 'i1' })], [l({ descricao: 'contabilidade' })])).toBe(true)
    expect(mesmasLinhas([l({ tipo: 'avulso', ref_id: 'a1' })], [l({ tipo: 'avulso', ref_id: 'a2' })])).toBe(false)
    expect(repeteHonorario([l({ ref_id: 'i1' }), l({ descricao: 'Folha', valor: 200 })], [l({})])).toBe('linha')
    expect(repeteHonorario([l({ ref_id: 'i1' })], [l({ descricao: 'Honorários de janeiro' })])).toBe('valor')
    expect(repeteHonorario([l({ ref_id: 'i1' })], [l({ descricao: 'Abertura de filial', valor: 300 })])).toBeNull()
    expect(repeteHonorario([l({ ref_id: 'i1' })], [l({ tipo: 'avulso', ref_id: 'a1' })])).toBeNull()
  })
  it('desconto do aditivo é por serviço: trocar o item por outro mais barato também é; tirar um serviço não', () => {
    const itens = [{ id: 'a', servico: 'contabil', valor: 1000 }, { id: 'b', servico: 'folha', valor: 200 }]
    const m = (x: object) => ({ alterar: [], encerrar: [], incluir: [], ...x })
    expect(descontoDoAditivo(itens, m({ alterar: [{ item_id: 'a', valor_centavos: 80_000 }] }), 'desconto')).toEqual({ base: 120_000, desconto: 20_000 })
    expect(descontoDoAditivo(itens, m({ encerrar: ['a'], incluir: [{ servico: 'contabil', valor_centavos: 70_000 }] }), 'escopo').desconto).toBe(30_000)
    expect(descontoDoAditivo(itens, m({ encerrar: ['b'] }), 'escopo').desconto).toBe(0)
    expect(descontoDoAditivo(itens, m({ encerrar: ['b'] }), 'desconto').desconto).toBe(20_000)
    // O que sobe num serviço não esconde o que baixa no outro.
    expect(descontoDoAditivo(itens, m({ alterar: [{ item_id: 'a', valor_centavos: 80_000 }, { item_id: 'b', valor_centavos: 40_000 }] }), 'escopo').desconto).toBe(20_000)
  })
  it('a chave do provedor é a mesma para a mesma parcela e via, e cabe no txid do Pix', () => {
    expect(chaveDeEmissao('e', 'p', 1)).toMatch(/^[a-z0-9]{32}$/)
    expect(chaveDeEmissao('e', 'p', 1)).toBe(chaveDeEmissao('e', 'p', 1))
    expect(new Set([chaveDeEmissao('e', 'p', 1), chaveDeEmissao('e', 'p', 2), chaveDeEmissao('f', 'p', 1)]).size).toBe(3)
  })
})

describe('alçada e segregação', () => {
  const adm: Aprovador = { id: 'adm', papel: 'administrador' }
  const ges: Aprovador = { id: 'ges', papel: 'gestor' }
  const base = { limite_gestor: 500_000, limite_dois: 1_000_000, segregacao: true, criado_por: null, primeiro: null, aprovadores: [adm, ges] }
  it('gestor até a alçada; acima, o Administrador', () => {
    expect(alcadaDaConta({ ...base, valor: 500_000, quem: 'ges' }).pode).toBe(true)
    expect(alcadaDaConta({ ...base, valor: 500_001, quem: 'ges' })).toMatchObject({ pode: false, quem: ['adm'], alcada: { papel_minimo: 'administrador', fora: [] } })
  })
  it('quem lançou não aprova; sozinho no escritório, passa com exceção registrada', () => {
    expect(alcadaDaConta({ ...base, valor: 1000, quem: 'ges', criado_por: 'ges' })).toMatchObject({ pode: false, quem: ['adm'], alcada: { papel_minimo: 'gestor', fora: ['ges'] } })
    expect(alcadaDaConta({ ...base, valor: 1000, quem: 'adm', criado_por: 'adm', aprovadores: [adm] })).toMatchObject({ pode: true, excecao: expect.any(String) })
  })
  it('acima do segundo limite são dois Administradores diferentes: o Gestor não conta em nenhuma das duas', () => {
    const adm2: Aprovador = { id: 'adm2', papel: 'administrador' }
    const dois = { ...base, aprovadores: [adm, adm2, ges], valor: 5_000_000 }
    expect(alcadaDaConta({ ...dois, quem: 'ges' })).toMatchObject({ pode: false, quem: ['adm', 'adm2'] })
    expect(alcadaDaConta({ ...dois, quem: 'adm' })).toMatchObject({ pode: true, segundo: false })
    expect(alcadaDaConta({ ...dois, quem: 'adm', primeiro: 'adm' })).toMatchObject({ pode: false, quem: ['adm2'], alcada: { papel_minimo: 'administrador', fora: ['adm'] } })
    expect(alcadaDaConta({ ...dois, quem: 'ges', primeiro: 'adm' })).toMatchObject({ pode: false, quem: ['adm2'] })
    expect(alcadaDaConta({ ...dois, quem: 'adm2', primeiro: 'adm' })).toMatchObject({ pode: true, segundo: true })
    expect(alcadaDaConta({ ...base, valor: 1_000_001, quem: 'adm', primeiro: 'adm', aprovadores: [adm] })).toMatchObject({ pode: false, quem: [] })
  })
  it('dividir a conta por nome ou por data não reduz a alçada; o documento manda, e a conta do mês seguinte não soma', () => {
    const g = (fornecedor: string, fornecedor_documento: string | null = null, vencimento = '2026-12-10') => ({ fornecedor, fornecedor_documento, vencimento })
    expect(grupoDeAlcada(g('Reforma & Cia. Ltda'))).toBe(grupoDeAlcada(g('REFORMA  CIA LTDA')))
    expect(somaNaAlcada(g('Reforma & Cia. Ltda'), g('REFORMA  CIA LTDA', null, '2026-12-25'))).toBe(true)
    expect(somaNaAlcada(g('Reforma'), g('Reforma', null, '2026-12-26'))).toBe(false)
    expect(somaNaAlcada(g('Reforma', '12.345.678/0001-95'), g('Obras do João', '12345678000195', '2026-12-12'))).toBe(true)
    expect(somaNaAlcada(g('Reforma', '12345678000195'), g('Reforma', '98765432000198'))).toBe(false)
    // Uma delas sem o documento: vale o nome.
    expect(somaNaAlcada(g('Reforma', '12345678000195'), g('reforma'))).toBe(true)
  })
})

describe('a equipe cumpre a alçada configurada?', () => {
  const pessoas = (...papeis: Aprovador['papel'][]) => papeis.map((papel, i) => ({ id: `p${i}`, papel }))
  const limites = { limite_gestor: 500_000, limite_dois: 1_000_000 }
  it('o aviso bate com o que a regra de aprovação faz, em cada tamanho de equipe', () => {
    const equipes = [pessoas(), pessoas('gestor'), pessoas('administrador'), pessoas('gestor', 'gestor'), pessoas('administrador', 'gestor'), pessoas('administrador', 'administrador', 'gestor'), pessoas('administrador', 'administrador', 'administrador')]
    for (const aprovadores of equipes) {
      const avisos = alcadaQueFalta({ ...limites, segregacao: true, aprovadores })
      for (const valor of [1000, 600_000, 1_000_001]) {
        // Quem lança é de fora: alguém consegue aprovar até o fim?
        const pode = (primeiro: string | null) => aprovadores.filter((a) => alcadaDaConta({ ...limites, segregacao: true, valor, criado_por: 'fora', primeiro, quem: a.id, aprovadores }).pode)
        const cumpre = valor > limites.limite_dois ? pode(null).some((a) => pode(a.id).length > 0) : pode(null).length > 0
        expect(avisos.some((a) => a.impede && valor > a.acima_de), `${aprovadores.map((a) => a.papel)} ${valor}`).toBe(!cumpre)
      }
    }
  })
  it('um Administrador só impede o que pede dois; dois avisam sem impedir; três não avisam', () => {
    expect(alcadaQueFalta({ ...limites, segregacao: true, aprovadores: pessoas('administrador', 'gestor', 'gestor') })).toContainEqual(expect.objectContaining({ impede: true, acima_de: 1_000_000 }))
    expect(alcadaQueFalta({ ...limites, segregacao: true, aprovadores: pessoas('administrador', 'administrador', 'gestor') })).toMatchObject([{ impede: false }])
    expect(alcadaQueFalta({ ...limites, segregacao: true, aprovadores: pessoas('administrador', 'administrador', 'administrador') })).toEqual([])
  })
})

describe('régua', () => {
  const regua = [-5, 0, 3, 10].map((dias, i) => ({ id: `p${i}`, dias, canal: 'whatsapp', tom: 'cordial', texto: 'Oi, {{contato}}: {{competencia}} vence {{vencimento}}', quem: 'sozinho', ativo: true })) as PassoRegua[]
  it('vence em dia sem banco: no dia útil seguinte o aviso é de "vence hoje", não de atraso', () => {
    // Sábado 21/11; na segunda 23/11 ainda está em dia, mesmo com um passo de atraso de 1 dia.
    const r = [{ ...regua[1]!, id: 'dia' }, { ...regua[1]!, id: 'atraso', dias: 1 }]
    expect(passoDeHoje(r, '2026-11-21', '2026-11-23')?.id).toBe('dia')
    expect(passoDeHoje(r, '2026-11-21', '2026-11-24')?.id).toBe('atraso')
  })
  it('dá um passo só, e o lembrete de antes não sai depois', () => {
    expect(passoDeHoje(regua, '2026-11-20', '2026-11-14')).toBeNull()
    expect(passoDeHoje(regua, '2026-11-20', '2026-11-16')?.id).toBe('p0')
    expect(passoDeHoje(regua, '2026-11-18', '2026-11-19')).toBeNull()
    expect(passoDeHoje(regua, '2026-11-20', '2026-12-30')?.id).toBe('p3')
  })
  it('preenche os campos e mostra como pagar', () => {
    expect(textoDoPasso({ texto: regua[0]!.texto, contato: 'Rita', competencia: '2026-11', vencimento: '2026-11-20' })).toBe('Oi, Rita: 11/2026 vence 20/11/2026')
    expect(comDadosParaPagar('Oi', { linha_digitavel: '001', pix_copia_cola: null, url: null })).toBe('Oi\nBoleto: 001')
  })
})

describe('conciliação', () => {
  const l = { id: 'l', conta_id: 'a', data: '2026-11-20', valor: 100_000, descricao: 'PIX REC PADARIA PAO QUENTE', id_externo: 'x' }
  const vazio = { recebimentos: [], cobrancas: [], contas: [], soltos: [], regras: [] }
  const cob = { id: 'cb', cliente_nome: 'Padaria Pão Quente ME', documento: '23456789000101', valor: 100_000, vencimento: '2026-11-20' }
  it('só o id do provedor concilia sozinho; nome e valor só sugerem', () => {
    const e2e = 'E1234567820261120120000'
    const rec = { id: 'r', ids: ['pay_000000000001', e2e], cobranca_id: 'cb', cliente_nome: 'Padaria Pão Quente ME', documento: '23456789000101', bruto: 100_000, liquido: 99_801, pago_em: '2026-11-19' }
    // Pelo endToEndId no identificador, ou pelo id do pagamento na descrição; bruto ou líquido.
    expect(sugerir({ ...l, id_externo: e2e }, { ...vazio, recebimentos: [rec] })).toMatchObject({ situacao: 'conciliado', vinculo: { id: 'cb' }, recebimento_id: 'r' })
    expect(sugerir({ ...l, descricao: 'ASAAS pay_000000000001', valor: 99_801 }, { ...vazio, recebimentos: [rec] })).toMatchObject({ situacao: 'conciliado', recebimento_id: 'r' })
    expect(sugerir(l, { ...vazio, cobrancas: [cob] })).toMatchObject({ situacao: 'sugerido', confianca: 'alta' })
    expect(sugerir(l, { ...vazio, cobrancas: [{ ...cob, valor: 90_000 }] })).toMatchObject({ situacao: 'nao_conciliado', divergencia: 'valor diferente do cobrado' })
    expect(sugerir(l, vazio)).toMatchObject({ situacao: 'nao_conciliado', divergencia: 'pagador desconhecido' })
  })
  it('o crédito que o aviso já baixou não sugere a cobrança do mês seguinte', () => {
    const novembro = { id: 'r11', ids: ['pay_000000000009'], cobranca_id: 'cb11', cliente_nome: 'Padaria Pão Quente ME', documento: null, bruto: 50_000, liquido: 49_801, pago_em: '2026-11-10' }
    const dezembro = { ...cob, id: 'cb12', valor: 50_000, vencimento: '2026-12-10' }
    const s = sugerir({ ...l, data: '2026-11-10', valor: 50_000 }, { ...vazio, recebimentos: [novembro], cobrancas: [dezembro] })
    expect(s).toMatchObject({ situacao: 'sugerido', vinculo: { tipo: 'cobranca', id: 'cb11' }, recebimento_id: 'r11' })
    // Já recebido, mas sem cobrança: não oferece baixar nenhuma.
    expect(sugerir({ ...l, data: '2026-11-10', valor: 50_000 }, { ...vazio, recebimentos: [{ ...novembro, cobranca_id: null }], cobrancas: [dezembro] })).toMatchObject({ situacao: 'nao_conciliado', recebimento_id: 'r11' })
  })
  it('regra de categorização não concilia sozinha crédito: pode ser de cliente', () => {
    const regra = { id: 'g', padrao: 'PIX REC', categoria: 'Outras', centro_custo_id: null }
    expect(sugerir(l, { ...vazio, regras: [regra] }).situacao).not.toBe('conciliado')
    expect(sugerir({ ...l, valor: -1000 }, { ...vazio, regras: [regra] })).toMatchObject({ situacao: 'conciliado' })
  })
  it('CNPJ novo: fora da demonstração o dígito verificador é conferido', () => {
    expect(documentoServe('23456789000101')).toBe(true)
    definirDemonstracao(false)
    try {
      expect(['11222333000181', '12ABC34501DE35', '12345678901'].every(documentoServe)).toBe(true)
      expect(['23456789000101', '12ABC34501DE36', null].some(documentoServe)).toBe(false)
    } finally {
      definirDemonstracao(true)
    }
  })
  it('CNPJ com letras não perde as letras', () => {
    expect(normalizarDocumento('12.abc.345/01DE-35')).toBe('12ABC34501DE35')
    expect(normalizarDocumento('123.456.789-01')).toBe('12345678901')
    expect(['12ABC34501DEX5', '1234567890A', '123', '', null].map(normalizarDocumento)).toEqual([null, null, null, null, null])
    expect(['12ABC34501DE35', '23456789000101', '12345678901'].every(documentoNormalizado)).toBe(true)
    expect(documentoNormalizado('12.ABC.345/01DE-35')).toBe(false)
    expect(sugerir({ ...l, descricao: 'PIX REC 12.ABC.345/01DE-35' }, { ...vazio, cobrancas: [{ ...cob, cliente_nome: 'Outro Nome', documento: '12ABC34501DE35' }] })).toMatchObject({ situacao: 'sugerido', confianca: 'alta' })
  })
  it('acha o documento do pagador no extrato, com ou sem pontuação, e não um pedaço de outro número', () => {
    const acha = (descricao: string, documento: string | null) => sugerir({ ...l, descricao }, { ...vazio, cobrancas: [{ ...cob, cliente_nome: 'Outro Nome', documento }] }).situacao === 'sugerido'
    for (const d of ['TED-12ABC34501DE35', 'pix cnpj:12.abc.345/01de-35.', '12ABC34501DE35/HONORARIOS']) expect(acha(d, '12ABC34501DE35'), d).toBe(true)
    expect(acha('PIX 123.456.789-01', '12345678901')).toBe(true)
    expect(acha('DOC 9912345678901', '12345678901')).toBe(false)
    expect(acha('PIX 12345018935', '12ABC34501DE35')).toBe(false)
    expect(acha('PIX SEM DOCUMENTO', null)).toBe(false)
  })
  it('conta paga sem aprovação aparece como divergência; transferência acha o par', () => {
    const conta = { id: 'cp', fornecedor: 'Energisa', codigo_barras: null, valor: 100_000, vencimento: '2026-11-20', categoria: 'Energia', aprovada: false }
    expect(sugerir({ ...l, valor: -100_000, descricao: 'DEB ENERGISA' }, { ...vazio, contas: [conta] })).toMatchObject({ situacao: 'sugerido', divergencia: 'pagamento sem aprovação registrada' })
    expect(sugerir(l, { ...vazio, soltos: [{ ...l, id: 'o', conta_id: 'b', valor: -100_000 }] })).toMatchObject({ vinculo: { tipo: 'transferencia', id: 'o' } })
  })
  it('lê OFX em SGML e com vírgula, e recusa movimento sem identificador', () => {
    const t = (v: string, id = 'F1') => `OFXHEADER:100\n<OFX><BANKTRANLIST>\n<STMTTRN>\n<TRNTYPE>CREDIT\n<DTPOSTED>20261120120000[-3:BRT]\n<TRNAMT>${v}\n<FITID>${id}\n<MEMO>PIX &amp; TED\n</STMTTRN></BANKTRANLIST></OFX>`
    expect(lerOfx(t('1234.56'))).toEqual([{ id_externo: 'F1', data: '2026-11-20', valor: 123_456, descricao: 'PIX & TED' }])
    expect(lerOfx(t('-1.234,56'))[0]!.valor).toBe(-123_456)
    expect(() => lerOfx(t('10.00', ''))).toThrow(/identificador/)
    // Milhar americano: o último separador é o decimal. Sem decimal não dá para saber: recusa.
    expect(lerOfx(t('1,234.56'))[0]!.valor).toBe(123_456)
    expect(lerOfx(t('-1,234,567.89'))[0]!.valor).toBe(-123_456_789)
    for (const v of ['1,234', '1.234', 'abc', '1.2.3']) expect(() => lerOfx(t(v)), v).toThrow()
    for (const d of ['20261399120000', '20260230', 'ontem']) expect(() => lerOfx(t('10.00').replace('20261120120000[-3:BRT]', d)), d).toThrow(/data/i)
  })
})

import { describe, expect, it } from 'vitest'
import { arredondar, deReais, paraReais, percentual, ratear, somarDiasUteis, somarMeses } from '../src/dinheiro.ts'
import { alcadaDaConta, alcadaQueFalta, chaveDeEmissao, documentoNormalizado, encargos, gruposDeNota, montarFatura, normalizarDocumento, passoDeHoje, planejarBaixa, planejarEstorno, sugerir, textoDoPasso, type Aprovador, type PassoRegua } from '../src/regras.ts'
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
    expect(somarDiasUteis('2026-11-20', 3)).toBe('2026-11-25')
    expect(somarMeses('2026-11', 2)).toBe('2027-01')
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
  it('acima do segundo limite são duas pessoas diferentes, uma delas Administrador', () => {
    expect(alcadaDaConta({ ...base, valor: 1_000_001, quem: 'ges' })).toMatchObject({ pode: true, segundo: false })
    expect(alcadaDaConta({ ...base, valor: 1_000_001, quem: 'ges', primeiro: 'ges' })).toMatchObject({ pode: false, quem: ['adm'], alcada: { papel_minimo: 'administrador', fora: ['ges'] } })
    expect(alcadaDaConta({ ...base, valor: 1_000_001, quem: 'adm', primeiro: 'ges' })).toMatchObject({ pode: true, segundo: true })
    expect(alcadaDaConta({ ...base, valor: 1_000_001, quem: 'adm', primeiro: 'adm', aprovadores: [adm] })).toMatchObject({ pode: false, quem: [] })
  })
})

describe('a equipe cumpre a alçada configurada?', () => {
  const pessoas = (...papeis: Aprovador['papel'][]) => papeis.map((papel, i) => ({ id: `p${i}`, papel }))
  const limites = { limite_gestor: 500_000, limite_dois: 1_000_000 }
  it('o aviso bate com o que a regra de aprovação faz, em cada tamanho de equipe', () => {
    const equipes = [pessoas(), pessoas('gestor'), pessoas('administrador'), pessoas('gestor', 'gestor'), pessoas('administrador', 'gestor'), pessoas('administrador', 'administrador', 'gestor')]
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
  it('dois aprovadores com segregação avisam sem impedir; três não avisam', () => {
    expect(alcadaQueFalta({ ...limites, segregacao: true, aprovadores: pessoas('administrador', 'gestor') })).toMatchObject([{ impede: false }])
    expect(alcadaQueFalta({ ...limites, segregacao: true, aprovadores: pessoas('administrador', 'gestor', 'gestor') })).toEqual([])
  })
})

describe('régua', () => {
  const regua = [-5, 0, 3, 10].map((dias, i) => ({ id: `p${i}`, dias, canal: 'whatsapp', tom: 'cordial', texto: 'Oi, {{contato}}: {{competencia}} vence {{vencimento}}', quem: 'sozinho', ativo: true })) as PassoRegua[]
  it('dá um passo só, e o lembrete de antes não sai depois', () => {
    expect(passoDeHoje(regua, '2026-11-20', '2026-11-14')).toBeNull()
    expect(passoDeHoje(regua, '2026-11-20', '2026-11-16')?.id).toBe('p0')
    expect(passoDeHoje(regua, '2026-11-20', '2026-11-21')).toBeNull()
    expect(passoDeHoje(regua, '2026-11-20', '2026-12-30')?.id).toBe('p3')
  })
  it('preenche os campos e mostra como pagar', () => {
    expect(textoDoPasso({ texto: regua[0]!.texto, contato: 'Rita', competencia: '2026-11', vencimento: '2026-11-20', linha_digitavel: '001', pix_copia_cola: null, url: null })).toBe('Oi, Rita: 11/2026 vence 20/11/2026\nBoleto: 001')
  })
})

describe('conciliação', () => {
  const l = { id: 'l', conta_id: 'a', data: '2026-11-20', valor: 100_000, descricao: 'PIX REC PADARIA PAO QUENTE', id_externo: 'x' }
  const vazio = { recebimentos: [], cobrancas: [], contas: [], soltos: [], regras: [] }
  const cob = { id: 'cb', cliente_nome: 'Padaria Pão Quente ME', documento: '23456789000101', valor: 100_000, vencimento: '2026-11-20' }
  it('só o id do provedor concilia sozinho; nome e valor só sugerem', () => {
    expect(sugerir(l, { ...vazio, recebimentos: [{ id: 'r', id_externo: 'x', cobranca_id: 'cb' }] })).toMatchObject({ situacao: 'conciliado', vinculo: { id: 'cb' } })
    expect(sugerir(l, { ...vazio, cobrancas: [cob] })).toMatchObject({ situacao: 'sugerido', confianca: 'alta' })
    expect(sugerir(l, { ...vazio, cobrancas: [{ ...cob, valor: 90_000 }] })).toMatchObject({ situacao: 'nao_conciliado', divergencia: 'valor diferente do cobrado' })
    expect(sugerir(l, vazio)).toMatchObject({ situacao: 'nao_conciliado', divergencia: 'pagador desconhecido' })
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
  })
})

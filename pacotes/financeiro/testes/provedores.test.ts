import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ErroConector } from '@heild/conectores'
import { definirRelogio } from '../src/dinheiro.ts'
import { portaLocal } from '../src/portas.ts'
import { provedores, type EntradaEmitir } from '../src/provedores/index.ts'
import { AsaasSimulado, EfiSimulado, InterSimulado } from './simuladores.ts'

beforeAll(() => definirRelogio(() => new Date('2026-11-23T15:00:00Z')))
afterAll(() => definirRelogio())

const entrada = (l: Partial<EntradaEmitir> = {}): EntradaEmitir => ({ chave: 'a'.repeat(32), numero: 'FAT-1', descricao: 'Honorários', valor_centavos: 123_456, moeda: 'BRL', vencimento: '2026-12-20', meio: 'boleto', pagador: { nome: 'Padaria', documento: '23456789000101' }, multa_pct: 2, juros_mes_pct: 1, ...l })
const montar = (p: string, http: never, configuracao: Record<string, unknown> = {}) => {
  const porta = portaLocal({ conectores: Object.values(provedores).map((x) => x.conector), http })
  return async (capacidade: string, e: Record<string, unknown>) => (await porta.chamar({ escritorio_id: 'e', conector: provedores[p]!.conector.id, capacidade, entrada: e, conexao_ref: 'c', configuracao, ambiente: 'teste' })).dados as Record<string, never>
}
const codigo = async (f: Promise<unknown>) => f.then(() => 'ok', (e: ErroConector) => [e.codigo, e.codigo_externo ?? null])

describe('interface única: a mesma entrada nos três provedores', () => {
  const casos = [
    ['asaas', () => new AsaasSimulado(), {}, ['boleto', 'pix']],
    ['efi', () => new EfiSimulado(), { chave_pix: 'fin@exemplo.com' }, ['boleto', 'pix']],
    ['inter', () => new InterSimulado(), {}, ['boleto']],
  ] as const
  for (const [nome, criar, cfg, meios] of casos)
    for (const meio of meios)
      it(`${nome}: emite e cancela ${meio}`, async () => {
        const chamar = montar(nome, criar().http as never, cfg)
        const t = await chamar('cobranca.emitir', entrada({ meio }))
        expect(t.id_externo).toBeTruthy()
        expect(t.pix_copia_cola).toMatch(/^000201/)
        expect(meio === 'boleto' ? t.linha_digitavel : t.pix_copia_cola).toBeTruthy()
        expect(await chamar('cobranca.cancelar', { id_externo: t.id_externo, meio })).toEqual({ cancelado: true })
      })
})

describe('Asaas', () => {
  it('manda reais, reaproveita o cadastro do cliente e procura pela nossa chave', async () => {
    const s = new AsaasSimulado()
    const chamar = montar('asaas', s.http as never)
    await chamar('cobranca.emitir', entrada())
    await chamar('cobranca.emitir', entrada({ chave: 'b'.repeat(32), pagador: { nome: 'Padaria', documento: '23456789000101' } }))
    expect(s.clientes.size).toBe(1)
    expect(s.vivas('a'.repeat(32))[0]!.value).toBe(1234.56)
    expect((await chamar('cobranca.procurar', entrada())).titulo).toMatchObject({ id_externo: s.vivas('a'.repeat(32))[0]!.id })
    expect((await chamar('cobranca.procurar', entrada({ chave: 'c'.repeat(32) }))).titulo).toBeNull()
  })
  it('traduz cada erro; o que falha depois de criar nunca vira recusa', async () => {
    const s = new AsaasSimulado()
    const chamar = montar('asaas', s.http as never)
    s.falhas.push('recusar', 'limite', 'credencial', 'fora_do_formato', 'cair_no_boleto')
    expect(await codigo(chamar('cobranca.emitir', entrada()))).toEqual(['RECUSADO', 'HTTP 400'])
    expect(await codigo(chamar('cobranca.emitir', entrada()))).toEqual(['LIMITE_EXTERNO', 'HTTP 429'])
    expect(await codigo(chamar('cobranca.emitir', entrada()))).toEqual(['CREDENCIAL', 'HTTP 401'])
    expect(await codigo(chamar('cobranca.emitir', entrada()))).toEqual(['ESQUEMA_EXTERNO', 'HTTP 200'])
    expect((await codigo(chamar('cobranca.emitir', entrada())))[0]).toBe('INDISPONIVEL')
  })
  it('só o RECEIVED baixa; a tarifa sai da diferença do líquido', async () => {
    const s = new AsaasSimulado()
    await montar('asaas', s.http as never)('cobranca.emitir', entrada())
    const ler = async (ev: string) => (await provedores.asaas!.interpretar(provedores.asaas!.receber(s.evento(ev, 'a'.repeat(32)), 'application/json')[0]!.corpo, async () => null))[0]!
    expect(await ler('PAYMENT_RECEIVED')).toMatchObject({ tipo: 'pago', valor_centavos: 123_456, tarifa_centavos: 199, pago_em: '2026-11-23', chave: 'a'.repeat(32) })
    expect((await ler('PAYMENT_CONFIRMED')).tipo).toBe('ignorado')
    expect((await ler('PAYMENT_REFUNDED')).tipo).toBe('estornado')
  })
})

describe('Efí', () => {
  it('o mesmo txid não cria duas cobranças Pix; o boleto em dúvida é de uma pessoa', async () => {
    const s = new EfiSimulado()
    const chamar = montar('efi', s.http as never, { chave_pix: 'fin@exemplo.com' })
    await chamar('cobranca.emitir', entrada({ meio: 'pix' }))
    await chamar('cobranca.emitir', entrada({ meio: 'pix' }))
    expect(s.pix.size).toBe(1)
    expect(await codigo(chamar('cobranca.procurar', entrada()))).toEqual(['RECUSADO', 'SEM_CONSULTA'])
  })
  it('Pix: recebido e devolvido são fatos diferentes; perto da meia-noite vale o dia daqui', async () => {
    const pix = { endToEndId: 'E1234567820261124013000', txid: 'a'.repeat(32), valor: '1234.56', horario: '2026-11-24T01:30:00.000Z', gnExtras: { tarifa: '0.01', pagador: { nome: 'Rita', cnpj: '23456789000101' } } }
    const p = provedores.efi!
    const s = new EfiSimulado()
    const chamar = montar('efi', s.http as never, { chave_pix: 'fin@exemplo.com' })
    const perguntar = (e: Record<string, unknown>) => chamar('aviso.consultar', e)
    const [r] = p.receber(JSON.stringify({ pix: [pix] }), 'application/json')
    const [d] = p.receber(JSON.stringify({ pix: [{ ...pix, devolucoes: [{ id: 'd1', valor: '1234.56', status: 'DEVOLVIDO' }] }] }), 'application/json')
    expect(r!.id).not.toBe(d!.id)
    // Aviso forjado: a Efí não conhece o Pix, e nada sai daqui.
    await expect(p.interpretar(r!.corpo, perguntar)).rejects.toThrow()
    s.recebidos.set(pix.endToEndId, pix)
    expect(await p.interpretar(r!.corpo, perguntar)).toMatchObject([{ tipo: 'pago', valor_centavos: 123_456, tarifa_centavos: 1, pago_em: '2026-11-23', e2e_id: pix.endToEndId }])
    // O corpo diz que devolveu (ou aumenta o valor); a Efí diz que não: vale o que ela diz.
    expect((await p.interpretar(d!.corpo, perguntar)).map((x) => x.tipo)).toEqual(['pago'])
    const [maior] = p.receber(JSON.stringify({ pix: [{ ...pix, valor: '99999.00' }] }), 'application/json')
    expect(await p.interpretar(maior!.corpo, perguntar)).toMatchObject([{ valor_centavos: 123_456 }])
    s.recebidos.set(pix.endToEndId, { ...pix, devolucoes: [{ id: 'd1', valor: '1234.56', status: 'DEVOLVIDO' }] })
    expect((await p.interpretar(d!.corpo, perguntar)).map((x) => x.tipo)).toEqual(['pago', 'estornado'])
  })
  it('boleto: o aviso traz só um token, em formulário, e o histórico é lido na API', async () => {
    const s = new EfiSimulado()
    s.notificacoes.set('tok-12345678', [
      { id: 2, type: 'charge', custom_id: 'k', status: { current: 'paid', previous: 'waiting' }, identifiers: { charge_id: 9 }, created_at: '2026-11-23 10:00:00', value: 500 },
      { id: 1, type: 'charge', custom_id: 'k', status: { current: 'waiting', previous: 'new' }, identifiers: { charge_id: 9 }, created_at: '2026-11-20 10:00:00' },
    ])
    const chamar = montar('efi', s.http as never)
    const [a] = provedores.efi!.receber('notification=tok-12345678', 'application/x-www-form-urlencoded')
    expect((await provedores.efi!.interpretar(a!.corpo, (e) => chamar('aviso.consultar', e))).map((x) => [x.tipo, x.valor_centavos])).toEqual([['ignorado', 0], ['pago', 500]])
  })
})

describe('Inter', () => {
  it('o aviso é só pista: valor, situação e dia são os da consulta', async () => {
    const s = new InterSimulado()
    const chamar = montar('inter', s.http as never)
    const p = provedores.inter!
    const t = await chamar('cobranca.emitir', entrada())
    const [a] = p.receber(JSON.stringify([{ codigoSolicitacao: t.id_externo, situacao: 'RECEBIDO', valorTotalRecebido: '99999.00', dataHoraSituacao: '2026-11-20T10:00:00Z' }]), 'application/json')
    const ler = () => p.interpretar(a!.corpo, (e) => chamar('aviso.consultar', e))
    await expect(ler()).rejects.toThrow(/não confirma/)
    // Pago às 22h30 de Brasília: em UTC já é o dia seguinte.
    s.pagar(String(t.id_externo), '1234.56', '2026-11-24T01:30:00Z')
    expect(await ler()).toMatchObject([{ tipo: 'pago', valor_centavos: 123_456, pago_em: '2026-11-23', id_fonte: t.id_externo }])
  })
})

it('pedido que a capacidade não declara é recusado, e a credencial não sai', async () => {
  const asaas = provedores.asaas!.conector
  const emitir = asaas.capacidades['cobranca.emitir']!
  const s = new AsaasSimulado()
  const tentar = (c: typeof asaas, ambiente: 'teste' | 'producao' = 'teste') => portaLocal({ conectores: [c], http: s.http }).chamar({ escritorio_id: 'e', conector: 'cobranca_asaas', capacidade: 'cobranca.emitir', entrada: entrada(), conexao_ref: null, configuracao: {}, ambiente })
  // Os pedidos de produção não servem para a conexão de teste, nem os de teste para a de produção.
  const so = (host: string) => ({ ...asaas, capacidades: { ...asaas.capacidades, 'cobranca.emitir': { ...emitir, pedidos: emitir.pedidos!.filter((q) => q.url.includes(host)) } } })
  await expect(tentar(so('//api.asaas.com'))).rejects.toThrow(/não está entre os desta capacidade/)
  await expect(tentar(so('//api-sandbox.asaas.com'), 'producao')).rejects.toThrow(/não está entre os desta capacidade/)
  expect(s.pedidos).toEqual([])
  await tentar(so('//api-sandbox.asaas.com'))
  expect(s.pedidos).toContain('POST /payments')
})
it('quem ainda depende de ensaio diz o que falta', () => {
  expect(Object.fromEntries(Object.entries(provedores).map(([k, p]) => [k, p.conector.a_confirmar === null]))).toEqual({ asaas: true, efi: false, inter: false })
})

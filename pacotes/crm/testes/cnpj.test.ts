import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chamar, contatoDoCliente, conversasDe, escreve, ligarNumero, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** CNPJ alfanumérico no CRM: reconhecer o cliente pelo que o contato escreve, buscar e fechar contrato. */
const CNPJ = '12.ABC.345/01DE-35'
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })
async function cenario() {
  const s = await semear(sql)
  // O cadastro guarda com máscara; a comparação não depende dela.
  await sql`update cliente set documento = ${CNPJ} where escritorio_id = ${s.esc} and id = 'c-1'`
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Outra Ltda', 'ativo', '2020-01-01', 'simples')`
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual' })) }
}
const ultima = async (esc: string) => (await conversasDe(sql, esc)).at(-1)

describe('cliente reconhecido pelo CNPJ escrito na conversa', () => {
  it('quem fala por várias empresas diz qual é pelo CNPJ, em minúsculas no meio da frase, e a conversa se liga a ela', async () => {
    const c = await cenario()
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de, ['c-1', 'c-2'])
    await escreve(m, c.sessao, { de, texto: 'oi' })
    expect((await ultima(c.esc)).cliente_id).toBeNull()
    await escreve(m, c.sessao, { de, texto: 'é da empresa 12.abc.345/01de-35, preciso da guia' })
    expect(await ultima(c.esc)).toMatchObject({ cliente_id: 'c-1', cliente_inferido: false })
    expect(await sql`select 1 from evento where escritorio_id = ${c.esc} and ferramenta = 'conversa.ligar_cliente'`).toHaveLength(1)
    // Já ligada, citar outra empresa não troca o cliente da conversa.
    await escreve(m, c.sessao, { de, texto: '11.222.333/0001-81' })
    expect((await ultima(c.esc)).cliente_id).toBe('c-1')
  })

  it('em conversa já ligada a um cliente, o CNPJ de outra empresa não troca, não sugere nem revela nada', async () => {
    const c = await cenario()
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de, ['c-1'])
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const antes = await ultima(c.esc)
    expect(antes).toMatchObject({ cliente_id: 'c-1', cliente_inferido: false })
    await escreve(m, c.sessao, { de, texto: 'e a guia da 11.222.333/0001-81?' })
    const cv = await ultima(c.esc)
    expect(cv).toMatchObject({ id: antes.id, cliente_id: 'c-1', cliente_inferido: false })
    expect(cv.extras?.cliente_sugerido).toBeUndefined()
    expect(await sql`select 1 from contato_cliente where escritorio_id = ${c.esc} and cliente_id = 'c-2'`).toHaveLength(0)
    expect(await sql`select 1 from entrega_mensagem where escritorio_id = ${c.esc}`).toHaveLength(0)
    expect(JSON.stringify(await ok(m, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id, visao: 'tela' }))).not.toContain('Outra Ltda')
  })

  it('desconhecido que escreve o CNPJ de um cliente só gera sugestão; uma pessoa confirma', async () => {
    const c = await cenario()
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: '12abc34501de35' })
    const cv = await ultima(c.esc)
    expect(cv.cliente_id).toBeNull()
    const vista = await ok(m, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id })
    expect(vista.cliente_sugerido).toMatchObject({ cliente_id: 'c-1', cnpj: '12ABC34501DE35' })
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-1' })
    expect(await ok(m, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id })).toMatchObject({ cliente_id: 'c-1', cliente_sugerido: null })
    expect((await ultima(c.esc)).extras.cliente_sugerido).toBeUndefined()
  })

  it('a sugestão segue na transferência e não mostra cliente fora da carteira; dois CNPJ na mesma mensagem não sugerem nada', async () => {
    const c = await cenario()
    await escreve(m, c.sessao, { de: novoContato(), texto: `sou da ${CNPJ}` })
    await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [(await ultima(c.esc)).id], setor: 'fiscal' })
    const [fiscal] = (await conversasDe(sql, c.esc)).filter((x) => x.setor_id === 'fiscal')
    expect((await ok(m, c.esc, 'u-fiscal', 'conversa.obter', { conversa_id: fiscal.id })).cliente_sugerido).toMatchObject({ cliente_id: 'c-1' })
    await sql`update escritorio set carteira_ligada = true where id = ${c.esc}`
    await sql`insert into carteira_cliente (escritorio_id, cliente_id, setor_id, usuario_id) values (${c.esc}, 'c-2', 'fiscal', 'u-fiscal')`
    expect((await ok(m, c.esc, 'u-fiscal', 'conversa.obter', { conversa_id: fiscal.id })).cliente_sugerido).toBeNull()
    await escreve(m, c.sessao, { de: novoContato(), texto: `${CNPJ} ou 11.222.333/0001-81?` })
    expect((await ultima(c.esc)).extras?.cliente_sugerido).toBeUndefined()
  })

  it('o CNPJ de cliente de outro escritório não sugere nem revela nada', async () => {
    const [a, b] = [await cenario(), await cenario()]
    await sql`update cliente set documento = '34657900000190' where escritorio_id = ${b.esc} and id = 'c-1'`
    await escreve(m, b.sessao, { de: novoContato(), texto: CNPJ })
    expect((await ultima(b.esc)).extras?.cliente_sugerido).toBeUndefined()
    expect(await conversasDe(sql, a.esc)).toHaveLength(0)
  })
})

describe('busca e contrato', () => {
  it('identidade.resolver acha quem fala pelo cliente do CNPJ, com ou sem máscara', async () => {
    const c = await cenario()
    await contatoDoCliente(sql, c.esc, novoContato(), ['c-1'])
    for (const busca of [CNPJ, '12abc34501de35']) expect((await ok(m, c.esc, 'u-gestora', 'identidade.resolver', { busca })).linhas.map((x: any) => x.nome)).toEqual(['Marina Souza'])
    expect((await ok(m, c.esc, 'u-gestora', 'identidade.resolver', { busca: '11.222.333/0001-81' })).linhas).toHaveLength(0)
  })

  it('CNPJ com três letras, cujos algarismos formam um CPF válido, entra inteiro no cadastro do produtor rural', async () => {
    const cnpj = '48ABC160661010' // sem as letras, 481.606.610-10 passa na conta do CPF
    const c = await cenario()
    const l = await ok(m, c.esc, 'u-ana', 'lead.criar', { nome: 'Sítio Bela Vista', telefone: '41 99811-3344', cnpj })
    expect(l.cnpj).toBe(cnpj)
    const r = await chamar(m, c.esc, 'u-gestora', 'lead.fechar_contrato', { lead_id: l.id, perfil_inicial: { tipo: 'produtor_rural', documento: cnpj, nome: 'Sítio Bela Vista', regime: 'simples', uf: 'PR', cnaes: ['0111301'], servicos_contratados: ['contabil'] } })
    expect(r.resultado, JSON.stringify(r)).toBe('ok')
    const [cl] = await sql`select documento from cliente where escritorio_id = ${c.esc} and nome = 'Sítio Bela Vista'`
    expect(cl!.documento).toBe(cnpj)
  })
})

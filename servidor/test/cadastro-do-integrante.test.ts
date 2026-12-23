import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { config } from '../src/config.ts'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * O CNPJ (ou CPF) do cadastro decide que documentos aparecem ao cliente: o integrante prepara a mudança,
 * e uma pessoa confere no cartão, por qualquer porta. O resto do cadastro ele muda como antes.
 */
const ESC = 'esc-andrade'
const EU = { integrante: 'i-atendimento' }
const app = api()
const fechada = config.portaGenericaFechada
let adm: string
const cliente = async (id = 'c1') => (await banco()`select * from cliente where escritorio_id = ${ESC} and id = ${id}`)[0]
const mudar = (campos: object, o: object = EU) => ferramenta(app, adm, 'cliente.atualizar', { cliente_id: 'c1', campos }, o)

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
})
afterEach(() => {
  config.portaGenericaFechada = fechada
})
afterAll(() => app.close())

describe('CNPJ do cadastro mudado por integrante', () => {
  it('vira cartão, e só muda quando a pessoa aprova', async () => {
    const antes = await cliente()
    const r = await mudar({ documento: '11.222.333/0001-81', nome: 'Nome do integrante' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(202)
    expect(await cliente()).toEqual(antes)
    const id = r.corpo.cartao_id as string
    expect((await banco()`select ferramenta, pode_aprovar, status, resumo_humano from cartao_aprovacao where id = ${id}`)[0]).toEqual({
      resumo_humano: expect.stringContaining(`quer mudar o CNPJ ou CPF de ${antes.nome}, de ${antes.documento} para 11.222.333/0001-81; mudar o nome para Nome do integrante`),
      ferramenta: 'cliente.atualizar', pode_aprovar: ['u1'], status: 'pendente' })
    const d = await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
    expect(d.status, JSON.stringify(d.corpo)).toBe(200)
    expect(await cliente()).toMatchObject({ documento: '11.222.333/0001-81', nome: 'Nome do integrante' })
  })

  it('o resto do cadastro e a troca só de pontuação seguem direto; e a pessoa muda o CNPJ sem cartão', async () => {
    const antes = await cliente()
    expect((await mudar({ codigo: '421' })).status).toBe(200)
    expect((await mudar({ documento: String(antes.documento).replace(/\D/g, '') })).status).toBe(200)
    // O CNPJ novo tem letra: ela conta.
    expect((await mudar({ documento: '12.ABC.345/01DE-35' }, {})).status).toBe(200)
    expect((await mudar({ documento: '12.ABD.345/01DE-35' })).status).toBe(202)
    expect((await cliente()).documento).toBe('12.ABC.345/01DE-35')
  })

  it.each([false, true])('nenhuma outra porta muda direto (porta fechada: %s)', async (fechar) => {
    config.portaGenericaFechada = fechar
    const antes = await cliente()
    const outro = '99.888.777/0001-66'
    const op = (nome: string, ...argumentos: unknown[]) => operacao(app, adm, { tipo: 'operacao', operacao: nome, argumentos }, EU)
    const respostas = {
      operacao: await op('clientes.atualizar', 'c1', { documento: outro }),
      reverter: await op('clientes.reverter', { ...antes, documento: outro }),
      mover: await op('clientes.mover', 'c1', 'documento', outro),
      linhas: await operacao(app, adm, { tipo: 'linhas', gravar: [{ tabela: 'cliente', linha: { id: 'c1', documento: outro } }], remover: [] }, EU),
    }
    for (const [porta, r] of Object.entries(respostas)) expect(r.status === 202 || r.corpo.codigo === 'USE_FERRAMENTA_TIPADA', `${porta}: ${r.status} ${JSON.stringify(r.corpo).slice(0, 300)}`).toBe(true)
    expect(await cliente()).toEqual(antes)
  })

  it('arquivar e cadastrar de novo não é um atalho: as duas pontas param', async () => {
    const antes = await cliente('c2')
    const op = (nome: string, ...argumentos: unknown[]) => operacao(app, adm, { tipo: 'operacao', operacao: nome, argumentos }, EU)
    const pedidos = {
      ferramenta: await ferramenta(app, adm, 'cliente.arquivar', { cliente_id: 'c2', motivo: 'Trocar.' }, EU),
      operacao: await op('clientes.arquivar', 'c2'),
      desfazer: await op('clientes.desfazerCriacao', 'c2'),
      atualizar: await op('clientes.atualizar', 'c2', { arquivado_em: '2026-12-01T00:00:00.000Z' }),
    }
    for (const [porta, r] of Object.entries(pedidos)) expect(r.status === 202 || r.corpo.codigo === 'USE_FERRAMENTA_TIPADA', `${porta}: ${r.status} ${JSON.stringify(r.corpo).slice(0, 300)}`).toBe(true)
    expect(pedidos.ferramenta.corpo.resumo_humano).toContain(`arquivar o cliente ${antes.nome} (${antes.documento})`)
    expect(await cliente('c2')).toEqual(antes)

    // Mesmo CNPJ sem a pontuação, com o dono dele ativo ou arquivado: ninguém cadastra outro.
    const novo = (documento: string, o: object = EU) => ferramenta(app, adm, 'cliente.criar', { nome: 'Cópia', codigo: `cp${documento.length}`, documento, tipo: 'pj', regime: 'simples' }, o)
    const semPontos = String(antes.documento).replace(/\D/g, '')
    for (const arquivado of [false, true]) {
      if (arquivado) expect((await ferramenta(app, adm, 'cliente.arquivar', { cliente_id: 'c2', motivo: 'Teste.' })).status).toBe(200)
      for (const quem of [EU, {}]) {
        const r = await novo(semPontos, quem)
        expect([r.status, r.corpo.codigo, r.corpo.campo], JSON.stringify(r.corpo)).toEqual([422, 'DOCUMENTO_REPETIDO', 'documento'])
        expect(r.corpo.mensagem).toMatch(/já está no cadastro/)
      }
    }
    // Tirar do arquivo também é da pessoa.
    expect((await op('clientes.desarquivar', 'c2')).status).not.toBe(200)
    expect((await cliente('c2')).arquivado_em).not.toBeNull()
  })

  it('fundir vira um cartão que diz fundir, com os dois nomes, e não "arquivar"', async () => {
    const [sai, fica] = [await cliente('c3'), await cliente('c4')]
    const r = await ferramenta(app, adm, 'cliente.fundir', { cliente_id: 'c3', destino_id: 'c4' }, EU)
    expect(r.status, JSON.stringify(r.corpo)).toBe(202)
    expect(r.corpo.resumo_humano).toMatch(/quer fundir o cliente /)
    expect(r.corpo.resumo_humano).toContain(`fundir o cliente ${sai.nome} (${sai.documento}) em ${fica.nome} (${fica.documento}) e arquivar ${sai.nome}`)
    expect(r.corpo.resumo_humano).not.toMatch(/quer arquivar/)
    expect(await cliente('c3')).toEqual(sai)
    const d = await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })
    expect(d.status, JSON.stringify(d.corpo)).toBe(200)
    expect(await cliente('c3')).toMatchObject({ fundido_em: 'c4', arquivado_em: expect.anything() })
  })

  it('dois clientes ainda sem CNPJ cabem no cadastro', async () => {
    for (const i of [1, 2]) {
      const r = await ferramenta(app, adm, 'cliente.criar', { nome: `Sem documento ${i}`, codigo: `sd${i}`, documento: 'CNPJ a confirmar', tipo: 'pj', regime: 'simples' })
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    }
  })
})

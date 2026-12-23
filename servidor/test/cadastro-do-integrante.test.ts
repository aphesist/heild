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
    expect((await banco()`select ferramenta, pode_aprovar, status from cartao_aprovacao where id = ${id}`)[0]).toEqual({ ferramenta: 'cliente.atualizar', pode_aprovar: ['u1'], status: 'pendente' })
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
})

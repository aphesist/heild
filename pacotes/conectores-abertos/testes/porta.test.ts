import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { portaCnpjAberto } from '../src/cnpj/porta.ts'
import { ambiente, caiu, gravada, json, rotasGravadas, type Rota } from './ajuda.ts'
import { URL_ADMIN } from './preparar.ts'

const porta = (rotas: Rota[] = rotasGravadas(), o: { reserva?: boolean } = {}) => {
  const a = ambiente(rotas)
  return { ...a, ...portaCnpjAberto({ sql: null, ambiente: a.amb, ...o }) }
}

describe('porta do CNPJ: a reserva', () => {
  it('sem base local, vem da BrasilAPI, marcada com a fonte e a data; o nível decide o que volta', async () => {
    const { consultar } = porta()
    const basico = await consultar('00.000.000/0001-91')
    expect(basico).toMatchObject({ origem: 'brasilapi', referencia: '2026-12-22', degradado: null, cadastro: { cnpj: '00000000000191', matriz: true } })
    expect(basico!.cadastro.socios).toBeUndefined()
    const completo = await consultar('00000000000191', 'empresa')
    expect(completo!.cadastro.socios).toHaveLength(2)
  })

  it('no formato da BE-E4A, sem sócios e dizendo quem respondeu', async () => {
    const r = await porta().fonteAberta({ cnpj: '00000000000191' })
    expect(r).toMatchObject({ encontrado: true, cnpj: '00000000000191', situacao: 'ativa', socios: [], cnaes_secundarios: [{ codigo: '6499999' }], fonte: 'BrasilAPI, serviço comunitário (consultado em 22/12/2026)' })
  })

  it('CNPJ alfanumérico mantém as letras até a fonte', async () => {
    const resposta = gravada('brasilapi-cnpj-00000000000191.json').replace('00000000000191', '12ABC34501DE35')
    const p = porta([[/api\/cnpj\/v1\/12ABC34501DE35$/, json(resposta)], ...rotasGravadas()])
    expect((await p.consultar('12.abc.345/01de-35'))!.cadastro.cnpj).toBe('12ABC34501DE35')
    expect(p.chamadas.map((c) => c.url)).toEqual(['https://brasilapi.com.br/api/cnpj/v1/12ABC34501DE35'])
  })

  it('CNPJ que não existe é null; dígito errado não sai da casa', async () => {
    const p = porta()
    expect(await p.fonteAberta({ cnpj: '12ABC34501DE35' })).toBeNull()
    await expect(p.consultar('00000000000192')).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    expect(p.chamadas).toHaveLength(1)
  })

  it('fonte fora é erro (quem chama decide ir à paga), e reserva desligada sem base também', async () => {
    await expect(porta([[/./, caiu() as never]]).consultar('00000000000191')).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    const desligada = porta(rotasGravadas(), { reserva: false })
    await expect(desligada.consultar('00000000000191')).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    expect(desligada.chamadas).toHaveLength(0)
  })
})

describe('porta do CNPJ: a base local, como api_executor', () => {
  let sql: postgres.Sql
  beforeAll(async () => {
    sql = postgres(URL_ADMIN, { onnotice: () => {}, max: 2 })
    await sql`insert into fontes.cnpj_versao (unica, mes, amostra, publicada_em) values (true, '2026-12', false, now()) on conflict (unica) do update set mes = excluded.mes, amostra = false`
    await sql`delete from fontes.cnpj_empresa where cnpj_basico = '11222333'`
    await sql`delete from fontes.cnpj_estabelecimento where cnpj_basico = '11222333'`
    await sql`insert into fontes.cnpj_empresa (cnpj_basico, razao_social) values ('11222333', 'EXEMPLO LTDA')`
    await sql`insert into fontes.cnpj_estabelecimento (cnpj_basico, cnpj_ordem, cnpj_dv, matriz, situacao) values ('11222333', '0001', '81', true, '02')`
  })
  afterAll(() => sql.end())

  it('responde pela base, com o mês, sem ir à rede', async () => {
    const a = ambiente([])
    const { fonteAberta } = portaCnpjAberto({ sql, ambiente: a.amb })
    expect(await fonteAberta({ cnpj: '11.222.333/0001-81' })).toMatchObject({ encontrado: true, razao_social: 'EXEMPLO LTDA', situacao: 'ativa', fonte: 'Dados abertos do CNPJ da Receita (base de 2026-12)' })
    expect(a.chamadas).toHaveLength(0)
  })
})

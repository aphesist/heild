import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { conferirComPortal, lerDoPortal } from '../src/index.ts'
import { comA1, doBanco, montar, rodar, semearNotas, type Ambiente } from './ambiente.ts'
import { chaveNFe, FORNECEDOR, nfse, procNFe } from './documentos.ts'
import { simulador, type Simulador } from './simulador.ts'

let m: Simulador
let a: Ambiente
beforeAll(async () => {
  m = await simulador()
  a = await montar(m)
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})

describe('ensaio contra o portal', () => {
  it('confere nota por nota e aponta a que falta, a que sobra, o valor diferente e a de outro mês', async () => {
    const s = await semearNotas(a)
    const n = (numero: number, em = '2026-10-05T10:00:00-03:00', valor = 1_000) => ({ destinatario: s.cnpj, numero, em, valor })
    const servico = nfse({ prestador: s.cnpj, tomador: FORNECEDOR, numero: 3, em: '2026-10-06T10:00:00-03:00' })
    for (const k of [n(1), n(2), n(3)]) m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(k))
    m.publicar('nfse', s.cnpj, 'NFSE', servico)
    await comA1(a, s)
    await rodar(a, s.esc)
    const conferir = (arquivos: { nome: string; conteudo: string }[]) => doBanco(a.sql, s.esc, (tx) => conferirComPortal(tx, { cliente_id: s.cliente, competencia: '2026-10', modelos: ['nfe', 'cte', 'nfse'] }, lerDoPortal(arquivos).notas))
    const xml = (k: ReturnType<typeof n>) => ({ nome: `${k.numero}.xml`, conteudo: procNFe(k) })

    expect(await conferir([xml(n(1)), xml(n(2)), { nome: 'lista.csv', conteudo: `emitida;chave\n05/10;${chaveNFe(n(3))}\n` }, { nome: 's.xml', conteudo: servico }])).toMatchObject({ confere: true, no_portal: 4, aqui: 4, iguais: 4 })

    const r = await conferir([xml(n(1)), xml(n(2, undefined, 2_000)), xml(n(9)), xml(n(4, '2026-09-05T10:00:00-03:00')), { nome: 's.xml', conteudo: servico }])
    expect(r).toMatchObject({ confere: false, no_portal: 4, aqui: 4, iguais: 2, faltam_aqui: [chaveNFe(n(9))], sobram_aqui: [chaveNFe(n(3))], de_outro_mes: [chaveNFe(n(4, '2026-09-05T10:00:00-03:00'))] })
    expect(r.valor_diferente).toHaveLength(1)
    expect((await conferir([])).confere).toBe(false)
  })

  it('arquivo que não é nota é avisado, e não contado', () => {
    expect(lerDoPortal([{ nome: 'x.xml', conteudo: '<outra/>' }, { nome: 'leia.txt', conteudo: 'nada 123' }])).toMatchObject({ ignorados: ['x.xml', 'leia.txt'] })
  })
})

import { describe, expect, it } from 'vitest'
import { comoOMotorTrata } from '../src/estrutura.ts'
import { fila_unica, fonte, incerto, orgao, pago } from './ambiente.ts'

/** Ver em `servidor/test/repetir-e-seguro.test.ts` a lista fechada de quem declara. */
describe('o que o motor recebe de um conector', () => {
  it('o lugar onde responder não promete o que acontece depois: quem sabe é o motor', () => {
    const { onde_responder } = comoOMotorTrata(undefined)
    expect(onde_responder).not.toMatch(/sai de novo|pedir outro|aprovação|\.$/)
  })

  it('dos conectores de teste, só um declara que repetir é seguro: a chave dele vai na URL', () => {
    expect([orgao, pago, fonte, fila_unica, incerto].flatMap((c) => comoOMotorTrata(c).repetir_e_seguro.map((k) => `${c.id} ${k}`))).toEqual(['pago enviar'])
  })
})

import { readdirSync, readFileSync } from 'node:fs'
import { conectoresDeNotas } from '@heild/notas'
import { describe, expect, it } from 'vitest'

/**
 * Quem declara que mandar o mesmo envio outra vez não faz dois atos (`repetir_e_seguro`, ou `repetivel`, que implica).
 * É a lista inteira, com a prova de cada uma: só nelas a Heild repete sozinha um envio que pode ter chegado. A
 * declaração vai junto quando uma capacidade é copiada de outra (`...outra`): quem aparecer aqui sem querer, quebra.
 */
const DECLARAM: Record<string, string> = {
  'nfe_distribuicao nfe.ciencia': 'A SEFAZ recusa o mesmo evento da mesma nota com 573, que conta como registrado.',
  'nfe_distribuicao nfe.manifestar': 'A SEFAZ recusa o mesmo evento com 573, e o conector pergunta pelo evento logo antes de repetir.',
}

describe('repetir é seguro', () => {
  const conectores = conectoresDeNotas()

  it('só as capacidades desta lista declaram, cada uma com a prova', () => {
    const quem = conectores.flatMap((c) => Object.values(c.capacidades).flatMap((k) => (k.tipo === 'envio' && (k.repetir_e_seguro || k.repetivel) ? `${c.id} ${k.nome}` : [])))
    expect(quem.sort()).toEqual(Object.keys(DECLARAM).sort())
  })

  it('todo conector escrito nos pacotes passa por ela', () => {
    const raiz = new URL('../../pacotes/', import.meta.url)
    const escritos = readdirSync(raiz).flatMap((p) =>
      readdirSync(new URL(`${p}/src/`, raiz), { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts'))
        .flatMap((f) => [...readFileSync(new URL(`${p}/src/${f}`, raiz), 'utf8').matchAll(/^(?:export const .*|\s*)definirConector\(\{\s*id: '([a-z_]+)'/gm)].map((m) => m[1]!)),
    )
    expect(escritos.sort()).toEqual(conectores.map((c) => c.id).sort())
  })
})

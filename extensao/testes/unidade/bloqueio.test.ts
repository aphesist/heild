/** A lista de bloqueio é cópia da do servidor: tirar um endereço de uma delas tem de quebrar aqui. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { dominioDePortalAceito } from '../../../pacotes/dominio/src/portais.ts'
import { portaisDoServidor } from '../../src/nucleo/portais.ts'

const ler = (caminho: string) => readFileSync(new URL(caminho, import.meta.url), 'utf8')
/** Os textos entre aspas dos dois arquivos que parecem endereço ou nome de cooperativa. */
const nomes = [...new Set([ler('../../../pacotes/dominio/src/portais.ts'), ler('../../src/contrato.ts')]
  .flatMap((codigo) => [...codigo.matchAll(/'((?:\*\.)?[a-z0-9.-]+)'/g)].map((m) => m[1]!.replace(/^\*\./, ''))))]
/** O que a extensão mede de fato: o esquema do domínio e a regra do curinga. */
const mede = (d: string) => portaisDoServidor([{ id: 'p', portal: 'P', dominio: '', dominios: [d] }]).length > 0
const variacoes = (n: string) => {
  const hosts = n.includes('.') ? [n, `www.${n}`, `internet.banco.${n}`] : [`${n}.com.br`, `www.${n}.coop.br`, `portal-${n}.com.br`, `${n}rs.com.br`]
  return [...hosts, `${n.split('.')[0]}.exemplo.com.br`, `xn--${n}.com.br`].flatMap((h) => [h, `*.${h}`])
}

describe('lista de bloqueio', () => {
  it('a extensão aceita e recusa os mesmos domínios que o servidor', () => {
    // Os endereços que a extensão só aceita no pacote de teste ficam de fora.
    const candidatos = [...new Set([...nomes, 'b.br', 'banco.b.br', 'sefaz.al.gov.br'].flatMap(variacoes))].filter((d) => !d.endsWith('.test'))
    expect(candidatos.length).toBeGreaterThan(1000)
    expect(candidatos.filter((d) => mede(d) !== dominioDePortalAceito(d))).toEqual([])
  })
})

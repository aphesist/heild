import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { conectoresDeNotas } from '@heild/notas'
import { criarProcessos, FornecedorDemonstracao, type Conector, type Motor, type Processos } from '@heild/processos'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { composicao } from '../../pacotes/crm/scripts/composicao.ts'
import { desligarProcessos, ligarProcessos, type ProcessosDaApi } from '../src/b2.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'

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

  /** O que o motor consulta (`repetir_e_seguro`, por método) no registro que cada processo monta de verdade. */
  const noMotor = (r: Record<string, Conector> | undefined) => Object.entries(r ?? {}).flatMap(([id, c]) => (c.repetir_e_seguro ?? []).map((m) => `${id} ${m}`)).sort()
  const doMotor = (motor: Motor) => (motor as unknown as { d: { conectores?: Record<string, Conector> } }).d.conectores
  let api: ProcessosDaApi
  let worker: Processos
  beforeAll(async () => {
    const { crm: _crm, ...partes } = composicao({ assinatura: null as never })
    worker = await criarProcessos({ url: config.pgAdmin, modo: 'worker', selo: {}, fornecedor: new FornecedorDemonstracao(), ...partes })
    api = await ligarProcessos(sqlApi())
  })
  afterAll(async () => {
    await desligarProcessos(api ?? null)
    await worker?.parar()
  })

  it('e o motor só recebe essas, em cada processo que o monta: a API e o worker', () => {
    for (const [quem, registro] of Object.entries({ daApi: doMotor(api.motor), doWorker: doMotor(worker.motor) })) {
      expect(Object.keys(registro ?? {}).length, quem).toBeGreaterThan(0)
      expect(noMotor(registro), quem).toEqual(Object.keys(DECLARAM).sort())
    }
  })

  it('nenhum processo monta o motor com conector feito à mão: todos passam pela estrutura, que lê a declaração', () => {
    const raiz = new URL('../../', import.meta.url)
    const pastas = [...readdirSync(new URL('pacotes/', raiz)).flatMap((p) => [`pacotes/${p}/src/`, `pacotes/${p}/scripts/`]), 'servidor/src/', 'servidor/scripts/'].filter((p) => existsSync(new URL(p, raiz)))
    const arquivos = pastas.flatMap((p) => readdirSync(new URL(p, raiz), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => p + f))
    const montam = arquivos.map((f) => [f, readFileSync(new URL(f, raiz), 'utf8')] as const).filter(([, t]) => /await criarProcessos\(/.test(t))
    expect(montam.length).toBeGreaterThan(4)
    for (const [f, t] of montam) {
      const partes = [...t.matchAll(/^\s*conectores: (.+?),?$/gm)].map((m) => m[1]!)
      for (const x of partes) expect(x, f).toMatch(/^conectores\.paraOMotor$/)
    }
    // E quem declara no código é o conector (`definirConector`) ou a estrutura que o traduz.
    const declaram = arquivos.filter((f) => /\brepetir_e_seguro: /.test(readFileSync(new URL(f, raiz), 'utf8')))
    expect(declaram.sort()).toEqual(['pacotes/conectores/src/estrutura.ts', 'pacotes/notas/src/conectores/nfe.ts'])
  })

  it('todo conector escrito nos pacotes passa por ela', () => {
    const raiz = new URL('../../pacotes/', import.meta.url)
    // Quem trocou de branch pode ter sobra de outro pacote, só com `node_modules`: sem `src`, não há o que ler.
    const lidos = readdirSync(raiz).filter((p) => existsSync(new URL(`${p}/src/`, raiz)))
    const escritos = lidos.flatMap((p) =>
      readdirSync(new URL(`${p}/src/`, raiz), { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts'))
        .flatMap((f) => [...readFileSync(new URL(`${p}/src/${f}`, raiz), 'utf8').matchAll(/^(?:export const .*|\s*)definirConector\(\{\s*id: '([a-z_]+)'/gm)].map((m) => ({ pacote: p, id: m[1]! }))),
    )
    // Os que hoje têm conector, ou a estrutura deles: sem um destes, o teste passaria sem olhar.
    expect(lidos).toEqual(expect.arrayContaining(['conectores', 'crm', 'integrantes', 'notas', 'processos']))
    expect([...new Set(escritos.map((e) => e.pacote))]).toEqual(expect.arrayContaining(['notas']))
    expect(escritos.map((e) => e.id).sort()).toEqual(conectores.map((c) => c.id).sort())
  })
})

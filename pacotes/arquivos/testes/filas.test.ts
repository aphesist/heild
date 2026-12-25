import { describe, expect, it } from 'vitest'
import { FILAS_ARQUIVOS, registrarFilasDeArquivos } from '../src/index.ts'

describe('registro das filas num pg-boss dado', () => {
  it('cria todas na primeira vez e só ajusta na segunda', async () => {
    const filas = new Map<string, object>()
    const ajustes: string[] = []
    const boss = {
      getQueue: async (n: string) => filas.get(n) ?? null,
      createQueue: async (n: string, o: object) => void filas.set(n, o),
      updateQueue: async (n: string) => void ajustes.push(n),
    } as unknown as Parameters<typeof registrarFilasDeArquivos>[0]
    await registrarFilasDeArquivos(boss)
    expect([...filas.keys()].sort()).toEqual(Object.values(FILAS_ARQUIVOS).sort())
    expect(ajustes).toEqual([])
    await registrarFilasDeArquivos(boss)
    expect(ajustes.sort()).toEqual([...filas.keys()].sort())
  })
})

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Onde a mídia fica até a trilha de arquivos (BE-E2) ligar o armazenamento do escritório. Interface
 * fina: guardar os bytes que chegaram e ler os que vão sair. O índice é o `documento` de sempre.
 */
export interface Armazem {
  guardar(a: { escritorio_id: string; documento_id: string; bytes: Uint8Array }): Promise<{ backend_id: string; caminho: string }>
  ler(a: { escritorio_id: string; caminho: string }): Promise<Uint8Array>
}

const seguro = (s: string) => {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(s)) throw new Error('Id fora do formato para caminho de arquivo.')
  return s
}

/** Pasta local (desenvolvimento e teste): `<raiz>/<escritório>/<documento>`, só com ids no caminho. */
export function armazemLocal(raiz = process.env.HEILD_CRM_ARQUIVOS_DIR ?? path.resolve(process.cwd(), '.dados/crm')): Armazem {
  return {
    async guardar({ escritorio_id, documento_id, bytes }) {
      const pasta = path.join(raiz, seguro(escritorio_id))
      await mkdir(pasta, { recursive: true })
      await writeFile(path.join(pasta, seguro(documento_id)), bytes)
      return { backend_id: 'plataforma', caminho: documento_id }
    },
    ler: ({ escritorio_id, caminho }) => readFile(path.join(raiz, seguro(escritorio_id), seguro(caminho))),
  }
}

/** O que vai para a fila e como ela escoa. */
import { desfecho, enfileirar, podar, type ItemFila } from '../nucleo/fila.ts'
import { chamar, FalhaApi } from './api.ts'
import { emSerie, gravar, ler } from './armazem.ts'

export const colocarNaFila = (item: ItemFila) =>
  emSerie('fila', async () => {
    const { fila } = await ler('fila')
    await gravar({ fila: enfileirar(fila, item, Date.now()) })
  })

const tirarDaFila = (chave: string) =>
  emSerie('fila', async () => {
    const { fila } = await ler('fila')
    await gravar({ fila: fila.filter((i) => i.chave !== chave) })
  })

export const escoar = () =>
  emSerie('escoar', async () => {
    const { revogada, desatualizada, vinculo } = await ler('revogada', 'desatualizada', 'vinculo')
    if (!vinculo || revogada || desatualizada) return
    const { fila } = await ler('fila')
    const vivos = podar(fila, Date.now())
    if (vivos.length !== fila.length) await emSerie('fila', () => gravar({ fila: vivos }))
    for (const item of vivos) {
      let status: number | null = 200
      try {
        await chamar(item.ferramenta, item.entrada, item.chave)
      } catch (e) {
        if (!(e instanceof FalhaApi)) throw e
        status = e.codigo === 'VERSAO_DESATUALIZADA' ? 503 : e.status
      }
      await gravar({ semConexao: status === null || status >= 500 })
      const fim = desfecho(status)
      if (fim === 'tentar_depois') return
      await tirarDaFila(item.chave)
    }
  })

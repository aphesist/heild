/**
 * O que vai para a fila e como ela escoa: as pausas na ordem, o pulso do minuto sozinho e o
 * atraso em lote (um por minuto). Em erro que passa, espera cada vez mais.
 */
import { LOTE_MAXIMO, SaidaPulso } from '../contrato.ts'
import { desfecho, ENTRE_LOTES_MS, enfileirar, esperaDoRecuo, podar, type Desfecho, type ItemFila } from '../nucleo/fila.ts'
import { pausaDoServidor } from '../nucleo/pausa.ts'
import { minutoDe } from '../nucleo/pulso.ts'
import { chamar, FalhaApi } from './api.ts'
import { emSerie, gravar, ler } from './armazem.ts'

export const colocarNaFila = (item: ItemFila) =>
  emSerie('fila', async () => {
    const { fila } = await ler('fila')
    await gravar({ fila: enfileirar(fila, item, Date.now()) })
  })

const tirarDaFila = (itens: ItemFila[]) =>
  emSerie('fila', async () => {
    const chaves = new Set(itens.map((i) => i.chave))
    const { fila } = await ler('fila')
    await gravar({ fila: fila.filter((i) => !chaves.has(i.chave)) })
  })

/** Faz uma chamada da fila e diz o que fazer com o que foi nela. */
async function enviar(nome: string, entrada: object, chave: string): Promise<Desfecho> {
  const { geracao } = await ler('geracao')
  let status: number | null = 200
  let dados: unknown
  try {
    dados = await chamar(nome, entrada, chave)
  } catch (e) {
    if (!(e instanceof FalhaApi)) throw e
    status = e.codigo === 'VERSAO_DESATUALIZADA' ? 503 : e.status
  }
  // Vinculou ou desvinculou no meio: a resposta é de antes, e a fila já é outra.
  if ((await ler('geracao')).geracao !== geracao) return 'tentar_depois'
  const fim = desfecho(status)
  await gravar({ semConexao: status === null || status >= 500 })
  if (fim === 'tentar_depois') {
    const { recuo, revogada } = await ler('recuo', 'revogada')
    const falhas = (recuo?.falhas ?? 0) + 1
    if (!revogada) await gravar({ recuo: { falhas, ate: Date.now() + esperaDoRecuo(falhas) - 2_000 } })
    return fim
  }
  await gravar({ recuo: null })
  if (nome === 'extensao.pulso' && fim === 'enviado') {
    await contarDescartes(dados)
    await seguirPausa(dados)
  }
  return fim
}

/** Pausa e repetido são esperados; o resto é hora de trabalho que não entrou, e a pessoa precisa saber. */
async function contarDescartes(dados: unknown) {
  const r = SaidaPulso.safeParse(dados)
  if (!r.success) return
  const d = r.data.descartados
  const perdidos = Object.entries(d).filter(([m]) => m !== 'pausada' && m !== 'repetido').reduce((s, [, n]) => s + n, 0)
  if (!perdidos) return
  const antes = (await ler('descartes')).descartes
  const vale = antes && Date.now() - antes.em < 24 * 3_600_000
  await gravar({ descartes: { total: (vale ? antes.total : 0) + perdidos, relogio: !!(d.antigo || d.futuro) || (!!vale && antes.relogio), em: Date.now() } })
}

/** A pessoa pode ter pausado pela plataforma: a resposta do pulso conta. */
async function seguirPausa(dados: unknown) {
  const r = SaidaPulso.safeParse(dados)
  if (!r.success) return
  const { fila, pausa } = await ler('fila', 'pausa')
  if (pausa || fila.some((i) => i.ferramenta === 'extensao.pausar')) return
  const doServidor = pausaDoServidor(r.data.pausada_ate, Date.now())
  if (doServidor) await gravar({ pausa: doServidor })
}

/** `agora`: a pessoa pediu; não espera o recuo. */
export const escoar = (agora = false) =>
  emSerie('escoar', async () => {
    if (agora) await gravar({ recuo: null })
    const { revogada, desatualizada, vinculo, recuo, fila } = await ler('revogada', 'desatualizada', 'vinculo', 'recuo', 'fila')
    if (!vinculo || revogada || desatualizada || (recuo && Date.now() < recuo.ate)) return
    const vivos = podar(fila, Date.now())
    // Relida dentro da série: um pulso que entrou agora não se perde.
    if (vivos.length !== fila.length) await emSerie('fila', async () => gravar({ fila: podar((await ler('fila')).fila, Date.now()) }))

    for (const item of vivos.filter((i) => i.ferramenta === 'extensao.pausar')) {
      if ((await enviar(item.ferramenta, item.entrada, item.chave)) === 'tentar_depois') return
      await tirarDaFila([item])
    }

    const pulsos = vivos.filter((i) => i.ferramenta === 'extensao.pulso')
    const ultimo = pulsos.at(-1)
    const aoVivo = ultimo && minutoDe(ultimo.criado_em) === minutoDe(Date.now()) ? ultimo : null
    if (aoVivo) {
      if ((await enviar(aoVivo.ferramenta, aoVivo.entrada, aoVivo.chave)) === 'tentar_depois') return
      await tirarDaFila([aoVivo])
    }

    const atrasados = pulsos.filter((i) => i !== aoVivo)
    const { ultimoLote, tamanhoLote } = await ler('ultimoLote', 'tamanhoLote')
    if (!atrasados.length || Date.now() - ultimoLote < ENTRE_LOTES_MS) return
    const lote = atrasados.slice(0, tamanhoLote ?? LOTE_MAXIMO)
    await gravar({ ultimoLote: Date.now() })
    const fim = await enviar('extensao.pulso', { pulsos: lote.map((i) => i.entrada) }, `lote:${lote[0]!.chave}:${lote.length}`)
    if (fim === 'tentar_depois') return
    // Recusado em definitivo: divide o lote até sobrar o item ruim, que então sai sozinho.
    if (fim === 'descartar' && lote.length > 1) return gravar({ tamanhoLote: Math.ceil(lote.length / 2) })
    await tirarDaFila(lote)
    await gravar({ tamanhoLote: null })
  })

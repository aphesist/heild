import type { BaseExtensao, ExtensaoProcessos } from '@heild/processos'
import { FILAS_FIN } from './banco-pedido.ts'
import { leiturasDoFinanceiro } from './leituras.ts'
import { andarRegua, avisarAcordosVencidos, cancelarSobras, cobrarAvisos, cobrarRespostas, distribuir, emitir, faturarLote, lembrarContestacoes, processarAviso, tratarNota, varrerEscritorio, vencerCartoes, type Base, type Portas } from './trabalho.ts'

/**
 * O Financeiro como extensão do `criarProcessos`: leituras no registro das ferramentas e filas
 * próprias no worker. Sem portas, tudo funciona menos o que sai do escritório: emissão e nota ficam
 * pendentes, à vista, até a E4-A ligar os conectores.
 */
export function extensaoFinanceiro(portas: Portas = { conectores: null, notas: null }): ExtensaoProcessos {
  const base = (b: BaseExtensao): Base => ({ sql: b.sql, boss: b.boss, eventos: b.eventos, ...portas })
  return {
    nome: 'financeiro',
    ferramentas: leiturasDoFinanceiro,
    criarFilas: async (b) => {
      const opcoes = { expireInSeconds: 180, retryLimit: 5, retryDelay: 30, retryBackoff: true, notify: true }
      for (const fila of Object.values(FILAS_FIN)) {
        // O lote do mês pode ter centenas de clientes.
        const o = fila === FILAS_FIN.lote || fila === FILAS_FIN.regua ? { ...opcoes, expireInSeconds: 1800 } : opcoes
        if (await b.boss.getQueue(fila)) await b.boss.updateQueue(fila, o)
        else await b.boss.createQueue(fila, o)
      }
    },
    iniciarWorkers: async (b, intervalo) => {
      const f = base(b)
      const o = { pollingIntervalSeconds: intervalo ?? 2 }
      const ligar = <T extends object>(fila: string, fazer: (b: Base, j: T) => Promise<unknown>, paralelo = 1) =>
        b.boss.work<T>(fila, { ...o, localConcurrency: paralelo }, async (jobs) => {
          for (const j of jobs) await fazer(f, j.data)
        })
      await ligar(FILAS_FIN.emitir, emitir, 4)
      await ligar(FILAS_FIN.sobra, cancelarSobras, 2)
      await ligar(FILAS_FIN.aviso, processarAviso, 4)
      await ligar(FILAS_FIN.nota, tratarNota, 2)
      await ligar(FILAS_FIN.lote, faturarLote)
      await ligar<{ escritorio_id: string }>(FILAS_FIN.regua, async (x, j) => (await vencerCartoes(x, j), await cobrarRespostas(x, j), await cobrarAvisos(x, j), await avisarAcordosVencidos(x, j), await lembrarContestacoes(x, j), andarRegua(x, j)), 2)
      await ligar(FILAS_FIN.rotina, varrerEscritorio, 2)
      await ligar(FILAS_FIN.varrer, () => distribuir(f, FILAS_FIN.rotina))
      await ligar(FILAS_FIN.reguaDiaria, () => distribuir(f, FILAS_FIN.regua))
      await b.boss.schedule(FILAS_FIN.varrer, '*/5 * * * *')
      // Dia útil, de manhã: cobrança não chega de madrugada nem no domingo.
      await b.boss.schedule(FILAS_FIN.reguaDiaria, '7 9 * * 1-5', null, { tz: 'America/Sao_Paulo' })
    },
  }
}

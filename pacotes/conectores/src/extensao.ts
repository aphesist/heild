import { cofreDoAmbiente, redeDoAmbiente, type OpcoesRede, type UsoDoCofre } from '@heild/cofre'
import { bossNaTransacao, type BaseExtensao, type Conector as ConectorDoMotor, type ExtensaoProcessos, type ObservadorEvento, type Sql } from '@heild/processos'
import { FILAS_CONECTORES, type Dependencias, type Enfileirar } from './base.ts'
import type { AlvoCaptura } from './captura.ts'
import type { DefinicaoConector } from './contrato.ts'
import { comoOMotorTrata, Conectores } from './estrutura.ts'
import { ferramentasDosConectores } from './ferramentas.ts'
import { metasConectores } from './metas.ts'

export interface OpcoesExtensaoConectores {
  conectores: DefinicaoConector[]
  /** Conexão própria, quando a do processo devolve datas como texto (a da API). Aqui datas são `Date`. */
  sql?: Sql
  /** Padrão: o cofre configurado no ambiente (`HEILD_COFRE_URL`). */
  cofre?: UsoDoCofre
  rede?: OpcoesRede
  agora?: () => Date
  registrar?: (d: Record<string, unknown>) => void
  /** Conectores já ensaiados contra o serviço real. Padrão: `HEILD_CONECTORES_CONFIRMADOS` (ids separados por vírgula). */
  confirmados?: Iterable<string> | 'todos'
  /** Testes: envio com cartão de um procedimento que não existe no motor. */
  conferir_ato?: Dependencias['conferir_ato']
  /** Testes: sem o relógio do pg-boss, quem agenda é o teste. */
  sem_agenda?: boolean
}

/** Lista de autoridades ilegível não derruba a API nem o worker: avisa, e segue só com as raízes do Node. */
function redeOuPadrao(): OpcoesRede {
  try {
    return redeDoAmbiente()
  } catch (e) {
    console.error(`[conectores] HEILD_ICP_CADEIA não pôde ser lida: ${(e as Error).message}`)
    return {}
  }
}
/** Os conectores que o dono já ensaiou contra o serviço real; o worker e o cofre leem a mesma variável. */
export const confirmadosDoAmbiente = (env: NodeJS.ProcessEnv = process.env) => (env.HEILD_CONECTORES_CONFIRMADOS ?? '').split(',').map((s) => s.trim()).filter(Boolean)

export interface ExtensaoConectores extends ExtensaoProcessos {
  /** Disponível depois do `criarProcessos`. */
  readonly conectores: Conectores
  /** Os conectores na forma que os passos de procedimento usam: `criarProcessos({ conectores: ext.paraOMotor })`. */
  readonly paraOMotor: Record<string, ConectorDoMotor>
}

/**
 * A estrutura de conectores como extensão do `criarProcessos`: as ferramentas entram no mesmo
 * registro, os eventos do cofre ligam e pausam capturas, e as filas rodam no worker.
 */
export function extensaoConectores(o: OpcoesExtensaoConectores): ExtensaoConectores {
  let montada: Conectores | null = null
  const estrutura = () => {
    if (!montada) throw new Error('A estrutura de conectores só existe depois do criarProcessos.')
    return montada
  }
  const montar = (b: BaseExtensao) => {
    // `short`: um pedido igual já esperando na fila basta. O grupo divide os workers entre escritórios.
    const enfileirar: Enfileirar = (tx, fila, dados, x) =>
      b.boss.send(fila, dados, { db: bossNaTransacao(tx), group: { id: (dados as { escritorio_id: string }).escritorio_id }, ...(x?.singleton ? { singletonKey: x.singleton } : {}), ...(x?.depois ? { startAfter: x.depois } : {}) })
    montada = new Conectores({ sql: o.sql ?? b.sql, eventos: b.eventos, conectores: o.conectores, cofre: o.cofre ?? cofreDoAmbiente(), rede: o.rede ?? redeOuPadrao(), agora: o.agora, registrar: o.registrar, confirmados: o.confirmados ?? confirmadosDoAmbiente(), chaves_do_selo: b.chaves_do_selo, conferir_ato: o.conferir_ato ?? ((tx, c) => b.motor.conferirAto(tx, c)), enfileirar })
  }
  const reagir = (evento: string, f: (c: Conectores, escritorio_id: string, credencial_id: string) => Promise<unknown>): ObservadorEvento => ({
    evento,
    executar: async (e) => {
      const id = (e.evento.argumentos_resumo as { credencial_id?: unknown } | null)?.credencial_id
      if (e.evento.resultado === 'ok' && typeof id === 'string') await f(estrutura(), e.escritorio_id, id)
    },
  })
  return {
    nome: 'conectores',
    metas: metasConectores,
    get conectores() {
      return estrutura()
    },
    paraOMotor: Object.fromEntries(o.conectores.map((c) => [c.id, { ...comoOMotorTrata(c), executar: (...a) => estrutura().paraOMotor(c.id).executar(...a), consultar: (...a) => estrutura().paraOMotor(c.id).consultar!(...a), perguntado_em: (...a) => estrutura().paraOMotor(c.id).perguntado_em!(...a) } satisfies ConectorDoMotor])),
    ferramentas: (b) => {
      // `definicoesDoMotor` da API monta só as definições, sem banco.
      if ((b.sql as unknown) !== null) montar(b)
      return ferramentasDosConectores(estrutura)
    },
    observadores: () => [
      reagir('credencial.vincular', (c, esc, id) => c.ligarPelaCredencial(esc, id)),
      reagir('credencial.rotacionar', (c, esc, id) => c.ligarPelaCredencial(esc, id)),
      reagir('credencial.desfazer_revogacao', (c, esc, id) => c.ligarPelaCredencial(esc, id)),
      reagir('credencial.revogar', (c, esc, id) => c.pausarPelaCredencial(esc, id)),
      reagir('credencial.vencer', (c, esc, id) => c.pausarPelaCredencial(esc, id)),
    ],
    criarFilas: async (b) => {
      const comum = { retryLimit: 3, retryDelay: 30, retryBackoff: true, notify: true }
      const filas: [string, Record<string, unknown>][] = [
        [FILAS_CONECTORES.agendar, { expireInSeconds: 55, retryLimit: 0 }],
        [FILAS_CONECTORES.ronda, { expireInSeconds: 1800, retryLimit: 3, retryDelay: 300 }],
        [FILAS_CONECTORES.capturar, { expireInSeconds: 3600, ...comum }],
        [FILAS_CONECTORES.processar, { expireInSeconds: 600, ...comum }],
        [FILAS_CONECTORES.lacuna, { expireInSeconds: 1500, ...comum }],
        [FILAS_CONECTORES.pedido, { expireInSeconds: 300, ...comum }],
      ]
      for (const [nome, opcoes] of filas) {
        if (await b.boss.getQueue(nome)) await b.boss.updateQueue(nome, opcoes)
        else await b.boss.createQueue(nome, { ...opcoes, policy: 'short' } as never)
      }
      await estrutura().publicar()
      if (o.sem_agenda) return
      await b.boss.schedule(FILAS_CONECTORES.agendar, '* * * * *', {})
      await b.boss.schedule(FILAS_CONECTORES.ronda, '17 6 * * *', {}, { tz: 'America/Sao_Paulo' })
    },
    iniciarWorkers: async (b, intervalo = 2) => {
      const c = estrutura()
      await c.religarEnsaiadas()
      const trabalhar = <T>(fila: string, localConcurrency: number, porEscritorio: number | undefined, f: (dados: T) => Promise<unknown>) =>
        b.boss.work<T>(fila, { pollingIntervalSeconds: intervalo, localConcurrency, ...(porEscritorio ? { groupConcurrency: porEscritorio } : {}) }, async (jobs) => {
          for (const j of jobs) await f(j.data)
        })
      await trabalhar(FILAS_CONECTORES.agendar, 1, undefined, () => c.agendar())
      await trabalhar(FILAS_CONECTORES.ronda, 1, undefined, () => c.ronda())
      await trabalhar<AlvoCaptura>(FILAS_CONECTORES.capturar, 8, 3, (a) => c.capturar(a))
      await trabalhar<AlvoCaptura>(FILAS_CONECTORES.processar, 4, 2, (a) => c.processar(a))
      await trabalhar<{ escritorio_id: string; lacuna_id: string }>(FILAS_CONECTORES.lacuna, 2, 1, (j) => c.lacuna(j))
      await trabalhar<{ escritorio_id: string; execucao_id: string }>(FILAS_CONECTORES.pedido, 4, 2, (j) => c.pedido(j))
    },
  }
}

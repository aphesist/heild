import { ErroPermissao, type BaseExtensao, type ContextoExec, type DefinicaoFerramenta, type Envelope, type ExtensaoProcessos } from '@heild/processos'
import { definirSaidaAoCliente } from '@heild/integrantes'
import { lerConversa } from './conversa.ts'
import { destinatarioDaConversa } from './destino.ts'
import type { JobWithMetadata } from 'pg-boss'
import type { AdaptadorCanal, Conector } from './adaptadores/contrato.ts'
import { adaptadorGmail } from './adaptadores/gmail.ts'
import { adaptadorGraph } from './adaptadores/graph.ts'
import { adaptadorEmailLocal } from './adaptadores/local.ts'
import { adaptadorMeta } from './adaptadores/meta.ts'
import { adaptadorWaha } from './adaptadores/waha.ts'
import { armazemLocal } from './armazem.ts'
import { FILA_EMAIL_TRIAR, FILA_MIDIA, FILA_TRIAR, processarEntradas } from './entrada.ts'
import { segredosDoAmbiente } from './externo.ts'
import { ferramentasDeCanal } from './ferramentas/canais.ts'
import { ferramentasDeConversa } from './ferramentas/conversas.ts'
import { ferramentasDeFluxo } from './ferramentas/fluxos.ts'
import { ferramentasDeLead } from './ferramentas/leads.ts'
import { ferramentasDeMensagem } from './ferramentas/mensagens.ts'
import { ferramentasDeServico } from './ferramentas/servicos.ts'
import { CONFIG_PADRAO, decidirCartaoDoCrm, type ConfigCrm, type DepsCrm, type FerramentaCrm } from './nucleo.ts'
import { processarSaidas } from './saida.ts'
import { saidaDosIntegrantes } from './saida-integrantes.ts'
import { baixarMidia, FILA_LEMBRETE, lembrar, resolverPresas, tarefaEncerrada, triarConversa, vencerEsperas, vencerFluxos, visitarCanais } from './tempos.ts'
import { metaEmailRegistrar, triarEmail } from './triar-email.ts'

/**
 * O CRM como extensão do `criarProcessos` da B2 (mesmo registro, mesma rota, mesma `autorizar`): as
 * ferramentas, as filas, os consumidores e os laços de entrada e saída. Nada de porta nova além do
 * webhook, que a API serve com `receberWebhook`.
 */
export interface OpcoesCrm extends Pick<DepsCrm, 'assinatura'>, Partial<Pick<DepsCrm, 'segredos' | 'armazem' | 'buscar' | 'hosts_internos' | 'resolver' | 'agora' | 'transcrever'>> {
  adaptadores?: AdaptadorCanal[]
  config?: Partial<ConfigCrm>
  /** De quanto em quanto tempo cada laço roda (ms). `Infinity`: não roda, nem a primeira volta. */
  laco?: { mensagens_ms?: number; tempos_ms?: number; canais_ms?: number }
}
export interface ExtensaoCrm extends ExtensaoProcessos {
  /** Disponível depois do `criarProcessos`. */
  deps: DepsCrm | null
  decidirCartao: (ctx: ContextoExec, bruta: unknown) => Promise<Envelope>
  /** Escrita do CRM: pela rota, só com Idempotency-Key (repetir o pedido não manda a mensagem de novo). */
  exigeChave: (nome: string) => boolean
  /** Para os laços e espera o que está em voo. Chame antes de parar os processos. */
  parar: () => Promise<void>
}

/**
 * Desenvolvimento é sempre declarado, com o valor escrito no ambiente: não segue o padrão que a API dá
 * a `HEILD_DEMONSTRACAO` quando ela falta. Com `NODE_ENV=production`, nunca.
 */
const emDesenvolvimento = (env: NodeJS.ProcessEnv) => env.NODE_ENV !== 'production' && (env.HEILD_DEMONSTRACAO === '1' || env.NODE_ENV === 'development')
/**
 * Os conectores que existem neste ambiente. Dois não ligam fora de desenvolvimento:
 *  - `whatsapp_web`: fala HTTP na rede interna e lê a chave do ambiente. Espera a exceção no contrato
 *    dos conectores, com a chave no cofre (BE-E4A).
 *  - `email_local`: a caixa em pasta não prova de quem é o endereço.
 */
export const adaptadoresPadrao = (env: NodeJS.ProcessEnv = process.env): AdaptadorCanal[] => [adaptadorMeta(), adaptadorGmail(), adaptadorGraph(), ...(emDesenvolvimento(env) ? [adaptadorWaha(), adaptadorEmailLocal()] : [])]

const registrar = (o: Record<string, unknown>) => console.error(JSON.stringify({ quando: new Date().toISOString(), modulo: 'crm', ...o }))

/** As filas do pg-boss que são do CRM, com o que cada uma faz. */
export const FILAS_DO_CRM = {
  [FILA_TRIAR]: 'chama a triagem pelo integrante depois de juntar as mensagens em sequência',
  [FILA_EMAIL_TRIAR]: 'e-mail que chegou vira tarefa',
  [FILA_MIDIA]: 'baixa e guarda o arquivo recebido',
  [FILA_LEMBRETE]: 'lembrete de conversa na hora marcada',
} as const

export async function criarFilasDoCrm(boss: DepsCrm['boss']) {
  const opcoes = { expireInSeconds: 300, retryLimit: 5, retryDelay: 10, retryBackoff: true, notify: true }
  for (const fila of Object.keys(FILAS_DO_CRM)) {
    if (await boss.getQueue(fila)) await boss.updateQueue(fila, opcoes)
    else await boss.createQueue(fila, opcoes)
  }
}

export interface FilasRegistradas {
  /** Para os laços e espera o que está em voo. Chame antes de parar o pg-boss. */
  parar: () => Promise<void>
}
/**
 * Registra num worker que já existe tudo o que o CRM processa: as filas de `FILAS_DO_CRM` e os quatro
 * laços que leem as tabelas próprias (entrada, saída, relógios e saúde dos canais). Não cria processo,
 * não cria fila e não trata sinal: isso é de quem monta o worker.
 */
export async function registrarFilasDoCrm(boss: DepsCrm['boss'], d: DepsCrm, o: { intervalo_s?: number; laco?: OpcoesCrm['laco'] } = {}): Promise<FilasRegistradas> {
  // O que a triagem e os procedimentos dizem ao cliente sai pelas regras do CRM, neste worker.
  definirSaidaAoCliente(saidaDosIntegrantes(d), async (tx, id) => destinatarioDaConversa(tx, await lerConversa(tx, id, false)))
  let parado = false
  const lacos: Promise<void>[] = []
  let acordar = () => {}
  const sinal = new Promise<void>((r) => (acordar = r))

  /** Um laço que não morre: erro vira linha de log e a volta seguinte tenta de novo. */
  const laco = (nome: string, ms: number, volta: () => Promise<number>) => {
    if (ms === Infinity) return
    lacos.push(
      (async () => {
        while (!parado) {
          let feitos = 0
          try {
            feitos = await volta()
          } catch (e) {
            if (!parado) registrar({ laco: nome, erro: (e as Error).message.slice(0, 300) })
          }
          if (parado) return
          // Com trabalho na fila, a volta seguinte começa logo; sem trabalho, espera o intervalo.
          let relogio: NodeJS.Timeout | undefined
          await Promise.race([sinal, new Promise<void>((r) => (relogio = setTimeout(r, feitos > 0 ? 20 : ms)))])
          clearTimeout(relogio)
        }
      })(),
    )
  }

  const opcoes = { pollingIntervalSeconds: o.intervalo_s ?? 2 }
  await boss.work<{ escritorio_id: string; conversa_id: string }>(FILA_TRIAR, { ...opcoes, localConcurrency: 4 }, async (jobs) => {
    for (const j of jobs) await triarConversa(d, j.data)
  })
  await boss.work<{ escritorio_id: string; mensagem_id: string }>(FILA_EMAIL_TRIAR, { ...opcoes, localConcurrency: 2 }, async (jobs) => {
    for (const j of jobs) await triarEmail(d, j.data)
  })
  await boss.work<Parameters<typeof lembrar>[1]>(FILA_LEMBRETE, opcoes, async (jobs) => {
    for (const j of jobs) await lembrar(d, j.data)
  })
  await boss.work<Parameters<typeof baixarMidia>[1]>(FILA_MIDIA, { ...opcoes, localConcurrency: 3, includeMetadata: true }, async (jobs) => {
    for (const j of jobs as JobWithMetadata<Parameters<typeof baixarMidia>[1]>[]) await baixarMidia(d, j.data, j.retryCount >= j.retryLimit)
  })
  const l = o.laco ?? {}
  laco('entrada', l.mensagens_ms ?? 500, () => processarEntradas(d))
  laco('saida', l.mensagens_ms ?? 500, () => processarSaidas(d))
  laco('tempos', l.tempos_ms ?? 15_000, async () => {
    // Cada relógio por si: um com defeito não segura os outros.
    for (const f of [vencerFluxos, vencerEsperas, resolverPresas]) await f(d).catch((e: Error) => registrar({ laco: f.name, erro: e.message.slice(0, 300) }))
    return 0
  })
  laco('canais', l.canais_ms ?? 15_000, async () => {
    await visitarCanais(d)
    return 0
  })
  return {
    parar: async () => {
      parado = true
      acordar()
      await Promise.all(lacos)
    },
  }
}

export function extensaoCrm(o: OpcoesCrm): ExtensaoCrm {
  let ferramentas = new Map<string, FerramentaCrm>()
  let registradas: FilasRegistradas | null = null

  const ext: ExtensaoCrm = {
    nome: 'crm',
    deps: null,
    metas: [metaEmailRegistrar],
    ferramentas: (b: BaseExtensao): DefinicaoFerramenta[] => {
      const d: DepsCrm = {
        assinatura: o.assinatura, chaves_do_selo: b.chaves_do_selo, sql: b.sql, boss: b.boss, eventos: b.eventos, motor: b.motor,
        adaptadores: new Map((o.adaptadores ?? adaptadoresPadrao()).map((a) => [a.conector as Conector, a])),
        segredos: o.segredos ?? segredosDoAmbiente(), armazem: o.armazem ?? armazemLocal(), buscar: o.buscar, hosts_internos: o.hosts_internos, resolver: o.resolver, transcrever: o.transcrever, agora: o.agora ?? (() => new Date()), config: { ...CONFIG_PADRAO, ...o.config },
      }
      ext.deps = d
      const todas = [...ferramentasDeCanal(d), ...ferramentasDeFluxo(d), ...ferramentasDeConversa(d), ...ferramentasDeMensagem(d), ...ferramentasDeLead(d), ...ferramentasDeServico(d)]
      ferramentas = new Map(todas.map((f) => [f.meta.nome, f]))
      d.ferramentas = ferramentas
      return todas.map((f) => f.definicao)
    },
    observadores: () => ['tarefa.concluir', 'tarefa.cancelar'].map((evento) => ({
      evento,
      executar: async ({ escritorio_id, evento: ev }) => {
        const id = ev.resultado_ref ?? (ev.argumentos_resumo?.id as string | undefined) ?? (ev.argumentos_resumo?.tarefa_id as string | undefined)
        if (ev.resultado === 'ok' && id) await tarefaEncerrada(ext.deps!, { escritorio_id, tarefa_id: id })
      },
    })),
    criarFilas: (b) => criarFilasDoCrm(b.boss),
    iniciarWorkers: async (b, intervalo) => {
      registradas = await registrarFilasDoCrm(b.boss, ext.deps!, { intervalo_s: intervalo, laco: o.laco })
      b.boss.once('stopped', () => void ext.parar())
    },
    exigeChave: (nome) => (ferramentas.get(nome)?.meta.nivel ?? 'ler') !== 'ler',
    decidirCartao: (ctx, bruta) => {
      if (!ext.deps) throw new ErroPermissao('aprovacao.decidir', 'O CRM não está ligado neste processo.')
      return decidirCartaoDoCrm(ext.deps, ferramentas, ctx, bruta)
    },
    parar: async () => registradas?.parar(),
  }
  return ext
}

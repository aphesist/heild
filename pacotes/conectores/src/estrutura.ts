import { Credenciais, REGUA_VENCIMENTO, type OpcoesRede, type UsoDoCofre } from '@heild/cofre'
import { DADO_COMO_NAO_SAIDO, ErroEnvioEmDuvida, ErroRegra, NAO_SAIU, papelDe, type ChavesDoSelo, type Conector as ConectorDoMotor, type ContextoExec, type PortaEventos, type Sql, type Tx } from '@heild/processos'
import { comEscritorio, ensaiado, FILAS_CONECTORES, traduzirErro, type Dependencias, type Enfileirar } from './base.ts'
import { chaveDe, executarCaptura, processarPendentes, receberWebhook, type AlvoCaptura } from './captura.ts'
import { chamar, executarPedido, pedirPerguntas, perguntar } from './chamada.ts'
import { preencherLacuna } from './lacuna.ts'
import * as conexoes from './conexoes.ts'
import type { DefinicaoConector, PedidoChamada, PedidoWebhook, RespostaChamada } from './contrato.ts'
import { listarParados, reprocessar } from './fila-morta.ts'
import { rondaDoEscritorio } from './ronda.ts'

export interface OpcoesEstrutura {
  sql: Sql
  eventos: PortaEventos
  cofre: UsoDoCofre
  conectores: DefinicaoConector[]
  enfileirar: Enfileirar
  agora?: () => Date
  rede?: OpcoesRede
  registrar?: (d: Record<string, unknown>) => void
  /** Conectores `a_confirmar` já ensaiados contra o serviço real. Padrão: nenhum. `todos` é para os testes. */
  confirmados?: Iterable<string> | 'todos'
  /** Públicas, para conferir a decisão dos cartões. Sem elas, nenhum ato com cartão sai. */
  chaves_do_selo?: ChavesDoSelo | null
  /** A conferência do motor para o ato que sai sem passar pelos passos dele (`Dependencias.conferir_ato`). */
  conferir_ato: Dependencias['conferir_ato']
}

/** O que vale para o conector no motor. Quem embrulha `paraOMotor` leva junto: sem isto ele não espera a porta. */
export const comoOMotorTrata = (def: DefinicaoConector | undefined) => ({
  pergunta_antes: true,
  repetir_e_seguro: Object.values(def?.capacidades ?? {}).flatMap((c) => (c.tipo === 'envio' && (c.repetir_e_seguro || c.repetivel) ? c.nome : [])),
  onde_responder: 'A pergunta se repete todo dia, e o envio se registra quando o órgão o mostrar. Se no portal ele também não está, responda em Configurações, Conectores, que não saiu',
}) satisfies Partial<ConectorDoMotor>

/** A estrutura comum dos conectores: tudo o que se faz com eles passa por aqui. */
export class Conectores {
  readonly d: Dependencias
  constructor(o: OpcoesEstrutura) {
    const conectores = new Map<string, DefinicaoConector>()
    for (const c of o.conectores) {
      if (conectores.has(c.id)) throw new Error(`Conector repetido: ${c.id}`)
      conectores.set(c.id, c)
    }
    const agora = o.agora ?? (() => new Date())
    this.d = { sql: o.sql, eventos: o.eventos, cofre: o.cofre, conectores, enfileirar: o.enfileirar, confirmados: o.confirmados === 'todos' ? 'todos' : new Set(o.confirmados ?? []), chaves_do_selo: o.chaves_do_selo ?? null, conferir_ato: o.conferir_ato, agora, rede: o.rede ?? {}, credenciais: new Credenciais({ sql: o.sql, eventos: o.eventos, agora }), registrar: o.registrar ?? (() => undefined) }
  }

  get credenciais() {
    return this.d.credenciais
  }

  /** Consulta ou envio. Erro sempre `ErroConector`, com código fixo. */
  chamar<S = unknown>(p: PedidoChamada, ctx?: ContextoExec): Promise<RespostaChamada<S>> {
    return chamar<S>(this.d, p, ctx)
  }
  capturar(a: AlvoCaptura, o?: { pedido_por?: string }) {
    return executarCaptura(this.d, a, o)
  }
  processar(a: AlvoCaptura, o?: { limite?: number }) {
    return processarPendentes(this.d, a, o)
  }
  pedido(j: { escritorio_id: string; execucao_id: string }) {
    return executarPedido(this.d, j)
  }
  lacuna(j: { escritorio_id: string; lacuna_id: string }) {
    return preencherLacuna(this.d, j)
  }
  webhook(conector: string, chave: string, p: PedidoWebhook) {
    return receberWebhook(this.d, conector, chave, p)
  }

  habilitar = (ctx: ContextoExec, e: Parameters<typeof conexoes.habilitar>[2]) => conexoes.habilitar(this.d, ctx, e)
  configurar = (ctx: ContextoExec, e: Parameters<typeof conexoes.configurar>[2]) => conexoes.configurar(this.d, ctx, e)
  testar = (ctx: ContextoExec, e: Parameters<typeof conexoes.testar>[2]) => conexoes.testar(this.d, ctx, e)
  mudarTeto = (ctx: ContextoExec, e: Parameters<typeof conexoes.mudarTeto>[2]) => conexoes.mudarTeto(this.d, ctx, e)
  mudarSituacao = (ctx: ContextoExec, e: Parameters<typeof conexoes.mudarSituacao>[2]) => conexoes.mudarSituacao(this.d, ctx, e)
  ver = (ctx: ContextoExec, f?: { conector?: string }) => conexoes.verConexoes(this.d, ctx, f)
  parados = (ctx: ContextoExec, f?: Parameters<typeof listarParados>[2]) => listarParados(this.d, ctx, f)
  reprocessar = (ctx: ContextoExec, e: Parameters<typeof reprocessar>[2]) => reprocessar(this.d, ctx, e)
  definirCaptura = (tx: Tx, e: Parameters<typeof conexoes.definirCaptura>[2]) => conexoes.definirCaptura(this.d, tx, e)
  ligarPelaCredencial = (escritorio_id: string, credencial_id: string) => conexoes.ligarPelaCredencial(this.d, escritorio_id, credencial_id)
  pausarPelaCredencial = (escritorio_id: string, credencial_id: string) => conexoes.pausarPelaCredencial(this.d, escritorio_id, credencial_id)

  /** Pergunta ao órgão sobre os envios destas chaves que podem ter saído. Não manda repetir nenhum. */
  perguntarDeNovo = (escritorio_id: string, o: { conector: string; capacidade: string; chaves: string[] }) => comEscritorio(this.d.sql, escritorio_id, (tx) => pedirPerguntas(this.d, tx, { escritorio_id, ...o }))

  /** Varredura de cada minuto: o que venceu vai para as filas. Não fala com ninguém de fora. */
  async agendar(limite = 500): Promise<{ capturas: number; itens: number; pedidos: number; lacunas: number }> {
    const agora = this.d.agora()
    return this.d.sql.begin(async (t) => {
      const tx = t as unknown as Tx
      await tx`select set_config('role', ${papelDe(this.d.sql)}, true)`
      const capturas = await tx`select * from heild_interno.capturas_vencidas(${agora}, ${limite})`
      const itens = await tx`select * from heild_interno.itens_vencidos(${agora}, ${limite})`
      const pedidos = await tx`select * from heild_interno.pedidos_vencidos(${agora}, ${limite})`
      const lacunas = await tx`select * from heild_interno.lacunas_vencidas(${agora}, ${limite})`
      for (const l of lacunas) await this.d.enfileirar(tx, FILAS_CONECTORES.lacuna, { ...l }, { singleton: l.lacuna_id as string })
      for (const c of capturas) await this.d.enfileirar(tx, FILAS_CONECTORES.capturar, { ...c }, { singleton: chaveDe(c as unknown as AlvoCaptura) })
      for (const c of itens) await this.d.enfileirar(tx, FILAS_CONECTORES.processar, { ...c }, { singleton: chaveDe(c as unknown as AlvoCaptura) })
      for (const p of pedidos) await this.d.enfileirar(tx, FILAS_CONECTORES.pedido, { ...p }, { singleton: p.execucao_id as string })
      return { capturas: capturas.length, itens: itens.length, pedidos: pedidos.length, lacunas: lacunas.length }
    }) as Promise<{ capturas: number; itens: number; pedidos: number; lacunas: number }>
  }

  /** Uma vez por dia: validade das credenciais (30, 15 e 5 dias), captura sem consulta, envio em dúvida, prazos e limpeza. */
  async ronda(): Promise<{ escritorios: number }> {
    const agora = this.d.agora()
    const escritorios = (await this.d.sql.begin(async (tx) => {
      await tx`select set_config('role', ${papelDe(this.d.sql)}, true)`
      await tx`select heild_interno.limpar_conectores(${agora})`
      return tx`select escritorio_id from heild_interno.escritorios_com_validade(${new Date(agora.getTime() + REGUA_VENCIMENTO[0] * 86_400_000)}) union select escritorio_id from heild_interno.escritorios_com_captura()`
    })) as unknown as { escritorio_id: string }[]
    for (const { escritorio_id } of escritorios) {
      try {
        await this.d.credenciais.rondaDeValidade(escritorio_id)
        await rondaDoEscritorio(this.d, escritorio_id)
      } catch (e) {
        // Um escritório com problema não deixa os outros sem aviso.
        this.d.registrar({ etapa: 'ronda', nome: e instanceof Error ? e.name : typeof e })
      }
    }
    return { escritorios: escritorios.length }
  }

  /** Solta o que só esperava o ensaio, quando o worker sobe com o conector na lista de confirmados. */
  async religarEnsaiadas() {
    const ensaiadas = [...this.d.conectores.values()].filter((c) => c.a_confirmar && ensaiado(this.d, c)).flatMap((c) => Object.keys(c.capacidades).map((k) => `${c.id}|${k}`))
    // A captura de fila única ainda pergunta do outro sistema: a conferência é de novo na hora de rodar.
    if (!ensaiadas.length) return
    await this.d.sql.begin(async (tx) => {
      await tx`select set_config('role', ${papelDe(this.d.sql)}, true)`
      await tx`select heild_interno.religar_ensaiadas(${this.d.agora()}, ${ensaiadas})`
    })
  }

  /** Grava o catálogo no banco: é do passo de publicação, com o dono do esquema. */
  async publicar() {
    for (const c of this.d.conectores.values()) {
      const capacidades = Object.values(c.capacidades).map((k) => ({ nome: k.nome, tipo: k.tipo, nivel: k.nivel, descricao: k.descricao, servico: k.servico, irreversivel: Boolean(k.irreversivel), ferramenta: k.cartao?.ferramenta ?? null, da_ciencia: Boolean(k.da_ciencia), custo: k.custo ?? null }))
      const linha = { id: c.id, nome: c.nome, familia: c.familia, perfil: c.perfil, versao_adaptador: c.versao_adaptador, versao_api_externa: c.versao_api_externa, setor: c.setor, credenciais_aceitas: c.credenciais_aceitas, modo_teste: c.modo_teste, risco_mudanca: c.risco_mudanca, escopo: c.escopo ?? 'escritorio', webhook: c.webhook?.capacidade ?? null, nasce_ligado: conexoes.nasceSozinha(c), capacidades: this.d.sql.json(capacidades as never), publicado_em: new Date() }
      await this.d.sql`insert into conector ${this.d.sql(linha as never)} on conflict (id) do update set ${this.d.sql(linha as never)}`
    }
  }

  /**
   * O conector na forma que os passos de procedimento usam (`conector: 'nfe_distribuicao'`). A
   * capacidade é o método; a chave do passo é conferida contra a chave natural do envio pela
   * própria estrutura. Erro definitivo vira `ErroRegra` (o motor não repete); o resto, ele repete.
   */
  paraOMotor(conector: string): ConectorDoMotor {
    // O envio desta chave ainda pode ter chegado? É a linha dele que sabe, e não o código do erro.
    const emDuvida = (escritorio_id: string, capacidade: string, chave: string) =>
      comEscritorio(this.d.sql, escritorio_id, async (tx) => (await tx`select 1 from conexao_execucao where conector_id = ${conector} and capacidade = ${capacidade} and tipo = 'envio' and chave = ${chave} and situacao <> 'ok' and (pode_ter_saido or resolucao ->> 'saiu' = 'true') limit 1`).length > 0)
    const traduzir = async (e: unknown, o: { escritorio_id: string; capacidade: string; chave: string }): Promise<never> => {
      const erro = traduzirErro(e)
      if (erro.codigo === 'INDISPONIVEL' || erro.codigo === 'LIMITE_EXTERNO') throw erro
      throw new ((await emDuvida(o.escritorio_id, o.capacidade, o.chave)) ? ErroEnvioEmDuvida : ErroRegra)(erro.codigo, erro.message)
    }
    // `envio.cartao_id`: o cartão do pedido cujo envio o órgão tem. Nulo, veio de fora; sem `envio`, não se sabe.
    const daResposta = (r: RespostaChamada<Record<string, unknown>>) => ({ ...r.dados, repetido: r.repetido, ...(r.envio ? { envio: r.envio } : {}), ...(r.aprovacao_a_conferir ? { aprovacao_a_conferir: r.aprovacao_a_conferir } : {}) })
    return {
      ...comoOMotorTrata(this.d.conectores.get(conector)),
      executar: async (metodo, argumentos, o) => {
        const { cliente_id, ...entrada } = argumentos as { cliente_id?: string } & Record<string, unknown>
        try {
          // O motor reservou o efeito com o cartão que conferiu (mesmos argumentos): é ele que vale. A
          // reserva é conferida de novo na posse do envio, presa: alguém pode ter desistido no meio.
          const reserva = { chave: o.chave, execucao_id: o.execucao_id }
          const cartao_id = await comEscritorio(this.d.sql, o.escritorio_id, async (tx) => ((await tx`select cartao_id from efeito_externo where chave = ${o.chave} and execucao_id = ${o.execucao_id} and estado = 'reservado'`)[0]?.cartao_id as string | undefined) ?? null)
          const r = await this.chamar<Record<string, unknown>>({ escritorio_id: o.escritorio_id, conector, capacidade: metodo, entrada, cliente_id: cliente_id ?? null, cartao_id, reserva, ao_sair: o.ao_sair })
          return daResposta(r)
        } catch (e) {
          return traduzir(e, { escritorio_id: o.escritorio_id, capacidade: metodo, chave: o.chave })
        }
      },
      // `executar` já pergunta antes de repetir. Esta só pergunta, e não pede cartão que valha: é a saída da
      // execução cuja aprovação não vale mais e cujo envio pode ter chegado.
      consultar: async (metodo, chave, o) => {
        try {
          const r = await perguntar(this.d, { escritorio_id: o.escritorio_id, conector, capacidade: metodo, chave })
          if (r) return daResposta(r)
          // "Não aparece" só é "não saiu" quando nada desta chave ficou em dúvida. Dúvida encerrada pela palavra de
          // uma pessoa também solta a chave, sem provar nada.
          if (await emDuvida(o.escritorio_id, metodo, chave)) return null
          const [encerrada] = await comEscritorio(this.d.sql, o.escritorio_id, (tx) => tx`select 1 from conexao_execucao where conector_id = ${conector} and capacidade = ${metodo} and tipo = 'envio' and chave = ${chave} and duvida_encerrada is not null limit 1`)
          return encerrada ? DADO_COMO_NAO_SAIDO : NAO_SAIU
        } catch (e) {
          return traduzir(e, { escritorio_id: o.escritorio_id, capacidade: metodo, chave })
        }
      },
      perguntado_em: async (metodo, chave, o) => {
        const [l] = await comEscritorio(this.d.sql, o.escritorio_id, (tx) => tx`select ultima_resposta ->> 'em' as em from conexao_execucao where conector_id = ${conector} and capacidade = ${metodo} and tipo = 'envio' and chave = ${chave} limit 1`)
        return l?.em ? new Date(l.em as string) : null
      },
    }
  }
}

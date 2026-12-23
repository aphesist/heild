import { adaptadorMemoria, Banco, type Id, type NomeTabela, type PedidoJob, type Registro, type Tabelas, type Transacao } from '@heild/dominio'

/**
 * O banco de um pedido: os mesmos repositórios do app rodam aqui em cima, de forma
 * síncrona, como rodam no navegador. A diferença é de onde vêm as linhas:
 *
 * - O que a operação lê é carregado do Postgres (sob a RLS do escritório da sessão)
 *   na primeira vez que ela pede. Como os repositórios são síncronos, a leitura de algo
 *   ainda não carregado lança `PrecisaCarregar`; o executor carrega e roda a operação
 *   de novo do zero (sem efeito nenhum até o fim: as escritas ficam numa camada por cima).
 * - O que a operação grava fica em `escritas`, na ordem. No fim, o executor aplica tudo
 *   numa transação só, com o evento na cadeia.
 */

export interface Contagem {
  igual: Record<string, string>
  em: { coluna: string; valores: string[] }
  /** `de` entra, `ate` não. */
  entre?: { coluna: string; de: string; ate: string }
  /** Colunas que têm de estar vazias. */
  nulas?: string[]
}

export class PrecisaCarregar extends Error {
  constructor(
    readonly tabela: NomeTabela,
    readonly id?: Id,
    /** Só as linhas com `coluna = valor` (E7-B): os filhos de um registro, sem carregar a tabela inteira. */
    readonly filtro?: { coluna: string; valor: string },
    /** Só o número de linhas (E7-B): contar não carrega nem trava ninguém. */
    readonly contagem?: Contagem,
    /** Com a contagem: os ids das primeiras linhas, em vez do número (E7-B). */
    readonly limite?: number,
    /** As linhas destes ids, só para mostrar, sem travar (E7-B). Numa volta só: cada volta conta no teto do executor. */
    readonly espiadas?: readonly Id[],
  ) {
    super(`precisa carregar ${tabela}${id ? `/${id}` : ''}${filtro ? `[${filtro.coluna}]` : ''}`)
  }
}

export interface Escrita {
  tabela: NomeTabela
  id: Id
  /** Linha nova (null = removida). */
  linha: Registro | null
}

export class BancoServidor extends Banco {
  /** Linhas carregadas do Postgres, por tabela (o estado de antes). */
  readonly base = new Map<NomeTabela, Map<Id, Registro>>()
  /** Tabelas carregadas inteiras. */
  readonly completas = new Set<NomeTabela>()
  /** Ids procurados que não existem. */
  readonly ausentes = new Map<NomeTabela, Set<Id>>()
  /** O que a operação gravou (camada por cima da base), em ordem. */
  private camada = new Map<NomeTabela, Map<Id, Registro | null>>()
  escritas: Escrita[] = []
  /** Jobs que a operação pediu (pedirJob), gravados na mesma transação do efeito. */
  jobs: PedidoJob[] = []
  /** Cartões do sistema que perderam o motivo (E7-B): quem cancela é o executor, ao aplicar (cartoes-do-sistema.ts). */
  cancelamentos: { cartao_ids: string[]; motivo: string }[] = []
  /** Filtros já carregados por `lerPor`: "tabela|coluna|valor". */
  private readonly filtrados = new Set<string>()
  /** O cartão que uma pessoa decidiu e que liberou este pedido (aprovacao.decidir). */
  decisao: { cartao_id: string; ferramentas: ReadonlySet<string> } | null = null

  constructor(escritorioId: Id) {
    super(adaptadorMemoria())
    this.escritorioId = escritorioId
    this.estado = 'pronto'
  }

  /** Volta ao estado de antes da operação (para rodar de novo depois de carregar algo). */
  recomecar() {
    this.camada = new Map()
    this.escritas = []
    this.jobs = []
    this.cancelamentos = []
  }

  carregarTabela(tabela: NomeTabela, linhas: Registro[]) {
    const m = this.base.get(tabela) ?? new Map<Id, Registro>()
    for (const l of linhas) if (!m.has(l.id)) m.set(l.id, l)
    this.base.set(tabela, m)
    this.completas.add(tabela)
  }

  carregarLinha(tabela: NomeTabela, id: Id, linha: Registro | undefined) {
    if (linha) {
      const m = this.base.get(tabela) ?? new Map<Id, Registro>()
      m.set(id, linha)
      this.base.set(tabela, m)
    } else {
      const s = this.ausentes.get(tabela) ?? new Set<Id>()
      s.add(id)
      this.ausentes.set(tabela, s)
    }
  }

  carregarFiltro(tabela: NomeTabela, filtro: { coluna: string; valor: string }, linhas: Registro[]) {
    const m = this.base.get(tabela) ?? new Map<Id, Registro>()
    for (const l of linhas) if (!m.has(l.id)) m.set(l.id, l)
    this.base.set(tabela, m)
    this.filtrados.add(`${tabela}|${filtro.coluna}|${filtro.valor}`)
  }

  /** As linhas com `coluna = valor`, travadas até o fim da transação (E7-B: parcelas de uma cobrança). */
  lerPor(tabela: NomeTabela, coluna: string, valor: string): Registro[] {
    if (!this.completas.has(tabela) && !this.filtrados.has(`${tabela}|${coluna}|${valor}`)) throw new PrecisaCarregar(tabela, undefined, { coluna, valor })
    const camada = this.camada.get(tabela)
    const vistas = new Map<Id, Registro | null>([...(this.base.get(tabela) ?? new Map<Id, Registro>()), ...(camada ?? new Map<Id, Registro | null>())])
    return [...vistas.values()].filter((l): l is Registro => !!l && (l as unknown as Record<string, unknown>)[coluna] === valor)
  }

  private readonly contagens = new Map<string, number>()
  carregarContagem(tabela: NomeTabela, c: Contagem, n: number) {
    this.contagens.set(`${tabela}|${JSON.stringify(c)}`, n)
  }
  /** Quantas linhas gravadas atendem ao filtro (E7-B: pendências do mês). Não vê o que a própria operação escreveu. */
  contar(tabela: NomeTabela, c: Contagem): number {
    const n = this.contagens.get(`${tabela}|${JSON.stringify(c)}`)
    if (n === undefined) throw new PrecisaCarregar(tabela, undefined, undefined, c)
    return n
  }

  private readonly achados = new Map<string, Id[]>()
  carregarAchados(tabela: NomeTabela, c: Contagem, limite: number, ids: Id[]) {
    this.achados.set(`${tabela}|${limite}|${JSON.stringify(c)}`, ids)
  }
  /** Os ids das primeiras linhas gravadas que atendem ao filtro (E7-B: o que mais tem o valor de um crédito). Não trava; não vê o que a própria operação escreveu. */
  achar(tabela: NomeTabela, c: Contagem, limite: number): Id[] {
    const ids = this.achados.get(`${tabela}|${limite}|${JSON.stringify(c)}`)
    if (!ids) throw new PrecisaCarregar(tabela, undefined, undefined, c, limite)
    return ids
  }

  private readonly espiadas = new Map<string, Registro | undefined>()
  carregarEspiada(tabela: NomeTabela, id: Id, linha: Registro | undefined) {
    this.espiadas.set(`${tabela}|${id}`, linha)
  }
  /** As linhas gravadas que existem, só para mostrar (E7-B: o nome dos outros clientes numa pergunta). Não trava: não serve para decidir nem gravar. */
  espiar(tabela: NomeTabela, ids: readonly Id[]): Registro[] {
    const faltam = this.completas.has(tabela) ? [] : [...new Set(ids)].filter((id) => !this.base.get(tabela)?.has(id) && !this.espiadas.has(`${tabela}|${id}`))
    if (faltam.length) throw new PrecisaCarregar(tabela, undefined, undefined, undefined, undefined, faltam)
    return ids.flatMap((id) => this.base.get(tabela)?.get(id) ?? this.espiadas.get(`${tabela}|${id}`) ?? [])
  }

  /** A linha como estava antes da operação (para saber se é inserção ou atualização). */
  antes(tabela: NomeTabela, id: Id): Registro | undefined {
    return this.base.get(tabela)?.get(id)
  }

  override ler<T extends NomeTabela>(tabela: T): Tabelas[T][] {
    if (!this.completas.has(tabela)) throw new PrecisaCarregar(tabela)
    const base = this.base.get(tabela) ?? new Map()
    const camada = this.camada.get(tabela)
    if (!camada) return [...base.values()] as Tabelas[T][]
    const r: Registro[] = []
    for (const [id, l] of base) {
      if (camada.has(id)) {
        const n = camada.get(id)
        if (n) r.push(n)
      } else r.push(l)
    }
    for (const [id, n] of camada) if (n && !base.has(id)) r.push(n)
    return r as Tabelas[T][]
  }

  override obter<T extends NomeTabela>(tabela: T, id: Id): Tabelas[T] | undefined {
    const camada = this.camada.get(tabela)
    if (camada?.has(id)) return (camada.get(id) ?? undefined) as Tabelas[T] | undefined
    const l = this.base.get(tabela)?.get(id)
    if (l) return l as Tabelas[T]
    if (this.completas.has(tabela) || this.ausentes.get(tabela)?.has(id)) return undefined
    throw new PrecisaCarregar(tabela, id)
  }

  override transacao<R>(fazer: (tx: Transacao) => R): R {
    // As escritas da transação só valem se ela inteira der certo (como no Banco do app).
    const locais = new Map<NomeTabela, Map<Id, Registro | null>>()
    const ordem: Escrita[] = []
    const verLocal = (t: NomeTabela, id: Id): Registro | null | undefined => (locais.get(t)?.has(id) ? locais.get(t)!.get(id) : undefined)
    const tx: Transacao = {
      gravar: (t, recebida) => {
        const linha = (recebida.escritorio_id ? recebida : { ...recebida, escritorio_id: this.escritorioId ?? '' }) as Registro
        const m = locais.get(t) ?? new Map()
        m.set(linha.id, linha)
        locais.set(t, m)
        ordem.push({ tabela: t, id: linha.id, linha })
      },
      remover: (t, id) => {
        const m = locais.get(t) ?? new Map()
        m.set(id, null)
        locais.set(t, m)
        ordem.push({ tabela: t, id, linha: null })
      },
      ler: <T extends NomeTabela>(t: T) => {
        const fora = this.ler(t) as Registro[]
        const m = locais.get(t)
        if (!m) return fora as never
        const vistos = new Set<Id>()
        const r: Registro[] = []
        for (const l of fora) {
          vistos.add(l.id)
          if (m.has(l.id)) {
            const n = m.get(l.id)
            if (n) r.push(n)
          } else r.push(l)
        }
        for (const [id, n] of m) if (n && !vistos.has(id)) r.push(n)
        return r as never
      },
      obter: <T extends NomeTabela>(t: T, id: Id) => {
        const l = verLocal(t, id)
        if (l !== undefined) return (l ?? undefined) as never
        return this.obter(t, id) as never
      },
    }
    const resultado = fazer(tx)
    for (const [t, m] of locais) {
      const c = this.camada.get(t) ?? new Map()
      for (const [id, l] of m) c.set(id, l)
      this.camada.set(t, c)
    }
    this.escritas.push(...ordem)
    this.versao++
    return resultado
  }
}

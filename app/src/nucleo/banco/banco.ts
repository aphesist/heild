import type { Fotografia, Id, NomeTabela, Registro, Tabelas } from '../modelo/entidades'
import { encerrarContinuacoes, type OndeRefazer } from '../continuar'
import { ErroAdaptador, type Adaptador, type Alteracao } from './adaptador'
import { FOTO_POR_LER, fotografiaVazia } from './navegador'

/**
 * O banco do escritório ativo, em memória, com gravação no adaptador.
 *
 * Leitura é síncrona (as telas leem como liam os dados de exemplo); escrita
 * muda a memória na hora, avisa quem assina e grava no adaptador logo depois
 * (escrita otimista, como faria um front sobre o Supabase). Só o escritório da
 * sessão fica carregado: é o mesmo isolamento da RLS (R3).
 *
 * Ninguém escreve aqui direto: as escritas passam pelos repositórios, que
 * conferem permissão e regra de negócio e registram o evento (R1, R2).
 */

export type EstadoBanco = 'fechado' | 'carregando' | 'pronto' | 'erro'

export interface Transacao {
  gravar<T extends NomeTabela>(tabela: T, linha: Tabelas[T]): void
  remover(tabela: NomeTabela, id: Id): void
  ler<T extends NomeTabela>(tabela: T): Tabelas[T][]
  obter<T extends NomeTabela>(tabela: T, id: Id): Tabelas[T] | undefined
}

/**
 * `fica`: algo que a pessoa fez não entrou, e o aviso espera ela fechar. `mostrado`: quem mostra chama quando a
 * pessoa teve tempo de ler (`LEITURA_MS` à vista, ou fechou). Até lá, o adaptador guarda o aviso.
 */
type OuvinteErro = (mensagem: string, fica: boolean, mostrado?: () => void, mais?: MaisDoAviso) => void
/**
 * `destino`: onde a pessoa resolve. `certo`: não é erro, é a resposta que faltava. `duvidas`: as decisões que este aviso
 * diz que ninguém sabe se valeram. `resolve`: as que já se sabe, e o aviso da dúvida delas, se ainda está à vista, sai.
 */
export interface MaisDoAviso {
  destino?: OndeRefazer
  certo?: boolean
  duvidas?: string[]
  resolve?: string[]
}
export const LEITURA_MS = 2000
type Ouvinte = (tabelas: ReadonlySet<NomeTabela>) => void

/** Uma escrita de uma transação: linha gravada ou id removido. */
export interface MarcaEscrita {
  tabela: NomeTabela
  linha: Registro | null
  removido: Id | null
}

export class Banco {
  adaptador: Adaptador
  escritorioId: Id | null = null
  estado: EstadoBanco = 'fechado'
  erro: string | null = null
  private foto: Fotografia = fotografiaVazia()
  private indices = new Map<NomeTabela, Map<Id, Registro>>()
  private ouvintes = new Set<Ouvinte>()
  private ouvintesErro = new Set<OuvinteErro>()
  private semOuvinte: { mensagem: string; fica: boolean; mostrado?: () => void; mais?: MaisDoAviso }[] = []
  private pendentes = new Map<NomeTabela, { gravar: Map<Id, Registro>; remover: Set<Id> }>()
  private relogio: ReturnType<typeof setTimeout> | null = null
  /** Muda a cada escrita: serve de versão para `useSyncExternalStore`. */
  versao = 0
  /**
   * Quem quer saber de cada transação que deu certo com o banco pronto (o adaptador `api`
   * transforma a escrita que não veio de um repositório num comando para a API).
   */
  aoTransacao: ((marcas: MarcaEscrita[]) => void) | null = null

  /**
   * Uma pessoa vai decidir este cartão. Devolve por que ela ainda não pode (o que a tela mostra dele pode não ser o que
   * o servidor tem), ou nada. O adaptador `api` responde; a demonstração e o servidor não têm o que esperar.
   */
  antesDeDecidir: ((cartao: Id) => string | null) | null = null

  /**
   * A pessoa mudou, e a leitura da nova ainda não chegou: a memória já não tem nada da anterior, e a tela espera.
   * `sem_resposta`: o servidor não respondeu, e o adaptador segue tentando. `nao_abriu`: respondeu, mas sem o escritório.
   */
  trocando: false | 'lendo' | 'sem_resposta' | 'nao_abriu' = false
  private aoTrocar = new Set<() => void>()

  constructor(adaptador: Adaptador) {
    this.adaptador = adaptador
    if (typeof window !== 'undefined') window.addEventListener('pagehide', () => void this.descarregar())
  }

  private abrindo: { id: Id; promessa: Promise<void> } | null = null

  /** Abre um escritório: carrega o que está guardado ou semeia com os dados de exemplo. Pedido repetido (modo estrito do React) reaproveita a abertura em andamento. */
  abrir(escritorioId: Id, semente: () => Fotografia): Promise<void> {
    if (this.abrindo?.id === escritorioId) return this.abrindo.promessa
    if (this.estado === 'pronto' && this.escritorioId === escritorioId) return Promise.resolve()
    const promessa = this.abrirDeVerdade(escritorioId, semente).finally(() => {
      if (this.abrindo?.promessa === promessa) this.abrindo = null
    })
    this.abrindo = { id: escritorioId, promessa }
    return promessa
  }

  private async abrirDeVerdade(escritorioId: Id, semente: () => Fotografia): Promise<void> {
    // Trocando de escritório: o que falta vai antes, com prazo. O que não foi fica guardado para quando ele abrir de novo.
    const trocando = this.escritorioId !== null && this.escritorioId !== escritorioId && this.adaptador.escoar
    if (trocando) {
      void this.descarregar()
      await this.adaptador.escoar!()
    } else await this.descarregar()
    // O que era do outro escritório sai já, e não só quando este chegar.
    if (this.escritorioId !== null && this.escritorioId !== escritorioId) this.trocarSessao(fotografiaVazia())
    this.escritorioId = escritorioId
    this.mudarEstado('carregando')
    try {
      let foto = await this.adaptador.carregar(escritorioId)
      if (!foto) {
        foto = semente()
        foto = (await this.adaptador.substituir(escritorioId, foto)) ?? foto
      }
      this.trocarFoto(foto)
      if (foto === FOTO_POR_LER) this.trocando = 'sem_resposta'
      this.mudarEstado('pronto')
    } catch (e) {
      this.erro = e instanceof Error ? e.message : String(e)
      this.mudarEstado('erro')
    }
  }

  /** Volta o escritório aos dados de exemplo (o que foi feito na demonstração se perde, por escolha de quem pediu). */
  async restaurar(semente: () => Fotografia): Promise<void> {
    if (!this.escritorioId) return
    // Nada do que estava pendente vale mais: o escritório vai ser apagado e semeado de novo.
    if (this.relogio) clearTimeout(this.relogio)
    this.relogio = null
    this.pendentes.clear()
    // Enquanto restaura, o banco não está pronto: a tela mostra "Abrindo o escritório" e
    // nenhuma escrita da tela que sai entra na fila (ver transacao).
    this.mudarEstado('carregando')
    try {
      const local = semente()
      const foto = (await this.adaptador.substituir(this.escritorioId, local)) ?? local
      this.trocarFoto(foto)
      this.mudarEstado('pronto')
    } catch (e) {
      this.erro = e instanceof Error ? e.message : String(e)
      this.mudarEstado('erro')
    }
  }

  ler<T extends NomeTabela>(tabela: T): Tabelas[T][] {
    return this.foto[tabela]
  }

  obter<T extends NomeTabela>(tabela: T, id: Id): Tabelas[T] | undefined {
    let indice = this.indices.get(tabela)
    if (!indice) {
      indice = new Map(this.foto[tabela].map((r) => [r.id, r]))
      this.indices.set(tabela, indice)
    }
    return indice.get(id) as Tabelas[T] | undefined
  }

  /** Várias escritas de uma vez: a memória muda junto e quem assina é avisado uma vez só. */
  transacao<R>(fazer: (tx: Transacao) => R): R {
    const novas = new Map<NomeTabela, Registro[]>()
    // As marcas só valem se a transação inteira der certo (uma regra que falha no meio não grava metade).
    const marcas: [NomeTabela, Registro | null, Id | null][] = []
    const tabela = <T extends NomeTabela>(t: T) => (novas.get(t) ?? this.foto[t]) as Registro[]
    const tx: Transacao = {
      gravar: (t, linhaRecebida) => {
        // Toda linha é do escritório aberto (o evento nasce sem ele no registrarEvento).
        const linha = linhaRecebida.escritorio_id ? linhaRecebida : { ...linhaRecebida, escritorio_id: this.escritorioId ?? '' }
        const atual = tabela(t)
        const i = atual.findIndex((r) => r.id === linha.id)
        const nova = i >= 0 ? atual.map((r, j) => (j === i ? linha : r)) : [...atual, linha]
        novas.set(t, nova)
        marcas.push([t, linha, null])
      },
      remover: (t, id) => {
        novas.set(t, tabela(t).filter((r) => r.id !== id))
        marcas.push([t, null, id])
      },
      ler: (t) => tabela(t) as never,
      obter: (t, id) => tabela(t).find((r) => r.id === id) as never,
    }
    const resultado = fazer(tx)
    if (novas.size) {
      // Fora do estado pronto (abrindo, trocando de escritório ou de pessoa, restaurando), a escrita é da tela que
      // está saindo: muda a memória que vai ser trocada, mas não vai para o adaptador (iria para o
      // escritório errado, ou para um que acabou de ser apagado).
      const grava = this.estado === 'pronto' && !this.trocando
      if (grava) for (const [t, linha, id] of marcas) this.marcar(t, linha, id)
      if (grava && this.aoTransacao) this.aoTransacao(marcas.map(([tabela, linha, removido]) => ({ tabela, linha, removido })))
      for (const [t, linhas] of novas) {
        ;(this.foto as Record<string, Registro[]>)[t] = linhas
        this.indices.delete(t)
      }
      this.foto = { ...this.foto }
      this.versao++
      this.avisar(new Set(novas.keys()))
      if (grava) this.agendarGravacao()
    }
    return resultado
  }

  /**
   * Aplica o que o servidor confirmou (a linha como ficou gravada), sem gerar escrita nova:
   * é a reconciliação da escrita otimista no modo `api`.
   */
  aplicarDoServidor(gravar: { tabela: NomeTabela; linha: Registro }[], remover: { tabela: NomeTabela; id: Id }[] = []): void {
    if (!gravar.length && !remover.length) return
    const mexidas = new Set<NomeTabela>()
    for (const { tabela, linha } of gravar) {
      const atual = this.foto[tabela] as Registro[] | undefined
      if (!atual) continue
      const i = atual.findIndex((r) => r.id === linha.id)
      ;(this.foto as Record<string, Registro[]>)[tabela] = i >= 0 ? atual.map((r, j) => (j === i ? linha : r)) : [...atual, linha]
      mexidas.add(tabela)
    }
    for (const { tabela, id } of remover) {
      const atual = this.foto[tabela] as Registro[] | undefined
      if (!atual) continue
      ;(this.foto as Record<string, Registro[]>)[tabela] = atual.filter((r) => r.id !== id)
      mexidas.add(tabela)
    }
    for (const t of mexidas) this.indices.delete(t)
    this.foto = { ...this.foto }
    this.versao++
    this.avisar(mexidas)
  }

  /** Troca a memória inteira pela fotografia do servidor (depois de uma escrita recusada lá). */
  recarregarDe(foto: Fotografia): void {
    this.trocarFoto(foto)
  }

  /** Outra pessoa (ou outro escritório): fica só `base` até a leitura chegar. O que se guardava fora do banco também sai. */
  trocarSessao(base: Fotografia): void {
    this.foto = { ...fotografiaVazia(), ...base }
    this.indices.clear()
    this.trocando = 'lendo'
    // O aviso que esperava uma tela era de quem saiu.
    this.semOuvinte = []
    encerrarContinuacoes()
    this.aoTrocar.forEach((f) => f())
    this.versao++
    this.avisar(new Set())
  }
  semResposta(como: 'sem_resposta' | 'nao_abriu'): void {
    if (!this.trocando || this.trocando === como) return
    this.trocando = como
    this.versao++
    this.avisar(new Set())
  }
  /** Quem guarda resposta do servidor fora do banco esquece aqui o que era da pessoa anterior. */
  aoTrocarSessao(esquecer: () => void): () => void {
    this.aoTrocar.add(esquecer)
    return () => this.aoTrocar.delete(esquecer)
  }

  /** O escritório como está agora. As listas não mudam no lugar: guardar isto não custa uma cópia. */
  retrato(): Fotografia {
    return { ...this.foto }
  }

  /** Cópia do escritório inteiro (exportar, depurar). */
  exportar(): Fotografia {
    return structuredClone(this.foto)
  }

  assinar(ouvinte: Ouvinte): () => void {
    this.ouvintes.add(ouvinte)
    return () => this.ouvintes.delete(ouvinte)
  }

  /** A gravação falhou ou foi recusada: o que dizer à pessoa (a loja mostra). */
  aoErro(ouvinte: OuvinteErro): () => void {
    this.ouvintesErro.add(ouvinte)
    // O que aconteceu enquanto o escritório abria, antes de haver tela.
    for (const x of this.semOuvinte.splice(0)) ouvinte(x.mensagem, x.fica, x.mostrado, x.mais)
    this.aoTerOuvinte?.()
    return () => this.ouvintesErro.delete(ouvinte)
  }

  /** Há tela para mostrar o aviso? O adaptador `api` só solta uma recusa guardada quando há. */
  get temOuvinte(): boolean {
    return this.ouvintesErro.size > 0
  }
  /** A tela que mostra os avisos acabou de aparecer, vazia (ou esvaziou, porque a pessoa mudou). */
  aoTerOuvinte: (() => void) | null = null

  /** Diz à pessoa o que não deu certo fora de uma gravação dela (a fila que saiu ao abrir, por exemplo). */
  avisarErro(mensagem: string, fica = false, mostrado?: () => void, mais?: MaisDoAviso): void {
    if (this.ouvintesErro.size) this.ouvintesErro.forEach((o) => o(mensagem, fica, mostrado, mais))
    else if (!this.semOuvinte.some((x) => x.mensagem === mensagem)) this.semOuvinte.push({ mensagem, fica, mostrado, mais })
  }

  /** Grava agora o que está pendente (ao sair da página, ao trocar de escritório). */
  async descarregar(): Promise<void> {
    if (this.relogio) clearTimeout(this.relogio)
    this.relogio = null
    if (!this.pendentes.size || !this.escritorioId) return
    const alteracoes: Alteracao[] = [...this.pendentes].map(([tabela, p]) => ({ tabela, gravar: [...p.gravar.values()], remover: [...p.remover] }))
    this.pendentes.clear()
    try {
      await this.adaptador.persistir(this.escritorioId, alteracoes, this.foto)
    } catch (e) {
      const mensagem = e instanceof Error ? e.message : String(e)
      console.error('[heild] falha ao gravar:', mensagem)
      const aviso = e instanceof ErroAdaptador ? (e.paraPessoa ?? mensagem) : mensagem
      if (e instanceof ErroAdaptador && e.guardado && !this.temOuvinte) return
      this.avisarErro(aviso, e instanceof ErroAdaptador && e.fica, e instanceof ErroAdaptador ? e.mostrado : undefined, e instanceof ErroAdaptador ? e.mais : undefined)
    }
  }

  private marcar(tabela: NomeTabela, linha: Registro | null, removido: Id | null) {
    const p = this.pendentes.get(tabela) ?? { gravar: new Map(), remover: new Set() }
    if (linha) {
      p.gravar.set(linha.id, linha)
      p.remover.delete(linha.id)
    }
    if (removido) {
      p.gravar.delete(removido)
      p.remover.add(removido)
    }
    this.pendentes.set(tabela, p)
  }

  private agendarGravacao() {
    if (this.relogio) return
    this.relogio = setTimeout(() => void this.descarregar(), 120)
  }

  private trocarFoto(foto: Fotografia) {
    // Tabela nova (versão mais nova do código) entra vazia em fotografia antiga.
    this.foto = { ...fotografiaVazia(), ...foto }
    this.trocando = false
    this.indices.clear()
    this.versao++
    this.avisar(new Set(Object.keys(this.foto) as NomeTabela[]))
  }

  private mudarEstado(e: EstadoBanco) {
    this.estado = e
    this.versao++
    this.avisar(new Set())
  }

  private avisar(tabelas: ReadonlySet<NomeTabela>) {
    this.ouvintes.forEach((o) => o(tabelas))
  }
}

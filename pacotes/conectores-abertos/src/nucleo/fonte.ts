import type { z } from 'zod'
import type { Cache, Guardado } from './cache.ts'
import { ErroFonte } from './erro.ts'
import { ambientePadrao, ClienteFonte, POLITICA_PADRAO, type Ambiente, type Pedido, type PoliticaHttp } from './http.ts'

/**
 * O adaptador fino de uma fonte pública. A estrutura de conectores da plataforma é da trilha
 * BE-E4A (`pacotes/conectores`); quando ela entrar, o que muda é quem chama `obter`: a política,
 * o esquema e a validade de cada fonte continuam aqui (ver docs/backend/entregas/BE-ABERTOS.md).
 *
 * Ordem: cache válido → fonte (validada por esquema) → cache vencido, marcado, se a fonte cair.
 */
export interface Procedencia {
  fonte: string
  obtido_em: string
  /** Preenchido quando a fonte falhou e o dado servido é o vencido. */
  degradado: { codigo: string; motivo: string } | null
}

export interface Obtido<T> {
  valor: T
  procedencia: Procedencia
}

export interface Consulta<T> {
  chave: string
  pedido: Pedido
  /** Converte o corpo (JSON ou XML) no formato guardado; o esquema confere o resultado. */
  interpretar?: (corpo: string) => unknown
  esquema: z.ZodType<T>
  validadeMs: (valor: T) => number
}

export class Fonte {
  readonly cliente: ClienteFonte
  private readonly emVoo = new Map<string, Promise<Obtido<unknown>>>()
  /** Só para listas grandes: evita reler e revalidar do banco o mesmo conteúdo. */
  private readonly memoria = new Map<string, Guardado>()

  constructor(
    readonly nome: string,
    politica: Partial<PoliticaHttp> & Pick<PoliticaHttp, 'hosts'>,
    private readonly cache: Cache,
    private readonly amb: Ambiente = ambientePadrao,
    private readonly lembrar = false,
  ) {
    this.cliente = new ClienteFonte({ ...POLITICA_PADRAO, ...politica, fonte: nome }, amb)
  }

  agora() {
    return this.amb.agora()
  }

  obter<T>(c: Consulta<T>): Promise<Obtido<T>> {
    let p = this.emVoo.get(c.chave) as Promise<Obtido<T>> | undefined
    if (!p) {
      p = this.buscar(c).finally(() => this.emVoo.delete(c.chave))
      this.emVoo.set(c.chave, p as Promise<Obtido<unknown>>)
    }
    return p
  }

  private async buscar<T>(c: Consulta<T>): Promise<Obtido<T>> {
    const agora = this.agora().getTime()
    const guardado = this.memoria.get(c.chave) ?? (await this.cache.ler(this.nome, c.chave).catch(() => null))
    // Linha antiga fora do esquema de hoje não serve nem como reserva.
    const anterior = guardado && (this.memoria.has(c.chave) ? (guardado.dados as T) : c.esquema.safeParse(guardado.dados).data)
    const servir = (degradado: Procedencia['degradado']): Obtido<T> => {
      if (this.lembrar) this.memoria.set(c.chave, { ...guardado!, dados: anterior })
      return { valor: anterior as T, procedencia: { fonte: this.nome, obtido_em: guardado!.obtido_em, degradado } }
    }
    if (anterior !== undefined && anterior !== null && Date.parse(guardado!.expira_em) > agora) return servir(null)

    try {
      const corpo = await this.cliente.texto(c.pedido)
      let bruto: unknown
      try {
        bruto = (c.interpretar ?? JSON.parse)(corpo)
      } catch (e) {
        if (e instanceof ErroFonte) throw e
        throw new ErroFonte('ESQUEMA_EXTERNO', `A fonte ${this.nome} respondeu num formato inesperado.`, this.nome)
      }
      const v = c.esquema.safeParse(bruto)
      if (!v.success) throw new ErroFonte('ESQUEMA_EXTERNO', `A fonte ${this.nome} respondeu fora do esquema esperado.`, this.nome)
      const obtido_em = this.agora().toISOString()
      const novo: Guardado = { dados: v.data, obtido_em, expira_em: new Date(this.agora().getTime() + c.validadeMs(v.data)).toISOString() }
      if (this.lembrar) this.memoria.set(c.chave, novo)
      await this.cache.gravar(this.nome, c.chave, novo).catch(() => console.error(`[heild] cache da fonte ${this.nome} não gravou`))
      return { valor: v.data, procedencia: { fonte: this.nome, obtido_em, degradado: null } }
    } catch (e) {
      const erro = e instanceof ErroFonte ? e : new ErroFonte('INDISPONIVEL', `Não consegui falar com a fonte ${this.nome}.`, this.nome)
      if (anterior !== undefined && anterior !== null && erro.codigo !== 'NAO_ENCONTRADO' && erro.codigo !== 'RECUSADO')
        return servir({ codigo: erro.codigo, motivo: erro.message })
      throw erro
    }
  }
}

export const HORA = 3_600_000
export const DIA = 24 * HORA

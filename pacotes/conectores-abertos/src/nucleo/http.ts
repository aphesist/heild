import { ErroFonte } from './erro.ts'

/**
 * Cliente HTTP "educado" de uma fonte pública (PADROES: API4, API7 e API10):
 * só os hosts da fonte, um teto de tempo por tentativa e um para o pedido inteiro, retentativa
 * com recuo, intervalo mínimo entre chamadas, teto de bytes, e um disjuntor que para de insistir
 * numa fonte caída. Identificação genérica: nada do projeto nem de escritório vai no pedido.
 */
export interface PoliticaHttp {
  fonte: string
  hosts: string[]
  /** Intervalo mínimo entre o começo de duas chamadas à fonte. */
  intervaloMs: number
  tempoTentativaMs: number
  /** Teto do pedido inteiro (fila, tentativas e recuos). */
  tempoTotalMs: number
  tentativas: number
  recuoMs: number
  maxBytes: number
  /** Falhas seguidas que abrem o disjuntor, e por quanto tempo. */
  falhasParaAbrir: number
  abertoMs: number
}

export const POLITICA_PADRAO: Omit<PoliticaHttp, 'fonte' | 'hosts'> = {
  intervaloMs: 250,
  tempoTentativaMs: 6_000,
  tempoTotalMs: 12_000,
  tentativas: 3,
  recuoMs: 300,
  maxBytes: 8 * 1024 * 1024,
  falhasParaAbrir: 3,
  abertoMs: 30_000,
}

export interface Pedido {
  url: string
  metodo?: 'GET' | 'POST'
  corpo?: string
  cabecalhos?: Record<string, string>
}

export interface Ambiente {
  fetch: typeof fetch
  agora: () => Date
  dormir: (ms: number) => Promise<void>
}

export const ambientePadrao: Ambiente = {
  fetch: (a, b) => fetch(a, b),
  agora: () => new Date(),
  dormir: (ms) => new Promise((r) => setTimeout(r, ms)),
}

export class ClienteFonte {
  private proxima = 0
  private falhas = 0
  private abertoAte = 0

  constructor(
    readonly politica: PoliticaHttp,
    private readonly amb: Ambiente = ambientePadrao,
  ) {}

  private conferirHost(url: string) {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !this.politica.hosts.includes(u.hostname)) throw new ErroFonte('INDISPONIVEL', `Endereço fora da lista da fonte ${this.politica.fonte}.`, this.politica.fonte)
  }

  async texto(pedido: Pedido): Promise<string> {
    const p = this.politica
    const agora = () => this.amb.agora().getTime()
    if (agora() < this.abertoAte)
      throw new ErroFonte('INDISPONIVEL', `A fonte ${p.fonte} está fora do ar; tento de novo daqui a pouco.`, p.fonte, new Date(this.abertoAte).toISOString())
    const fim = agora() + p.tempoTotalMs
    let ultimo: ErroFonte = new ErroFonte('INDISPONIVEL', `A fonte ${p.fonte} não respondeu a tempo.`, p.fonte)

    for (let n = 0; n < p.tentativas; n++) {
      // Fila do ritmo: cada chamada reserva a sua vez.
      const vez = Math.max(agora(), this.proxima)
      if (vez >= fim) break
      this.proxima = vez + p.intervaloMs
      if (vez > agora()) await this.amb.dormir(vez - agora())
      try {
        const r = await this.uma(pedido, Math.min(p.tempoTentativaMs, Math.max(1, fim - agora())))
        this.falhas = 0
        return r
      } catch (e) {
        ultimo = e instanceof ErroFonte ? e : new ErroFonte('INDISPONIVEL', `Não consegui falar com a fonte ${p.fonte}.`, p.fonte)
        // Resposta definitiva da fonte (não existe, recusou): a fonte está de pé, não se repete.
        if (ultimo.codigo === 'NAO_ENCONTRADO' || ultimo.codigo === 'RECUSADO') {
          this.falhas = 0
          throw ultimo
        }
        if (ultimo.codigo === 'LIMITE_EXTERNO') break
        if (n + 1 < p.tentativas) await this.amb.dormir(Math.min(p.recuoMs * 4 ** n, Math.max(0, fim - agora())))
      }
    }
    if (++this.falhas >= p.falhasParaAbrir) this.abertoAte = agora() + p.abertoMs
    throw ultimo
  }

  private async uma(pedido: Pedido, teto: number): Promise<string> {
    const p = this.politica
    let url = pedido.url
    for (let salto = 0; salto < 3; salto++) {
      this.conferirHost(url)
      const r = await this.amb.fetch(url, {
        method: pedido.metodo ?? 'GET',
        body: pedido.corpo,
        headers: { 'user-agent': 'cliente-http/1.0', accept: 'application/json', ...pedido.cabecalhos },
        redirect: 'manual',
        signal: AbortSignal.timeout(teto),
      })
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        url = new URL(r.headers.get('location')!, url).toString()
        continue
      }
      const corpo = await this.ler(r)
      if (r.ok) return corpo
      if (r.status === 404) throw new ErroFonte('NAO_ENCONTRADO', `A fonte ${p.fonte} não tem esse dado.`, p.fonte)
      if (r.status === 429) {
        const s = Number(r.headers.get('retry-after'))
        const ate = new Date(this.amb.agora().getTime() + (Number.isFinite(s) && s > 0 ? s * 1000 : 60_000))
        this.abertoAte = ate.getTime()
        throw new ErroFonte('LIMITE_EXTERNO', `A fonte ${p.fonte} pediu para diminuir o ritmo.`, p.fonte, ate.toISOString())
      }
      if (r.status === 400 || r.status === 422) throw new ErroFonte('RECUSADO', detalheDaRecusa(corpo) ?? `A fonte ${p.fonte} recusou o pedido.`, p.fonte)
      throw new ErroFonte('INDISPONIVEL', `A fonte ${p.fonte} respondeu com erro (${r.status}).`, p.fonte)
    }
    throw new ErroFonte('INDISPONIVEL', `A fonte ${p.fonte} redirecionou demais.`, p.fonte)
  }

  private async ler(r: Response): Promise<string> {
    const p = this.politica
    const grande = () => new ErroFonte('ESQUEMA_EXTERNO', `A resposta da fonte ${p.fonte} passou do tamanho esperado.`, p.fonte)
    if (Number(r.headers.get('content-length') ?? 0) > p.maxBytes) throw grande()
    if (!r.body) return ''
    const pedacos: Uint8Array[] = []
    let total = 0
    for await (const x of r.body as unknown as AsyncIterable<Uint8Array>) {
      total += x.byteLength
      if (total > p.maxBytes) throw grande()
      pedacos.push(x)
    }
    return Buffer.concat(pedacos).toString('utf8')
  }
}

/** A frase de recusa da fonte (RFC 9457 `detail`), tratada como dado: curta e sem quebra de linha. */
function detalheDaRecusa(corpo: string): string | null {
  try {
    const d = (JSON.parse(corpo) as { detail?: unknown }).detail
    return typeof d === 'string' ? d.replace(/\s+/g, ' ').slice(0, 240) : null
  } catch {
    return null
  }
}

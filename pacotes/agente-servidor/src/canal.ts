import { avisos, chaveConexao, devolverEntregues, pegarComandos } from './comandos.ts'
import type { Portas, Tx } from './portas.ts'
import { FECHAR_REVOGADO, FECHAR_SUBSTITUIDO, FECHAR_TOKEN_VENCIDO, type Mensagem, type Raiz } from './protocolo.ts'
import type { Dispositivo } from './token.ts'

/**
 * Os canais abertos nesta instância. A cada passo (250 ms), uma consulta por escritório
 * conectado: entrega os comandos pendentes, manda a configuração que mudou, derruba o que foi
 * revogado (menos de 1 s) e marca o último contato.
 */
export interface Conexao {
  enviar(m: Mensagem): void
  fechar(codigo: number, motivo: string): void
}

interface Ligado {
  dispositivo: Dispositivo
  conexao: Conexao
  raizes_versao: number
  marcado_em: number
  parar(): void
}

export function mensagemDeConfiguracao(d: Record<string, unknown>): Mensagem {
  return { tipo: 'configuracao', raizes: (d.raizes ?? []) as Raiz[], raizes_versao: Number(d.raizes_versao), canal_atualizacao: d.canal_atualizacao as 'estavel' }
}

export const marcarContato = (tx: Tx, dispositivoId: string) => tx`update dispositivo_agente set ultimo_contato_em = now() where id = ${dispositivoId} and revogado_em is null`

const MARCAR_A_CADA_MS = 15_000

export class Canais {
  private readonly ligados = new Map<string, Ligado>()
  private timer: NodeJS.Timeout | null = null
  private passando: Promise<void> | null = null
  private repetir = false

  constructor(
    private readonly portas: Portas,
    private readonly passoMs = 250,
  ) {}

  get quantos() {
    return this.ligados.size
  }

  /** Liga um canal. Devolve a função que desliga (chamada quando a conexão fecha). */
  async ligar(dispositivo: Dispositivo, conexao: Conexao): Promise<() => void> {
    const chave = chaveConexao(dispositivo.escritorio_id, dispositivo.id)
    // Um canal por dispositivo: o novo substitui o que ficou pendurado numa queda de rede.
    this.ligados.get(chave)?.parar()
    this.ligados.get(chave)?.conexao.fechar(FECHAR_SUBSTITUIDO, 'outra conexão do mesmo dispositivo')
    const aviso = () => void this.passar()
    const ligado: Ligado = { dispositivo, conexao, raizes_versao: -1, marcado_em: 0, parar: () => avisos.off(`novo:${chave}`, aviso) }
    this.ligados.set(chave, ligado)
    avisos.on(`novo:${chave}`, aviso)
    await this.portas.noEscritorio({ sub: `agente:${dispositivo.id}`, escritorio_id: dispositivo.escritorio_id }, (tx) => devolverEntregues(tx, dispositivo.id))
    this.timer ??= setInterval(() => void this.passar(), this.passoMs)
    void this.passar()
    return () => {
      ligado.parar()
      if (this.ligados.get(chave) === ligado) this.ligados.delete(chave)
      if (!this.ligados.size && this.timer) {
        clearInterval(this.timer)
        this.timer = null
      }
    }
  }

  private async passar(): Promise<void> {
    if (this.passando) {
      this.repetir = true
      return this.passando
    }
    this.passando = (async () => {
      do {
        this.repetir = false
        await this.umaVez().catch((e) => console.error('[heild] canal dos agentes:', (e as Error).message))
      } while (this.repetir)
    })().finally(() => (this.passando = null))
    return this.passando
  }

  private async umaVez() {
    const porEscritorio = new Map<string, Ligado[]>()
    for (const l of this.ligados.values()) porEscritorio.set(l.dispositivo.escritorio_id, [...(porEscritorio.get(l.dispositivo.escritorio_id) ?? []), l])
    for (const [escritorio_id, ligados] of porEscritorio) {
      const ids = ligados.map((l) => l.dispositivo.id)
      await this.portas.noEscritorio({ sub: 'sistema', escritorio_id }, async (tx) => {
        const linhas = await tx`select id, raizes, raizes_versao, canal_atualizacao, revogado_em from dispositivo_agente where id in ${tx(ids)}`
        const porId = new Map(linhas.map((l) => [String(l.id), l]))
        const vivos: Ligado[] = []
        for (const l of ligados) {
          const d = porId.get(l.dispositivo.id)
          if (!d || d.revogado_em) {
            l.conexao.enviar({ tipo: 'revogado' })
            l.conexao.fechar(FECHAR_REVOGADO, 'revogado')
          } else if (l.dispositivo.token_vence_em <= Date.now()) {
            l.conexao.fechar(FECHAR_TOKEN_VENCIDO, 'token vencido')
          } else {
            vivos.push(l)
            if (l.raizes_versao !== Number(d.raizes_versao)) {
              l.conexao.enviar(mensagemDeConfiguracao(d))
              l.raizes_versao = Number(d.raizes_versao)
            }
            if (Date.now() - l.marcado_em > MARCAR_A_CADA_MS) {
              await marcarContato(tx, l.dispositivo.id)
              l.marcado_em = Date.now()
            }
          }
        }
        for (const c of await pegarComandos(tx, vivos.map((l) => l.dispositivo.id))) vivos.find((l) => l.dispositivo.id === c.dispositivo_id)?.conexao.enviar(c.mensagem)
      })
    }
  }

  async fechar() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const l of this.ligados.values()) {
      l.parar()
      l.conexao.fechar(1001, 'servidor desligando')
    }
    this.ligados.clear()
    await this.passando
  }
}

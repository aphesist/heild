import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import net from 'node:net'
import path from 'node:path'
import type { UrlAssinada } from '@heild/arquivos/contrato'

export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
export const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function esperarAte<T>(o: () => Promise<T | null | undefined | false>, prazoMs: number, oque: string): Promise<T> {
  const fim = Date.now() + prazoMs
  for (;;) {
    const v = await o()
    if (v) return v
    if (Date.now() > fim) throw new Error(`Não aconteceu em ${prazoMs} ms: ${oque}`)
    await dormir(100)
  }
}

/* ---------- O programa do agente ---------- */

export const PASTA_GO = path.resolve(import.meta.dirname, '../../../../agente')

const go = () => process.env.HEILD_GO ?? (existsSync('/usr/local/go/bin/go') ? '/usr/local/go/bin/go' : 'go')

export function compilar(saida: string, pacote: string, o: { versao?: string; chave?: string } = {}) {
  const x = 'github.com/aphesist/heild/agente/interno/versao'
  const ld = [o.versao ? `-X ${x}.Marca=heild-versao{${o.versao}}` : '', o.chave ? `-X ${x}.ChaveAtualizacao=${o.chave}` : ''].filter(Boolean).join(' ')
  execFileSync(go(), ['build', '-trimpath', ...(ld ? ['-ldflags', ld] : []), '-o', saida, pacote], { cwd: PASTA_GO, stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0' } })
}

export class Agente {
  private processo: ChildProcess | null = null
  constructor(
    readonly programa: string,
    readonly dados: string,
    readonly log: string,
  ) {}

  executar(...args: string[]) {
    return execFileSync(this.programa, [args[0], '--dados', this.dados, ...args.slice(1)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  }

  /** O vínculo roda em outro processo: não pode travar o laço da API que o atende. */
  vincular(servidor: string, codigo: string, permitidas: string[] = []): Promise<{ status: number; saida: string }> {
    return new Promise((ok) => {
      const p = spawn(this.programa, ['vincular', '--dados', this.dados, '--servidor', servidor, '--codigo', codigo, ...permitidas.flatMap((x) => ['--pasta-permitida', x])])
      let saida = ''
      p.stdout.on('data', (b) => (saida += b))
      p.stderr.on('data', (b) => (saida += b))
      p.on('close', (status) => ok({ status: status ?? -1, saida }))
    })
  }

  async ajustar(config: Record<string, unknown>) {
    const arq = path.join(this.dados, 'config.json')
    await writeFile(arq, JSON.stringify({ ...JSON.parse(await readFile(arq, 'utf8')), ...config }))
  }

  /** Como o serviço roda: o supervisor com o agente embaixo. */
  iniciar() {
    const saida = createWriteStream(this.log, { flags: 'a' })
    this.processo = spawn(this.programa, ['servico', '--dados', this.dados], { stdio: ['ignore', 'pipe', 'pipe'] })
    this.processo.stdout!.pipe(saida, { end: false })
    this.processo.stderr!.pipe(saida, { end: false })
  }

  async parar(sinal: NodeJS.Signals = 'SIGTERM') {
    const p = this.processo
    this.processo = null
    if (!p || p.exitCode !== null) return
    const saiu = new Promise((r) => p.once('exit', r))
    p.kill(sinal)
    await saiu
  }
}

/* ---------- Armazenamento de objetos de mentira (o papel do S3 pré-assinado) ---------- */

export class Objetos {
  private servidor!: Server
  url = ''
  readonly dados = new Map<string, Buffer>()
  private presos = new Map<string, () => Promise<void>>()

  /** Segura o download de uma chave: `pedido` avisa que ele começou; só termina com `soltar()`. */
  segurar(chave: string) {
    let avisar!: () => void
    let soltar!: () => void
    const pedido = new Promise<void>((r) => (avisar = r))
    const solto = new Promise<void>((r) => (soltar = r))
    this.presos.set(`/${chave}`, () => (avisar(), solto))
    return { pedido, soltar: () => (this.presos.delete(`/${chave}`), soltar()) }
  }

  /** Quantos PUTs ainda serão cortados no meio (queda de conexão durante o envio). */
  cortarPuts = 0
  cortados = 0

  async ligar() {
    this.servidor = createServer((req, res) => {
      const chave = req.url!
      if (req.method === 'PUT') {
        const partes: Buffer[] = []
        req.on('data', (b: Buffer) => {
          partes.push(b)
          if (this.cortarPuts > 0) {
            this.cortarPuts--
            this.cortados++
            req.socket.destroy()
          }
        })
        req.on('end', () => {
          this.dados.set(chave, Buffer.concat(partes))
          res.writeHead(200).end()
        })
        req.on('error', () => {})
      } else {
        void Promise.resolve(this.presos.get(chave)?.()).then(() => {
          const d = this.dados.get(chave)
          if (!d) return void res.writeHead(404).end()
          res.writeHead(200, { 'content-length': d.length }).end(d)
        })
      }
    })
    await new Promise<void>((r) => this.servidor.listen(0, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.servidor.address() as net.AddressInfo).port}`
  }

  assinada(metodo: 'PUT' | 'GET', chave: string): UrlAssinada {
    return { metodo, url: `${this.url}/${chave}`, cabecalhos: {}, expira_em: new Date(Date.now() + 60_000).toISOString() }
  }

  desligar() {
    this.servidor.closeAllConnections()
    this.servidor.close()
  }
}

/* ---------- A rede do escritório (para derrubar no meio) ---------- */

export class Rede {
  private servidor!: net.Server
  private abertas = new Set<net.Socket>()
  url = ''
  fora = false
  /** Proxy do escritório que não deixa passar WebSocket. */
  semWebSocket = false

  constructor(private destino: () => number) {}

  async ligar() {
    this.servidor = net.createServer((c) => {
      if (this.fora) return void c.destroy()
      const s = net.connect(this.destino(), '127.0.0.1')
      c.on('data', (b: Buffer) => {
        if (this.semWebSocket && /^upgrade: websocket/im.test(b.toString('latin1'))) c.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n')
        else s.write(b)
      })
      for (const x of [c, s]) {
        this.abertas.add(x)
        x.on('error', () => {})
        x.on('close', () => {
          this.abertas.delete(x)
          c.destroy()
          s.destroy()
        })
      }
      s.pipe(c)
    })
    await new Promise<void>((r) => this.servidor.listen(0, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.servidor.address() as net.AddressInfo).port}`
  }

  derrubar() {
    for (const s of this.abertas) s.destroy()
  }

  desligar() {
    this.derrubar()
    this.servidor.close()
  }
}

export async function criarArquivo(raiz: string, caminho: string, conteudo: Buffer | string) {
  const p = path.join(raiz, caminho)
  await mkdir(path.dirname(p), { recursive: true })
  await writeFile(p, conteudo)
}

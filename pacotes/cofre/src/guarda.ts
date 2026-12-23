import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

/** Onde o cifrado mora. Fora do banco da aplicação (08, 3.2, regra 1). */
export interface GuardaCifrado {
  readonly nome: string
  /** Guarda o que chegou. Nunca por cima: se a referência já existe, recusa. É só isto que o depósito faz. */
  criar(ref: string, pacote: Buffer): Promise<void>
  /** Põe outro no lugar (o fornecedor girou o token). Só o cofre que usa. */
  trocar(ref: string, pacote: Buffer): Promise<void>
  ler(ref: string): Promise<Buffer>
  apagar(ref: string): Promise<void>
}

const REF = /^[A-Za-z0-9_-]{1,120}\/[A-Za-z0-9_-]{1,120}$/
const conferir = (ref: string) => {
  if (!REF.test(ref)) throw new Error('Referência do cofre inválida.')
  return ref
}

export class GuardaMemoria implements GuardaCifrado {
  readonly nome = 'memoria'
  readonly objetos = new Map<string, Buffer>()
  async criar(ref: string, pacote: Buffer) {
    if (this.objetos.has(conferir(ref))) throw new Error('Esta referência já existe.')
    this.objetos.set(ref, Buffer.from(pacote))
  }
  async trocar(ref: string, pacote: Buffer) {
    this.objetos.set(conferir(ref), Buffer.from(pacote))
  }
  async ler(ref: string) {
    const o = this.objetos.get(conferir(ref))
    if (!o) throw new Error('Cifrado não encontrado.')
    return o
  }
  async apagar(ref: string) {
    this.objetos.delete(conferir(ref))
  }
}

/** Pasta local (desenvolvimento). Arquivo só do dono do processo. */
export class GuardaPasta implements GuardaCifrado {
  readonly nome = 'pasta'
  private readonly raiz: string
  constructor(raiz: string) {
    this.raiz = path.resolve(raiz)
  }
  private caminho(ref: string) {
    return path.join(this.raiz, `${conferir(ref)}.cofre`)
  }
  async criar(ref: string, pacote: Buffer) {
    const destino = this.caminho(ref)
    await mkdir(path.dirname(destino), { recursive: true, mode: 0o700 })
    await writeFile(destino, pacote, { mode: 0o600, flag: 'wx' })
  }
  async trocar(ref: string, pacote: Buffer) {
    const destino = this.caminho(ref)
    await writeFile(`${destino}.novo`, pacote, { mode: 0o600 })
    await rename(`${destino}.novo`, destino)
  }
  ler(ref: string) {
    return readFile(this.caminho(ref))
  }
  async apagar(ref: string) {
    await rm(this.caminho(ref), { force: true })
  }
}

/**
 * S3 em São Paulo, bucket próprio do cofre (`heild-cofre-<ambiente>`), sem acesso público. O papel do
 * depósito só tem `s3:PutObject` com a condição `s3:if-none-match`: não lê, não apaga e não escreve por
 * cima. Ler, trocar e apagar são do papel de uso.
 */
export class GuardaS3 implements GuardaCifrado {
  readonly nome = 's3'
  private readonly cliente: S3Client
  private readonly bucket: string
  constructor(o: { bucket: string; cliente?: S3Client; regiao?: string }) {
    this.bucket = o.bucket
    this.cliente = o.cliente ?? new S3Client({ region: o.regiao ?? 'sa-east-1' })
  }
  async criar(ref: string, pacote: Buffer) {
    await this.cliente.send(new PutObjectCommand({ Bucket: this.bucket, Key: conferir(ref), Body: pacote, ContentType: 'application/octet-stream', IfNoneMatch: '*' }))
  }
  async trocar(ref: string, pacote: Buffer) {
    await this.cliente.send(new PutObjectCommand({ Bucket: this.bucket, Key: conferir(ref), Body: pacote, ContentType: 'application/octet-stream' }))
  }
  async ler(ref: string) {
    const r = await this.cliente.send(new GetObjectCommand({ Bucket: this.bucket, Key: conferir(ref) }))
    return Buffer.from(await r.Body!.transformToByteArray())
  }
  async apagar(ref: string) {
    await this.cliente.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: conferir(ref) }))
  }
}

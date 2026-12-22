import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { CreateAliasCommand, CreateKeyCommand, DecryptCommand, DescribeKeyCommand, GenerateDataKeyCommand, KMSClient, NotFoundException, ScheduleKeyDeletionCommand } from '@aws-sdk/client-kms'

/** Contexto de cifra: vai autenticado. Cifrado de uma credencial não abre com o contexto de outra. */
export type ContextoCifra = Readonly<{ escritorio_id: string; credencial_id: string }>

/**
 * A chave mestra, uma por escritório (08, 3.2, regra 2). O cofre só pede chaves de dados; a mestra
 * nunca sai do KMS. Destruir a do escritório torna ilegível tudo o que é dele, sem tocar nos outros.
 */
export interface Kms {
  readonly nome: string
  /** Garante a chave do escritório e devolve o identificador dela. */
  garantirChave(escritorio_id: string): Promise<string>
  gerarChaveDeDados(chave_id: string, contexto: ContextoCifra): Promise<{ clara: Buffer; cifrada: Buffer }>
  decifrarChaveDeDados(chave_id: string, cifrada: Buffer, contexto: ContextoCifra): Promise<Buffer>
  /** Saída do escritório (06 12.6). No KMS da nuvem, agenda; não é imediata. */
  destruirChave(escritorio_id: string): Promise<void>
}

const aad = (chave_id: string, c: ContextoCifra) => Buffer.from(JSON.stringify([chave_id, c.escritorio_id, c.credencial_id]))

/**
 * KMS de desenvolvimento e teste: deriva a chave de cada escritório de uma mestra na memória. NÃO
 * serve para produção (a mestra fica no processo); o serviço recusa subir com ele fora do ambiente local.
 */
export class KmsLocal implements Kms {
  readonly nome = 'local'
  private readonly mestra: Buffer
  private readonly destruidas = new Set<string>()
  constructor(mestra: Buffer = randomBytes(32)) {
    if (mestra.length !== 32) throw new Error('A chave mestra local tem de ter 32 bytes.')
    this.mestra = Buffer.from(mestra)
  }
  private chave(chave_id: string) {
    if (this.destruidas.has(chave_id)) throw new Error('Chave destruída.')
    return Buffer.from(hkdfSync('sha256', this.mestra, 'heild-cofre', chave_id, 32))
  }
  garantirChave(escritorio_id: string) {
    return Promise.resolve(`local/${escritorio_id}`)
  }
  async gerarChaveDeDados(chave_id: string, contexto: ContextoCifra) {
    const clara = randomBytes(32)
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', this.chave(chave_id), iv).setAAD(aad(chave_id, contexto))
    const corpo = Buffer.concat([c.update(clara), c.final()])
    return { clara, cifrada: Buffer.concat([iv, c.getAuthTag(), corpo]) }
  }
  async decifrarChaveDeDados(chave_id: string, cifrada: Buffer, contexto: ContextoCifra) {
    const d = createDecipheriv('aes-256-gcm', this.chave(chave_id), cifrada.subarray(0, 12)).setAAD(aad(chave_id, contexto))
    d.setAuthTag(cifrada.subarray(12, 28))
    return Buffer.concat([d.update(cifrada.subarray(28)), d.final()])
  }
  async destruirChave(escritorio_id: string) {
    this.destruidas.add(`local/${escritorio_id}`)
  }
}

/**
 * AWS KMS (STACK 9). Uma chave simétrica por escritório, achada pelo apelido
 * `alias/heild-<ambiente>-<escritorio>`. As credenciais da AWS vêm do papel da máquina, nunca de
 * arquivo. A permissão do cofre: GenerateDataKey e Decrypt com o contexto de cifra obrigatório.
 */
export class KmsAws implements Kms {
  readonly nome = 'aws'
  private readonly conhecidas = new Map<string, string>()
  private readonly cliente: KMSClient
  private readonly ambiente: string
  constructor(o: { ambiente: string; cliente?: KMSClient; regiao?: string }) {
    this.ambiente = o.ambiente
    this.cliente = o.cliente ?? new KMSClient({ region: o.regiao ?? 'sa-east-1' })
  }
  private apelido(escritorio_id: string) {
    return `alias/heild-${this.ambiente}-${escritorio_id.replaceAll(/[^A-Za-z0-9/_-]/g, '_')}`
  }
  async garantirChave(escritorio_id: string) {
    const guardada = this.conhecidas.get(escritorio_id)
    if (guardada) return guardada
    const apelido = this.apelido(escritorio_id)
    let arn: string | undefined
    try {
      arn = (await this.cliente.send(new DescribeKeyCommand({ KeyId: apelido }))).KeyMetadata?.Arn
    } catch (e) {
      if (!(e instanceof NotFoundException)) throw e
      const nova = await this.cliente.send(
        new CreateKeyCommand({ Description: `Cofre da Heild (${this.ambiente})`, KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', Tags: [{ TagKey: 'heild:escritorio', TagValue: escritorio_id }, { TagKey: 'heild:ambiente', TagValue: this.ambiente }] }),
      )
      arn = nova.KeyMetadata?.Arn
      await this.cliente.send(new CreateAliasCommand({ AliasName: apelido, TargetKeyId: arn }))
    }
    if (!arn) throw new Error('O KMS não devolveu a chave do escritório.')
    this.conhecidas.set(escritorio_id, arn)
    return arn
  }
  async gerarChaveDeDados(chave_id: string, contexto: ContextoCifra) {
    const r = await this.cliente.send(new GenerateDataKeyCommand({ KeyId: chave_id, KeySpec: 'AES_256', EncryptionContext: { ...contexto } }))
    return { clara: Buffer.from(r.Plaintext!), cifrada: Buffer.from(r.CiphertextBlob!) }
  }
  async decifrarChaveDeDados(chave_id: string, cifrada: Buffer, contexto: ContextoCifra) {
    const r = await this.cliente.send(new DecryptCommand({ KeyId: chave_id, CiphertextBlob: cifrada, EncryptionContext: { ...contexto } }))
    return Buffer.from(r.Plaintext!)
  }
  async destruirChave(escritorio_id: string) {
    const chave = await this.garantirChave(escritorio_id)
    await this.cliente.send(new ScheduleKeyDeletionCommand({ KeyId: chave, PendingWindowInDays: 30 }))
    this.conhecidas.delete(escritorio_id)
  }
}

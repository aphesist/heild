import { createHash, createPrivateKey, X509Certificate } from 'node:crypto'
import forge from 'node-forge'
import { examinarPfx } from './pfx-exame.ts'

/**
 * Abertura do .pfx, na thread própria (`pfx-fio.ts`). Só depende do Node e do node-forge: a thread
 * carrega este arquivo sem os atalhos de caminho do repositório.
 */

export type FalhaPfx = 'PFX_INVALIDO' | 'SENHA_INCORRETA' | 'CERTIFICADO_NAO_E_ICP'
/** Recusa com código e frase nossos. A causa nunca vai junto: a mensagem da biblioteca pode citar conteúdo do arquivo. */
export class RecusaPfx extends Error {
  readonly codigo: FalhaPfx
  constructor(codigo: FalhaPfx, mensagem: string) {
    super(mensagem)
    this.codigo = codigo
  }
}

export interface CertificadoAberto {
  chave_pem: string
  /** O certificado do titular primeiro, depois a cadeia que veio no arquivo. */
  certificados_pem: string[]
}

export interface DadosDoCertificado {
  titular_nome: string
  /** CNPJ ou CPF do titular, como está no certificado (quem recebe normaliza). */
  titular_documento: string
  emissor: string
  valido_de: Date
  valido_ate: Date
  /** SHA-256 do certificado: dado público. */
  impressao: string
}

/** ICP-Brasil (DOC-ICP-04): o CNPJ e o CPF do titular vão no nome alternativo, com estes códigos. */
const OID_CNPJ = '2.16.76.1.3.3'
const OID_PESSOA_FISICA = '2.16.76.1.3.1'

function documentoDoTitular(cert: forge.pki.Certificate): string | null {
  const san = cert.getExtension('subjectAltName') as { altNames?: { type: number; value: unknown }[] } | null
  let cpf: string | null = null
  for (const nome of san?.altNames ?? []) {
    // otherName: SEQUENCE { OID, [0] valor }.
    if (nome.type !== 0 || !Array.isArray(nome.value)) continue
    const [oid, embrulho] = nome.value as forge.asn1.Asn1[]
    if (!oid || typeof oid.value !== 'string') continue
    const codigo = forge.asn1.derToOid(oid.value)
    let v: unknown = embrulho?.value
    while (Array.isArray(v)) v = (v[0] as forge.asn1.Asn1 | undefined)?.value
    if (typeof v !== 'string') continue
    if (codigo === OID_CNPJ) return v.trim().slice(0, 14)
    // Nascimento (8), CPF (11), NIS, RG...
    if (codigo === OID_PESSOA_FISICA) cpf = v.slice(8, 19)
  }
  if (cpf && /^\d{11}$/.test(cpf)) return cpf
  // Certificado antigo: "RAZAO SOCIAL:12345678000199" no nome comum.
  const cn = String(cert.subject.getField('CN')?.value ?? '')
  const m = /:([0-9A-Z]{12}\d{2}|\d{11})$/.exec(cn)
  return m ? m[1]! : null
}

interface ConteudoDoPfx {
  chave: forge.pki.rsa.PrivateKey
  /** Como o node-forge leu o do titular; `null` quando ele não conhece a assinatura (ECDSA, por exemplo). */
  titular: forge.pki.Certificate | null
  /** O do titular primeiro, depois a cadeia, byte a byte como vieram. */
  ders: Buffer[]
}

/**
 * Os bytes do certificado como quem emitiu os assinou. Remontar pelo node-forge reescreve os parâmetros da
 * assinatura e estraga a RSA-PSS: aqui eles saem de dentro da parte assinada, onde estão repetidos.
 */
function derDoSaco(b: forge.pkcs12.Bag): Buffer | null {
  const { asn1 } = forge
  let raiz = b.asn1 as forge.asn1.Asn1 | undefined
  if (b.cert) {
    const { tbsCertificate: tbs, signature } = b.cert as forge.pki.Certificate & { tbsCertificate: forge.asn1.Asn1 }
    const partes = tbs.value as forge.asn1.Asn1[]
    const algoritmo = partes[partes[0]!.tagClass === asn1.Class.CONTEXT_SPECIFIC ? 2 : 1]!
    raiz = asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [tbs, algoritmo, asn1.create(asn1.Class.UNIVERSAL, asn1.Type.BITSTRING, false, `\0${signature as string}`)])
  }
  return raiz ? Buffer.from(asn1.toDer(raiz).getBytes(), 'binary') : null
}

/**
 * Abre o arquivo .pfx ou .p12 em memória. Usa o node-forge, e não o OpenSSL do Node, porque boa
 * parte dos A1 da ICP-Brasil vem com RC2 ou 3DES, que o OpenSSL 3 recusa. Um por certificado da chave, o
 * melhor primeiro.
 */
function desembrulhar(pfx: Buffer, senha: string | null): ConteudoDoPfx[] {
  if (pfx.length === 0 || pfx.length > 100_000) throw new RecusaPfx('PFX_INVALIDO', 'O arquivo não parece um certificado A1 (.pfx ou .p12).')
  const exame = examinarPfx(pfx)
  if (exame === 'caro_demais') throw new RecusaPfx('PFX_INVALIDO', 'Este arquivo não tem a forma de um certificado A1 comum. Exporte o A1 de novo e envie.')
  if (exame !== 'ok') throw new RecusaPfx('PFX_INVALIDO', 'O arquivo não parece um certificado A1 (.pfx ou .p12).')
  let asn1: forge.asn1.Asn1
  try {
    asn1 = forge.asn1.fromDer(pfx.toString('binary'))
  } catch {
    throw new RecusaPfx('PFX_INVALIDO', 'O arquivo não parece um certificado A1 (.pfx ou .p12).')
  }
  let p12: forge.pkcs12.Pkcs12Pfx
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, true, senha as string)
  } catch (e) {
    const texto = String((e as Error)?.message ?? '')
    if (/mac|password|decrypt/i.test(texto)) throw new RecusaPfx('SENHA_INCORRETA', 'A senha não abre este certificado.')
    throw new RecusaPfx('PFX_INVALIDO', 'Não deu para ler o certificado. Exporte o A1 de novo, com a chave privada, e envie.')
  }
  const sacos = (oid: string) => p12.getBags({ bagType: oid })[oid] ?? []
  const chave = [...sacos(forge.pki.oids.pkcs8ShroudedKeyBag!), ...sacos(forge.pki.oids.keyBag!)].find((b) => b.key)?.key as forge.pki.rsa.PrivateKey | undefined
  const certs = sacos(forge.pki.oids.certBag!).flatMap((b) => {
    const der = derDoSaco(b)
    return der ? [{ cert: b.cert ?? null, der }] : []
  })
  // O do titular é o certificado cuja chave pública casa com a privada; os outros são a cadeia.
  const destaChave = chave ? certs.filter((c) => (c.cert ? (c.cert.publicKey as forge.pki.rsa.PublicKey).n.equals(chave.n) : casa(c.der, chave))) : []
  if (!chave || !destaChave.length) throw new RecusaPfx('PFX_INVALIDO', 'O arquivo não traz a chave privada. Exporte o A1 de novo marcando "exportar a chave privada".')
  const cadeia = certs.filter((c) => !destaChave.includes(c)).map((c) => c.der)
  return emOrdem(destaChave, (c) => c.der).map((c) => ({ chave, titular: c.cert, ders: [c.der, ...cadeia] }))
}

/**
 * Renovado com a mesma chave, o arquivo traz mais de um certificado dela. Vêm antes o que vale hoje, o que
 * outro emitiu (e não o provisório que a própria pessoa gerou) e o que dura mais; quem abre fica com o
 * primeiro que serve.
 */
function emOrdem<T>(candidatos: T[], der: (c: T) => Buffer): T[] {
  const agora = Date.now()
  const pesos = (c: T) => {
    const x = new X509Certificate(der(c))
    const [de, ate] = [Date.parse(x.validFrom), Date.parse(x.validTo)]
    return [de <= agora && agora < ate ? 1 : 0, x.issuer === x.subject ? 0 : 1, ate]
  }
  return candidatos.map((c) => ({ c, p: pesos(c) })).sort((a, b) => b.p[0]! - a.p[0]! || b.p[1]! - a.p[1]! || b.p[2]! - a.p[2]!).map((x) => x.c)
}

/** Os que servem, na ordem. Se nenhum serve, a recusa é a do primeiro. */
function osQueServem<T, R>(candidatos: T[], ler: (c: T) => R): R[] {
  let recusa: unknown
  const bons = candidatos.flatMap((c) => {
    try {
      return [ler(c)]
    } catch (e) {
      recusa ??= e
      return []
    }
  })
  if (!bons.length) throw recusa
  return bons
}

/** Marcado como de quem emite certificados. `ca` do Node só responde sim se ele também puder assinar outros. */
function eDeAutoridade(c: X509Certificate): boolean {
  const { asn1 } = forge
  const tbs = (asn1.fromDer(c.raw.toString('binary')).value as forge.asn1.Asn1[])[0]!.value as forge.asn1.Asn1[]
  const extensoes = tbs.find((x) => x.tagClass === asn1.Class.CONTEXT_SPECIFIC && (x.type as number) === 3)
  for (const e of ((extensoes?.value as forge.asn1.Asn1[] | undefined)?.[0]?.value ?? []) as forge.asn1.Asn1[]) {
    const partes = e.value as forge.asn1.Asn1[]
    if (asn1.derToOid(partes[0]!.value as string) !== '2.5.29.19') continue
    const [ca] = asn1.fromDer(partes.at(-1)!.value as string).value as forge.asn1.Asn1[]
    if (ca?.type === asn1.Type.BOOLEAN && (ca.value as string).charCodeAt(0) !== 0) return true
  }
  return c.ca
}

/** Um certificado para se apresentar: não é o de quem emite nem o que só serve a servidor ou a outro uso. */
function conferirFinalidade(c: X509Certificate, frases: { autoridade: string; servidor: string; outro: string }) {
  if (eDeAutoridade(c)) throw new RecusaPfx('PFX_INVALIDO', frases.autoridade)
  // `keyUsage` do Node é a lista de usos estendidos; sem ela, o certificado serve para tudo.
  const usos = c.keyUsage as string[] | undefined
  if (usos?.length && !usos.some((u) => USOS_DE_CLIENTE.has(u))) throw new RecusaPfx('PFX_INVALIDO', usos.includes(USO_DE_SERVIDOR) ? frases.servidor : frases.outro)
}

function casa(der: Buffer, chave: forge.pki.rsa.PrivateKey): boolean {
  try {
    return new X509Certificate(der).checkPrivateKey(createPrivateKey(forge.pki.privateKeyToPem(chave)))
  } catch {
    return false
  }
}

const pem = (der: Buffer) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})(?=.)/g, '$1\n')}\n-----END CERTIFICATE-----\n`
const paraPem = ({ chave, ders }: ConteudoDoPfx): CertificadoAberto => ({ chave_pem: forge.pki.privateKeyToPem(chave), certificados_pem: ders.map(pem) })

/** O A1 da ICP-Brasil, com o CNPJ ou o CPF do titular. Um por certificado que serve: a cadeia e o titular quem confere é o cofre. */
export function abrir(pfx: Buffer, senha: string): { aberto: CertificadoAberto; dados: DadosDoCertificado }[] {
  return osQueServem(desembrulhar(pfx, senha), (conteudo) => {
    const { titular } = conteudo
    const documento = titular && documentoDoTitular(titular)
    if (!titular || !documento) throw new RecusaPfx('CERTIFICADO_NAO_E_ICP', 'O certificado não identifica um CNPJ ou CPF como a ICP-Brasil exige.')
    conferirFinalidade(new X509Certificate(conteudo.ders[0]!), {
      autoridade: 'Este é o certificado de uma autoridade, e não o do titular. Envie o A1 que a certificadora entregou.',
      servidor: 'Este certificado é de servidor, e não serve para se apresentar aos órgãos. Envie o A1 da empresa ou da pessoa.',
      outro: 'Este certificado não serve para se apresentar aos órgãos: a certificadora o emitiu só para outro uso, como assinar e-mail. Envie o e-CNPJ ou o e-CPF do tipo A1.',
    })
    return {
      aberto: paraPem(conteudo),
      dados: {
        titular_nome: String(titular.subject.getField('CN')?.value ?? '').replace(/:[0-9A-Z]{11,14}$/, ''),
        titular_documento: documento,
        emissor: String(titular.issuer.getField('CN')?.value ?? titular.issuer.getField('O')?.value ?? ''),
        valido_de: titular.validity.notBefore,
        valido_ate: titular.validity.notAfter,
        impressao: createHash('sha256').update(conteudo.ders[0]!).digest('hex'),
      },
    }
  })
}

/** O certificado que um fornecedor emite para a conta: o .p12 da Efí (sem senha) ou o par .crt e .key do Inter. */
export type ArquivoDoFornecedor = { pfx: Uint8Array; senha: string } | { certificado: Uint8Array; chave: Uint8Array }
export type DadosDoFornecedor = Pick<DadosDoCertificado, 'emissor' | 'valido_de' | 'valido_ate' | 'impressao'>

const BLOCO = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g
/** O começo de todo código de titular da ICP-Brasil (2.16.76.1.3.x), como ele aparece dentro do certificado. */
const TITULAR_ICP = Buffer.from([0x06, 0x05, 0x60, 0x4c, 0x01, 0x03])
/** E o nome que todo certificado dela traz, em quem emitiu e no titular. */
const NOME_ICP = /^O=ICP-Brasil$/im
/** Para que serve: apresentar-se numa conexão, ou qualquer uso. */
const USOS_DE_CLIENTE = new Set(['1.3.6.1.5.5.7.3.2', '2.5.29.37.0'])
const USO_DE_SERVIDOR = '1.3.6.1.5.5.7.3.1'
const MAX_PEM = 40_000

function doPar(certificado: Uint8Array, chave: Uint8Array): CertificadoAberto[] {
  const torto = new RecusaPfx('PFX_INVALIDO', 'O certificado e a chave vão nos arquivos de texto que o fornecedor entregou (.crt e .key), sem senha.')
  if (certificado.length > MAX_PEM || chave.length > MAX_PEM) throw torto
  try {
    const privada = createPrivateKey(Buffer.from(chave))
    const certs = [...Buffer.from(certificado).toString('latin1').matchAll(BLOCO)].slice(0, 10).map((m) => new X509Certificate(m[0]))
    const destaChave = certs.filter((c) => c.checkPrivateKey(privada))
    if (!certs.length) throw torto
    if (!destaChave.length) throw new RecusaPfx('PFX_INVALIDO', 'A chave não é a deste certificado. Envie o par que o fornecedor gerou junto.')
    const chave_pem = privada.export({ type: 'pkcs8', format: 'pem' }) as string
    const cadeia = certs.filter((c) => !destaChave.includes(c)).map((c) => c.toString())
    return emOrdem(destaChave, (c) => c.raw).map((c) => ({ chave_pem, certificados_pem: [c.toString(), ...cadeia] }))
  } catch (e) {
    throw e instanceof RecusaPfx ? e : torto
  }
}

const NAO_ABRIU = 'Não deu para ler o arquivo. Baixe de novo, no painel do fornecedor, o certificado com a chave (.p12 ou .pfx) e envie.'
/** Sem senha há dois jeitos de lacrar o arquivo (senha vazia e senha nenhuma), e só dá para saber tentando. */
function doPfx(pfx: Buffer, senha: string): CertificadoAberto[] {
  try {
    return desembrulhar(pfx, senha).map(paraPem)
  } catch (e) {
    // As frases de lá mandam exportar o A1 de novo, e este arquivo não é um A1.
    if (!(e instanceof RecusaPfx) || e.codigo !== 'SENHA_INCORRETA') throw new RecusaPfx('PFX_INVALIDO', NAO_ABRIU)
    if (senha) throw e
    try {
      return desembrulhar(pfx, null).map(paraPem)
    } catch {
      throw e
    }
  }
}

/**
 * Abre o certificado do fornecedor. Quem o confere é ele mesmo, na conexão: aqui se exige que a chave seja a
 * dele, que o tamanho não prenda o processo, e que não seja um da ICP-Brasil, que tem titular, termo e
 * revogação próprios e entra como A1.
 */
export function abrirDoFornecedor(a: ArquivoDoFornecedor): { aberto: CertificadoAberto; dados: DadosDoFornecedor } {
  return osQueServem('pfx' in a ? doPfx(Buffer.from(a.pfx), a.senha) : doPar(a.certificado, a.chave), lerDoFornecedor)[0]!
}

function lerDoFornecedor(aberto: CertificadoAberto): { aberto: CertificadoAberto; dados: DadosDoFornecedor } {
  const c = new X509Certificate(aberto.certificados_pem[0]!)
  const { asymmetricKeyType: tipo, asymmetricKeyDetails: detalhes } = c.publicKey
  const bits = detalhes?.modulusLength ?? 0
  if (tipo !== 'rsa' || bits < 2048 || bits > 4096) throw new RecusaPfx('PFX_INVALIDO', 'A chave deste certificado não é de um tipo aceito (RSA de 2048 a 4096 bits).')
  if (c.raw.includes(TITULAR_ICP) || NOME_ICP.test(c.issuer) || NOME_ICP.test(c.subject)) throw new RecusaPfx('PFX_INVALIDO', 'Este é um certificado da ICP-Brasil. Aqui vai o que o próprio fornecedor emitiu para a sua conta.')
  const naoServe = 'Este certificado não serve para se apresentar ao fornecedor. Envie o que ele gerou para acesso à API.'
  conferirFinalidade(c, { autoridade: 'Este é o certificado de quem emite, e não o da sua conta. Envie o que o fornecedor gerou para ela.', servidor: naoServe, outro: naoServe })
  const emissor = new Map(c.issuer.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as const))
  return { aberto, dados: { emissor: (emissor.get('CN') ?? emissor.get('O') ?? '').slice(0, 200), valido_de: new Date(c.validFrom), valido_ate: new Date(c.validTo), impressao: createHash('sha256').update(c.raw).digest('hex') } }
}

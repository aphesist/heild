import https from 'node:https'
import type { AddressInfo } from 'node:net'
import type { TLSSocket } from 'node:tls'
import forge from 'node-forge'

/**
 * Autoridade e certificados A1 de TESTE, gerados na memória a cada rodada, com o nome alternativo no
 * formato da ICP-Brasil (CNPJ no código 2.16.76.1.3.3). Nada aqui é de verdade nem vai a arquivo.
 */
const { asn1, pki } = forge
const OTHER = (oid: string, valor: string) =>
  asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, [
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer(oid).getBytes()),
    asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, [asn1.create(asn1.Class.UNIVERSAL, asn1.Type.PRINTABLESTRING, false, valor)]),
  ])

let serie = 1
function certificado(o: { cn: string; emissor?: { cert: forge.pki.Certificate; chave: forge.pki.rsa.PrivateKey }; de?: Date; ate?: Date; bits?: number; org?: string; par?: forge.pki.rsa.KeyPair; resumo?: 'sha1' | 'md5'; extensoes: object[] }) {
  const par = o.par ?? pki.rsa.generateKeyPair({ bits: o.bits ?? 2048 })
  const c = pki.createCertificate()
  c.publicKey = par.publicKey
  c.serialNumber = `0${(serie++).toString(16)}`
  c.validity.notBefore = o.de ?? new Date(Date.now() - 86_400_000)
  c.validity.notAfter = o.ate ?? new Date(Date.now() + 365 * 86_400_000)
  const nome = [{ name: 'countryName', value: 'BR' }, { name: 'organizationName', value: o.org ?? 'ICP-Brasil' }, { name: 'commonName', value: o.cn }]
  c.setSubject(nome)
  c.setIssuer(o.emissor ? o.emissor.cert.subject.attributes : nome)
  c.setExtensions(o.extensoes)
  c.sign(o.emissor?.chave ?? par.privateKey, forge.md[o.resumo ?? 'sha256'].create())
  return { cert: c, chave: par.privateKey, par }
}

export const AC_TESTE = certificado({ cn: 'AC TESTE HEILD', extensoes: [{ name: 'basicConstraints', cA: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true }] })
export const AC_TESTE_PEM = pki.certificateToPem(AC_TESTE.cert)

/** A autoridade própria de um banco: não é da ICP-Brasil. */
const AC_BANCO = certificado({ cn: 'AC BANCO DE TESTE', org: 'BANCO DE TESTE', extensoes: [{ name: 'basicConstraints', cA: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true }] })
export const AC_BANCO_PEM = pki.certificateToPem(AC_BANCO.cert)

/** A AC impostora: mesmo nome da boa, outra chave. É como sai um certificado feito em casa com o CNPJ alheio. */
let impostora: ReturnType<typeof certificado> | null = null
const acImpostora = () => (impostora ??= certificado({ cn: 'AC TESTE HEILD', extensoes: [{ name: 'basicConstraints', cA: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true }] }))

export interface A1DeTeste {
  pfx: Buffer
  senha: string
  /** O mesmo par em texto, como o Inter entrega. */
  certificado_pem: string
  chave_pem: string
  /** Trechos da chave privada e a senha: o que nenhum log, erro, evento ou resposta pode conter. */
  segredos: string[]
}

/** `marcado`: diz que é de autoridade, mas sem poder assinar outros. `email`: só assina e-mail. */
type Papel = 'cliente' | 'servidor' | 'autoridade' | 'marcado' | 'email'
const paraTitular = (cnpj: string) => ({ id: '2.5.29.17', value: asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [OTHER('2.16.76.1.3.4', '01011980111111111110000000000000000000000000000SSPSP'), OTHER('2.16.76.1.3.3', cnpj)]) })
const usosDe = (papel: Papel, do_banco: boolean) => [
  { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, keyEncipherment: true, keyCertSign: papel === 'autoridade' },
  { name: 'extKeyUsage', clientAuth: papel !== 'servidor' && papel !== 'email', ...(papel === 'servidor' || (do_banco && papel !== 'email') ? { serverAuth: true } : { emailProtection: true }) },
  ...(papel === 'autoridade' || papel === 'marcado' ? [{ name: 'basicConstraints', cA: true }] : []),
]
export function gerarA1(o: { cnpj: string; nome?: string; de?: Date; ate?: Date; algoritmo?: '3des' | 'aes256'; sem_icp?: boolean; /** O que um banco emite para a conta. */ do_banco?: Papel; /** O A1 que não serve para se apresentar. */ como?: Papel; /** O arquivo traz, antes, outro certificado da mesma chave, com esta validade, deste papel, deste CNPJ ou assinado por si mesmo. */ junto_de?: { de?: Date; ate?: Date; como?: Papel; cnpj?: string; de_si?: boolean }; resumo?: 'sha1' | 'md5'; senha?: string | null; bits?: number; impostor?: boolean; iteracoes?: number }): A1DeTeste {
  const ac = o.do_banco ? AC_BANCO : o.impostor ? acImpostora() : AC_TESTE
  const senha = o.senha === undefined ? `senha-secreta-${Math.random().toString(36).slice(2, 10)}` : o.senha
  const dados = (cnpj: string, papel: Papel) => ({
    org: o.do_banco && 'CONTA DE TESTE',
    cn: o.sem_icp || o.do_banco ? (o.nome ?? 'servidor qualquer') : `${o.nome ?? 'EMPRESA DE TESTE LTDA'}:${cnpj}`,
    emissor: ac,
    de: o.de,
    ate: o.ate,
    bits: o.bits,
    extensoes: [...usosDe(papel, Boolean(o.do_banco)), ...(o.sem_icp || o.do_banco ? [] : [paraTitular(cnpj)])],
  })
  const papel = o.como ?? o.do_banco ?? 'cliente'
  const t = certificado({ ...dados(o.cnpj, papel), resumo: o.resumo })
  const j = o.junto_de
  const outro = j ? [certificado({ ...dados(j.cnpj ?? o.cnpj, j.como ?? papel), par: t.par, de: j.de, ate: j.ate, ...(j.de_si ? { emissor: undefined } : {}) }).cert] : []
  const p12 = forge.pkcs12.toPkcs12Asn1(t.chave, [...outro, t.cert, ac.cert], senha as string, { algorithm: o.algoritmo ?? '3des', ...(o.iteracoes ? { count: o.iteracoes } : {}) })
  const pem = pki.privateKeyToPem(t.chave)
  const miolo = pem.split('\n').filter((l) => !l.startsWith('-') && l.trim().length > 20).map((l) => l.trim())
  // As primeiras linhas são o módulo RSA, que é público e viaja no certificado: segredo é daí para a frente.
  return { pfx: Buffer.from(asn1.toDer(p12).getBytes(), 'binary'), senha: senha ?? '', certificado_pem: [...outro, t.cert].map((c) => pki.certificateToPem(c)).join(''), chave_pem: pem, segredos: [...(senha ? [senha] : []), miolo[9]!, miolo[14]!, t.chave.d.toString(16).slice(0, 40)] }
}

export interface PedidoRecebido {
  metodo: string
  caminho: string
  cabecalhos: Record<string, string | string[] | undefined>
  corpo: Buffer
  /** Nome comum do certificado apresentado (mTLS), já conferido contra a AC de teste. */
  certificado: string | null
}

export interface RespostaSimulada {
  status?: number
  cabecalhos?: Record<string, string>
  corpo?: string | Buffer
  atraso_ms?: number
  /** Só responde depois que isto acontecer: põe dois fatos em ordem sem apostar em quanto cada um demora. */
  segurar?: Promise<unknown>
  derrubar?: boolean
}

/** Servidor HTTPS local que faz as vezes de um host de fora. Com `mtls`, só atende quem mostra certificado da AC. */
export async function servidorHttps(hosts: string[], atender: (p: PedidoRecebido) => RespostaSimulada, o: { mtls?: boolean } = {}) {
  const s = certificado({ cn: hosts[0]!, emissor: AC_TESTE, extensoes: [{ name: 'extKeyUsage', serverAuth: true }, { name: 'subjectAltName', altNames: hosts.map((h) => ({ type: 2, value: h })) }] })
  const recebidos: PedidoRecebido[] = []
  const srv = https.createServer({ key: pki.privateKeyToPem(s.chave), cert: pki.certificateToPem(s.cert), ca: [AC_TESTE_PEM, AC_BANCO_PEM], requestCert: o.mtls ?? false, rejectUnauthorized: o.mtls ?? false }, (req, res) => {
    const partes: Buffer[] = []
    req.on('data', (d: Buffer) => partes.push(d))
    req.on('end', () => {
      const cert = o.mtls ? (req.socket as TLSSocket).getPeerCertificate() : null
      const p: PedidoRecebido = { metodo: req.method!, caminho: req.url!, cabecalhos: req.headers, corpo: Buffer.concat(partes), certificado: cert?.subject?.CN ? String(cert.subject.CN) : null }
      recebidos.push(p)
      const r = atender(p)
      if (r.derrubar) return void req.socket.destroy()
      const responder = () => {
        res.writeHead(r.status ?? 200, r.cabecalhos ?? {})
        res.end(r.corpo ?? '')
      }
      void Promise.resolve(r.segurar).finally(() => setTimeout(responder, r.atraso_ms ?? 0))
    })
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  const porta = (srv.address() as AddressInfo).port
  return {
    recebidos,
    /** Para as opções de rede do cofre: os hosts deste servidor resolvem para cá, com a AC de teste. */
    resolver: (host: string) => (hosts.includes(host) ? { host: '127.0.0.1', porta } : null),
    fechar: () => new Promise<void>((ok) => { srv.closeAllConnections(); srv.close(() => ok()) }),
  }
}

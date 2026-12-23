/**
 * CORS do armazenamento de objetos: que páginas podem usar a URL pré-assinada pelo navegador.
 * A lista é configuração (`HEILD_ORIGENS`, o app; `HEILD_ORIGENS_EXTENSAO`, a extensão publicada em
 * cada loja) e vale igual no bucket do S3 e no servidor local. Nunca `*`.
 */
export interface RegraCors {
  origens: string[]
  metodos: string[]
  cabecalhos: string[]
}

/** Os cabeçalhos que `assinarPut` põe na assinatura e o navegador pede no preflight (`content-length` ele põe sozinho). */
export const CABECALHOS_DO_ENVIO = ['content-type', 'if-none-match', 'x-amz-checksum-sha256', 'x-amz-server-side-encryption', 'x-amz-server-side-encryption-aws-kms-key-id']
export const VALIDADE_PREFLIGHT_S = 600

const ORIGENS_LOCAIS = 'http://localhost:6100,http://127.0.0.1:6100,http://localhost:5173'
const lista = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean)

function conferirOrigemDoApp(origem: string, producao: boolean) {
  const u = URL.canParse(origem) ? new URL(origem) : null
  const local = u?.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
  if (!u || u.origin !== origem || origem.includes('*') || !(u.protocol === 'https:' || (local && !producao))) throw new Error(`Origem inválida em HEILD_ORIGENS: ${origem}. Use https://endereco, sem caminho nem curinga.`)
}

/** O app lê e envia; a extensão só envia. */
export function regrasDeCors(env: NodeJS.ProcessEnv = process.env): RegraCors[] {
  const producao = (env.HEILD_DEMONSTRACAO ?? '1') !== '1'
  if (producao && !env.HEILD_ORIGENS) throw new Error('Defina HEILD_ORIGENS com o endereço do app.')
  const app = lista(env.HEILD_ORIGENS ?? ORIGENS_LOCAIS)
  for (const o of app) conferirOrigemDoApp(o, producao)
  const extensao = lista(env.HEILD_ORIGENS_EXTENSAO)
  for (const o of extensao) if (!/^chrome-extension:\/\/[a-p]{32}$/.test(o)) throw new Error(`Origem inválida em HEILD_ORIGENS_EXTENSAO: ${o}. Use chrome-extension:// e o id de 32 letras.`)
  return [
    { origens: app, metodos: ['GET', 'HEAD', 'PUT'], cabecalhos: CABECALHOS_DO_ENVIO },
    ...(extensao.length ? [{ origens: extensao, metodos: ['PUT'], cabecalhos: CABECALHOS_DO_ENVIO }] : []),
  ]
}

const tags = (nome: string, vs: string[]) => vs.map((v) => `<${nome}>${v.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</${nome}>`).join('')

/** O corpo do PutBucketCors. */
export const corsEmXml = (regras: RegraCors[]) =>
  `<CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${regras.map((r) => `<CORSRule>${tags('AllowedOrigin', r.origens)}${tags('AllowedMethod', r.metodos)}${tags('AllowedHeader', r.cabecalhos)}<MaxAgeSeconds>${VALIDADE_PREFLIGHT_S}</MaxAgeSeconds></CORSRule>`).join('')}</CORSConfiguration>`

/** O inverso, para o servidor local receber a mesma chamada que o S3 recebe. */
export const corsDoXml = (xml: string): RegraCors[] =>
  [...xml.matchAll(/<CORSRule>([\s\S]*?)<\/CORSRule>/g)].map(([, r]) => {
    const ler = (nome: string) => [...r!.matchAll(new RegExp(`<${nome}>([^<]*)</${nome}>`, 'g'))].map((m) => m[1]!)
    return { origens: ler('AllowedOrigin'), metodos: ler('AllowedMethod'), cabecalhos: ler('AllowedHeader') }
  })

/** A regra que aceita a origem, o método e todos os cabeçalhos pedidos (como o S3: a primeira que serve). */
export const regraQueServe = (regras: RegraCors[], origem: string, metodo: string, cabecalhos: string[] = []) =>
  regras.find((r) => r.origens.includes(origem) && r.metodos.includes(metodo) && cabecalhos.every((c) => r.cabecalhos.includes(c)))

import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { chmod, chown, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { TipoDocumentoEsquema } from '../regras.ts'

/**
 * A ponte com o leitor de documentos em Python (`trabalhadores/documentos`). O arquivo é de fora e
 * o Python abre PDF e imagem com biblioteca em C: conta-se com ele ser tomado um dia.
 *
 *  - **Produção** (`leitorRemoto`): um serviço à parte, em outro contêiner, sem segredo no ambiente e
 *    sem rota para o banco. Recebe a URL pré-assinada do arquivo e devolve o JSON.
 *  - **Desenvolvimento e teste** (`leitorPython`): processo filho com outro usuário, sem rede e sem
 *    ver os processos da máquina, onde o sistema permite. Nunca em produção (`ambiente.ts`).
 *
 * Nos dois, o que volta é entrada de fora: passa pelo esquema antes de qualquer uso.
 */
const Data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
/** Por que uma pessoa precisa conferir o lançamento: o arquivo não deixa claro o sinal ou o valor, e o leitor não adivinha. */
export const ConferirEsquema = z.enum(['sem_sinal', 'sinal_contraditorio', 'credito_e_debito', 'mais_de_um_valor', 'outra_moeda', 'saldo_nao_fecha', 'parece_saldo', 'data_incerta', 'leitura_incerta'])
export const LancamentoEsquema = z.object({ data: Data, descricao: z.string().max(600), valor_centavos: z.number().int(), id: z.string().max(200).nullable(), conferir: ConferirEsquema.nullable() })
export const LeituraEsquema = z.object({
  versao: z.literal(1),
  origem_texto: z.enum(['pdf', 'ocr', 'arquivo', 'nenhuma']),
  paginas: z.number().int().min(0).max(100_000),
  paginas_lidas: z.number().int().min(0).max(100_000),
  tipo: TipoDocumentoEsquema.nullable(),
  confianca: z.number().min(0).max(1),
  /** Há folha, holerite ou sinal deles no arquivo, seja qual for o `tipo`: o acesso fecha até alguém do DP dizer que não. */
  pessoal: z.enum(['folha', 'holerite']).nullable(),
  sinal_de_pessoal: z.string().max(40).nullable(),
  /** Qualquer sinal de uma pessoa física ou de relação de trabalho. Não fecha nada à equipe: só impede que o `tipo` valha sozinho para o acesso parcial do cliente. */
  sinal_de_pessoa: z.enum(['cpf', 'lista_de_pessoas', 'vocabulario']).nullable(),
  /** O que do arquivo não foi lido com certeza. Vazio: leu tudo. */
  faltou: z.array(z.enum(['paginas', 'pagina_sem_texto', 'pagina_de_imagem', 'formulario', 'anotacao', 'texto_cortado', 'texto_oculto'])).max(10),
  campos: z.object({
    cnpjs: z.array(z.string().regex(/^[0-9A-Z]{12}\d{2}$/)).max(20),
    cpfs: z.array(z.string().regex(/^\d{11}$/)).max(20),
    competencia: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable(),
    vencimento: Data.nullable(),
    data_emissao: Data.nullable(),
    valor_centavos: z.number().int().nullable(),
    /** Por que uma pessoa precisa conferir o valor do papel. Nulo: ele está provado. */
    valor_conferir: z.enum(['mais_de_um_valor', 'rotulo_generico', 'outra_moeda', 'leitura_incerta']).nullable(),
    codigo_barras: z.string().regex(/^\d{44,48}$/).nullable(),
    numero: z.string().max(60).nullable(),
  }),
  extrato: z
    .object({
      formato: z.enum(['ofx', 'csv', 'pdf']),
      banco: z.string().max(60).nullable(),
      agencia: z.string().max(30).nullable(),
      conta: z.string().max(40).nullable(),
      inicio: Data.nullable(),
      fim: Data.nullable(),
      saldo_final_centavos: z.number().int().nullable(),
      /** Parte da página é imagem: podem faltar lançamentos. */
      parte_em_imagem: z.boolean().default(false),
      /** Nenhum saldo do arquivo diz se é positivo ou negativo: sem isso, a conta negativa parece positiva. */
      saldo_sem_sinal: z.boolean().default(false),
      /** O saldo anterior mais os lançamentos dá o saldo final? Nulo: o arquivo não traz os dois saldos, ou parte dele não foi lida. */
      saldo_confere: z.boolean().nullable().default(null),
      /** Quantas contas o arquivo traz: só a primeira é lida. */
      contas: z.number().int().min(1).default(1),
      lancamentos: z.array(LancamentoEsquema).max(20_000),
      /** Linhas do arquivo que não viraram lançamento, por motivo, com o número das primeiras. */
      /** Lançamentos fora de todo par de saldos: o valor deles ninguém pôde conferir pela conta. */
      sem_conta: z.number().int().min(0).default(0),
      descartadas: z.array(z.object({ motivo: z.enum(['data', 'valor', 'formato', 'saldo', 'resumo', 'futuro', 'outra_conta', 'limite', 'texto', 'pagina']), linhas: z.number().int().min(1), primeiras: z.array(z.number().int().min(1)).max(20) })).max(10),
    })
    .nullable(),
  miniatura: z.boolean(),
  avisos: z.array(z.string().max(200)).max(20),
})
export type Leitura = z.output<typeof LeituraEsquema>

export interface Lido {
  leitura: Leitura
  texto: string
  miniatura: Uint8Array | null
}
export interface Leitor {
  /** Nulo: não há leitor para esse tipo. Lança `LeituraFalhou` quando o arquivo não pôde ser lido. */
  ler(o: PedidoLeitura): Promise<Lido | null>
}
/** Os bytes ou a URL pré-assinada: cada leitor pede o que usa. */
export interface PedidoLeitura {
  tipo_conteudo: string
  nome: string
  bytes(): Promise<Uint8Array | null>
  url(): Promise<string>
}
export class LeituraFalhou extends Error {}
/** O serviço está com outra leitura: não é falha do documento, e a vez dele volta logo. */
export class LeitorOcupado extends Error {}
/** O serviço não respondeu, ou respondeu o que não é sobre o arquivo (erro dele, configuração errada). Também não é falha do documento. */
export class LeitorForaDoAr extends Error {}

const LEGIVEIS = new Set(['application/pdf', 'application/xml', 'application/x-ofx', 'text/csv', 'text/plain', 'image/png', 'image/jpeg', 'image/webp', 'image/tiff'])
export const legivel = (tipo: string) => LEGIVEIS.has(tipo)
const TETO_TEXTO = 5_000_000

const extensao = (nome: string) => path.extname(nome).slice(1).replace(/[^A-Za-z0-9]/g, '')
const FALHAS: Record<string, string> = { com_senha: 'O arquivo está protegido por senha.', nao_leu: 'O arquivo não pôde ser lido.', tempo: 'A leitura passou do tempo.', grande: 'A resposta do leitor passou do tamanho.' }

/** Byte nulo e metade de par: o `jsonb` recusa os dois, e a leitura ficaria pendente para sempre. */
export const limparCaracteres = (t: string) => t.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '\uFFFD')
function limparTudo(v: unknown): unknown {
  if (typeof v === 'string') return limparCaracteres(v)
  if (Array.isArray(v)) return v.map(limparTudo)
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, limparTudo(x)])) : v
}
function conferirLeitura(bruta: unknown): Leitura {
  const r = LeituraEsquema.safeParse(limparTudo(bruta))
  if (!r.success) throw new LeituraFalhou('A resposta do leitor veio fora do formato.')
  return r.data
}
const limparTexto = (t: string) => limparCaracteres(t.slice(0, TETO_TEXTO))
const MINIATURA_MAXIMA = 2_000_000

/** O serviço de leitura (`trabalhadores/documentos/servico.py`). Só a URL do arquivo sai daqui. */
export function leitorRemoto(o: { endereco: string; tempo_ms?: number }): Leitor {
  const Resposta = z.object({ leitura: z.unknown(), texto: z.string(), miniatura: z.string().max(MINIATURA_MAXIMA * 1.4).nullable() })
  return {
    async ler({ url, tipo_conteudo, nome }) {
      if (!legivel(tipo_conteudo)) return null
      // Sem seguir redirecionamento; o que não for resposta do serviço volta para a fila.
      const pedido = JSON.stringify({ url: await url(), tipo: tipo_conteudo, extensao: extensao(nome) })
      const semResposta = (e: unknown): never => {
        if (e instanceof LeituraFalhou) throw e
        throw new LeitorForaDoAr('O serviço de leitura não respondeu.', { cause: e })
      }
      const r = await fetch(`${o.endereco}/v1/ler`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: pedido, signal: AbortSignal.timeout(o.tempo_ms ?? 240_000) }).catch(semResposta)
      if (!r.ok) {
        const { motivo } = ((await r.json().catch(() => null)) ?? {}) as { motivo?: unknown }
        // Só o 422 do serviço é culpa do arquivo. Um 400 ou 404 é endereço ou host mal configurado: vale para todos.
        if (r.status === 422 && typeof motivo === 'string' && Object.hasOwn(FALHAS, motivo)) throw new LeituraFalhou(FALHAS[motivo])
        if (r.status === 503) throw new LeitorOcupado('O serviço de leitura está ocupado.')
        throw new LeitorForaDoAr(`O serviço de leitura respondeu ${r.status}${typeof motivo === 'string' ? ` (${motivo.slice(0, 40)})` : ''}.`)
      }
      const c = Resposta.safeParse(await lerCorpo(r, 20_000_000).catch(semResposta))
      if (!c.success) throw new LeitorForaDoAr('Quem respondeu não é o serviço de leitura.')
      const mini = c.data.miniatura ? Buffer.from(c.data.miniatura, 'base64') : null
      return { leitura: conferirLeitura(c.data.leitura), texto: limparTexto(c.data.texto), miniatura: mini && mini.length <= MINIATURA_MAXIMA ? mini : null }
    },
  }
}
async function lerCorpo(r: Response, maximo: number): Promise<unknown> {
  const partes: Uint8Array[] = []
  let n = 0
  for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) {
    n += p.length
    if (n > maximo) throw new LeituraFalhou(FALHAS.grande)
    partes.push(p)
  }
  try {
    return JSON.parse(Buffer.concat(partes).toString('utf8'))
  } catch {
    throw new LeitorForaDoAr('Quem respondeu não é o serviço de leitura.')
  }
}

export interface Isolamento {
  /** O que vai na frente do comando. */
  prefixo: string[]
  /** Dono da pasta de trabalho, quando o filho roda com outro usuário. */
  uid: number | null
  nome: 'usuario_e_rede' | 'rede' | 'nenhum'
}
const NINGUEM = 65534
const ISOLAMENTOS: Isolamento[] = [
  // Como root: outro usuário, sem rede e com o próprio /proc.
  { nome: 'usuario_e_rede', uid: NINGUEM, prefixo: ['unshare', '--net', '--pid', '--fork', '--mount-proc', '--kill-child', 'setpriv', `--reuid=${NINGUEM}`, `--regid=${NINGUEM}`, '--clear-groups', '--no-new-privs', '--'] },
  // Sem root: espaço de usuário próprio, sem rede e com o próprio /proc.
  { nome: 'rede', uid: null, prefixo: ['unshare', '--user', '--map-root-user', '--net', '--pid', '--fork', '--mount-proc', '--kill-child', '--'] },
  { nome: 'rede', uid: null, prefixo: ['bwrap', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--bind', tmpdir(), tmpdir(), '--unshare-all', '--die-with-parent', '--'] },
]
const escolhidos = new Map<string, Promise<Isolamento>>()
/** O isolamento mais forte que esta máquina aceita e em que o programa se deixa ler, experimentado uma vez. */
export function isolamentoDaMaquina(programa: string): Promise<Isolamento> {
  if (!escolhidos.has(programa)) escolhidos.set(programa, experimentar(programa))
  return escolhidos.get(programa)!
}
async function experimentar(programa: string): Promise<Isolamento> {
  for (const i of ISOLAMENTOS) {
    if (i.uid !== null && process.getuid?.() !== 0) continue
    // Com outro usuário, a pasta do projeto pode estar fechada para ele: aí vale o isolamento seguinte.
    const [cmd, ...args] = [...i.prefixo, 'test', '-r', programa]
    if (await new Promise<boolean>((ok) => spawn(cmd!, args, { stdio: 'ignore', env: { PATH: process.env.PATH } }).once('error', () => ok(false)).once('close', (c) => ok(c === 0)))) return i
  }
  console.warn('[heild] este sistema não isola o leitor de documentos: use só com arquivos seus (em produção, HEILD_LEITOR_URL).')
  return { nome: 'nenhum', prefixo: [], uid: null }
}

export function leitorPython(o: { python: string; programa: string; tempo_ms?: number }): Leitor {
  return {
    async ler({ bytes, tipo_conteudo, nome }) {
      if (!legivel(tipo_conteudo)) return null
      const conteudo = await bytes()
      if (!conteudo) throw new Error('A cópia do arquivo sumiu antes da leitura.')
      // A pasta de fora é daqui: o leitor não a renomeia nem a troca por outra coisa.
      const fora = await realpath(await mkdtemp(path.join(tmpdir(), 'heild-leitor-')))
      const pasta = path.join(fora, 'trabalho')
      try {
        const i = await isolamentoDaMaquina(o.programa)
        await chmod(fora, 0o711)
        await mkdir(pasta, { mode: 0o700 })
        const entrada = path.join(pasta, 'entrada')
        await writeFile(entrada, conteudo, { mode: 0o600 })
        if (i.uid !== null) await Promise.all([pasta, entrada].map((p) => chown(p, i.uid!, i.uid!)))
        const json = await rodarIsolado(i, [o.python, '-I', '-B', o.programa, '--entrada', entrada, '--saida', pasta, '--tipo', tipo_conteudo, '--extensao', extensao(nome)], pasta, o.tempo_ms ?? 120_000)
        let bruta: unknown
        try {
          bruta = JSON.parse(json)
        } catch {
          throw new LeituraFalhou('O leitor não devolveu uma resposta válida.')
        }
        const leitura = conferirLeitura(bruta)
        const texto = limparTexto((await lerDoFilho(path.join(pasta, 'texto.txt'), TETO_TEXTO * 4))?.toString('utf8') ?? '')
        return { leitura, texto, miniatura: leitura.miniatura ? await lerDoFilho(path.join(pasta, 'miniatura.webp'), MINIATURA_MAXIMA) : null }
      } finally {
        await rm(fora, { recursive: true, force: true })
      }
    },
  }
}

/**
 * Um arquivo que o leitor deixou, ou nulo. A pasta é de quem não se confia: sem seguir atalho (ele
 * apontaria para um segredo daqui), sem travar em FIFO, só arquivo comum, com um nome só, até o teto.
 */
export async function lerDoFilho(arquivo: string, teto: number): Promise<Buffer | null> {
  const f = await open(arquivo, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
  if (!f) return null
  try {
    const i = await f.stat()
    if (!i.isFile() || i.nlink !== 1 || i.size > teto) return null
    const b = Buffer.alloc(i.size)
    const { bytesRead } = await f.read(b, 0, i.size, 0)
    return b.subarray(0, bytesRead)
  } finally {
    await f.close()
  }
}

/** Um processo por leitura, dentro do isolamento, com ambiente limpo e teto de tempo e de saída. */
export function rodarIsolado(i: Isolamento, comando: string[], pasta: string, tempo_ms: number): Promise<string> {
  const [cmd, ...args] = [...i.prefixo, ...comando]
  return new Promise((ok, falhou) => {
    // `detached`: grupo próprio, para o teto de tempo derrubar também o Tesseract.
    const p = spawn(cmd!, args, {
      cwd: pasta,
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true,
      // Só o que o Python e o Tesseract precisam; nenhuma variável com segredo passa.
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: pasta, TMPDIR: pasta, OMP_THREAD_LIMIT: '1', ...(process.env.TESSDATA_PREFIX ? { TESSDATA_PREFIX: process.env.TESSDATA_PREFIX } : {}) },
    })
    let saida = ''
    let motivo: string | null = null
    const matar = (m: string) => {
      motivo ??= m
      try {
        process.kill(-p.pid!, 'SIGKILL')
      } catch {
        // Já terminou.
      }
    }
    const relogio = setTimeout(() => matar(FALHAS.tempo!), tempo_ms)
    p.stdout.setEncoding('utf8').on('data', (d: string) => {
      saida += d
      if (saida.length > 10_000_000) matar(FALHAS.grande!)
    })
    p.once('error', (e) => (clearTimeout(relogio), falhou(new Error(`Não consegui iniciar o leitor de documentos: ${(e as NodeJS.ErrnoException).code}`))))
    p.once('close', (codigo) => {
      clearTimeout(relogio)
      if (motivo) return falhou(new LeituraFalhou(motivo))
      if (codigo !== 0) return falhou(new LeituraFalhou(codigo === 3 ? FALHAS.com_senha : FALHAS.nao_leu))
      ok(saida)
    })
  })
}

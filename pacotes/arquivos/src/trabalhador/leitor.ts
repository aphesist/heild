import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { TipoDocumentoEsquema } from '../regras.ts'

/**
 * A ponte com o worker Python (`trabalhadores/documentos/leitor.py`): um processo por documento.
 *
 * O Python não recebe banco, fila, credencial nem rede: só o arquivo numa pasta temporária, com
 * teto de tempo aqui e de memória, CPU e disco lá dentro. O que ele devolve é entrada de fora:
 * passa pelo esquema antes de qualquer uso.
 */
const Data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export const LancamentoEsquema = z.object({ data: Data, descricao: z.string().max(300), valor_centavos: z.number().int(), id: z.string().max(100).nullable() })
export const LeituraEsquema = z.object({
  versao: z.literal(1),
  origem_texto: z.enum(['pdf', 'ocr', 'arquivo', 'nenhuma']),
  paginas: z.number().int().min(0).max(100_000),
  paginas_lidas: z.number().int().min(0).max(100_000),
  tipo: TipoDocumentoEsquema.nullable(),
  confianca: z.number().min(0).max(1),
  campos: z.object({
    cnpjs: z.array(z.string().regex(/^[0-9A-Z]{12}\d{2}$/)).max(20),
    cpfs: z.array(z.string().regex(/^\d{11}$/)).max(20),
    competencia: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable(),
    vencimento: Data.nullable(),
    data_emissao: Data.nullable(),
    valor_centavos: z.number().int().nullable(),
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
      lancamentos: z.array(LancamentoEsquema).max(20_000),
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
  ler(o: { bytes: Uint8Array; tipo_conteudo: string; nome: string }): Promise<Lido | null>
}
export class LeituraFalhou extends Error {}

const LEGIVEIS = new Set(['application/pdf', 'application/xml', 'application/x-ofx', 'text/csv', 'text/plain', 'image/png', 'image/jpeg', 'image/webp', 'image/tiff'])
export const legivel = (tipo: string) => LEGIVEIS.has(tipo)
const TETO_TEXTO = 5_000_000

export function leitorPython(o: { python: string; programa: string; tempo_ms?: number }): Leitor {
  return {
    async ler({ bytes, tipo_conteudo, nome }) {
      if (!legivel(tipo_conteudo)) return null
      const pasta = await mkdtemp(path.join(tmpdir(), 'heild-leitor-'))
      try {
        await writeFile(path.join(pasta, 'entrada'), bytes, { mode: 0o600 })
        const json = await rodar(o.python, ['-I', '-B', o.programa, '--entrada', path.join(pasta, 'entrada'), '--saida', pasta, '--tipo', tipo_conteudo, '--extensao', path.extname(nome).slice(1).replace(/[^A-Za-z0-9]/g, '')], pasta, o.tempo_ms ?? 120_000)
        let bruta: unknown
        try {
          bruta = JSON.parse(json)
        } catch {
          throw new LeituraFalhou('O leitor não devolveu uma resposta válida.')
        }
        const r = LeituraEsquema.safeParse(bruta)
        if (!r.success) throw new LeituraFalhou('A resposta do leitor veio fora do formato.')
        const arquivo = path.join(pasta, 'texto.txt')
        const texto = (await stat(arquivo).catch(() => null)) ? (await readFile(arquivo, 'utf8')).slice(0, TETO_TEXTO).replaceAll('\u0000', '') : ''
        const mini = r.data.miniatura ? await readFile(path.join(pasta, 'miniatura.webp')).catch(() => null) : null
        return { leitura: r.data, texto, miniatura: mini && mini.length <= 2_000_000 ? mini : null }
      } finally {
        await rm(pasta, { recursive: true, force: true })
      }
    },
  }
}

function rodar(python: string, args: string[], pasta: string, tempo_ms: number): Promise<string> {
  return new Promise((ok, falhou) => {
    // `detached`: grupo próprio, para o teto de tempo derrubar também o Tesseract.
    const p = spawn(python, args, {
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
    const relogio = setTimeout(() => matar('A leitura passou do tempo.'), tempo_ms)
    p.stdout.setEncoding('utf8').on('data', (d: string) => {
      saida += d
      if (saida.length > 10_000_000) matar('A resposta do leitor passou do tamanho.')
    })
    p.once('error', (e) => (clearTimeout(relogio), falhou(new Error(`Não consegui iniciar o leitor de documentos: ${(e as NodeJS.ErrnoException).code}`))))
    p.once('close', (codigo) => {
      clearTimeout(relogio)
      if (motivo) return falhou(new LeituraFalhou(motivo))
      if (codigo !== 0) return falhou(new LeituraFalhou(codigo === 3 ? 'O arquivo está protegido por senha.' : 'O arquivo não pôde ser lido.'))
      ok(saida)
    })
  })
}

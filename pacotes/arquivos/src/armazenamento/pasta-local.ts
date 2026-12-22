import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import { link, lstat, mkdir, open, readdir, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { caminhoValido, ErroConector, registrarConector, type ChamadaConector, type ConectorArmazenamento, type ConexaoArmazenamento, type ItemOrigem, type PedidoGravar, type PedidoObter, type PedidoPagina, type RaizConexao } from './contrato.ts'

/**
 * Conector de pasta local: a fonte dos testes e do desenvolvimento, e o molde do agente em Go.
 *
 * Cada escritório só alcança `<base>/<escritorio_id>/`: a `localizacao` da raiz é relativa a essa
 * pasta, e todo caminho é resolvido (sem seguir atalho para fora) antes de qualquer leitura.
 * Não avisa mudança: cada varredura lista a árvore inteira.
 */

const IGNORAR = /^(\.|~\$|thumbs\.db$|desktop\.ini$)|\.(tmp|part|crdownload)$/i
const dentro = (pai: string, filho: string) => filho === pai || filho.startsWith(pai + path.sep)
const ordenar = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
type Info = Awaited<ReturnType<typeof lstat>>

export function conectorPastaLocal(base: string, conexao: ConexaoArmazenamento): ConectorArmazenamento {
  const raizDe = (id: string): RaizConexao => {
    const r = conexao.raizes.find((x) => x.id === id)
    if (!r) throw new ErroConector('RAIZ_DESCONHECIDA', 'A pasta raiz não é desta conexão.')
    return r
  }
  async function pastaDaRaiz(r: RaizConexao): Promise<string> {
    if (!/^[\w-]{1,80}$/.test(conexao.escritorio_id) || !caminhoValido(r.localizacao)) throw new ErroConector('FORA_DA_RAIZ', 'A pasta raiz tem um caminho que não é aceito.')
    const [casa, raiz] = await Promise.all([realpath(path.join(base, conexao.escritorio_id)), realpath(path.join(base, conexao.escritorio_id, r.localizacao))]).catch(() => {
      throw new ErroConector('ORIGEM_INDISPONIVEL', 'A pasta do escritório não está acessível.')
    })
    if (!dentro(casa!, raiz!)) throw new ErroConector('FORA_DA_RAIZ', 'A pasta raiz sai da pasta do escritório.')
    return raiz!
  }
  const conferirCaminho = (c: string) => {
    if (!caminhoValido(c)) throw new ErroConector('FORA_DA_RAIZ', 'Caminho recusado.')
  }
  const vivo = (c: ChamadaConector) => {
    if (c.sinal.aborted) throw new ErroConector('ORIGEM_INDISPONIVEL', 'O prazo da chamada venceu.')
  }
  // O inode com a data de criação sobrevive a mover e renomear, e não se confunde quando o número é reusado.
  const versaoDe = (i: Info) => `${Math.floor(Number(i.mtimeMs))}-${i.size}`
  const item = (raiz_id: string, caminho: string, i: Info): ItemOrigem => ({
    raiz_id, id_externo: `${i.ino}-${Math.floor(Number(i.birthtimeMs))}`, caminho: caminho.normalize('NFC'), tamanho: Number(i.size), modificado_em: i.mtime.toISOString(), tipo_conteudo: null, sha256: null, versao_externa: versaoDe(i),
  })

  /** Todos os arquivos em ordem fixa; com `depois`, pula o que já saiu nas páginas anteriores. */
  async function* arvore(raiz: string, rel: string[], depois: string[] | null): AsyncGenerator<[string, Info]> {
    if (rel.length > 30) return
    const nomes = (await readdir(path.join(raiz, ...rel)).catch(() => [] as string[])).filter((n) => !IGNORAR.test(n)).sort(ordenar)
    for (const n of nomes) {
      const alvo = depois?.[0]
      if (alvo !== undefined && ordenar(n, alvo) < 0) continue
      const i = await lstat(path.join(raiz, ...rel, n)).catch(() => null)
      // Atalho (link simbólico) não é seguido: poderia apontar para fora da raiz.
      if (!i) continue
      if (i.isDirectory()) yield* arvore(raiz, [...rel, n], alvo === n ? depois!.slice(1) : null)
      else if (i.isFile() && !(alvo === n && depois!.length === 1) && caminhoValido([...rel, n].join('/').normalize('NFC'))) yield [[...rel, n].join('/'), i]
    }
  }

  /** O arquivo pelo caminho; se ele mudou de lugar, procura pelo id. */
  async function achar(raiz: string, raiz_id: string, p: { id_externo: string; caminho: string }): Promise<string> {
    const i = await lstat(path.join(raiz, p.caminho)).catch(() => null)
    if (i?.isFile() && item(raiz_id, p.caminho, i).id_externo === p.id_externo) return path.join(raiz, p.caminho)
    for await (const [c, x] of arvore(raiz, [], null)) if (item(raiz_id, c, x).id_externo === p.id_externo) return path.join(raiz, c)
    throw new ErroConector('ARQUIVO_NAO_ENCONTRADO', 'O arquivo não está mais na pasta do escritório.')
  }

  return {
    tipo: 'pasta_local',
    conexao,
    async saude() {
      try {
        for (const r of conexao.raizes) await pastaDaRaiz(r)
        return { disponivel: true, visto_em: new Date().toISOString(), detalhe: null }
      } catch (e) {
        return { disponivel: false, visto_em: null, detalhe: (e as Error).message }
      }
    },
    async listar(p: PedidoPagina, c) {
      const raiz = await pastaDaRaiz(raizDe(p.raiz_id))
      let depois: string[] | null = null
      if (p.cursor) {
        try {
          depois = JSON.parse(Buffer.from(p.cursor, 'base64url').toString('utf8')) as string[]
        } catch {
          throw new ErroConector('CURSOR_VENCIDO', 'O cursor não serve mais.')
        }
      }
      const itens: ItemOrigem[] = []
      let ultimo = ''
      for await (const [caminho, i] of arvore(raiz, [], depois)) {
        vivo(c)
        if (itens.length === p.limite) return { itens, proximo: Buffer.from(JSON.stringify(ultimo.split('/'))).toString('base64url'), cursor_mudancas: null }
        itens.push(item(p.raiz_id, caminho, i))
        ultimo = caminho
      }
      return { itens, proximo: null, cursor_mudancas: null }
    },
    async mudancas() {
      throw new ErroConector('CURSOR_VENCIDO', 'A pasta local não avisa mudança: liste de novo.')
    },
    async obter(p: PedidoObter, c) {
      const r = raizDe(p.raiz_id)
      const raiz = await pastaDaRaiz(r)
      conferirCaminho(p.caminho)
      const arquivo = await achar(raiz, r.id, p)
      if (!dentro(raiz, await realpath(arquivo))) throw new ErroConector('FORA_DA_RAIZ', 'O arquivo sai da pasta raiz.')
      const f = await open(arquivo, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
        throw new ErroConector('SEM_PERMISSAO', 'Sem permissão para ler o arquivo.')
      })
      try {
        const i = await f.stat()
        if (i.size > p.tamanho_maximo) throw new ErroConector('ARQUIVO_GRANDE', 'O arquivo passa do tamanho máximo.')
        const h = createHash('sha256')
        const contar = new Transform({ transform: (b, _e, cb) => (h.update(b as Buffer), cb(null, b)) })
        const corpo = createReadStream('', { fd: f.fd, autoClose: false, end: Math.max(0, i.size - 1) }).pipe(contar)
        const resposta = await fetch(p.destino.url, { method: 'PUT', headers: { ...p.destino.cabecalhos, 'content-length': String(i.size) }, body: i.size ? Readable.toWeb(corpo) : new Uint8Array(), duplex: 'half', signal: c.sinal, redirect: 'error' } as never).catch((causa) => {
          vivo(c)
          throw new ErroConector('TRANSFERENCIA_FALHOU', 'O envio da cópia falhou.', { causa })
        })
        if (!resposta.ok) throw new ErroConector('TRANSFERENCIA_FALHOU', `O armazenamento respondeu ${resposta.status}.`)
        return { tamanho: Number(i.size), sha256: h.digest('hex'), modificado_em: i.mtime.toISOString(), versao_externa: versaoDe(i as unknown as Info) }
      } finally {
        await f.close()
      }
    },
    async gravar(p: PedidoGravar, c) {
      const r = raizDe(p.raiz_id)
      const raiz = await pastaDaRaiz(r)
      conferirCaminho(p.caminho)
      if (!r.gravaveis.some((g) => caminhoValido(g) && p.caminho.startsWith(`${g}/`))) throw new ErroConector('FORA_DA_RAIZ', 'A Heild não grava nessa pasta.')
      const pasta = path.join(raiz, path.dirname(p.caminho))
      await mkdir(pasta, { recursive: true }).catch(() => {
        throw new ErroConector('SEM_PERMISSAO', 'Sem permissão para criar a pasta.')
      })
      if (!dentro(raiz, await realpath(pasta))) throw new ErroConector('FORA_DA_RAIZ', 'A pasta sai da pasta raiz.')
      const temporario = path.join(pasta, `.heild-${randomUUID()}.tmp`)
      try {
        const resposta = await fetch(p.origem.url, { headers: p.origem.cabecalhos, signal: c.sinal, redirect: 'error' }).catch((causa) => {
          vivo(c)
          throw new ErroConector('TRANSFERENCIA_FALHOU', 'A cópia não pôde ser baixada.', { causa })
        })
        if (!resposta.ok || !resposta.body) throw new ErroConector('TRANSFERENCIA_FALHOU', `O armazenamento respondeu ${resposta.status}.`)
        const h = createHash('sha256')
        let n = 0
        const contar = new Transform({
          transform: (b, _e, cb) => {
            n += (b as Buffer).length
            h.update(b as Buffer)
            cb(n > p.tamanho ? new ErroConector('CONTEUDO_DIVERGENTE', 'Veio mais do que o tamanho pedido.') : null, b)
          },
        })
        await pipeline(Readable.fromWeb(resposta.body as never), contar, createWriteStream(temporario, { flags: 'wx' }))
        if (n !== p.tamanho || h.digest('hex') !== p.sha256) throw new ErroConector('CONTEUDO_DIVERGENTE', 'O conteúdo baixado não confere.')
        const ext = path.extname(p.caminho)
        for (let k = 1; k <= 50; k++) {
          const caminho = k === 1 ? p.caminho : `${p.caminho.slice(0, p.caminho.length - ext.length)} (${k})${ext}`
          const destino = path.join(raiz, caminho)
          // `link` falha se o nome existe: nunca sobrescreve, nem numa corrida.
          const criou = await link(temporario, destino).then(() => true, (e: NodeJS.ErrnoException) => {
            if (e.code === 'EEXIST') return false
            throw new ErroConector('SEM_PERMISSAO', 'Sem permissão para gravar na pasta.')
          })
          if (criou) return { item: { ...item(r.id, caminho, await lstat(destino)), sha256: p.sha256 }, situacao: k === 1 ? 'criado' as const : 'com_sufixo' as const }
          if ((await hashDoArquivo(destino, p.tamanho)) === p.sha256) return { item: { ...item(r.id, caminho, await lstat(destino)), sha256: p.sha256 }, situacao: 'ja_existia' as const }
        }
        throw new ErroConector('SEM_PERMISSAO', 'Há arquivos demais com o mesmo nome.')
      } finally {
        await rm(temporario, { force: true })
      }
    },
  }
}

async function hashDoArquivo(arquivo: string, tamanho: number): Promise<string | null> {
  const i = await lstat(arquivo).catch(() => null)
  if (!i?.isFile() || i.size !== tamanho) return null
  const h = createHash('sha256')
  for await (const b of createReadStream(arquivo)) h.update(b as Buffer)
  return h.digest('hex')
}

/** Só existe quando a base é dita (desenvolvimento, testes): na nuvem não há pasta local. */
export const ligarPastaLocal = (base: string) => registrarConector('pasta_local', (c) => conectorPastaLocal(base, c))

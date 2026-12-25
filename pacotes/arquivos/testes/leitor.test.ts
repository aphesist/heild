import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { chmod, cp, link, mkdir, mkdtemp, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { recursosDoAmbiente } from '../src/ambiente.ts'
import { iniciarObjetosLocais, type ObjetosLocais } from '../src/objetos/local.ts'
import { type Isolamento, isolamentoDaMaquina, lerDoFilho, LeitorForaDoAr, LeitorOcupado, leitorPython, leitorRemoto, LeituraFalhou, rodarIsolado, type PedidoLeitura } from '../src/trabalhador/leitor.ts'

/** O leitor abre arquivo de fora: aqui se prova que, tomado, ele não alcança segredo nem rede. */
const raiz = path.resolve(import.meta.dirname, '../../..')
const programa = path.join(raiz, 'trabalhadores/documentos/leitor.py')
let base: string
let objetos: ObjetosLocais
let servico: ChildProcess
let endereco: string
const pedido = (bytes: Uint8Array, tipo_conteudo: string, nome: string): PedidoLeitura => ({
  tipo_conteudo, nome, bytes: async () => bytes,
  url: async () => {
    await objetos.objetos.gravar(`tmp/processamento/esc/${nome}`, bytes, tipo_conteudo)
    return (await objetos.objetos.assinarGet({ chave: `tmp/processamento/esc/${nome}`, validade_s: 300 })).url
  },
})
const exemplo = (n: string) => readFile(path.join(base, 'exemplos', n))

beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'heild-leitor-teste-'))
  await chmod(base, 0o711) // o leitor roda com outro usuário
  execFileSync('python3', [path.join(raiz, 'trabalhadores/documentos/testes/exemplos.py'), path.join(base, 'exemplos')])
  objetos = await iniciarObjetosLocais({ pasta: path.join(base, 'objetos') })
  const [k] = [new URL((await objetos.objetos.assinarGet({ chave: 'tmp/processamento/esc/x', validade_s: 60 })).url)]
  servico = spawn('python3', ['-I', path.join(raiz, 'trabalhadores/documentos/servico.py')], {
    env: { PATH: process.env.PATH, HEILD_LEITOR_PORTA: '0', HEILD_LEITOR_HOSTS: k!.host, HEILD_LEITOR_PERMITE_HTTP: '1' }, stdio: ['ignore', 'pipe', 'inherit'],
  })
  const porta = await new Promise<number>((ok, falhou) => {
    servico.stdout!.once('data', (d: Buffer) => ok(JSON.parse(d.toString()).ouvindo))
    servico.once('close', () => falhou(new Error('o serviço não subiu')))
  })
  endereco = `http://127.0.0.1:${porta}`
})
afterAll(async () => {
  servico?.kill()
  await objetos?.parar()
  await rm(base, { recursive: true, force: true })
})

describe('processo filho isolado (desenvolvimento)', () => {
  it('não vê o ambiente do pai, os outros processos nem a rede; como root, é outro usuário', async () => {
    const i = await isolamentoDaMaquina(programa)
    await provar(i)
  })

  it('com o projeto numa pasta fechada, troca de isolamento e continua lendo', async () => {
    const fechada = path.join(base, 'fechada')
    await cp(path.join(raiz, 'trabalhadores/documentos'), path.join(fechada, 'documentos'), { recursive: true })
    await chmod(fechada, 0o700)
    const copia = path.join(fechada, 'documentos/leitor.py')
    await provar(await isolamentoDaMaquina(copia))
    const l = await leitorPython({ python: 'python3', programa: copia }).ler(pedido(await exemplo('das-10-2026.pdf'), 'application/pdf', 'das.pdf'))
    expect(l!.leitura.tipo).toBe('guia')
  })

  async function provar(i: Isolamento) {
    expect(i.nome).not.toBe('nenhum')
    process.env.HEILD_TESTE_SEGREDO = 'segredo-que-nao-pode-vazar'
    // Um servidor nesta máquina, como o Postgres e a API: o filho não pode falar com ele.
    const s: Server = createServer((_q, r) => void r.end('oi'))
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
    const porta = (s.address() as { port: number }).port
    const sonda = `
import json, os, socket
r = {"env": dict(os.environ), "uid": os.getuid(), "processos": [], "ambientes": "", "rede": None, "fora": None}
for p in os.listdir("/proc"):
    if p.isdigit():
        r["processos"].append(p)
        try: r["ambientes"] += open(f"/proc/{p}/environ").read()
        except OSError: pass
try: r["pai"] = open("/proc/${process.pid}/environ").read()
except OSError: r["pai"] = None
for nome, alvo in (("rede", ("127.0.0.1", ${porta})), ("fora", ("1.1.1.1", 443))):
    try: socket.create_connection(alvo, 2).close(); r[nome] = "ligou"
    except OSError as e: r[nome] = type(e).__name__
print(json.dumps(r))`
    try {
      const r = JSON.parse(await rodarIsolado(i, ['python3', '-I', '-c', sonda], tmpdir(), 20_000))
      expect(JSON.stringify(r)).not.toContain('segredo-que-nao-pode-vazar')
      expect(Object.keys(r.env).filter((k) => /HEILD|SEGREDO|TOKEN|KEY|PG|AWS/i.test(k))).toEqual([])
      expect(r.pai).toBeNull()
      expect(r.processos.length).toBeLessThanOrEqual(2)
      expect([r.rede, r.fora]).not.toContain('ligou')
      if (i.nome === 'usuario_e_rede') expect(r.uid).not.toBe(0)
    } finally {
      delete process.env.HEILD_TESTE_SEGREDO
      await new Promise((ok) => s.close(ok))
    }
  }

  it('lê normalmente dentro do isolamento', async () => {
    const r = await leitorPython({ python: 'python3', programa }).ler(pedido(await exemplo('das-10-2026.pdf'), 'application/pdf', 'das-10-2026.pdf'))
    expect(r!.leitura.tipo).toBe('guia')
    expect(r!.miniatura!.length).toBeGreaterThan(100)
  })
})

describe('leitor tomado: o que ele deixa na pasta é de fora', () => {
  const RESPOSTA = JSON.stringify({ versao: 1, origem_texto: 'arquivo', paginas: 1, paginas_lidas: 1, tipo: null, confianca: 0, pessoal: null, sinal_de_pessoal: null, sinal_de_pessoa: null, faltou: [], campos: { cnpjs: [], cpfs: [], competencia: null, vencimento: null, data_emissao: null, valor_centavos: null, valor_conferir: null, codigo_barras: null, numero: null }, extrato: null, miniatura: true, avisos: [] })
  /** Um programa no lugar do leitor: faz o que quiser com a pasta e responde certo. */
  async function atacante(corpo: string) {
    const p = path.join(await mkdtemp(path.join(base, 'atacante-')), 'leitor.py')
    await writeFile(p, `import os, sys\nsaida = sys.argv[sys.argv.index("--saida") + 1]\nos.chdir(saida)\nsegredo = ${JSON.stringify(path.join(base, 'segredo.txt'))}\n${corpo}\nprint(${JSON.stringify(RESPOSTA)})\n`)
    await chmod(path.dirname(p), 0o755)
    return leitorPython({ python: 'python3', programa: p, tempo_ms: 20_000 })
  }
  const PDF = pedido(Buffer.from('%PDF-1.4'), 'application/pdf', 'x.pdf')

  it('atalho, FIFO, pasta, dois nomes e arquivo gigante não são lidos', async () => {
    process.env.HEILD_TESTE_SEGREDO = 'segredo-que-nao-pode-vazar'
    await writeFile(path.join(base, 'segredo.txt'), 'segredo-que-nao-pode-vazar', { mode: 0o600 })
    const antes = (await readdir(tmpdir())).filter((x) => x.startsWith('heild-leitor-') && !x.startsWith('heild-leitor-teste-'))
    try {
      for (const [nome, corpo] of Object.entries({
        'ambiente do worker': 'for n in ("texto.txt", "miniatura.webp"): os.symlink("/proc/self/environ", n)',
        'segredo do disco': 'for n in ("texto.txt", "miniatura.webp"): os.symlink(segredo, n)',
        fifo: 'for n in ("texto.txt", "miniatura.webp"): os.mkfifo(n)',
        pasta: 'for n in ("texto.txt", "miniatura.webp"): os.mkdir(n)',
        'dois nomes': 'open("a", "w").write("x"); [os.link("a", n) for n in ("texto.txt", "miniatura.webp")]',
        gigante: 'for n in ("texto.txt", "miniatura.webp"): open(n, "w").truncate(1 << 40)',
      })) {
        const r = await (await atacante(corpo)).ler(PDF)
        expect([r!.texto, r!.miniatura], nome).toEqual(['', null])
      }
      // Trocar a pasta de trabalho inteira por um atalho: a de fora não é dele.
      const troca = await (await atacante('try:\n  os.rename(saida, saida + "2"); os.symlink("/proc/self", saida)\nexcept OSError: open("texto.txt", "w").write("nao trocou")')).ler(PDF)
      expect(troca!.texto).not.toContain('segredo')
      if (process.getuid?.() === 0) expect(troca!.texto).toBe('nao trocou')
      // O caminho bom continua, sem byte nulo nem metade de par.
      const bom = await (await atacante('open("texto.txt", "wb").write(b"ol\\xc3\\xa1\\x00 mundo \\xed\\xa0\\x80")')).ler(PDF)
      expect(bom!.texto).toMatch(/^olá mundo \uFFFD+$/)
    } finally {
      delete process.env.HEILD_TESTE_SEGREDO
    }
    expect((await readdir(tmpdir())).filter((x) => x.startsWith('heild-leitor-') && !x.startsWith('heild-leitor-teste-') && !antes.includes(x))).toEqual([])
  })

  it('a leitura do arquivo do filho, uma regra por vez', async () => {
    const d = path.join(base, 'filho')
    await mkdir(d)
    const em = (n: string) => path.join(d, n)
    await writeFile(em('bom'), 'texto')
    await writeFile(em('alvo'), 'segredo')
    await symlink(em('alvo'), em('atalho'))
    await link(em('alvo'), em('outro-nome'))
    await mkdir(em('pasta'))
    execFileSync('mkfifo', [em('fifo')])
    await writeFile(em('grande'), '')
    await truncate(em('grande'), 101)
    expect((await lerDoFilho(em('bom'), 100))!.toString()).toBe('texto')
    for (const n of ['atalho', 'outro-nome', 'alvo', 'pasta', 'fifo', 'grande', 'nao-existe']) expect(await lerDoFilho(em(n), 100), n).toBeNull()
  })
})

describe('serviço de leitura (produção)', () => {
  it('ocupado e fora do ar são diferentes de arquivo ruim: a leitura volta à fila sem gastar tentativa', async () => {
    let status = 503
    let corpo = '{"motivo":"ocupado"}'
    const s = createServer((_q, r) => void r.writeHead(status, { 'content-type': 'application/json' }).end(corpo))
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
    const l = leitorRemoto({ endereco: `http://127.0.0.1:${(s.address() as { port: number }).port}` })
    const p = pedido(Buffer.from('%PDF-1.4'), 'application/pdf', 'x.pdf')
    await expect(l.ler(p)).rejects.toBeInstanceOf(LeitorOcupado)
    for (status of [500, 502, 504]) await expect(l.ler(p), String(status)).rejects.toBeInstanceOf(LeitorForaDoAr)
    // Só 422 fala do arquivo: 400 é host fora da lista, 404 é endereço errado, e nenhum deles é culpa dele.
    for (status of [400, 401, 404, 413]) await expect(l.ler(p), String(status)).rejects.toBeInstanceOf(LeitorForaDoAr)
    // 422 sem motivo conhecido é um proxy no meio; 200 que não é do serviço também.
    status = 422
    await expect(l.ler(p)).rejects.toBeInstanceOf(LeitorForaDoAr)
    corpo = '{"motivo":"com_senha"}'
    await expect(l.ler(p)).rejects.toBeInstanceOf(LeituraFalhou)
    status = 200
    for (corpo of ['<html>manutenção</html>', '{"ok":true}', 'null']) await expect(l.ler(p), corpo).rejects.toBeInstanceOf(LeitorForaDoAr)
    // Ninguém na porta, e a conexão que cai no meio da resposta.
    s.closeAllConnections()
    await new Promise((ok) => s.close(ok))
    await expect(l.ler(p)).rejects.toBeInstanceOf(LeitorForaDoAr)
    const corta = createServer((_q, r) => {
      r.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' })
      r.write('{"leitura":')
      setTimeout(() => r.destroy(), 50)
    })
    await new Promise<void>((ok) => corta.listen(0, '127.0.0.1', ok))
    await expect(leitorRemoto({ endereco: `http://127.0.0.1:${(corta.address() as { port: number }).port}` }).ler(p)).rejects.toBeInstanceOf(LeitorForaDoAr)
    await new Promise((ok) => corta.close(ok))
  })

  it('recebe só a URL do arquivo e devolve o mesmo que o processo filho', async () => {
    const p = pedido(await exemplo('das-10-2026.pdf'), 'application/pdf', 'das-10-2026.pdf')
    const [a, b] = [await leitorRemoto({ endereco }).ler({ ...p, bytes: () => Promise.reject(new Error('o serviço não recebe os bytes daqui')) }), await leitorPython({ python: 'python3', programa }).ler(p)]
    expect(a).toEqual(b)
  })

  it('arquivo ruim é LeituraFalhou; arquivo que não chegou volta para a fila', async () => {
    const l = leitorRemoto({ endereco })
    await expect(l.ler(pedido(Buffer.from('%PDF-1.4 lixo'), 'application/pdf', 'lixo.pdf'))).rejects.toBeInstanceOf(LeituraFalhou)
    const sumido = { ...pedido(Buffer.from(''), 'application/pdf', 'x.pdf'), url: async () => (await objetos.objetos.assinarGet({ chave: 'tmp/processamento/esc/nao-existe', validade_s: 60 })).url }
    const e = await l.ler(sumido).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(Error)
    expect(e).not.toBeInstanceOf(LeituraFalhou)
  })

  it('não busca endereço fora da lista de hosts, nem outro esquema, nem com credencial na URL', async () => {
    const pedir = async (url: unknown) => (await fetch(`${endereco}/v1/ler`, { method: 'POST', body: JSON.stringify({ url, tipo: 'application/pdf', extensao: 'pdf' }) })).status
    for (const u of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:54329/', 'file:///etc/passwd', 'gopher://x/', `http://a:b@${new URL((await objetos.objetos.assinarGet({ chave: 'tmp/processamento/esc/x', validade_s: 60 })).url).host}/x`, 'x', 5, null]) expect(await pedir(u), String(u)).toBe(400)
    expect((await fetch(`${endereco}/v1/ler`, { method: 'POST', body: 'x'.repeat(20_000) })).status).toBe(413)
    expect((await fetch(`${endereco}/saude`)).status).toBe(200)
  })
})

describe('configuração de produção', () => {
  const ok = { HEILD_DEMONSTRACAO: '0', HEILD_OBJETOS: 's3', HEILD_OBJETOS_BUCKET: 'b', HEILD_EMAIL: 'ses', HEILD_EMAIL_REMETENTE: 'a@exemplo.test', HEILD_SEGREDO_LINKS: 'x'.repeat(48), HEILD_URL_APP: 'https://app.exemplo.test', HEILD_LEITOR_URL: 'http://leitor.interno:8791' }
  it('sobe completa; sem o endereço https do app ou sem o serviço de leitura, não liga os documentos', () => {
    expect(() => recursosDoAmbiente(ok)).not.toThrow()
    for (const [k, v] of [['HEILD_URL_APP', undefined], ['HEILD_URL_APP', 'http://app.exemplo.test'], ['HEILD_URL_APP', 'app.exemplo.test'], ['HEILD_LEITOR_URL', undefined]] as const) expect(() => recursosDoAmbiente({ ...ok, [k]: v }), `${k}=${v}`).toThrow(k)
  })
})

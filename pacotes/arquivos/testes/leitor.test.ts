import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { chmod, cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { recursosDoAmbiente } from '../src/ambiente.ts'
import { iniciarObjetosLocais, type ObjetosLocais } from '../src/objetos/local.ts'
import { type Isolamento, isolamentoDaMaquina, leitorPython, leitorRemoto, LeituraFalhou, rodarIsolado, type PedidoLeitura } from '../src/trabalhador/leitor.ts'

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

describe('serviço de leitura (produção)', () => {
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

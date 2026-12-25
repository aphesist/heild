import { createHash, randomInt } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { FornecedorDemonstracao, criarProcessos, type Processos } from '@heild/processos'
import { emailLocal, extensaoArquivos, iniciarObjetosLocais, leitorPython, ligarPastaLocal, type Leitor, type ObjetosLocais, type Recursos } from '@heild/arquivos'
import { criarApp } from '../src/app.ts'
import { config } from '../src/config.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { desligarProcessos, ligarProcessos } from '../src/b2.ts'
import { entrar, ferramenta } from './ajuda.ts'

/** A E2 inteira numa máquina: objetos locais, pasta do escritório, caixa de saída, worker com o leitor Python e a API. */
export interface Mundo {
  app: FastifyInstance
  api: Processos
  worker: Processos
  objetos: ObjetosLocais
  recursos: Recursos
  email: ReturnType<typeof emailLocal>
  /** A pasta que faz de armazenamento do escritório. */
  pasta: string
  exemplos: string
  parar(): Promise<void>
}

const raiz = path.resolve(import.meta.dirname, '../..')
/** `leitor`: o que fica no lugar do leitor de verdade, para segurar ou derrubar a leitura. */
export async function montarMundo(o: { leitor?: (deVerdade: Leitor) => Leitor } = {}): Promise<Mundo> {
  const base = await mkdtemp(path.join(tmpdir(), 'heild-e2-'))
  const pasta = path.join(base, 'escritorios')
  const exemplos = path.join(base, 'exemplos')
  await mkdir(pasta)
  execFileSync('python3', [path.join(raiz, 'trabalhadores/documentos/testes/exemplos.py'), exemplos])
  const objetos = await iniciarObjetosLocais({ pasta: path.join(base, 'objetos') })
  const email = emailLocal(path.join(base, 'caixa'))
  ligarPastaLocal(pasta)
  const deVerdade = leitorPython({ python: 'python3', programa: path.join(raiz, 'trabalhadores/documentos/leitor.py') })
  const recursos: Recursos = { objetos: objetos.objetos, email, leitor: o.leitor?.(deVerdade) ?? deVerdade, url_app: 'http://app.local' }
  const worker = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), extensoes: [extensaoArquivos(recursos, { relogio: false })], filas: { esperaInicialSegundos: 1 } })
  await worker.iniciarWorkers({ intervalo: 0.5 })
  const api = await ligarProcessos(sqlApi(), undefined, { recursos, espera_ms: 10_000 })
  const app = criarApp({ logs: false, processos: api })
  return {
    app, api, worker, objetos, recursos, email, pasta, exemplos,
    async parar() {
      await app.close()
      await desligarProcessos(api)
      await worker.parar()
      await objetos.parar()
      await rm(base, { recursive: true, force: true })
    },
  }
}

export async function esperar<T>(ler: () => Promise<T>, ok: (v: T) => boolean, ms = 40_000): Promise<T> {
  const fim = Date.now() + ms
  let v = await ler()
  while (!ok(v)) {
    if (Date.now() > fim) throw new Error(`Tempo esgotado. Último valor: ${JSON.stringify(v)?.slice(0, 1500)}`)
    await new Promise((r) => setTimeout(r, 100))
    v = await ler()
  }
  return v
}

export const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
export const TIPOS: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', ofx: 'application/x-ofx', csv: 'text/csv', xml: 'application/xml', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }

/** Pede a URL, manda os bytes direto ao armazenamento e devolve o id do envio. */
export async function enviar(m: Mundo, token: string, nome: string, o: { cliente_id?: string; bytes?: Uint8Array; integrante?: string } = {}) {
  const bytes = o.bytes ?? (await readFile(path.join(m.exemplos, nome)))
  const tipo = TIPOS[nome.split('.').pop()!]!
  const p = await ferramenta(m.app, token, 'documento.preparar_envio', { nome_arquivo: nome, tipo_conteudo: tipo, tamanho_bytes: bytes.length, sha256: sha(bytes), ...(o.cliente_id ? { cliente_id: o.cliente_id } : {}) }, { chave: null, integrante: o.integrante })
  if (p.status !== 200) throw new Error(`preparar_envio: ${p.status} ${JSON.stringify(p.corpo)}`)
  const { 'content-length': _n, ...cabecalhos } = p.corpo.dados.cabecalhos
  void _n
  const r = await fetch(p.corpo.dados.url, { method: 'PUT', headers: cabecalhos, body: bytes as BodyInit })
  if (r.status !== 200) throw new Error(`PUT: ${r.status} ${await r.text()}`)
  return { envio_id: p.corpo.dados.envio_id as string, bytes, url: p.corpo.dados.url as string }
}

/** Convida e aceita pelo e-mail que chegou na caixa de saída: devolve a sessão da pessoa do cliente. */
export async function convidarEAceitar(m: Mundo, equipe: string, e: { cliente_id: string; nome: string; email: string; papel: string; servico?: string; areas?: string[] }) {
  const c = await ferramenta(m.app, equipe, 'conta_cliente.convidar', e)
  if (c.status !== 200) throw new Error(`convidar: ${c.status} ${JSON.stringify(c.corpo)}`)
  const token = await tokenDoConvite(m, e.email)
  const a = await m.app.inject({ method: 'POST', url: '/v1/app-cliente/convite/aceitar', payload: { token, senha: 'senha-de-teste-1' } })
  if (a.statusCode !== 200) throw new Error(`aceitar: ${a.statusCode} ${a.body}`)
  return { token: a.json().dados.token as string, login_id: c.corpo.dados.login_id as string, convite: token }
}
export async function tokenDoConvite(m: Mundo, para: string, n = 1): Promise<string> {
  const cs = await esperar(async () => (await m.email.caixa()).filter((x) => x.para === para && x.texto.includes('/convite#')), (l) => l.length >= n)
  return /\/convite#([\w-]+)/.exec(cs.at(-1)!.texto)![1]!
}
/** O que a tela mostra do lote a este login, no formato que `pagamento_lote.aprovar` pede. */
export async function lerLote(m: Mundo, token: string, lote_id: string, tirar: string[] = []) {
  const t = (await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${token}` } })).json().tabelas as Record<string, Record<string, any>[]>
  const l = t.bpo_lote!.find((x) => x.id === lote_id)!
  const removidos = [...l.removidos, ...tirar] as string[]
  const contas = (l.conta_ids as string[]).filter((id) => !removidos.includes(id)).map((id) => t.bpo_conta!.find((x) => x.id === id)!)
  return { lote_id, total_centavos: contas.reduce((s, c) => s + Math.round(c.valor * 100), 0), contas: contas.map((c) => ({ conta_id: c.id as string, versao_linha: Number(c.versao_linha) })), removidos }
}
/** Um PDF com estas linhas em cada página; `null` é uma página digitalizada em que não se lê nada. */
export const pdfCom = (...paginas: (string[] | null)[]): Buffer =>
  execFileSync('python3', ['-c', 'import json, sys; sys.path.insert(0, sys.argv[1]); import exemplos as ex; sys.stdout.buffer.write(ex.pdf_em_paginas(json.load(sys.stdin)))', path.join(raiz, 'trabalhadores/documentos/testes')], { input: JSON.stringify(paginas), maxBuffer: 64 * 1024 * 1024 })
const PAPEIS: Record<string, string[]> = {
  guia: ['DOCUMENTO DE ARRECADACAO DE RECEITAS FEDERAIS', 'DARF', 'Data de vencimento 20/11/2026', 'Valor total 100,00'],
  contrato: ['CONTRATO SOCIAL', 'Clausula primeira: a sociedade tem sede em Sao Paulo'],
}
/** Um texto que não se repete, só de letras que ninguém lê como algarismo: um em cada 1.400 uuids tem onze algarismos que passam por CPF, e o leitor manda o papel para a triagem. */
export const unico = () => Array.from({ length: 16 }, () => 'hjkvwxy'[randomInt(7)]).join('')
/** Um papel que o leitor reconhece como o tipo dito, único a cada chamada. Dos outros tipos, `undefined`. */
export const papelDe = (tipo: unknown): Buffer | undefined => (PAPEIS[String(tipo)] ? pdfCom([...PAPEIS[String(tipo)]!, `Ref ${unico()}`]) : undefined)
export { entrar, ferramenta }

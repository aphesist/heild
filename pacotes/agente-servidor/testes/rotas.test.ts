import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, entrar, ferramenta } from '../../../servidor/test/ajuda.ts'
import { fecharConexoes } from '../../../servidor/src/banco/pg.ts'
import { pastas, REPASSE } from './apoio/repasse.ts'

// As rotas do agente sem o programa: o que alguém sem a chave, de outro escritório ou já
// revogado consegue fazer. Tem de ser nada.
const ESC = 'esc-andrade'
let app: FastifyInstance
let admin: string
let vizinho: string

interface Maquina {
  id: string
  privada: KeyObject
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
function token(m: Maquina, o: { escritorio?: string; privada?: KeyObject; dura?: number; ha?: number; publico?: string } = {}) {
  const iat = Math.floor(Date.now() / 1000) - (o.ha ?? 0)
  const corpo = `${b64(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' }))}.${b64(JSON.stringify({ iss: m.id, sub: m.id, esc: o.escritorio ?? ESC, aud: o.publico ?? 'heild-agentes', iat, exp: iat + (o.dura ?? 600) }))}`
  return `${corpo}.${b64(sign(null, Buffer.from(corpo), o.privada ?? m.privada))}`
}

async function vincular(nome: string, o: { codigo?: string; provaCom?: KeyObject } = {}) {
  const par = generateKeyPairSync('ed25519')
  const chave_publica = par.publicKey.export({ format: 'jwk' }).x!
  const codigo = o.codigo ?? ((await ferramenta(app, admin, 'agente.gerar_codigo', { nome })).corpo.dados.codigo as string)
  const prova = b64(sign(null, Buffer.from(`heild-vinculo:${codigo.replace('-', '')}:${chave_publica}`), o.provaCom ?? par.privateKey))
  const r = await app.inject({ method: 'POST', url: '/v1/agentes/vinculo', payload: { codigo, chave_publica, prova, nome_dispositivo: nome, sistema: 'linux', arquitetura: 'amd64', versao_agente: '1.0.0' } })
  return { status: r.statusCode, corpo: r.json(), codigo, maquina: { id: r.json().dados?.dispositivo_id as string, privada: par.privateKey } }
}

const chamar = async (t: string | null, url: string, payload?: Record<string, unknown>) => {
  const r = await app.inject({ method: payload ? 'POST' : 'GET', url, payload, headers: t ? { authorization: `Bearer ${t}` } : {} })
  return { status: r.statusCode, corpo: r.body ? r.json() : null }
}

const lote = (raiz_id: string, chave: string, extra: Record<string, unknown> = {}) => ({ raiz_id, itens: [{ tipo: 'arquivo', chave, tamanho: 1, modificado_em: '2026-01-02T03:04:05.000Z', ...extra }] })
const arquivos = async (id: string) => (await banco()`select caminho from agente_arquivo where dispositivo_id = ${id} and removido_em is null order by caminho`).map((a) => a.caminho)

let a: Maquina
let b: Maquina
let raiz: string

beforeAll(async () => {
  app = api()
  await app.ready()
  admin = await entrar(app, { escritorio_id: ESC, papel: 'administrador' })
  vizinho = await entrar(app, { escritorio_id: 'esc-horizonte', papel: 'administrador' })
  a = (await vincular('Máquina A')).maquina
  b = (await vincular('Máquina B')).maquina
  const r = await ferramenta(app, admin, REPASSE, { dispositivo_id: a.id, raizes: pastas(['/srv/contabilidade']) })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  const [d] = await banco()`select raizes from dispositivo_agente where id = ${a.id}`
  raiz = (d.raizes as { id: string }[])[0].id
})

afterAll(async () => {
  await app.close()
  await fecharConexoes()
})

describe('rotas do agente', () => {
  it('o código não vale sem a prova da chave, e prova errada não o gasta', async () => {
    const outra = generateKeyPairSync('ed25519').privateKey
    const ruim = await vincular('Máquina C', { provaCom: outra })
    expect(ruim.corpo.codigo).toBe('PROVA_INVALIDA')
    expect((await vincular('Máquina C', { codigo: ruim.codigo })).status).toBe(200)
    expect((await vincular('Máquina D', { codigo: ruim.codigo })).corpo.codigo).toBe('CODIGO_INVALIDO')
    expect((await vincular('Máquina D', { codigo: 'AAAA-AAAA' })).corpo.codigo).toBe('CODIGO_INVALIDO')
  })

  it('só o token assinado pela própria máquina, curto e do escritório dela', async () => {
    const url = '/v1/agentes/comandos?espera=0'
    expect((await chamar(token(a), url)).status).toBe(200)
    for (const [nome, t] of [
      ['sem token', null],
      ['lixo', 'x.y.z'],
      ['chave de outra máquina', token(a, { privada: b.privada })],
      ['outro escritório', token(a, { escritorio: 'esc-horizonte' })],
      ['validade longa', token(a, { dura: 3600 })],
      ['vencido', token(a, { ha: 2000 })],
      ['outro destinatário', token(a, { publico: 'authenticated' })],
      ['token de pessoa', admin],
    ] as const) {
      const r = await chamar(t, url)
      expect(r.status, nome).toBe(401)
      expect(r.corpo.codigo, nome).toBe('TOKEN_INVALIDO')
    }
    // E o token do dispositivo não abre nada das pessoas.
    expect((await ferramenta(app, token(a), 'agente.saude', {}, { chave: null })).status).toBe(401)
  })

  it('cada máquina só mexe no próprio índice e nas próprias raízes', async () => {
    expect((await chamar(token(a), '/v1/agentes/indice', lote(raiz, 'a.pdf'))).corpo.dados).toMatchObject({ aceitos: 1 })
    // B usa o id da raiz de A: não é raiz dela, nada entra e nada de A muda.
    expect((await chamar(token(b), '/v1/agentes/indice', lote(raiz, 'a.pdf', { tipo: 'removido' }))).status).toBe(200)
    expect((await chamar(token(b), '/v1/agentes/indice', lote(raiz, 'b.pdf'))).status).toBe(200)
    expect(await arquivos(a.id)).toEqual(['a.pdf'])
    expect(await arquivos(b.id)).toEqual([])
  })

  it('recusa caminho que sai da raiz e campo que não existe', async () => {
    for (const chave of ['../x', 'a/../../x', '/etc/passwd', 'a//b', 'a/./b', 'a\u0000b']) {
      const r = await chamar(token(a), '/v1/agentes/indice', lote(raiz, chave))
      expect(r.status, chave).toBe(400)
    }
    expect((await chamar(token(a), '/v1/agentes/indice', { ...lote(raiz, 'ok.pdf'), escritorio_id: 'esc-horizonte' })).status).toBe(400)
    expect((await chamar(token(a), '/v1/agentes/atualizacao/estavel/..%2F..%2Fetc%2Fpasswd')).status).toBe(404)
    expect(await arquivos(a.id)).toEqual(['a.pdf'])
  })

  it('o escritório vizinho não vê, não revoga e não muda', async () => {
    const s = await ferramenta(app, vizinho, 'agente.saude', {}, { chave: null })
    expect(s.corpo.dados.linhas).toEqual([])
    for (const [nome, entrada] of [
      ['agente.revogar', { dispositivo_id: a.id }],
      [REPASSE, { dispositivo_id: a.id, raizes: pastas(['/srv/outra']) }],
    ] as const) {
      const r = await ferramenta(app, vizinho, nome, entrada)
      expect([r.status, r.corpo.codigo], nome).toEqual([422, 'NAO_ENCONTRADO'])
    }
    expect((await chamar(token(a), '/v1/agentes/comandos?espera=0')).status).toBe(200)
  })

  it('só o Administrador mexe nas pastas, e o canal de atualização vem do código', async () => {
    const colaborador = await entrar(app, { escritorio_id: ESC, papel: 'colaborador' })
    expect((await ferramenta(app, colaborador, REPASSE, { dispositivo_id: a.id, raizes: [] })).status).toBe(403)
    const piloto = await ferramenta(app, admin, 'agente.gerar_codigo', { nome: 'Máquina piloto', canal_atualizacao: 'piloto' })
    const v = await vincular('Máquina piloto', { codigo: piloto.corpo.dados.codigo as string })
    const [d] = await banco()`select canal_atualizacao from dispositivo_agente where id = ${v.maquina.id}`
    expect(d.canal_atualizacao).toBe('piloto')
  })

  it('revogado, nenhuma rota aceita mais', async () => {
    expect((await ferramenta(app, admin, 'agente.revogar', { dispositivo_id: a.id })).status).toBe(200)
    for (const [url, corpo] of [
      ['/v1/agentes/comandos?espera=0'],
      ['/v1/agentes/indice', lote(raiz, 'depois.pdf')],
      ['/v1/agentes/saude', { versao_agente: '1.0.0', arquivos: 0, bytes: 0, fila_envio: 0, pastas: [], erros: [] }],
      ['/v1/agentes/comandos/qualquer/resultado', { ok: true }],
      ['/v1/agentes/atualizacao?versao=1.0.0'],
    ] as const) {
      const r = await chamar(token(a), url, corpo)
      expect(r.status, url).toBe(403)
      expect(r.corpo.codigo).toBe('DISPOSITIVO_REVOGADO')
    }
    // Quem não tem a chave não descobre que foi revogado.
    expect((await chamar(token(a, { privada: b.privada }), '/v1/agentes/comandos?espera=0')).status).toBe(401)
  })
})

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, entrar, ferramenta } from '../../../servidor/test/ajuda.ts'
import { fecharConexoes, sqlApi } from '../../../servidor/src/banco/pg.ts'
import { portasDoAgente } from '../../../servidor/src/agente.ts'
import { Canais } from '../src/canal.ts'
import { FECHAR_REVOGADO } from '../src/protocolo.ts'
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
  publica: string
  selo: string
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')

interface Falsos {
  escritorio?: string
  privada?: KeyObject
  publica?: string
  selo?: string
  ha?: number
  nonce?: string
  metodo?: string
  url?: string
  corpo?: string
}

/** O cabeçalho que o agente montaria para este pedido (com o que cada teste quer falsificar). */
function assinar(m: Maquina, metodo: string, url: string, corpo: string, o: Falsos = {}) {
  const esc = o.escritorio ?? ESC
  const ms = Date.now() - (o.ha ?? 0)
  const n = o.nonce ?? randomBytes(16).toString('base64url')
  const texto = ['heild-pedido-v1', o.metodo ?? metodo, o.url ?? url, createHash('sha256').update(o.corpo ?? corpo).digest('hex'), String(ms), n, esc, m.id].join('\n')
  const sig = b64(sign(null, Buffer.from(texto), o.privada ?? m.privada))
  return `Heild-Agente esc=${b64(esc)},id=${b64(m.id)},pk=${o.publica ?? m.publica},selo=${o.selo ?? m.selo},ts=${ms},n=${n},sig=${sig}`
}

async function vincular(nome: string, o: { codigo?: string; provaCom?: KeyObject } = {}) {
  const par = generateKeyPairSync('ed25519')
  const chave_publica = par.publicKey.export({ format: 'jwk' }).x!
  const codigo = o.codigo ?? ((await ferramenta(app, admin, 'agente.gerar_codigo', { nome })).corpo.dados.codigo as string)
  const prova = b64(sign(null, Buffer.from(`heild-vinculo:${codigo.replace('-', '')}:${chave_publica}`), o.provaCom ?? par.privateKey))
  const r = await app.inject({ method: 'POST', url: '/v1/agentes/vinculo', payload: { codigo, chave_publica, prova, nome_dispositivo: nome, sistema: 'linux', arquitetura: 'amd64', versao_agente: '1.0.0' } })
  const d = r.json().dados as { dispositivo_id: string; selo: string; canal_atualizacao: string } | undefined
  return { status: r.statusCode, corpo: r.json(), codigo, maquina: { id: d?.dispositivo_id as string, privada: par.privateKey, publica: chave_publica, selo: d?.selo as string } }
}

/** `quem`: a máquina (com falsificações), um cabeçalho pronto ou ninguém. */
const chamar = async (quem: Maquina | string | null, url: string, payload?: Record<string, unknown>, o: Falsos = {}) => {
  const metodo = payload ? 'POST' : 'GET'
  const corpo = payload ? JSON.stringify(payload) : ''
  const autorizacao = quem === null ? null : typeof quem === 'string' ? quem : assinar(quem, metodo, url, corpo, o)
  const r = await app.inject({ method: metodo, url, ...(payload ? { payload: corpo } : {}), headers: { ...(autorizacao ? { authorization: autorizacao } : {}), ...(payload ? { 'content-type': 'application/json' } : {}) } })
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

  it('só o pedido assinado pela própria máquina, para aquele pedido, na hora e uma vez', async () => {
    const url = '/v1/agentes/comandos?espera=0'
    expect((await chamar(a, url)).status).toBe(200)
    for (const [nome, quem, falso] of [
      ['sem credencial', null, {}],
      ['lixo', 'Heild-Agente x', {}],
      ['token de pessoa', `Bearer ${admin}`, {}],
      ['chave de outra máquina', a, { privada: b.privada }],
      ['chave pública trocada', a, { privada: b.privada, publica: b.publica }],
      ['selo de outra máquina', a, { selo: b.selo }],
      ['outro escritório', a, { escritorio: 'esc-horizonte' }],
      ['velho', a, { ha: 6 * 60_000 }],
      ['do futuro', a, { ha: -6 * 60_000 }],
      ['assinado para outro método', a, { metodo: 'POST' }],
      ['assinado para outro caminho', a, { url: '/v1/agentes/comandos?espera=25' }],
      ['assinado para outro corpo', a, { corpo: '{}' }],
    ] as const) {
      const r = await chamar(quem, url, undefined, falso)
      expect([r.status, r.corpo.codigo], nome).toEqual([401, 'CREDENCIAL_INVALIDA'])
    }
    // O mesmo pedido, visto no caminho e repetido, não vale de novo.
    const repetido = assinar(a, 'GET', url, '')
    expect((await chamar(repetido, url)).status).toBe(200)
    expect((await chamar(repetido, url)).status).toBe(401)
    // O corpo trocado no caminho derruba a assinatura.
    const corpo = JSON.stringify(lote(raiz, 'trocado.pdf'))
    expect((await chamar(assinar(a, 'POST', '/v1/agentes/indice', corpo), '/v1/agentes/indice', lote(raiz, 'outro.pdf'))).status).toBe(401)
    expect(await arquivos(a.id)).toEqual([])
    // E a credencial do dispositivo não abre nada das pessoas.
    expect((await ferramenta(app, repetido, 'agente.saude', {}, { chave: null })).status).toBe(401)
  })

  it('cada máquina só mexe no próprio índice e nas próprias raízes', async () => {
    expect((await chamar(a, '/v1/agentes/indice', lote(raiz, 'a.pdf'))).corpo.dados).toMatchObject({ aceitos: 1 })
    // B usa o id da raiz de A: não é raiz dela, nada entra e nada de A muda.
    expect((await chamar(b, '/v1/agentes/indice', lote(raiz, 'a.pdf', { tipo: 'removido' }))).status).toBe(200)
    expect((await chamar(b, '/v1/agentes/indice', lote(raiz, 'b.pdf'))).status).toBe(200)
    expect(await arquivos(a.id)).toEqual(['a.pdf'])
    expect(await arquivos(b.id)).toEqual([])
  })

  it('recusa nome com controle ou direção, e normaliza o que se mostra', async () => {
    for (const chave of ['a\u202Efdp.exe', 'a\n.pdf', 'a\u2066.pdf']) expect((await chamar(a, '/v1/agentes/indice', lote(raiz, chave))).status, chave).toBe(400)
    expect((await chamar(a, '/v1/agentes/indice', lote(raiz, 'ok.pdf', { caminho: 'x\u200Fy.pdf' }))).status).toBe(400)
    expect((await ferramenta(app, admin, 'agente.gerar_codigo', { nome: 'Servidor\u202E' })).status).toBe(400)
    // NFD no disco (macOS antigo, alguns NAS): a chave fica como veio, o que se mostra é NFC.
    expect((await chamar(a, '/v1/agentes/indice', lote(raiz, 'relato\u0301rio.pdf', { caminho: 'relato\u0301rio.pdf' }))).status).toBe(200)
    const [l] = await banco()`select chave, caminho from agente_arquivo where dispositivo_id = ${a.id} and caminho like 'relat%'`
    expect([l.chave, l.caminho]).toEqual(['relato\u0301rio.pdf', 'relat\u00f3rio.pdf'])
    await banco()`delete from agente_arquivo where dispositivo_id = ${a.id} and caminho like 'relat%'`
  })

  it('recusa caminho que sai da raiz e campo que não existe', async () => {
    for (const chave of ['../x', 'a/../../x', '/etc/passwd', 'a//b', 'a/./b', 'a\u0000b']) {
      const r = await chamar(a, '/v1/agentes/indice', lote(raiz, chave))
      expect(r.status, chave).toBe(400)
    }
    expect((await chamar(a, '/v1/agentes/indice', { ...lote(raiz, 'ok.pdf'), escritorio_id: 'esc-horizonte' })).status).toBe(400)
    expect((await chamar(a, '/v1/agentes/atualizacao/estavel/..%2F..%2Fetc%2Fpasswd')).status).toBe(404)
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
    expect((await chamar(a, '/v1/agentes/comandos?espera=0')).status).toBe(200)
  })

  it('só o Administrador mexe nas pastas, e o canal de atualização vem do código', async () => {
    const colaborador = await entrar(app, { escritorio_id: ESC, papel: 'colaborador' })
    expect((await ferramenta(app, colaborador, REPASSE, { dispositivo_id: a.id, raizes: [] })).status).toBe(403)
    const piloto = await ferramenta(app, admin, 'agente.gerar_codigo', { nome: 'Máquina piloto', canal_atualizacao: 'piloto' })
    const v = await vincular('Máquina piloto', { codigo: piloto.corpo.dados.codigo as string })
    const [d] = await banco()`select canal_atualizacao from dispositivo_agente where id = ${v.maquina.id}`
    expect(d.canal_atualizacao).toBe('piloto')
  })

  it('o índice é único pelo SHA-256 da chave', async () => {
    const [i] = await banco()`select indexdef from pg_indexes where indexname = 'agente_arquivo_por_chave'`
    expect(i.indexdef).toContain('chave_sha256')
    expect(i.indexdef).not.toContain('md5')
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
      const r = await chamar(a, url, corpo)
      expect(r.status, url).toBe(403)
      expect(r.corpo.codigo).toBe('DISPOSITIVO_REVOGADO')
    }
    // Quem não tem a chave não descobre que foi revogado.
    expect((await chamar(a, '/v1/agentes/comandos?espera=0', undefined, { privada: b.privada })).status).toBe(401)
  })

  it('revogar derruba o canal sem o agente pedir nada', async () => {
    const v = await vincular('Canal')
    const recebidas: { tipo: string }[] = []
    let fechar!: (codigo: number) => void
    const fechado = new Promise<number>((r) => (fechar = r))
    const canais = new Canais(portasDoAgente(sqlApi()), 20)
    await canais.ligar({ id: v.maquina.id, escritorio_id: ESC, canal_vence_em: Date.now() + 3_600_000 } as Parameters<Canais['ligar']>[0], { enviar: (m) => recebidas.push(m), fechar })
    try {
      expect((await ferramenta(app, admin, 'agente.revogar', { dispositivo_id: v.maquina.id })).status).toBe(200)
      expect(await fechado).toBe(FECHAR_REVOGADO)
      expect(recebidas.at(-1)).toEqual({ tipo: 'revogado' })
    } finally {
      await canais.fechar()
    }
  })
})

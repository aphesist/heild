import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { naPastaPedida, rotasDoAgente, type Portas } from '../src/index.ts'
import { seloDe, textoAssinado } from '../src/token.ts'

// Quem não foi vinculado não faz o banco trabalhar, e o balde por endereço (que atrás de um
// balanceador é o mesmo para todos) só conta o que falhou.
const SEGREDO = 's'.repeat(32)
const b64 = (b: string | Buffer) => Buffer.from(b).toString('base64url')

async function montar() {
  const chamadas = { banco: 0, limites: [] as string[] }
  const par = generateKeyPairSync('ed25519')
  const publica = par.publicKey.export({ format: 'jwk' }).x!
  const portas = {
    sql: {},
    noEscritorio: async () => (chamadas.banco++, { escritorio_id: 'e', id: 'd', nome: 'n', canal_vence_em: Date.now() + 1000 }),
    evento: async () => {},
    limite: (chave: string) => (chamadas.limites.push(chave), 0),
  } as unknown as Portas
  const app = Fastify()
  await app.register(rotasDoAgente({ portas, segredo: () => SEGREDO }))
  const cabecalho = (o: { selo?: string; assinar?: boolean } = {}) => {
    const c = { escritorio_id: 'e', id: 'd', ms: Date.now(), nonce: randomBytes(16).toString('base64url') }
    const texto = textoAssinado('GET', '/v1/agentes/atualizacao/estavel/x', Buffer.alloc(0), c)
    const sig = b64(sign(null, Buffer.from(o.assinar === false ? 'outra coisa' : texto), par.privateKey))
    return `Heild-Agente esc=${b64('e')},id=${b64('d')},pk=${publica},selo=${o.selo ?? seloDe(SEGREDO, 'e', 'd', publica)},ts=${c.ms},n=${c.nonce},sig=${sig}`
  }
  const pedir = async (authorization?: string) => (await app.inject({ url: '/v1/agentes/atualizacao/estavel/x', headers: authorization ? { authorization } : {} })).statusCode
  return { app, chamadas, cabecalho, pedir }
}

describe('pedido sem vínculo', () => {
  it('é recusado antes de qualquer consulta ao banco', async () => {
    const { app, chamadas, cabecalho, pedir } = await montar()
    for (const a of [undefined, 'Bearer x.y.z', cabecalho({ selo: seloDe('t'.repeat(32), 'e', 'd', 'A'.repeat(43)) }), cabecalho({ assinar: false })]) expect(await pedir(a)).toBe(401)
    expect(chamadas.banco).toBe(0)
    expect(chamadas.limites.every((l) => l.startsWith('agente-falha:'))).toBe(true)
    // Quem assina certo não gasta o balde do endereço: conta por dispositivo.
    chamadas.limites.length = 0
    expect(await pedir(cabecalho())).toBe(404)
    expect([chamadas.banco, chamadas.limites]).toEqual([1, ['agente:e/d']])
    await app.close()
  })

  it('a resposta de uma gravação fora da pasta pedida não passa', () => {
    expect(naPastaPedida('Heild/Recebidos/a.pdf', 'Heild/Recebidos/a (2).pdf')).toBe(true)
    expect(naPastaPedida('Heild/Padaria S.A./a.pdf', 'Heild/Padaria S.A/a.pdf')).toBe(true)
    for (const outra of ['Clientes/a.pdf', 'Heild/a.pdf', 'Heild/Recebidos/sub/a.pdf', 'Heild/Recebidos2/a.pdf']) expect(naPastaPedida('Heild/Recebidos/a.pdf', outra), outra).toBe(false)
  })
})

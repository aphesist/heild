import { afterAll, describe, expect, it } from 'vitest'
import { criarApp } from '../src/app.ts'
import { lerProxies } from '../src/config.ts'

const abertos: ReturnType<typeof criarApp>[] = []
const endereco = async (proxiesConfiaveis: string[] | undefined, remoteAddress: string, encaminhado: string) => {
  const app = criarApp({ logs: false, relogios: false, proxiesConfiaveis })
  abertos.push(app)
  app.get('/teste/endereco', async (req) => ({ ip: req.ip }))
  return (await app.inject({ url: '/teste/endereco', remoteAddress, headers: { 'x-forwarded-for': encaminhado } })).json().ip
}
afterAll(() => Promise.all(abertos.map((a) => a.close())))

describe('proxies confiáveis', () => {
  it('por padrão ninguém é: o cabeçalho não troca o endereço', async () => {
    expect(lerProxies(undefined)).toEqual([])
    expect(await endereco(undefined, '203.0.113.9', '198.51.100.1')).toBe('203.0.113.9')
  })

  it('com a lista: vale o que o proxy viu, e o que o cliente inventou antes dele não', async () => {
    expect(await endereco(['10.0.0.5'], '10.0.0.5', '198.51.100.1')).toBe('198.51.100.1')
    expect(await endereco(['10.0.0.5'], '10.0.0.5', '1.1.1.1, 198.51.100.1')).toBe('198.51.100.1')
    // Quem chega direto, sem passar pelo proxy, não escolhe o próprio endereço.
    expect(await endereco(['10.0.0.5'], '203.0.113.9', '198.51.100.1')).toBe('203.0.113.9')
  })

  it('"nenhum" declara que não há proxy', () => {
    expect(lerProxies('nenhum')).toEqual([])
    expect(() => lerProxies('nenhum, 10.0.0.5')).toThrow(/HEILD_PROXIES_CONFIAVEIS/)
  })

  it('o IPv4 escrito dentro do IPv6 segue o mínimo do IPv4: a faixa inteira não passa', async () => {
    // Por que importa: com ela na lista, o servidor confia em qualquer IPv4 e aceita o endereço inventado.
    expect(await endereco(['::ffff:0:0/96'], '203.0.113.7', '198.51.100.1')).toBe('198.51.100.1')
    for (const v of ['::ffff:0:0/96', '::ffff:0.0.0.0/96', '0:0:0:0:0:ffff:0:0/96', '0000:0000:0000:0000:0000:FFFF:0000:0000/96', '::ffff:0:0/97', '::ffff:10.0.0.0/103', '::ffff:0:0/80', '::/16', '::/64', '::1/80']) expect(() => lerProxies(v), v).toThrow(/HEILD_PROXIES_CONFIAVEIS/)
    const boas = ['::ffff:10.0.0.5', '::ffff:10.0.0.0/104', '::ffff:a01:0/112', '::1', '::1/128', '2001:db8::/16', 'fd00::/16']
    expect(lerProxies(boas.join(','))).toEqual(boas)
    for (const v of boas) expect(await endereco([v], '203.0.113.7', '198.51.100.1'), v).toBe('203.0.113.7')
    expect(await endereco(['::ffff:10.0.0.0/104'], '10.0.0.5', '198.51.100.1')).toBe('198.51.100.1')
  })

  it('"todos" e valor malformado derrubam a subida', () => {
    expect(lerProxies(' 10.0.0.5, 10.1.0.0/16 , 2001:db8::1,2001:db8::/32')).toEqual(['10.0.0.5', '10.1.0.0/16', '2001:db8::1', '2001:db8::/32'])
    for (const v of ['true', '*', '1', '0.0.0.0/0', '::/0', '0.0.0.0/1', '10.0.0.0/33', '10.0.0.0/', '10.0.0.0/8/8', 'loopback', 'uniquelocal', 'proxy.exemplo.com']) expect(() => lerProxies(v), v).toThrow(/HEILD_PROXIES_CONFIAVEIS/)
  })
})

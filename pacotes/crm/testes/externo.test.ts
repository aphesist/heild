import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { montarMime } from '../src/adaptadores/mime.ts'
import { adaptadorMeta } from '../src/adaptadores/meta.ts'
import { adaptadorWaha, restricaoDo } from '../src/adaptadores/waha.ts'
import { conferirHmac, criarHttp, segredosDoAmbiente } from '../src/externo.ts'
import { chaveTelefone, cnpjCerto, ehOptOut, problemaDeLink, temLacuna } from '../src/texto.ts'

const segredos = segredosDoAmbiente({ HEILD_SEGREDO_WHATSAPP_WEB_WEBHOOK_HMAC: 'my-secret-key', HEILD_SEGREDO_WHATSAPP_WEB_API_KEY: 'k', HEILD_SEGREDO_CANAL_A_1_TOKEN: 'token-a' })

describe('assinatura dos webhooks', () => {
  it('confere o exemplo da documentação do WAHA e recusa corpo mudado', async () => {
    const corpo = '{"event":"message","session":"default","engine":"WEBJS"}'
    const assinatura = '208f8a55dde9e05519e898b10b89bf0d0b3b0fdf11fdbf09b6b90476301b98d8097c462b2b17a6ce93b6b47a136cf2e78a33a63f6752c2c1631777076153fa89'
    const w = adaptadorWaha().webhook!
    const verificar = (texto: string, hmac: string) => w.verificar({ cabecalhos: { 'x-webhook-hmac': hmac }, corpo: new TextEncoder().encode(texto), recebido_em: new Date() }, { hmac: (o) => conferirHmac(segredos, 'whatsapp_web', o) })
    expect(await verificar(corpo, assinatura)).toBe(true)
    expect(await verificar(corpo.replace('default', 'outra'), assinatura)).toBe(false)
    expect(await verificar(corpo, '')).toBe(false)
  })
  it('sem a chave configurada, nenhuma assinatura vale', async () => {
    const mensagem = new TextEncoder().encode('x')
    const assinatura = createHmac('sha256', '').update(mensagem).digest('hex')
    expect(await conferirHmac(segredosDoAmbiente({}), 'whatsapp_cloud', { algoritmo: 'sha256', mensagem, assinatura, codificacao: 'hex', campo: 'app_secret' })).toBe(false)
  })
  it('a verificação da Meta só devolve o desafio com o token certo', () => {
    const d = adaptadorMeta().webhook!.desafio!
    const q = { 'hub.mode': 'subscribe', 'hub.verify_token': 'certo', 'hub.challenge': '1158201444' }
    expect(d(q, 'certo')).toBe('1158201444')
    expect(d(q, 'outro')).toBeNull()
    expect(d({ ...q, 'hub.verify_token': '' }, null)).toBeNull()
    expect(d({ ...q, 'hub.challenge': '<script>' }, 'certo')).toBeNull()
  })
})

describe('chamada para fora', () => {
  const http = (hosts: string[], buscar: (u: string, i: RequestInit) => Promise<Response>) => criarHttp({ hosts, segredos, donos: ['canal_a_1'], buscar })
  it('só vai aos hosts do conector, só por https, e não segue redirecionamento', async () => {
    const nada = async () => new Response('{}')
    await expect(http(['a.test'], nada)({ metodo: 'GET', url: 'https://b.test/x' })).rejects.toMatchObject({ codigo: 'RECUSADO' })
    await expect(http(['a.test'], nada)({ metodo: 'GET', url: 'http://a.test/x' })).rejects.toMatchObject({ codigo: 'RECUSADO' })
    await expect(http(['a.test'], async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/' } }))({ metodo: 'GET', url: 'https://a.test/x' })).rejects.toMatchObject({ codigo: 'RECUSADO' })
  })
  it('http só para host declarado, da rede privada e com a chave; o resto não sai', async () => {
    let saidas = 0
    const interno = (hosts_internos: string[], ip = '172.20.0.5') =>
      criarHttp({ hosts: ['wa-gateway:3000', '8.8.8.8:3000', '10.0.0.7:3000'], segredos, donos: ['canal_a_1'], hosts_internos, resolver: async () => [ip], buscar: async () => { saidas++; return new Response('{}') } })
    const pedido = (url = 'http://wa-gateway:3000/api') => ({ metodo: 'GET' as const, url, autenticacao: [{ forma: 'bearer' as const }] })
    expect((await interno(['wa-gateway:3000'])(pedido())).status).toBe(200)
    expect((await interno(['10.0.0.7:3000'])(pedido('http://10.0.0.7:3000/api'))).status).toBe(200)
    expect(saidas).toBe(2)
    await expect(interno([])(pedido())).rejects.toMatchObject({ codigo: 'RECUSADO' })
    await expect(interno(['outro:3000'])(pedido())).rejects.toMatchObject({ codigo: 'RECUSADO' })
    // Declarado por engano, mas público (pelo nome ou pelo IP): não sai. Nem o endereço de metadados da nuvem.
    await expect(interno(['wa-gateway:3000'], '203.0.113.9')(pedido())).rejects.toMatchObject({ codigo: 'RECUSADO' })
    await expect(interno(['wa-gateway:3000'], '169.254.169.254')(pedido())).rejects.toMatchObject({ codigo: 'RECUSADO' })
    await expect(interno(['8.8.8.8:3000'])(pedido('http://8.8.8.8:3000/api'))).rejects.toMatchObject({ codigo: 'RECUSADO' })
    await expect(interno(['wa-gateway:3000'])({ metodo: 'GET', url: 'http://wa-gateway:3000/api' })).rejects.toMatchObject({ codigo: 'CREDENCIAL' })
    expect(saidas).toBe(2)
  })
  it('corta resposta maior que o teto e não põe o segredo no erro', async () => {
    const grande = http(['a.test'], async () => new Response('x'.repeat(100)))
    await expect(grande({ metodo: 'GET', url: 'https://a.test/x', max_bytes: 10 })).rejects.toMatchObject({ codigo: 'RECUSADO' })
    const cai = http(['a.test'], async () => { throw new TypeError('fetch failed token-a') })
    const e = await cai({ metodo: 'GET', url: 'https://a.test/x', autenticacao: [{ forma: 'bearer' }] }).catch((x: Error) => x)
    expect(e).toMatchObject({ name: expect.any(String) })
    expect((e as Error).message).not.toContain('token-a')
  })
  it('sem credencial, falha antes de sair', async () => {
    let saiu = false
    const h = criarHttp({ hosts: ['a.test'], segredos, donos: ['canal_b'], buscar: async () => { saiu = true; return new Response('{}') } })
    await expect(h({ metodo: 'GET', url: 'https://a.test/x', autenticacao: [{ forma: 'bearer' }] })).rejects.toMatchObject({ codigo: 'CREDENCIAL' })
    expect(saiu).toBe(false)
  })
})

describe('texto e formatos', () => {
  it('o mesmo telefone escrito de vários jeitos é um só', () => {
    for (const t of ['+55 41 99812-3344', '5541998123344@c.us', '41998123344', '554198123344', '(41) 9812-3344']) expect(chaveTelefone(t), t).toBe('554198123344')
    expect(chaveTelefone('4133334444')).toBe('554133334444')
  })
  it('descadastro é a mensagem inteira', () => {
    for (const t of ['SAIR', 'Parar!', ' sair ']) expect(ehOptOut(t)).toBe(true)
    for (const t of ['parar de emitir nota', 'vou sair de férias']) expect(ehOptOut(t)).toBe(false)
  })
  it('link, lacuna e CNPJ', () => {
    expect(problemaDeLink('veja https://exemplo.com.br/guia')).toBeNull()
    expect(problemaDeLink('veja https://bit.ly/x')).toMatch(/encurtado/i)
    expect(problemaDeLink('veja www.exemplo.com')).not.toBeNull()
    expect(temLacuna('Valor: ______')).toBe(true)
    expect(temLacuna('Olá, {{nome}}')).toBe(true)
    expect(temLacuna('Tudo certo.')).toBe(false)
    expect(cnpjCerto('11.222.333/0001-81')).toBe('11222333000181')
    expect(cnpjCerto('12.ABC.345/01DE-35')).toBe('12ABC34501DE35')
    expect(cnpjCerto('11.222.333/0001-82')).toBeNull()
  })
  it('sinais de restrição do WhatsApp', () => {
    expect(restricaoDo('server returned error 463')).toMatchObject({ codigo: '463' })
    expect(restricaoDo('server returned error 475')).toMatchObject({ codigo: '475' })
    expect(restricaoDo('erro 4630')).toBeNull()
  })
  it('cabeçalho de e-mail não aceita quebra de linha', () => {
    const m = montarMime('a@x.test', { mensagem_id: 'm1', id_proprio: 'i', chat_id: 'b@y.test\r\nBcc: z@z.test', texto: 'Olá', modelo: null, responde_a: null, anexos: [], email: { assunto: 'Oi\r\nBcc: mal@z.test', fio: null, para_nome: null, rfc_id: null } })
    expect(m.split('\r\n\r\n')[0]).not.toMatch(/^Bcc:/im)
  })
})

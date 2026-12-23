/**
 * A extensão contra o servidor de verdade da trilha do Timesheet (BE-E7A), em demonstração e
 * com o Postgres local. Só roda com `HEILD_API_REAL` (ver o README).
 */
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { EntradaContexto, EntradaVincular, SaidaContexto, SaidaRenovar, SaidaVincular } from '../../src/contrato.ts'
import { ateQue, montar, paginaDaExtensao } from './ajuda.ts'

const API = process.env.HEILD_API_REAL

describe.skipIf(!API)('extensão contra o servidor do Timesheet', () => {
  let a: Awaited<ReturnType<typeof montar>>
  let popup: Page
  let portal: Page

  const para = (caminho: string) => a.servidor.estado.reais.filter((r) => r.caminho.endsWith(caminho))
  const armazem = () => popup.evaluate(() => chrome.storage.local.get(null))
  const pedir = (m: Record<string, unknown>) => popup.evaluate((x) => chrome.runtime.sendMessage(x), m)
  const estado = async () => {
    await popup.bringToFront()
    await popup.reload()
    await popup.waitForSelector('[data-estado]')
    return popup.getAttribute('[data-estado]', 'data-estado')
  }
  const usarPortal = async () => {
    await portal.bringToFront()
    for (let i = 0; i < 3; i++) await portal.mouse.click(5 + i, 5)
    await portal.keyboard.press('Tab')
  }
  const vincular = async () => {
    await popup.bringToFront()
    await pedir({ tipo: 'vincular_abrir' })
    const p = await ateQue(() => a.contexto.pages().find((x) => x.url().startsWith('https://app.heild.test/#/extensao')), 'página de vínculo')
    await p.click('#aceitar')
    await ateQue(async () => (await p.textContent('output'))?.includes('"ok":'), 'resposta do vínculo')
    expect(await p.textContent('output')).toContain('"ok":true')
    await p.close()
  }

  beforeAll(async () => {
    a = await montar(API)
    popup = await paginaDaExtensao(a.contexto, a.id, 'popup.html')
    portal = await a.contexto.newPage()
  })
  afterAll(async () => a?.fechar())

  it('vincula e recebe a lista de portais, com o hash conferido', async () => {
    await vincular()
    const c = await ateQue(async () => (await armazem()).configuracao as { portais: { dominios: string[] }[]; ligada: boolean } | null, 'configuração aceita')
    expect(c.ligada).toBe(true)
    expect(c.portais.flatMap((p) => p.dominios)).toContain('cav.receita.fazenda.gov.br')
    expect(await estado()).toBe('capturando')
  })

  it('o pulso é aceito', async () => {
    await portal.goto('https://cav.receita.fazenda.gov.br/ecac/')
    await usarPortal()
    const [p] = await ateQue(() => (para('extensao.pulso').length ? para('extensao.pulso') : null), 'pulso')
    expect(p!.status, JSON.stringify(p!.resposta)).toBe(200)
    expect(p!.resposta.dados).toMatchObject({ recebidos: 1, descartados: {} })
  })

  it('o atraso vai num lote aceito', async () => {
    a.servidor.estado.foraDoAr = true
    await popup.evaluate(async () => {
      const { vinculo } = (await chrome.storage.local.get('vinculo')) as { vinculo: { dispositivo_id: string } }
      const { configuracao } = (await chrome.storage.local.get('configuracao')) as { configuracao: { portais: { id: string }[] } }
      const fila = [3, 2, 1].map((h) => {
        const t = Date.now() - h * 3_600_000
        return { ferramenta: 'extensao.pulso', entrada: { em: new Date(t).toISOString(), portal: configuracao.portais[0]!.id, metodo_deteccao: 'nenhum' }, chave: `pulso:${vinculo.dispositivo_id}:atraso${h}`, criado_em: t }
      })
      await chrome.storage.local.set({ fila })
    })
    a.servidor.estado.foraDoAr = false
    // Com o service worker encerrado, o token de acesso se perde e é renovado no servidor.
    const cdp = await a.contexto.newCDPSession(popup)
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    // O servidor aceita 2 chamadas de pulso por minuto: o pulso de cima já gastou uma.
    const antes = para('extensao.pulso').length
    await pedir({ tipo: 'atualizar' })
    await ateQue(async () => ((await armazem()).fila as unknown[]).length === 0, 'fila escoada', 90_000)
    const lote = para('extensao.pulso').slice(antes).find((r) => r.entrada.pulsos)!
    expect(lote.status, JSON.stringify(lote.resposta)).toBe(200)
    expect(lote.resposta.dados).toMatchObject({ recebidos: 3 })
    const renovacao = para('/v1/extensao/token').at(-1)!
    expect(renovacao.status, JSON.stringify(renovacao.resposta)).toBe(200)
    const nova = SaidaRenovar.parse(renovacao.resposta.dados)
    expect(nova.renovacao).not.toBe(renovacao.entrada.renovacao)
  })

  it('pausa e volta', async () => {
    await estado()
    await popup.click('button:has-text("30 min")')
    await popup.waitForSelector('[data-estado="pausada"]')
    await ateQue(() => para('extensao.pausar').length === 1, 'pausa')
    await popup.click('button:has-text("Religar")')
    await popup.waitForSelector('[data-estado="capturando"]')
    await ateQue(() => para('extensao.pausar').length === 2, 'religar')
    expect(para('extensao.pausar').map((r) => r.status)).toEqual([200, 200])
  })

  it('captura ligada pelo Administrador e com a ciência chega à extensão', async () => {
    const config = async () => (await armazem()).configuracao as { captura_downloads: { ligada: boolean; ciencia_aceita_em: string | null } }
    expect((await config()).captura_downloads).toMatchObject({ ligada: false, ciencia_aceita_em: null })
    expect((await a.servidor.comSessao('/v1/ferramentas/timesheet.configurar', { captura_downloads: true }, 'u1')).resultado).toBe('ok')
    expect((await a.servidor.comSessao('/v1/ferramentas/extensao.captura.consentir', { termo_versao: '1', aceita: true })).resultado).toBe('ok')
    await pedir({ tipo: 'atualizar' })
    await ateQue(async () => (await config()).captura_downloads.ciencia_aceita_em, 'ciência na configuração')
    expect((await config()).captura_downloads.ligada).toBe(true)
  })

  it('a busca de clientes responde no formato que a extensão lê, e o limite chega com a mensagem', async () => {
    type Resposta = { ok: boolean; dados?: { clientes: { nome: string; cnpj: string | null }[]; temMais: boolean }; erro?: string }
    const buscar = () => pedir({ tipo: 'clientes', busca: 'padaria' }) as Promise<Resposta>
    const r = await buscar()
    expect(r.ok, r.erro).toBe(true)
    expect(r.dados!.clientes.map((c) => c.nome).join()).toMatch(/Padaria/i)
    expect(Object.keys(r.dados!.clientes[0]!).sort()).toEqual(['cnpj', 'id', 'nome'])
    // 10 por minuto por pessoa: a recusa vem com o texto do servidor, para mostrar na tela.
    let ultima = r
    for (let i = 0; i < 12 && ultima.ok; i++) ultima = await buscar()
    expect(ultima.ok).toBe(false)
    expect(para('extensao.clientes').at(-1)!.status).toBe(429)
    expect(ultima.erro).toBe(para('extensao.clientes').at(-1)!.resposta.mensagem)
  })

  it('o vínculo e o contexto atual vêm no formato do contrato', async () => {
    const gerado = await a.servidor.comSessao('/v1/ferramentas/extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' })
    const post = async (caminho: string, corpo: unknown, token?: string) => {
      const r = await fetch(`${API}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(corpo) })
      return (await r.json()) as { dados: unknown }
    }
    const v = SaidaVincular.parse((await post('/v1/ferramentas/extensao.vincular', EntradaVincular.parse({ codigo: gerado.dados.codigo, versao_extensao: '1.0.0' }))).dados)
    const contexto = await post('/v1/ferramentas/timesheet.contexto_atual', EntradaContexto.parse({ versao_extensao: '1.0.0' }), v.token)
    expect(SaidaContexto.safeParse(contexto.dados).error).toBeUndefined()
  })

  it('desvincular revoga o dispositivo no servidor', async () => {
    await estado()
    await pedir({ tipo: 'desvincular' })
    const [r] = para('extensao.desvincular')
    expect(r!.status, JSON.stringify(r!.resposta)).toBe(200)
    expect(await estado()).toBe('desvinculada')
  })

  it('revogado na plataforma, o navegador fica inerte', async () => {
    await vincular()
    const { dispositivo_id } = (await armazem()).vinculo as { dispositivo_id: string }
    expect((await a.servidor.comSessao('/v1/ferramentas/extensao.revogar', { dispositivo_id })).resultado).toBe('ok')
    await pedir({ tipo: 'atualizar' })
    await ateQue(async () => (await armazem()).revogada === true, 'revogação percebida')
  })
})

/**
 * A extensão desempacotada no Chromium, contra o servidor simulado: vínculo, ciência,
 * captura, pausa, reenvio depois de queda, downloads e revogação. Os testes seguem em ordem.
 */
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ateQue, montar, paginaDaExtensao } from './ajuda.ts'
import { CNPJ_CLIENTE } from './servidor.ts'

const PORTAL = 'https://cav.receita.fazenda.gov.br/ecac/'
const FOTOS = process.env.HEILD_FOTOS

describe('extensão', () => {
  let a: Awaited<ReturnType<typeof montar>>
  let popup: Page
  let portal: Page

  const chamadas = (nome: string) => a.servidor.estado.chamadas.filter((c) => c.nome === nome)
  const armazem = () => popup.evaluate(() => chrome.storage.local.get(null))
  const pedir = (m: Record<string, unknown>) => popup.evaluate((x) => chrome.runtime.sendMessage(x), m)
  const abrirPopup = async () => {
    await popup.bringToFront()
    await popup.reload()
    await popup.waitForSelector('[data-estado]')
    return popup.getAttribute('[data-estado]', 'data-estado')
  }
  const foto = async (nome: string) => {
    if (!FOTOS) return
    await popup.setViewportSize({ width: 360, height: 560 })
    await popup.screenshot({ path: `${FOTOS}/${nome}.png`, fullPage: true })
  }
  /** Volta ao portal e interage, até sair o pulso. */
  const usarPortal = async () => {
    await portal.bringToFront()
    for (let i = 0; i < 3; i++) await portal.mouse.click(5 + i, 5)
    await portal.keyboard.press('Tab')
  }
  /** Libera o próximo pulso sem esperar o minuto virar. */
  const novoMinuto = async () => {
    a.servidor.estado.chaves.clear()
    await popup.evaluate(() => chrome.storage.local.set({ ultimoMinuto: null }))
  }

  beforeAll(async () => {
    a = await montar()
    popup = await paginaDaExtensao(a.contexto, a.id, 'popup.html')
    portal = await a.contexto.newPage()
  })
  afterAll(async () => a?.fechar())

  it('desvinculada: não faz nada no portal', async () => {
    expect(await abrirPopup()).toBe('desvinculada')
    await foto('1-desvinculada')
    await portal.goto(PORTAL)
    await usarPortal()
    await portal.waitForTimeout(12_000)
    expect(a.servidor.estado.chamadas).toEqual([])
  })

  it('a página sozinha não vincula: é preciso clicar em Vincular', async () => {
    const vinculo = await a.contexto.newPage()
    await vinculo.goto(`https://app.heild.test/extensao/vincular?extensao=${a.id}`)
    await vinculo.click('#aceitar')
    await ateQue(async () => (await vinculo.textContent('output'))?.includes('"ok":false'), 'recusa do vínculo')
    await vinculo.close()
    expect(chamadas('extensao.vincular')).toEqual([])
  })

  it('sem a ciência, fica aguardando e não captura', async () => {
    a.servidor.estado.cienciaAceita = false
    await popup.bringToFront()
    const [vinculo] = await Promise.all([a.contexto.waitForEvent('page'), popup.click('button:has-text("Vincular")')])
    expect(await abrirPopup()).toBe('aguardando_ciencia')
    await vinculo.bringToFront()
    await vinculo.click('#aceitar')
    await ateQue(async () => (await vinculo.textContent('output'))?.includes('"ok":true'), 'resposta do vínculo')
    await vinculo.close()
    expect(await abrirPopup()).toBe('aguardando_ciencia')
    await foto('2-aguardando-ciencia')
    await usarPortal()
    await portal.waitForTimeout(12_000)
    expect(chamadas('extensao.pulso')).toEqual([])
  })

  it('com a ciência, vincula e guarda o token só cifrado', async () => {
    a.servidor.estado.cienciaAceita = true
    await popup.bringToFront()
    const [vinculo] = await Promise.all([a.contexto.waitForEvent('page'), popup.click('button:has-text("Abrir a página")')])
    await vinculo.click('#aceitar')
    await ateQue(async () => (await vinculo.textContent('output'))?.includes('"ok":true'), 'resposta do vínculo')
    await vinculo.close()
    expect(await abrirPopup()).toBe('capturando')
    await foto('3-capturando')
    const disco = await armazem()
    expect(Object.keys(disco.renovacao as object).sort()).toEqual(['dados', 'expira_em', 'iv'])
    expect(JSON.stringify(disco)).not.toContain('token_')
  })

  it('envia o pulso só com o identificador, uma vez por minuto', async () => {
    await usarPortal()
    const [pulso] = await ateQue(() => (chamadas('extensao.pulso').length ? chamadas('extensao.pulso') : null), 'primeiro pulso')
    expect(Object.keys(pulso!.entrada).sort()).toEqual(['cnpj_detectado', 'em', 'metodo_deteccao', 'portal'])
    expect(pulso!.entrada).toMatchObject({ portal: 'ecac', cnpj_detectado: CNPJ_CLIENTE, metodo_deteccao: 'identificacao' })
    expect(pulso!.chave).toBe(`pulso:disp1:${String(pulso!.entrada.em).slice(0, 16)}`)
    expect(pulso!.versao).toBe('1.0.0')
    const titulo = await popup.evaluate(async () => {
      const [aba] = await chrome.tabs.query({ url: 'https://cav.receita.fazenda.gov.br/*' })
      return chrome.action.getTitle({ tabId: aba!.id })
    })
    expect(titulo).toContain('Heild')
    await usarPortal()
    await portal.waitForTimeout(11_000)
    const minutos = chamadas('extensao.pulso').map((c) => c.chave)
    expect(new Set(minutos).size).toBe(minutos.length)
    const tudo = JSON.stringify(a.servidor.estado.chamadas)
    for (const proibido of ['SEGREDO', 'SENHA', 'URL-SECRETA', 'https://', '45723174000110', 'PADARIA', 'atendimento']) expect(tudo).not.toContain(proibido)
  })

  it('pausa a um clique e não captura pausada', async () => {
    await abrirPopup()
    await popup.click('button:has-text("30 min")')
    await popup.waitForSelector('[data-estado="pausada"]')
    await foto('4-pausada')
    await ateQue(() => chamadas('extensao.pausar').length === 1, 'evento de pausa')
    const antes = chamadas('extensao.pulso').length
    await novoMinuto()
    await usarPortal()
    await portal.waitForTimeout(12_000)
    expect(chamadas('extensao.pulso').length).toBe(antes)
    await abrirPopup()
    await popup.click('button:has-text("Religar")')
    await popup.waitForSelector('[data-estado="capturando"]')
    await ateQue(() => chamadas('extensao.pausar').length === 2, 'evento de religar')
  })

  it('vincular de novo não desfaz a pausa', async () => {
    await abrirPopup()
    await popup.click('button:has-text("Até religar")')
    await popup.waitForSelector('[data-estado="pausada"]')
    const [vinculo] = await Promise.all([a.contexto.waitForEvent('page'), pedir({ tipo: 'vincular_abrir' })])
    await vinculo.click('#aceitar')
    await ateQue(async () => (await vinculo.textContent('output'))?.includes('"ok":true'), 'resposta do vínculo')
    await vinculo.close()
    expect(await abrirPopup()).toBe('pausada')
    await popup.click('button:has-text("Religar")')
    await popup.waitForSelector('[data-estado="capturando"]')
  })

  it('sem conexão, guarda na fila; com o service worker encerrado, reenvia quando volta', async () => {
    a.servidor.estado.foraDoAr = true
    const antes = chamadas('extensao.pulso').length
    await novoMinuto()
    await usarPortal()
    await ateQue(async () => ((await armazem()).fila as unknown[])?.length === 1, 'pulso na fila')
    expect(await abrirPopup()).toBe('sem_conexao')
    await foto('5-sem-conexao')
    const cdp = await a.contexto.newCDPSession(popup)
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    a.servidor.estado.foraDoAr = false
    await pedir({ tipo: 'atualizar' })
    await ateQue(async () => ((await armazem()).fila as unknown[]).length === 0, 'fila escoada')
    expect(chamadas('extensao.pulso').length).toBeGreaterThan(antes)
    // O token de acesso se perdeu com o service worker: foi renovado.
    expect(chamadas('extensao.renovar').length).toBeGreaterThan(0)
    expect(await abrirPopup()).toBe('capturando')
  })

  const baixar = async (seletor: string) => {
    await portal.bringToFront()
    await portal.click(seletor)
    await ateQue(async () => ((await pedir({ tipo: 'pendentes' })) as { dados: unknown[] }).dados.length === 1, 'download pendente')
    await abrirPopup()
  }

  it('download no portal: pergunta, confere o CNPJ e só envia com o clique', async () => {
    await baixar('#darf')
    await popup.waitForSelector('[data-destino]')
    expect(await popup.textContent('[data-destino]')).toBe('Guardar em Padaria Pão Quente › 2026 › 10 › guias?')
    expect(await popup.textContent('[data-download]')).toContain('11.222.333/0001-81')
    await foto('6-download')
    expect(chamadas('documento.preparar_envio')).toEqual([])
    await popup.click('button:has-text("Guardar")')
    await ateQue(() => a.servidor.estado.registrados.length === 1, 'documento registrado')
    expect(a.servidor.estado.registrados[0]).toMatchObject({ cliente_id: 'c1', origem_portal: 'ecac', competencia: '2026-10' })
    expect(JSON.stringify(a.servidor.estado.chamadas)).not.toContain('URL-SECRETA')
  })

  it('CNPJ do arquivo diferente do cliente: não sugere destino', async () => {
    await baixar('#alheio')
    await popup.waitForSelector('[data-divergencia]')
    expect(await popup.locator('button:has-text("Guardar")').count()).toBe(0)
    await popup.click('button:has-text("Dispensar")')
    await ateQue(async () => (await popup.locator('[data-download]').count()) === 0, 'dispensado')
  })

  it('download que não se repete (blob): pede para arrastar o arquivo', async () => {
    await baixar('#blob')
    const [pagina] = await Promise.all([a.contexto.waitForEvent('page'), popup.click('button:has-text("Arrastar o arquivo")')])
    await pagina.waitForSelector('input[type="file"]', { state: 'attached' })
    await pagina.setInputFiles('input[type="file"]', { name: 'recibo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 recibo') })
    await pagina.click('button:has-text("Guardar")')
    await ateQue(() => a.servidor.estado.registrados.length === 2, 'documento registrado')
    await pagina.close()
  })

  it('download fora da lista não é visto', async () => {
    const fora = await a.contexto.newPage()
    await fora.goto('https://app.heild.test/qualquer')
    const antes = await popup.evaluate(() => chrome.storage.session.get(null))
    await fora.evaluate(() => {
      const l = document.createElement('a')
      l.download = 'fora-da-lista.pdf'
      l.href = URL.createObjectURL(new Blob(['x']))
      document.body.append(l)
      l.click()
    })
    await fora.waitForTimeout(2_000)
    const depois = await popup.evaluate(() => chrome.storage.session.get(null))
    expect(JSON.stringify(depois)).not.toContain('fora-da-lista')
    expect(depois.pendentes).toEqual(antes.pendentes)
    await fora.close()
  })

  it('opções: mostra o que é registrado, o que nunca é, os portais e a captura', async () => {
    const opcoes = await paginaDaExtensao(a.contexto, a.id, 'opcoes.html')
    await opcoes.waitForSelector('[data-estado]')
    const texto = (await opcoes.textContent('main'))!
    for (const t of ['O que nunca é registrado', 'cav.receita.fazenda.gov.br', '✓ Ligada neste navegador.', 'Desvincular']) expect(texto).toContain(t)
    if (FOTOS) {
      await opcoes.emulateMedia({ colorScheme: 'dark' })
      await opcoes.screenshot({ path: `${FOTOS}/8-opcoes-escuro.png`, fullPage: true })
    }
    await opcoes.close()
  })

  it('revogada: esquece a credencial e fica inerte', async () => {
    a.servidor.estado.revogado = true
    await pedir({ tipo: 'atualizar' })
    await ateQue(async () => (await armazem()).revogada === true, 'revogação percebida')
    expect(await abrirPopup()).toBe('revogada')
    await foto('7-revogada')
    const disco = await armazem()
    expect(disco.renovacao).toBeNull()
    expect(disco.fila).toEqual([])
    const antes = a.servidor.estado.chamadas.length
    await novoMinuto()
    await usarPortal()
    await portal.waitForTimeout(12_000)
    expect(a.servidor.estado.chamadas.length).toBe(antes)
  })

  it('o servidor simulado não recusou nenhuma chamada fora do contrato', () => {
    expect(a.servidor.estado.recusas).toEqual([])
  })
})

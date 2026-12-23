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
  /** As chaves guardadas no IndexedDB: para cada uma, se é exportável. */
  const chavesDoCofre = () =>
    popup.evaluate(
      () =>
        new Promise<boolean[]>((ok, erro) => {
          const abrir = indexedDB.open('heild-cofre')
          abrir.onsuccess = () => {
            const pedido = abrir.result.transaction('chaves').objectStore('chaves').getAll()
            pedido.onsuccess = () => (abrir.result.close(), ok((pedido.result as CryptoKey[]).map((k) => k.extractable)))
            pedido.onerror = () => erro(pedido.error)
          }
          abrir.onerror = () => erro(abrir.error)
        }),
    )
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
    await vinculo.goto(`https://app.heild.test/#/extensao/vincular?extensao=${a.id}`)
    await vinculo.click('#aceitar')
    await ateQue(async () => (await vinculo.textContent('output'))?.includes('"ok":false'), 'recusa do vínculo')
    await vinculo.close()
    expect(chamadas('extensao.vincular')).toEqual([])
  })

  let paginaDeVinculo: Page
  it('sem a ciência na página, fica aguardando e não captura', async () => {
    await popup.bringToFront()
    ;[paginaDeVinculo] = await Promise.all([a.contexto.waitForEvent('page'), popup.click('button:has-text("Vincular")')])
    expect(await abrirPopup()).toBe('aguardando_ciencia')
    await foto('2-aguardando-ciencia')
    await usarPortal()
    await portal.waitForTimeout(12_000)
    expect(a.servidor.estado.chamadas).toEqual([])
  })

  it('com a ciência, vincula e guarda o token só cifrado', async () => {
    await paginaDeVinculo.bringToFront()
    await paginaDeVinculo.click('#aceitar')
    await ateQue(async () => (await paginaDeVinculo.textContent('output'))?.includes('"ok":true'), 'resposta do vínculo')
    await paginaDeVinculo.close()
    expect(await abrirPopup()).toBe('capturando')
    await foto('3-capturando')
    const disco = await armazem()
    expect(Object.keys(disco.renovacao as object).sort()).toEqual(['dados', 'expira_em', 'iv'])
    // A chave que cifra existe no navegador e não pode ser exportada.
    expect(await chavesDoCofre()).toEqual([false])
    const [vinculado] = chamadas('extensao.vincular').slice(-1)
    expect(Object.keys(vinculado!.entrada).sort()).toEqual(['codigo', 'versao_extensao'])
  })

  it('o portal não fala com a extensão nem o script de conteúdo lê o armazenamento', async () => {
    await portal.goto(PORTAL)
    expect(await portal.evaluate(() => typeof (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome?.runtime?.sendMessage)).toBe('undefined')
    const lido = await popup.evaluate(async () => {
      const [aba] = await chrome.tabs.query({ url: 'https://cav.receita.fazenda.gov.br/*' })
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: aba!.id! },
        func: () => chrome.storage.local.get(null).then(() => 'leu', () => 'recusado'),
      })
      return r!.result
    })
    expect(lido).toBe('recusado')
  })

  it('envia o pulso só com o identificador, uma vez por minuto', async () => {
    await usarPortal()
    const [pulso] = await ateQue(() => (chamadas('extensao.pulso').length ? chamadas('extensao.pulso') : null), 'primeiro pulso')
    expect(Object.keys(pulso!.entrada).sort()).toEqual(['cnpj_detectado', 'em', 'metodo_deteccao', 'portal', 'versao_extensao'])
    expect(pulso!.entrada).toMatchObject({ portal: 'px-1', cnpj_detectado: CNPJ_CLIENTE, metodo_deteccao: 'identificacao' })
    expect(pulso!.chave).toBe(`pulso:dsp-1:${String(pulso!.entrada.em).slice(0, 16)}`)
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
    expect(chamadas('extensao.pausar').map((c) => c.entrada.ate)).toEqual(['30min', 'retomar'])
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

  const pararServiceWorker = async () => {
    const cdp = await a.contexto.newCDPSession(popup)
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    await cdp.detach()
  }
  const fila = async () => (await armazem()).fila as { entrada: { em?: string } }[]

  it('sem conexão, guarda na fila; com o service worker encerrado, o atraso vai num lote', async () => {
    a.servidor.estado.foraDoAr = true
    const antes = chamadas('extensao.pulso').length
    await novoMinuto()
    await usarPortal()
    await ateQue(async () => (await fila())?.length === 1, 'pulso na fila')
    // Mais dois minutos de atraso, plantados como a extensão os guardaria.
    await popup.evaluate(async () => {
      const { fila } = (await chrome.storage.local.get('fila')) as { fila: { entrada: { em: string }; chave: string; criado_em: number }[] }
      const velhos = [1, 2].map((m) => {
        const t = Date.now() - m * 3_600_000
        return { ...fila[0]!, entrada: { ...fila[0]!.entrada, em: new Date(t).toISOString() }, chave: `pulso:velho:${m}`, criado_em: t }
      })
      await chrome.storage.local.set({ fila: [...velhos.reverse(), ...fila] })
    })
    expect(await abrirPopup()).toBe('sem_conexao')
    await foto('5-sem-conexao')
    expect((await armazem()).recuo).toMatchObject({ falhas: expect.any(Number) })
    await pararServiceWorker()
    a.servidor.estado.foraDoAr = false
    const tokens = chamadas('token').length
    await popup.evaluate(() => chrome.storage.local.set({ ultimoLote: 0 }))
    await pedir({ tipo: 'atualizar' })
    await ateQue(async () => (await fila()).length === 0, 'fila escoada')
    const novas = chamadas('extensao.pulso').slice(antes)
    const lote = novas.find((c) => c.entrada.pulsos)
    expect((lote!.entrada.pulsos as unknown[]).length).toBeGreaterThanOrEqual(2)
    expect(novas.filter((c) => c.entrada.pulsos)).toHaveLength(1)
    expect((await armazem()).recuo).toBeNull()
    // O token de acesso se perdeu com o service worker: foi renovado.
    expect(chamadas('token').length).toBeGreaterThan(tokens)
    expect(await abrirPopup()).toBe('capturando')
  })

  it('resposta da renovação perdida e service worker encerrado: repete com o token guardado', async () => {
    await pararServiceWorker()
    const antes = chamadas('token').length
    a.servidor.estado.perderRenovacao = true
    const pendurado = pedir({ tipo: 'atualizar' }).catch(() => {})
    await ateQue(() => chamadas('token').length === antes + 1, 'renovação que o servidor não responde')
    await pararServiceWorker()
    await pendurado
    // A próxima chamada renova com o token que está gravado, que ainda vale.
    await pedir({ tipo: 'atualizar' })
    await ateQue(() => chamadas('token').length >= antes + 2, 'renovação repetida')
    // A repetição imediata recebe 409 (o giro é recente); a seguinte, com o mesmo token, passa.
    await ateQue(() => chamadas('token').length === antes + 3, 'nova tentativa depois do 409')
    const usados = chamadas('token').slice(antes).map((c) => c.entrada.renovacao)
    expect(new Set(usados).size).toBe(1)
    await ateQue(async () => ((await armazem()).fila as unknown[]).length === 0, 'fila em dia')
    expect(a.servidor.estado.revogado).toBe(false)
    expect((await armazem()).revogada).not.toBe(true)
  })

  it('a configuração com hash errado não substitui a última boa', async () => {
    const antes = (await armazem()).configuracao
    a.servidor.estado.hashErrado = true
    a.servidor.estado.portais = [...a.servidor.estado.portais, { id: 'px-99', portal: 'Intruso', dominio: 'intruso.com.br', leitura: '' }]
    await pedir({ tipo: 'atualizar' })
    expect((await armazem()).configuracao).toEqual(antes)
    a.servidor.estado.hashErrado = false
  })

  it('só pede ao navegador os domínios da lista do servidor, e nenhum amplo', async () => {
    a.servidor.estado.portais = [
      ...a.servidor.estado.portais.filter((p) => p.id !== 'px-99'),
      { id: 'px-20', portal: 'ISS do município', dominio: 'iss.campinas.sp.gov.br, *.gov.br, *.com.br e outros', leitura: 'a definir' },
    ]
    await pedir({ tipo: 'atualizar' })
    const opcoes = await paginaDaExtensao(a.contexto, a.id, 'opcoes.html')
    await opcoes.waitForSelector('[data-estado]')
    await opcoes.evaluate(() => {
      const w = window as unknown as { pedidos: unknown[] }
      w.pedidos = []
      chrome.permissions.request = (async (p: unknown) => (w.pedidos.push(p), false)) as typeof chrome.permissions.request
    })
    await opcoes.click('section:has(h2:text("Portais da lista")) button:has-text("Permitir")')
    expect(await opcoes.evaluate(() => (window as unknown as { pedidos: unknown[] }).pedidos)).toEqual([{ origins: ['https://iss.campinas.sp.gov.br/*'] }])
    expect(await opcoes.evaluate(async () => (await chrome.permissions.getAll()).origins)).not.toContain('https://*/*')
    await opcoes.close()
  })

  const baixar = async (seletor: string) => {
    await portal.bringToFront()
    await portal.click(seletor)
    await ateQue(async () => ((await pedir({ tipo: 'pendentes' })) as { dados: unknown[] }).dados.length === 1, 'download pendente')
    await abrirPopup()
  }

  const conferir = async () => popup.click('button:has-text("Conferir")')

  it('download no portal: pergunta, confere o CNPJ e só envia com o clique', async () => {
    const antes = a.servidor.estado.pedidos['/darf.pdf'] ?? 0
    await baixar('#darf')
    await popup.waitForSelector('button:has-text("Conferir")')
    // Abrir o aviso não pede o arquivo de novo ao portal: só o download em si.
    expect(a.servidor.estado.pedidos['/darf.pdf']).toBe(antes + 1)
    await abrirPopup()
    await conferir()
    await popup.waitForSelector('[data-destino]')
    await abrirPopup()
    await popup.waitForSelector('[data-destino]')
    expect(a.servidor.estado.pedidos['/darf.pdf']).toBe(antes + 2)
    expect(await popup.textContent('[data-atendimento]')).toContain('Tarefa em andamento: Padaria Pão Quente (11.222.333/0001-81)')
    expect(await popup.textContent('[data-destino]')).toBe('Guardar em Padaria Pão Quente › 2026 › 10 › guias?')
    expect(await popup.textContent('[data-download]')).toContain('11.222.333/0001-81')
    await foto('6-download')
    expect(chamadas('documento.preparar_envio')).toEqual([])
    await popup.click('button:has-text("Guardar")')
    await ateQue(() => a.servidor.estado.registrados.length === 1, 'documento registrado')
    expect(a.servidor.estado.registrados[0]).toMatchObject({ cliente_id: 'c1', origem_portal: 'px-1', competencia: '2026-10' })
    expect(JSON.stringify(a.servidor.estado.chamadas)).not.toContain('URL-SECRETA')
  })

  it('CNPJ do arquivo diferente do cliente: não sugere destino', async () => {
    await baixar('#alheio')
    await conferir()
    await popup.waitForSelector('[data-divergencia]')
    expect(await popup.locator('button:has-text("Guardar")').count()).toBe(0)
    await popup.click('button:has-text("Dispensar")')
    await ateQue(async () => (await popup.locator('[data-download]').count()) === 0, 'dispensado')
  })

  it('a tarefa mudou depois do download: não sugere destino nem busca o arquivo', async () => {
    await baixar('#darf')
    const antes = a.servidor.estado.pedidos['/darf.pdf']
    const cliente = a.servidor.estado.cliente
    a.servidor.estado.cliente = { id: 'c2', nome: 'Outra Empresa', documento: '45.723.174/0001-10' }
    await abrirPopup()
    await popup.waitForSelector('[data-divergencia="cliente_mudou"]')
    expect(await popup.locator('button:has-text("Guardar"), button:has-text("Conferir")').count()).toBe(0)
    expect(a.servidor.estado.pedidos['/darf.pdf']).toBe(antes)
    a.servidor.estado.cliente = cliente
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

  const dispensarTudo = async () => {
    await popup.click('button:has-text("Dispensar")')
    await ateQue(async () => (await popup.locator('[data-download]').count()) === 0, 'dispensado')
  }
  const esquecerPistas = () => popup.evaluate(() => chrome.storage.session.set({ deteccoes: {} }))
  const semTexto = { name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 recibo') }

  it('arrastar: só o arquivo do tamanho baixado, com o nome dele na tela', async () => {
    await baixar('#blob')
    const [pagina] = await Promise.all([a.contexto.waitForEvent('page'), popup.click('button:has-text("Arrastar o arquivo")')])
    await pagina.waitForSelector('input[type="file"]', { state: 'attached' })
    await pagina.setInputFiles('input[type="file"]', { ...semTexto, name: 'outro.pdf', buffer: Buffer.from('%PDF-1.4 outro arquivo') })
    await pagina.waitForSelector('[data-outro-arquivo]')
    expect(await pagina.locator('button:has-text("Guardar")').count()).toBe(0)
    await pagina.setInputFiles('input[type="file"]', semTexto)
    await pagina.waitForSelector('[data-destino]')
    expect(await pagina.textContent('[data-download] h2')).toBe('x.pdf')
    await pagina.close()
    await abrirPopup()
    await dispensarTudo()
  })

  it('sem tarefa aberta, o último cliente visto não é destino nem é chamado de tarefa', async () => {
    a.servidor.estado.tarefa = null
    await baixar('#darf')
    await popup.waitForSelector('[data-download] button')
    expect(await popup.locator('button:has-text("Guardar"), button:has-text("Conferir")').count()).toBe(0)
    await ateQue(async () => (await popup.textContent('[data-atendimento]'))?.includes('Último cliente visto'), 'texto do atendimento')
    expect(await popup.textContent('[data-atendimento]')).not.toContain('Tarefa em andamento')
    await dispensarTudo()
    a.servidor.estado.tarefa = { id: 't1', titulo: 'Fechamento' }
  })

  it('portal mostrando outra empresa, ou nenhuma, com arquivo ilegível: não sugere', async () => {
    for (const [consulta, bloqueio] of [['cnpj=45723174000110', 'portal_diverge'], ['semcnpj=1', 'sem_confirmacao']] as const) {
      await portal.bringToFront()
      await esquecerPistas()
      await portal.goto(`${PORTAL}?${consulta}`)
      await portal.waitForTimeout(1_000)
      await baixar('#blob')
      const [pagina] = await Promise.all([a.contexto.waitForEvent('page'), popup.click('button:has-text("Arrastar o arquivo")')])
      await pagina.waitForSelector('input[type="file"]', { state: 'attached' })
      await pagina.setInputFiles('input[type="file"]', semTexto)
      await pagina.waitForSelector(`[data-divergencia="${bloqueio}"]`)
      await pagina.close()
      await abrirPopup()
      await dispensarTudo()
    }
    await portal.goto(PORTAL)
    await esquecerPistas()
  })

  it('duas abas do mesmo portal: a aba não confirma, e a pessoa escolhe o cliente na busca', async () => {
    const segunda = await a.contexto.newPage()
    await segunda.goto(PORTAL)
    await segunda.waitForTimeout(500)
    await esquecerPistas()
    await baixar('#blob')
    const [pagina] = await Promise.all([a.contexto.waitForEvent('page'), popup.click('button:has-text("Arrastar o arquivo")')])
    await pagina.waitForSelector('input[type="file"]', { state: 'attached' })
    await pagina.setInputFiles('input[type="file"]', semTexto)
    await pagina.waitForSelector('[data-divergencia="sem_confirmacao"]')
    await pagina.fill('[data-busca]', 'maria')
    await pagina.click('button:has-text("Buscar")')
    await pagina.click('button:has-text("Maria da Silva")')
    await pagina.click('button:has-text("Guardar")')
    await pagina.waitForSelector('.sucesso')
    expect(a.servidor.estado.chamadas.findLast((x) => x.nome === 'documento.preparar_envio')!.entrada.cliente_id).toBe('c2')
    await pagina.close()
    await segunda.close()
    await abrirPopup()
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

  const vincular = async () => {
    await pedir({ tipo: 'vincular_abrir' })
    const vinculo = await ateQue(() => a.contexto.pages().find((p) => p.url().startsWith('https://app.heild.test/#/extensao')), 'página de vínculo')
    await vinculo.click('#aceitar')
    await ateQue(async () => (await vinculo.textContent('output'))?.includes('"ok":true'), 'resposta do vínculo')
    await vinculo.close()
  }

  it('token de renovação já substituído e usado, apresentado de novo, revoga o dispositivo', async () => {
    await vincular()
    const { renovacao: copia } = await armazem()
    for (let i = 0; i < 2; i++) {
      // Cada volta renova: a segunda usa o sucessor, e o token copiado morre.
      await pararServiceWorker()
      await pedir({ tipo: 'atualizar' })
    }
    expect((await armazem()).revogada).not.toBe(true)
    await popup.evaluate((r) => chrome.storage.local.set({ renovacao: r }), copia)
    await pararServiceWorker()
    await pedir({ tipo: 'atualizar' })
    await ateQue(async () => (await armazem()).revogada === true, 'revogação por reuso')
    expect((await armazem()).renovacao).toBeNull()
  })

  it('desvincular avisa o servidor e apaga tudo; sem conexão, apaga do mesmo jeito', async () => {
    for (const foraDoAr of [false, true]) {
      await vincular()
      a.servidor.estado.foraDoAr = foraDoAr
      const antes = chamadas('extensao.desvincular').length
      await pedir({ tipo: 'desvincular' })
      expect(chamadas('extensao.desvincular').length).toBe(antes + (foraDoAr ? 0 : 1))
      const disco = await armazem()
      expect([disco.vinculo, disco.renovacao, disco.fila]).toEqual([undefined, undefined, undefined])
      expect(await abrirPopup()).toBe('desvinculada')
      expect(await popup.locator('[data-sem-aviso]').count()).toBe(foraDoAr ? 1 : 0)
      expect(await popup.evaluate(() => chrome.storage.session.get(null))).toEqual({})
      expect(await chavesDoCofre()).toEqual([])
      a.servidor.estado.foraDoAr = false
    }
  })

  it('o servidor simulado não recusou nenhuma chamada fora do contrato', () => {
    expect(a.servidor.estado.recusas).toEqual([])
  })
})

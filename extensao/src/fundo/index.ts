/**
 * O service worker. Não guarda estado próprio (só o token de acesso, que se renova): cada
 * acordada lê o `chrome.storage`. Os ouvintes são registrados de cara, como o MV3 pede.
 */
import { MensagemVincular, SaidaVincular } from '../contrato.ts'
import { ORIGENS_APP } from '../ambiente.ts'
import { ESPERA_VINCULO_MS, estadoDe } from '../nucleo/estado.ts'
import { NA_API, novaPausa, type ModoPausa } from '../nucleo/pausa.ts'
import { PORTAIS_PADRAO } from '../nucleo/portais.ts'
import type { Identificacao } from '../nucleo/deteccao.ts'
import { apagarChave } from './cofre.ts'
import { chamar, chamarAberta, esquecerAcesso, FalhaApi, guardarTokens, renovar } from './api.ts'
import { gravar, ler, lerTudo, trancarArmazem } from './armazem.ts'
import { registrarEntrada, situacaoDaAba, tique } from './captura.ts'
import { atualizarConfiguracao, dominiosExtras, portaisDe, registrarPortaisExtras } from './configuracao.ts'
import { colocarNaFila, escoar } from './envio.ts'
import * as downloads from './downloads.ts'

export const enderecoDeVinculo = () => `${ORIGENS_APP[0]}/extensao/vincular?extensao=${chrome.runtime.id}`

async function vincular(codigo: string) {
  const d = SaidaVincular.parse(await chamarAberta('extensao.vincular', { codigo }))
  esquecerAcesso()
  // Pode ser outra conta: nada do vínculo anterior segue. A pausa fica, porque é da pessoa.
  await gravar({ revogada: false, desatualizada: false, semConexao: false, fila: [], configuracao: null, ultimoMinuto: null, recuo: null, ultimoLote: 0, tamanhoLote: null })
  await chrome.storage.session.clear()
  await guardarTokens(d)
  await gravar({
    vinculo: { dispositivo_id: d.dispositivo_id },
    vinculandoDesde: null,
  })
  await atualizarConfiguracao()
  await atualizarIcone()
}

async function desvincular() {
  const { vinculo, revogada } = await ler('vinculo', 'revogada')
  // Avisa o servidor, se der. A limpeza local acontece de qualquer jeito.
  if (vinculo && !revogada)
    await chamar('extensao.revogar', { dispositivo_id: vinculo.dispositivo_id }, `desvincular:${vinculo.dispositivo_id}`).catch(() => {})
  esquecerAcesso()
  await apagarChave()
  await chrome.storage.local.clear()
  await chrome.storage.session.clear()
  await registrarPortaisExtras()
  await atualizarIcone()
}

async function pausar(modo: ModoPausa) {
  const agora = new Date()
  const { vinculo } = await ler('vinculo')
  if (!vinculo) return
  const pausa = modo === 'religar' ? null : novaPausa(modo, agora)
  await gravar({ pausa })
  await colocarNaFila({
    ferramenta: 'extensao.pausar',
    entrada: { ate: NA_API[modo] },
    chave: `pausa:${vinculo.dispositivo_id}:${agora.getTime()}`,
    criado_em: agora.getTime(),
  })
  await atualizarIcone()
  await escoar(true)
}

/** O ícone diz o estado; o título, se a aba é de um portal da lista (05, 3.6). */
async function atualizarIcone() {
  const tudo = await lerTudo()
  const estado = estadoDe({ ...tudo, agora: Date.now() })
  const pendentes = (await downloads.listarPendentes()).length
  const marca = estado === 'pausada' ? 'II' : ['revogada', 'desatualizada', 'aguardando_ciencia'].includes(estado) ? '!' : pendentes ? String(pendentes) : ''
  await chrome.action.setBadgeText({ text: marca })
  const [aba] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (aba?.id === undefined) return
  const { portal, ativo } = await situacaoDaAba(aba.url)
  await chrome.action.setTitle({ tabId: aba.id, title: !portal ? 'Heild: fora da lista' : ativo ? 'Heild: ativa neste portal' : 'Heild: parada neste portal' })
}

async function painel(url: string | undefined) {
  const { tudo, portal, estado, ativo } = await situacaoDaAba(url)
  return {
    estado,
    ativo,
    portal: portal?.nome ?? null,
    vinculada: !!tudo.vinculo,
    pausa: tudo.pausa,
    naFila: tudo.fila.length,
    portais: (tudo.configuracao ? portaisDe(tudo.configuracao) : PORTAIS_PADRAO).map((p) => ({ nome: p.nome, dominios: p.dominios, ligado: p.ligado })),
    captura: tudo.configuracao?.captura_downloads ?? null,
    extras: await dominiosExtras(),
    enderecoDeVinculo: enderecoDeVinculo(),
  }
}
export type Painel = Awaited<ReturnType<typeof painel>>

/** As mensagens das páginas da própria extensão (popup, opções, arquivo). */
type Pedido =
  | { tipo: 'painel'; url?: string }
  | { tipo: 'vincular_abrir' }
  | { tipo: 'desvincular' }
  | { tipo: 'pausar'; modo: ModoPausa }
  | { tipo: 'atualizar' }
  | { tipo: 'permissoes_mudaram' }
  | { tipo: 'pendentes' }
  | { tipo: 'contexto'; id: number }
  | { tipo: 'preparar'; id: number; sha: string; entrada: unknown }
  | { tipo: 'registrar'; id: number; entrada: unknown }
  | { tipo: 'dispensar'; id: number }

async function daExtensao(m: Pedido): Promise<unknown> {
  switch (m.tipo) {
    case 'painel':
      return painel(m.url)
    case 'vincular_abrir':
      await gravar({ vinculandoDesde: Date.now() })
      await chrome.tabs.create({ url: enderecoDeVinculo() })
      return null
    case 'desvincular':
      return desvincular()
    case 'pausar':
      return pausar(m.modo)
    case 'atualizar':
      await atualizarConfiguracao()
      await escoar(true)
      return atualizarIcone()
    case 'permissoes_mudaram':
      downloads.escutarDownloads()
      return registrarPortaisExtras()
    case 'pendentes':
      return downloads.listarPendentes()
    case 'contexto':
      return downloads.contexto(m.id)
    case 'preparar':
      return downloads.preparar(m.entrada, m.id, m.sha)
    case 'registrar':
      return downloads.registrar(m.entrada, m.id)
    case 'dispensar':
      return downloads.dispensar(m.id)
  }
}

/** As mensagens do script dos portais. A página não é confiável: só três tipos, sem devolver nada da conta. */
type DoPortal = { tipo: 'situacao' } | { tipo: 'entrada'; em: number } | { tipo: 'tique'; identificacao: Identificacao }

async function doPortal(m: DoPortal, sender: chrome.runtime.MessageSender) {
  const { portal, ativo } = await situacaoDaAba(sender.url)
  if (m.tipo === 'situacao') return { ativo, identificacao: ativo ? portal!.identificacao : null }
  if (!ativo || sender.tab?.id === undefined) return null
  if (m.tipo === 'entrada') await registrarEntrada(sender.tab.id, m.em)
  else if (m.tipo === 'tique') await tique(sender, m.identificacao)
  return null
}

chrome.runtime.onMessage.addListener((m, sender, responder) => {
  if (sender.id !== chrome.runtime.id) return false
  const interna = sender.url?.startsWith(chrome.runtime.getURL(''))
  const tarefa = interna ? daExtensao(m as Pedido) : doPortal(m as DoPortal, sender)
  tarefa.then(
    (dados) => responder({ ok: true, dados }),
    (e: unknown) => responder({ ok: false, erro: e instanceof Error ? e.message : 'Algo deu errado.' }),
  )
  return true
})

/** A página da Heild entrega o código de uso único (só as origens de `externally_connectable`). */
chrome.runtime.onMessageExternal.addListener((m, sender, responder) => {
  if (!sender.url || !ORIGENS_APP.includes(new URL(sender.url).origin)) return false
  const msg = MensagemVincular.safeParse(m)
  if (!msg.success) return false
  void (async () => {
    // Só depois de a pessoa clicar em "Vincular" aqui: a página sozinha não troca a conta.
    const { vinculandoDesde } = await ler('vinculandoDesde')
    if (vinculandoDesde === null || Date.now() - vinculandoDesde > ESPERA_VINCULO_MS)
      return responder({ ok: false, erro: 'Comece pelo botão "Vincular" no ícone da extensão.' })
    try {
      await vincular(msg.data.codigo)
      responder({ ok: true })
    } catch (e) {
      responder({ ok: false, erro: e instanceof FalhaApi ? e.message : 'Não consegui vincular.' })
    }
  })()
  return true
})

async function acordar() {
  await trancarArmazem()
  await chrome.action.setBadgeBackgroundColor({ color: COR_AVISO })
  if (!(await chrome.alarms.get('minuto'))) await chrome.alarms.create('minuto', { periodInMinutes: 1 })
  if (!(await chrome.alarms.get('configuracao'))) await chrome.alarms.create('configuracao', { periodInMinutes: 15 })
  // O service worker morreu no meio de uma renovação: repete já, com o que está gravado.
  const { renovando } = await ler('renovando')
  if (renovando !== null) await renovar().catch(() => {})
}

declare const __COR_AVISO__: string
const COR_AVISO = __COR_AVISO__

chrome.alarms.onAlarm.addListener((a) => {
  void (async () => {
    if (a.name === 'configuracao') await atualizarConfiguracao()
    await escoar()
    await atualizarIcone()
  })()
})
chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    await trancarArmazem()
    await gravar({ desatualizada: false })
    await registrarPortaisExtras()
    await atualizarConfiguracao()
  })()
})
chrome.runtime.onStartup.addListener(() => void atualizarConfiguracao().then(() => escoar()).then(atualizarIcone))
chrome.tabs.onActivated.addListener(() => void atualizarIcone())
chrome.tabs.onUpdated.addListener((_id, mudanca) => {
  if (mudanca.status === 'complete') void atualizarIcone()
})
chrome.permissions.onAdded.addListener(() => {
  downloads.escutarDownloads()
  void registrarPortaisExtras()
})
downloads.aoMudarPendentes(atualizarIcone)
downloads.escutarDownloads()
void acordar()

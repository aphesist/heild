/**
 * Roda só nos domínios da lista. Sem a extensão capturando, não lê a página e não envia nada;
 * guarda em memória apenas o instante da última tecla ou clique (nunca qual). Capturando: avisa
 * esse instante e, no quadro principal, a cada 10 s manda o identificador do cliente. Nenhum conteúdo, URL ou título sai daqui.
 */
import { identificar } from '../nucleo/deteccao.ts'
import { JANELA_ENTRADA_MS } from '../nucleo/pulso.ts'
import type { Portal } from '../contrato.ts'

const CADA_MS = 10_000
const principal = window === window.top
let situacao: { ativo: boolean; identificacao: Portal['identificacao'] | null } = { ativo: false, identificacao: null }
let ultimaEntrada = 0

async function mandar<T>(m: unknown): Promise<T | null> {
  try {
    const r = (await chrome.runtime.sendMessage(m)) as { ok: boolean; dados: T } | undefined
    return r?.ok ? r.dados : null
  } catch {
    if (!chrome.runtime?.id) parar() // extensão atualizada ou removida: este script ficou órfão
    return null
  }
}

let ultimoAviso = 0
async function avisarEntrada() {
  if (!situacao.ativo || ultimaEntrada <= ultimoAviso || Date.now() - ultimaEntrada > JANELA_ENTRADA_MS) return
  ultimoAviso = ultimaEntrada
  await mandar({ tipo: 'entrada', em: ultimaEntrada })
}

function aoInteragir(e: Event) {
  if (!e.isTrusted) return
  ultimaEntrada = Date.now()
  if (ultimaEntrada - ultimoAviso >= 5_000) void avisarEntrada()
}

async function passo() {
  if (document.visibilityState !== 'visible') return
  situacao = (await mandar<typeof situacao>({ tipo: 'situacao' })) ?? { ativo: false, identificacao: null }
  if (!situacao.ativo) return
  await avisarEntrada()
  if (!principal || !document.hasFocus()) return
  await mandar({ tipo: 'tique', identificacao: identificar(location.href, document, { identificacao: situacao.identificacao! }) })
}

const EVENTOS = ['keydown', 'pointerdown'] as const
let relogio: ReturnType<typeof setInterval> | undefined
function parar() {
  clearInterval(relogio)
  for (const e of EVENTOS) removeEventListener(e, aoInteragir, true)
}

// No download, o service worker pergunta quem o portal mostra agora (só o quadro principal responde).
chrome.runtime.onMessage.addListener((m: { tipo?: string }, remetente, responder) => {
  if (remetente.id !== chrome.runtime.id || m.tipo !== 'identificar' || !principal || !situacao.ativo) return
  responder(identificar(location.href, document, { identificacao: situacao.identificacao! }))
})

for (const e of EVENTOS) addEventListener(e, aoInteragir, { capture: true, passive: true })
relogio = setInterval(() => void passo(), CADA_MS)
// Voltou à aba: não espera o próximo passo para saber se está capturando.
document.addEventListener('visibilitychange', () => void passo())
void passo()

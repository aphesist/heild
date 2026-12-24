import { useEffect, useSyncExternalStore } from 'react'
import type { LacunaServidor, PedidoRespondido, PreviaServidor, SuposicaoServidor, ValorResposta } from '@/dados/resposta-heild'
import type { ConfigValor, ParteRascunho, QualquerValor } from '@/components/kit/valor-editavel/tipos'
import { banco } from '@/nucleo/banco'
import { rotuloSetorCurto } from '@/nucleo/permissoes'
import { repos } from '@/nucleo/repositorios'
import type { CampoSuposicao, Suposicao } from '@/lib/suposicoes'
import { adaptadorDaApi, competenciaParaApi, competenciaParaTela } from './cartoes-servidor'

/**
 * O Assistente de verdade (modo `api`): pedir, acompanhar, prever as suposições e preencher lacunas
 * pelas ferramentas `assistente.*`. No modo local ninguém chama isto: os chats seguem simulados.
 *
 * A conversa guarda só o id do pedido. O que o integrante respondeu é lido na hora, porque muda
 * (na fila, esperando aprovação, concluído) e porque só quem pediu pode ler (sigilo do servidor).
 */

/** O Assistente responde pelo servidor? (Só no modo `api`.) */
export const assistenteNoServidor = () => adaptadorDaApi() !== null

export interface AnexosPedido {
  clienteId?: string
  documentoId?: string
  /** Como a tela escreve: `10/2026`. */
  competencia?: string
}
const anexosParaApi = (a: AnexosPedido) => ({
  ...(a.clienteId ? { cliente_id: a.clienteId } : {}),
  ...(a.documentoId ? { documento_id: a.documentoId } : {}),
  ...(a.competencia ? { competencia: competenciaParaApi(a.competencia) } : {}),
})

/** O que a pessoa deixou na faixa de suposições vira o anexo do pedido (o padrão da tela não é dito por ela). */
export function anexosDasSuposicoes(suposicoes: Suposicao[] | undefined): AnexosPedido {
  const valor = (c: CampoSuposicao) => suposicoes?.find((s) => s.campo === c && s.origem !== 'padrao')?.valor
  const cliente = valor('cliente')
  const competencia = valor('competencia')
  return { ...(cliente ? { clienteId: String(cliente) } : {}), ...(competencia ? { competencia: String(competencia) } : {}) }
}

/* ---------- Prévia das suposições ---------- */

/** O que o servidor vai supor do pedido, em regras (sem modelo e sem abrir pedido). `null` quando ele não respondeu. */
export async function preverSuposicoes(texto: string, anexos: AnexosPedido, sinal: AbortSignal): Promise<PreviaServidor | null> {
  const api = adaptadorDaApi()
  if (!api) return null
  // `usar_modelo: false`: a prévia roda a cada pausa de digitação, e a API ainda não tem fornecedor de modelo.
  const r = await api.chamarFerramenta<PreviaServidor>('assistente.prever_suposicoes', { texto: texto.slice(0, 4000), anexos: anexosParaApi(anexos), usar_modelo: false }, { sinal })
  return r.dados
}

/** As suposições do servidor que a faixa da tela mostra (o resto, como o documento, não é um campo dela). */
export function suposicoesParaTela(lista: SuposicaoServidor[]): Suposicao[] {
  const saida: Suposicao[] = []
  for (const s of lista) {
    if (s.valor === null || typeof s.valor === 'boolean') continue
    const origem = s.origem === 'modelo' ? 'ia' : 'regra'
    if (s.campo === 'cliente_id') saida.push({ campo: 'cliente', valor: s.valor, origem })
    else if (s.campo === 'competencia') saida.push({ campo: 'competencia', valor: competenciaParaTela(String(s.valor)), origem })
    else if (s.campo === 'setor') saida.push({ campo: 'setor', valor: s.valor, origem })
    else if (s.campo === 'valor') {
      const n = Number(String(s.valor).replace(/[^\d,]/g, '').replace(',', '.'))
      if (!Number.isNaN(n)) saida.push({ campo: 'valor', valor: n, origem })
    }
  }
  return saida
}

/* ---------- Pedir e acompanhar ---------- */

interface Leitura {
  dados?: PedidoRespondido
  /** Por que não deu para ler (pedido de outra pessoa, sem conexão). */
  erro?: string
}
let leituras: Record<string, Leitura> = {}
const ouvintes = new Set<() => void>()
const guardar = (id: string, l: Leitura) => {
  leituras = { ...leituras, [id]: l }
  ouvintes.forEach((o) => o())
}
const assinar = (f: () => void) => (ouvintes.add(f), () => void ouvintes.delete(f))
// A resposta é de quem pediu: quem entra depois não a encontra aqui.
banco.aoTrocarSessao(() => (leituras = {}))

const resumido = (texto: string) => (texto.length > 60 ? `${texto.slice(0, 57).trimEnd()}…` : texto)

/** Abre o pedido. Devolve o id, para a conversa guardar, ou o motivo de não ter aberto. */
export async function pedirAoAssistente(texto: string, anexos: AnexosPedido): Promise<{ pedidoId: string } | { erro: string }> {
  const api = adaptadorDaApi()
  if (!api) return { erro: 'O Assistente do servidor não está ligado.' }
  try {
    const r = await api.chamarFerramenta<PedidoRespondido>('assistente.pedir', { texto: texto.slice(0, 4000), anexos: anexosParaApi(anexos) }, { escreve: true, oque: `o pedido “${resumido(texto)}”` })
    if (!r.dados) return { erro: r.mensagem ?? 'O servidor não aceitou o pedido.' }
    guardar(r.dados.pedido_id, { dados: r.dados })
    return { pedidoId: r.dados.pedido_id }
  } catch {
    return { erro: 'Não consegui falar com o servidor. Tente de novo em instantes.' }
  }
}

async function lerPedido(id: string): Promise<void> {
  const api = adaptadorDaApi()
  if (!api) return
  try {
    const r = await api.chamarFerramenta<PedidoRespondido>('assistente.obter', { pedido_id: id, formato: 'heild.resposta@2' })
    if (r.dados) guardar(id, { dados: r.dados })
    else guardar(id, { ...leituras[id], erro: r.status === 403 ? 'Só quem fez este pedido vê a resposta.' : (r.mensagem ?? 'Não consegui ler a resposta.') })
  } catch {
    // Sem conexão: o que já foi lido fica na tela e a próxima volta tenta de novo.
  }
}

/** Ainda pode mudar sozinho: em andamento (perto) ou esperando uma pessoa (de longe). */
const EM_ANDAMENTO = new Set(['na_fila', 'em_execucao'])
const ESPERA_PESSOA = new Set(['aguardando_aprovacao', 'nao_consegui'])

/** A resposta de um pedido, relida enquanto ele anda. `undefined` até a primeira leitura. */
export function usePedidoRespondido(id: string): Leitura | undefined {
  const leitura = useSyncExternalStore(assinar, () => leituras[id] as Leitura | undefined)
  useEffect(() => {
    let vivo = true
    let vez = 0
    /** A pessoa acabou de decidir ou de preencher: o motor retoma em segundos, então por um minuto a releitura é curta. */
    let agiuEm = 0
    const agiu = () => {
      vez = 0
      agiuEm = Date.now()
      void ler()
    }
    let t: number | undefined
    let lendo = false
    /** Pediram a releitura no meio de uma leitura: o que está vindo pode ser de antes da mudança. */
    let deNovo = false
    const ler = async () => {
      window.clearTimeout(t)
      if (!vivo) return
      if (lendo) {
        deNovo = true
        return
      }
      lendo = true
      do {
        deNovo = false
        await lerPedido(id)
      } while (deNovo && vivo)
      lendo = false
      if (vivo) agendar()
    }
    const agendar = () => {
      window.clearTimeout(t)
      const l = leituras[id]
      const tipo = l?.dados?.resposta.tipo
      if (l?.erro) return
      if (tipo && !EM_ANDAMENTO.has(tipo) && !ESPERA_PESSOA.has(tipo)) return
      // 1 s, 1,5 s, 2,2 s... até 15 s; esperando uma pessoa que ainda não agiu, sempre 15 s.
      const espera = tipo && ESPERA_PESSOA.has(tipo) && Date.now() - agiuEm > 60_000 ? 15_000 : Math.min(15_000, 1000 * 1.5 ** vez++)
      t = window.setTimeout(() => void ler(), espera)
    }
    if (leituras[id]?.dados) agendar()
    else void ler()
    // O cartão do pedido mudou (decidido aqui, em outra tela ou por outra pessoa): relê já.
    let antes = ''
    const estadoDoCartao = () => {
      const c = leituras[id]?.dados?.resposta.acao?.cartao_id
      return c ? `${c}:${banco.obter('cartao_aprovacao', c)?.status ?? ''}` : ''
    }
    antes = estadoDoCartao()
    const parar = banco.assinar(() => {
      const agora = estadoDoCartao()
      if (agora === antes) return
      // O cartão pode ter chegado ao cache antes da resposta que o cita: vale o estado de agora, não a passagem.
      const decidiu = agora !== '' && !agora.endsWith(':pendente') && !agora.endsWith(':')
      antes = agora
      if (decidiu) agiu()
    })
    // Quem acabou de preencher uma lacuna pede a releitura por aqui.
    const reler = (e: Event) => {
      if ((e as CustomEvent<string>).detail === id) agiu()
    }
    window.addEventListener(EVENTO_RELER, reler)
    return () => {
      vivo = false
      window.clearTimeout(t)
      parar()
      window.removeEventListener(EVENTO_RELER, reler)
    }
  }, [id])
  return leitura
}
const EVENTO_RELER = 'heild:reler-pedido'

/* ---------- Lacunas ---------- */

/** O seletor de uma lacuna, pelo tipo do dado e pelas opções que o servidor leu. */
export function configDaLacuna(l: LacunaServidor): ConfigValor {
  const opcoes = l.opcoes.filter((o) => o.valor !== null).map((o) => ({ valor: String(o.valor), rotulo: rotuloDaOpcao(o.rotulo) }))
  switch (l.tipo) {
    case 'competencia':
      return { tipo: 'competencia' }
    case 'data':
      return { tipo: 'data' }
    case 'setor':
      return { tipo: 'escolha', outra: false, opcoes: opcoes.length ? opcoes : Object.entries(rotuloSetorCurto).map(([valor, rotulo]) => ({ valor, rotulo })) }
    case 'cliente':
      return { tipo: 'entidade', buscar: 'Buscar cliente', outra: false, opcoes: opcoes.length ? opcoes : repos.clientes.listar().map((c) => ({ valor: c.id, rotulo: c.nome })) }
    default:
      // Categoria só aceita o que o contrato conhece; número e texto a pessoa pode escrever.
      if (opcoes.length) return { tipo: 'escolha', opcoes, outra: l.tipo !== 'categoria' && l.tipo !== 'procedimento' && l.tipo !== 'canal' }
      return { tipo: 'texto', ...(l.tipo === 'quantidade' ? { placeholder: 'Ex.: 12' } : {}) }
  }
}
const rotuloDaOpcao = (r: string) => (/^[a-z]+(_[a-z]+)+$/.test(r) ? r.replace(/_/g, ' ') : r)

/** O texto da resposta, inteiro, com cada marcador "[rótulo]" no lugar da lacuna dele. */
export function partesDaResposta(texto: string, lacunas: LacunaServidor[]): ParteRascunho[] {
  const def = (l: LacunaServidor): ParteRascunho => ({ lacuna: { id: l.id, pergunta: l.rotulo.toLowerCase(), config: configDaLacuna(l) } })
  const partes: ParteRascunho[] = []
  let i = 0
  for (const l of lacunas.filter((x) => x.posicao).sort((a, b) => a.posicao!.inicio - b.posicao!.inicio)) {
    if (l.posicao!.inicio < i) continue
    partes.push(texto.slice(i, l.posicao!.inicio), def(l))
    i = l.posicao!.fim
  }
  partes.push(texto.slice(i))
  // O texto tem limite: a lacuna que não coube nele vem no fim.
  for (const l of lacunas.filter((x) => !x.posicao)) partes.push(' ', def(l))
  return partes.filter((p) => p !== '')
}

/** O valor escolhido, no tipo que o contrato espera (as opções voltam como vieram). */
function valorDaLacuna(l: LacunaServidor, v: QualquerValor | undefined): ValorResposta {
  if (v === undefined) return null
  const opcao = l.opcoes.find((o) => o.valor !== null && String(o.valor) === String(v))
  if (opcao) return opcao.valor
  return typeof v === 'number' ? v : l.tipo === 'competencia' ? competenciaParaApi(String(v)) : String(v).trim()
}

/** Preenche as lacunas e retoma o rascunho. Devolve o motivo quando o servidor não aceita. */
export async function preencherLacunas(pedidoId: string, lacunas: LacunaServidor[], valores: Record<string, QualquerValor | undefined>): Promise<string | null> {
  const api = adaptadorDaApi()
  if (!api) return 'O Assistente do servidor não está ligado.'
  try {
    const r = await api.chamarFerramenta('assistente.preencher_lacuna', { pedido_id: pedidoId, valores: Object.fromEntries(lacunas.map((l) => [l.id, valorDaLacuna(l, valores[l.id])])) }, { escreve: true, oque: `o que você preencheu em ${lacunas.map((l) => `“${l.rotulo}”`).join(', ')}` })
    if (!r.dados) return r.mensagem ?? 'O servidor não aceitou o que foi preenchido.'
    window.dispatchEvent(new CustomEvent(EVENTO_RELER, { detail: pedidoId }))
    return null
  } catch {
    return 'Não consegui falar com o servidor. O que você preencheu continua aqui.'
  }
}

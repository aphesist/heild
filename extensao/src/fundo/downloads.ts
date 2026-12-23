/** Captura de downloads (EXTENSAO, 2.1): nunca automática, só em portal da lista. */
import { Cnpj, SaidaClientes, SaidaContexto, SaidaPrepararEnvio, SaidaRegistrar, EntradaPrepararEnvio, EntradaRegistrar } from '../contrato.ts'
import { hostDeArmazenamento, nomeBase, podeRepetir, portalDoDownload, TAMANHO_MAXIMO, type ClienteDoArquivo } from '../nucleo/downloads.ts'
import { padraoDeHost, portalDaUrl } from '../nucleo/portais.ts'
import type { Identificacao } from '../nucleo/deteccao.ts'
import { HOSTS_ARMAZENAMENTO } from '../ambiente.ts'
import { downloadsLigados } from '../nucleo/estado.ts'
import { normalizarCnpj } from '../nucleo/cnpj.ts'
import { chamar } from './api.ts'
import { emSerie, gravarSessao, lerSessao, lerTudo, type Pendente, type SemCliente } from './armazem.ts'
import { PISTA_MS } from './captura.ts'
import { portaisDe } from './configuracao.ts'

const VALIDADE_MS = 24 * 3_600_000

/** O ícone é desenhado em um lugar só (o `index.ts`), que se inscreve aqui. */
let mudou: () => Promise<void> = async () => {}
export const aoMudarPendentes = (f: () => Promise<void>) => {
  mudou = f
}

async function ligados() {
  const tudo = await lerTudo()
  return downloadsLigados({ ...tudo, agora: Date.now() }) ? portaisDe(tudo.configuracao) : null
}

/**
 * O cliente em que a pessoa está. Sem tarefa aberta o servidor devolve o último cliente visto na
 * plataforma: isso serve para informar, nunca para decidir onde guardar.
 */
export async function atendimento(): Promise<{ emTarefa: boolean; cliente: ClienteDoArquivo | null }> {
  const r = SaidaContexto.parse(await chamar('timesheet.contexto_atual', {}))
  const cliente = r.cliente ? { id: r.cliente.id, nome: r.cliente.nome, cnpj: normalizarCnpj(r.cliente.documento) } : null
  return { emTarefa: !!r.tarefa, cliente }
}

type DaTarefa = { cliente: ClienteDoArquivo | null; semCliente?: SemCliente }

async function clienteDaTarefa(): Promise<DaTarefa> {
  const a = await atendimento()
  if (!a.emTarefa) return { cliente: null, semCliente: 'sem_tarefa' }
  return a.cliente ? { cliente: a.cliente } : { cliente: null, semCliente: 'tarefa_sem_cliente' }
}

const PRAZO_DA_ABA_MS = 1_500

/** Página travada não pode segurar o download: sem resposta no prazo, é como "nenhum". */
const perguntarAba = (aba: number) =>
  Promise.race([
    chrome.tabs.sendMessage(aba, { tipo: 'identificar' }, { frameId: 0 }).catch(() => null) as Promise<Identificacao | null | undefined>,
    new Promise<null>((r) => setTimeout(r, PRAZO_DA_ABA_MS, null)),
  ])

/**
 * O que o portal mostrava no momento do download. `cnpjPortal` é só o que a própria aba responde
 * agora; o que foi visto antes fica em `cnpjsAntes`, que bloqueia e nunca confirma.
 */
async function vistoNoPortal(portal: string, quando: number) {
  const portais = (await ligados()) ?? []
  const doPortal = (url: string | undefined) => !!url && portalDaUrl(url, portais)?.id === portal
  const [aba] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  // O navegador não diz de qual aba veio o download: com mais de uma do mesmo portal, nenhuma confirma.
  // A consulta é só pelos endereços do portal, coberta pela permissão de host (sem `tabs`).
  const dominios = portais.find((p) => p.id === portal)?.dominios ?? []
  // Sem saber quantas há, nenhuma confirma.
  const abertas = await chrome.tabs.query({ url: dominios.map(padraoDeHost) }).then((r) => r.filter((a) => doPortal(a.url)), () => null)
  const aqui = abertas && abertas.length <= 1 && doPortal(aba?.url) ? aba!.id : undefined
  const agora = aqui === undefined ? null : await perguntarAba(aqui)
  const pistas = ((await lerSessao('deteccoes'))[portal] ?? []).filter((d) => quando - d.em < PISTA_MS)
  return { cnpjPortal: Cnpj.safeParse(agora?.cnpj_detectado).data ?? null, cnpjsAntes: [...new Set(pistas.map((d) => d.cnpj))] }
}

async function aoCriar(d: chrome.downloads.DownloadItem) {
  const portais = await ligados()
  if (!portais || d.incognito) return
  const portal = portalDoDownload(d, portais)
  if (!portal) return // fora da lista: nada é guardado, nem o nome
  const em = Date.now()
  const visto = await vistoNoPortal(portal.id, em)
  // Sem resposta, o cliente fica desconhecido e o aviso não sugere destino.
  const daTarefa = await clienteDaTarefa().catch((): DaTarefa => ({ cliente: null, semCliente: 'sem_resposta' }))
  await emSerie('sessao', async () => {
    const p: Pendente = { id: d.id, portal: portal.id, portalNome: portal.nome, nome: nomeBase(d.filename), url: d.finalUrl || d.url, tamanho: d.fileSize, em, ...daTarefa, ...visto }
    await gravarSessao({ baixando: { ...(await lerSessao('baixando')), [d.id]: p } })
  })
  // Arquivo pequeno pode terminar antes de o `onCreated` ser tratado.
  const [atual] = await chrome.downloads.search({ id: d.id })
  if (atual?.state === 'complete') await concluir(d.id)
}

async function concluir(id: number) {
  const pronto = await emSerie('sessao', async () => {
    const baixando = await lerSessao('baixando')
    const p = baixando[id]
    if (!p) return false
    delete baixando[id]
    // Pausada (ou desligada) quando o download terminou: não vira pendente.
    if (!(await ligados())) {
      await gravarSessao({ baixando })
      return false
    }
    const [d] = await chrome.downloads.search({ id })
    const final: Pendente = { ...p, nome: nomeBase(d?.filename || p.nome), tamanho: d?.fileSize ?? p.tamanho }
    const pendentes = (await lerSessao('pendentes')).filter((x) => x.id !== id)
    const todos = [...pendentes, final]
    await gravarSessao({ baixando, pendentes: todos.slice(-20) })
    if (todos.length > 20) await apagarCopias(todos.slice(0, -20).map((x) => x.id))
    return true
  })
  if (!pronto) return
  await mudou()
  // O aviso pequeno. Sem gesto da pessoa o navegador pode recusar: o número no ícone continua.
  await chrome.action.openPopup().catch(() => {})
}

async function aoMudar(delta: chrome.downloads.DownloadDelta) {
  if (delta.state?.current === 'complete') await concluir(delta.id)
}

let escutando = false
const criado = (d: chrome.downloads.DownloadItem) => void aoCriar(d)
const alterado = (d: chrome.downloads.DownloadDelta) => void aoMudar(d)

/** A permissão `downloads` é opcional: os ouvintes só existem depois que ela é dada. */
export function escutarDownloads() {
  if (escutando || !chrome.downloads) return
  escutando = true
  chrome.downloads.onCreated.addListener(criado)
  chrome.downloads.onChanged.addListener(alterado)
}

/** Permissão devolvida: quando for dada de novo, os ouvintes voltam. */
export function pararDeEscutar() {
  chrome.downloads?.onCreated.removeListener(criado)
  chrome.downloads?.onChanged.removeListener(alterado)
  escutando = false
}

/** A cópia do arquivo na memória da sessão não sobrevive ao pendente. */
const apagarCopias = (ids: number[]) => chrome.storage.session.remove(ids.map((id) => `arquivo:${id}`))

/** As cópias vencidas saem sempre, mesmo com a captura pausada ou desligada. */
export async function listarPendentes(): Promise<Pendente[]> {
  const vivos = await emSerie('sessao', async () => {
    const todos = await lerSessao('pendentes')
    const validos = todos.filter((p) => Date.now() - p.em < VALIDADE_MS)
    if (validos.length !== todos.length) {
      await gravarSessao({ pendentes: validos })
      await apagarCopias(todos.filter((p) => !validos.includes(p)).map((p) => p.id))
    }
    return validos
  })
  return (await ligados()) ? vivos : []
}

export const dispensar = (id: number) =>
  emSerie('sessao', async () => {
    await gravarSessao({ pendentes: (await lerSessao('pendentes')).filter((p) => p.id !== id) })
    await apagarCopias([id])
  }).then(() => mudou())

/** A busca da pessoa na própria carteira. Só os três campos do contrato entram. */
export async function buscarClientes(busca: string): Promise<{ clientes: ClienteDoArquivo[]; temMais: boolean }> {
  const texto = busca.trim().slice(0, 80)
  if (texto.length < 3) throw new Error('Escreva ao menos 3 caracteres.')
  const r = SaidaClientes.parse(await chamar('extensao.clientes', { versao_extensao: chrome.runtime.getManifest().version, busca: texto }))
  return { clientes: r.linhas.map((c) => ({ id: c.id, nome: c.nome, cnpj: normalizarCnpj(c.documento) })), temMais: r.tem_mais }
}

export const escolher = (id: number, escolhido: ClienteDoArquivo) =>
  emSerie('sessao', async () => {
    await gravarSessao({ pendentes: (await lerSessao('pendentes')).map((p) => (p.id === id ? { ...p, escolhido } : p)) })
  })

/** O arquivo vai ser buscado agora: daqui em diante o pedido ao portal não se repete. */
export const marcarBuscado = (id: number) =>
  emSerie('sessao', async () => {
    await gravarSessao({ pendentes: (await lerSessao('pendentes')).map((p) => (p.id === id ? { ...p, buscado: true } : p)) })
  })

/** O que o aviso precisa: o cliente de agora e se dá para buscar o arquivo de novo. */
export async function contexto(id: number) {
  const p = (await listarPendentes()).find((x) => x.id === id)
  if (!p) return null
  const portais = (await ligados())!
  return {
    ...p,
    ...(await clienteDaTarefa().then((a) => ({ agora: a.cliente, semClienteAgora: a.semCliente }))),
    repetivel: podeRepetir(p.url, portais) && p.tamanho <= TAMANHO_MAXIMO,
  }
}

export async function preparar(entrada: unknown) {
  if (!(await ligados())) throw new Error('A captura de downloads está desligada.')
  const r = SaidaPrepararEnvio.parse(await chamar('documento.preparar_envio', EntradaPrepararEnvio.parse(entrada)))
  if (!hostDeArmazenamento(r.url, HOSTS_ARMAZENAMENTO)) throw new Error('A Heild devolveu um endereço de envio que esta versão não aceita.')
  return r
}

export async function registrar(entrada: unknown, id: number) {
  if (!(await ligados())) throw new Error('A captura de downloads está desligada.')
  const e = EntradaRegistrar.parse(entrada)
  const r = SaidaRegistrar.parse(await chamar('documento.registrar', e, `registro:${e.envio_id}`))
  await dispensar(id)
  return r
}

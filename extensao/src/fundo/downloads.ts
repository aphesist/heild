/** Captura de downloads (EXTENSAO, 2.1): nunca automática, só em portal da lista. */
import { SaidaContexto, SaidaPrepararEnvio, SaidaRegistrar, EntradaPrepararEnvio, EntradaRegistrar } from '../contrato.ts'
import { nomeBase, podeRepetir, portalDoDownload, TAMANHO_MAXIMO } from '../nucleo/downloads.ts'
import { downloadsLigados } from '../nucleo/estado.ts'
import { normalizarCnpj } from '../nucleo/cnpj.ts'
import { chamar } from './api.ts'
import { emSerie, gravarSessao, lerSessao, lerTudo, type Pendente } from './armazem.ts'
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

async function aoCriar(d: chrome.downloads.DownloadItem) {
  const portais = await ligados()
  if (!portais || d.incognito) return
  const portal = portalDoDownload(d, portais)
  if (!portal) return // fora da lista: nada é guardado, nem o nome
  await emSerie('sessao', async () => {
    const p: Pendente = { id: d.id, portal: portal.id, portalNome: portal.nome, nome: nomeBase(d.filename), url: d.finalUrl || d.url, tamanho: d.fileSize, em: Date.now() }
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
    const [d] = await chrome.downloads.search({ id })
    const final: Pendente = { ...p, nome: nomeBase(d?.filename || p.nome), tamanho: d?.fileSize ?? p.tamanho }
    const pendentes = (await lerSessao('pendentes')).filter((x) => x.id !== id)
    await gravarSessao({ baixando, pendentes: [...pendentes, final].slice(-20) })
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
/** A permissão `downloads` é opcional: os ouvintes só existem depois que ela é dada. */
export function escutarDownloads() {
  if (escutando || !chrome.downloads) return
  escutando = true
  chrome.downloads.onCreated.addListener((d) => void aoCriar(d))
  chrome.downloads.onChanged.addListener((d) => void aoMudar(d))
}

export async function listarPendentes(): Promise<Pendente[]> {
  if (!(await ligados())) return []
  return (await lerSessao('pendentes')).filter((p) => Date.now() - p.em < VALIDADE_MS)
}

export const dispensar = (id: number) =>
  emSerie('sessao', async () => {
    await gravarSessao({ pendentes: (await lerSessao('pendentes')).filter((p) => p.id !== id) })
  }).then(() => mudou())

/** O que o aviso precisa: para onde iria, e se dá para buscar o arquivo de novo. */
export async function contexto(id: number) {
  const p = (await listarPendentes()).find((x) => x.id === id)
  if (!p) return null
  const portais = (await ligados())!
  const pistas = ((await lerSessao('deteccoes'))[p.portal] ?? []).filter((d) => p.em - d.em < PISTA_MS)
  const ultima = pistas.at(-1)
  const r = SaidaContexto.parse(await chamar('timesheet.contexto_atual', {}))
  const cnpj = normalizarCnpj(r.cliente?.documento)
  return {
    ...p,
    cliente: r.cliente ? { id: r.cliente.id, nome: r.cliente.nome, cnpj } : null,
    /** O portal mostrou há pouco um CNPJ que não é o do cliente da tarefa. */
    portalDiverge: !!ultima && !!cnpj && ultima.cnpj !== cnpj,
    repetivel: podeRepetir(p.url, portais) && p.tamanho <= TAMANHO_MAXIMO,
    /** Mais de uma empresa vista neste portal há pouco: a pista pede atenção. */
    variasEmpresas: pistas.length > 1,
  }
}

export async function preparar(entrada: unknown, id: number, sha: string) {
  if (!(await ligados())) throw new Error('A captura de downloads está desligada.')
  return SaidaPrepararEnvio.parse(await chamar('documento.preparar_envio', EntradaPrepararEnvio.parse(entrada), `envio:${id}:${sha.slice(0, 32)}`))
}

export async function registrar(entrada: unknown, id: number) {
  if (!(await ligados())) throw new Error('A captura de downloads está desligada.')
  const e = EntradaRegistrar.parse(entrada)
  const r = SaidaRegistrar.parse(await chamar('documento.registrar', e, `registro:${e.envio_id}`))
  await dispensar(id)
  return r
}

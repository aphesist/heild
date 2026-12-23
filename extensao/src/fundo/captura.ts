/** O que chega das páginas dos portais vira (ou não) um pulso. */
import { inscricaoAceitavel, type Identificacao } from '../nucleo/deteccao.ts'
import { estadoDe, estaCapturando } from '../nucleo/estado.ts'
import { devePulsar, minutoDe } from '../nucleo/pulso.ts'
import { portalDaUrl } from '../nucleo/portais.ts'
import { Cnpj, MetodoDeteccao, Pulso } from '../contrato.ts'
import { emSerie, gravar, gravarSessao, lerSessao, lerTudo } from './armazem.ts'
import { portaisDe } from './configuracao.ts'
import { colocarNaFila, escoar } from './envio.ts'

/** Quanto tempo um CNPJ visto no portal ainda serve de pista para um download. */
export const PISTA_MS = 30 * 60_000

export async function situacaoDaAba(url: string | undefined) {
  const tudo = await lerTudo()
  const portal = portalDaUrl(url, portaisDe(tudo.configuracao))
  const estado = estadoDe({ ...tudo, agora: Date.now() })
  return { tudo, portal, estado, ativo: !!portal && estaCapturando(estado) }
}

export const registrarEntrada = (aba: number, em: number) =>
  emSerie('sessao', async () => {
    const entradas = await lerSessao('entradas')
    const agora = Date.now()
    // O instante vem da página: nunca no futuro, e o mais novo vale.
    await gravarSessao({ entradas: { ...entradas, [aba]: Math.max(entradas[aba] ?? 0, Math.min(Number(em) || 0, agora)) } })
  })

const lembrar = (portal: string, aba: number, i: Identificacao) =>
  emSerie('sessao', async () => {
    if (!i.cnpj_detectado) return
    const agora = Date.now()
    const todas = await lerSessao('deteccoes')
    const outras = (todas[portal] ?? []).filter((d) => (d.cnpj !== i.cnpj_detectado || d.aba !== aba) && agora - d.em < PISTA_MS)
    await gravarSessao({ deteccoes: { ...todas, [portal]: [...outras, { cnpj: i.cnpj_detectado, em: agora, aba }] } })
  })

export async function tique(sender: chrome.runtime.MessageSender, i: Identificacao) {
  const aba = sender.tab
  if (!aba?.id || sender.frameId !== 0) return
  const { tudo, portal, ativo } = await situacaoDaAba(sender.url)
  if (!ativo || !portal) return
  // O que veio da página é conferido de novo aqui: só identificador com formato de identificador.
  const metodo = MetodoDeteccao.catch('nenhum').parse(i.metodo_deteccao)
  const cnpj = Cnpj.safeParse(i.cnpj_detectado)
  await lembrar(portal.id, aba.id, { metodo_deteccao: metodo, cnpj_detectado: cnpj.data })

  const janela = await chrome.windows.get(aba.windowId)
  const agora = Date.now()
  const pulsou = await emSerie('pulso', async () => {
    const condicoes = {
      capturando: true,
      abaAtiva: !!aba.active,
      janelaEmFoco: !!janela.focused,
      ultimaEntrada: (await lerSessao('entradas'))[aba.id!] ?? null,
      // Lido de novo dentro da série: duas abas não geram dois pulsos no mesmo minuto.
      ultimoMinutoEnviado: (await lerTudo()).ultimoMinuto,
      agora,
    }
    if (!devePulsar(condicoes)) return false
    const inscricao = inscricaoAceitavel(i.inscricao_detectada) ? i.inscricao_detectada : undefined
    const entrada = Pulso.parse({
      portal: portal.id,
      metodo_deteccao: cnpj.success || inscricao ? metodo : 'nenhum',
      ...(cnpj.success ? { cnpj_detectado: cnpj.data } : {}),
      ...(inscricao ? { inscricao_detectada: inscricao } : {}),
      // A hora da Heild, não a do computador, se as duas divergirem.
      em: new Date(agora + tudo.desvio).toISOString(),
    })
    await colocarNaFila({ ferramenta: 'extensao.pulso', entrada, chave: `pulso:${tudo.vinculo!.dispositivo_id}:${minutoDe(agora)}`, criado_em: agora })
    await gravar({ ultimoMinuto: minutoDe(agora) })
    return true
  })
  if (pulsou) await escoar()
}

/** O CNPJ que o portal desta aba mostrou há pouco, para o popup dizer quem foi reconhecido. */
export async function reconhecidoNaAba(aba: number | undefined, url: string | undefined): Promise<string | null> {
  const { portal, ativo } = await situacaoDaAba(url)
  if (!ativo || aba === undefined) return null
  const agora = Date.now()
  return ((await lerSessao('deteccoes'))[portal!.id] ?? []).filter((d) => d.aba === aba && agora - d.em < PISTA_MS).at(-1)?.cnpj ?? null
}

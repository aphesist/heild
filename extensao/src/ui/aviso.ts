/**
 * O aviso de um download: para onde iria, o CNPJ lido no arquivo e o envio, só com clique.
 * Os bytes ficam na memória desta página; nada é guardado em disco.
 */
import { sha256Hex } from '../contrato.ts'
import { formatarCnpj } from '../nucleo/cnpj.ts'
import { classificar, competenciaDoNome, copiaConfere, TAMANHO_MAXIMO } from '../nucleo/downloads.ts'
import { cnpjsDoArquivo } from '../nucleo/leitor.ts'
import type { Pendente } from '../fundo/armazem.ts'
import type { contexto as Contexto } from '../fundo/downloads.ts'
import { botao, h, pedir } from './comum.ts'

type Ctx = NonNullable<Awaited<ReturnType<typeof Contexto>>>

export interface Arquivo {
  dados: Uint8Array
  nome: string
  mime: string
}

/** Busca de novo, com a sessão do portal. `null`: não dá para repetir, peça para arrastar. */
async function buscarDeNovo(c: Ctx): Promise<Arquivo | null> {
  if (!c.repetivel) return null
  try {
    const r = await fetch(c.url, { credentials: 'include', signal: AbortSignal.timeout(30_000) })
    if (!r.ok) return null
    const dados = new Uint8Array(await r.arrayBuffer())
    const mime = r.headers.get('content-type')?.split(';')[0] || 'application/octet-stream'
    if (dados.length > TAMANHO_MAXIMO || !copiaConfere({ tamanhoBaixado: c.tamanho, tamanho: dados.length, tipo: mime, nome: c.nome })) return null
    return { dados, nome: c.nome, mime }
  } catch {
    return null
  }
}

async function enviar(c: Ctx, a: Arquivo) {
  const sha = await sha256Hex(a.dados)
  const nome = a.nome.slice(-200)
  const envio = await pedir<{ envio_id: string; url: string; cabecalhos: Record<string, string> }>({
    tipo: 'preparar',
    entrada: { cliente_id: c.cliente!.id, nome_arquivo: nome, tipo_conteudo: a.mime, tamanho_bytes: a.dados.length, sha256: sha },
  })
  const r = await fetch(envio.url, { method: 'PUT', headers: envio.cabecalhos, body: a.dados as BodyInit, signal: AbortSignal.timeout(60_000) })
  // 412: o arquivo já subiu por esta URL; segue para o registro.
  if (!r.ok && r.status !== 412) throw new Error('O envio do arquivo falhou. Tente de novo.')
  const competencia = competenciaDoNome(nome)
  await pedir({ tipo: 'registrar', id: c.id, entrada: { envio_id: envio.envio_id, nome_arquivo: nome, origem_portal: c.portal, ...(competencia ? { competencia } : {}) } })
}

export function areaDeSoltar(aoReceber: (a: Arquivo) => void): HTMLElement {
  const receber = async (f: File | undefined) => {
    if (!f || f.size === 0 || f.size > TAMANHO_MAXIMO) return
    aoReceber({ dados: new Uint8Array(await f.arrayBuffer()), nome: f.name, mime: f.type || 'application/octet-stream' })
  }
  const campo = h('input', { type: 'file', onchange: () => void receber(campo.files?.[0]) })
  const area = h('label', {
    class: 'soltar',
    ondragover: (e: Event) => { e.preventDefault(); area.classList.add('sobre') },
    ondragleave: () => area.classList.remove('sobre'),
    ondrop: (e: DragEvent) => { e.preventDefault(); void receber(e.dataTransfer?.files[0]) },
  }, h('h2', {}, 'Arraste o arquivo aqui'), h('span', { class: 'suave' }, 'ou clique para escolher'), campo)
  return area
}

/** `arrastando`: esta é a página de arrastar (o popup não serve, porque fecha ao perder o foco). */
export function aviso(p: Pendente, depois: () => Promise<void>, arrastando = false): HTMLElement {
  const caixa = h('section', { class: 'cartao', 'data-download': p.id })
  const mostrar = (...n: (Node | string | false)[]) => caixa.replaceChildren(h('h2', {}, p.nome), ...n.filter((x): x is Node | string => !!x))
  const dispensar = () => botao('Dispensar', () => pedir({ tipo: 'dispensar', id: p.id }).then(depois))
  const falhou = (e: unknown, de_novo: () => unknown) =>
    mostrar(h('p', { class: 'erro' }, e instanceof Error ? e.message : 'Algo deu errado.'), h('div', { class: 'linha' }, botao('Tentar de novo', de_novo, true), dispensar()))

  const decidir = async (c: Ctx, a: Arquivo) => {
    const cnpjs = await cnpjsDoArquivo(a.dados, a.nome)
    const cliente = c.cliente
    if (!cliente)
      return mostrar(h('p', { class: 'suave' }, 'Não sei de qual cliente é este arquivo. Guarde pelo Arquivos da Heild.'), h('div', { class: 'linha' }, dispensar()))
    if (cnpjs.length && cliente.cnpj && !cnpjs.includes(cliente.cnpj))
      return mostrar(
        h('p', { class: 'atencao', 'data-divergencia': true }, `Atenção: o CNPJ no arquivo (${formatarCnpj(cnpjs[0]!)}) não é o de ${cliente.nome}. Não vou sugerir destino; guarde pelo Arquivos da Heild.`),
        h('div', { class: 'linha' }, dispensar()),
      )
    const competencia = competenciaDoNome(a.nome)
    const destino = [cliente.nome, ...(competencia ? competencia.split('-') : []), classificar(a.nome, c.portalNome)].join(' › ')
    const conferido = cnpjs.length > 0 && !!cliente.cnpj
    const guardar = botao('Guardar', async () => {
      guardar.disabled = true
      try {
        await enviar(c, a)
        mostrar(h('p', { class: 'sucesso' }, `✓ Guardado em ${destino}.`))
      } catch (e) {
        falhou(e, () => decidir(c, a))
      }
    }, true)
    mostrar(
      h('p', { 'data-destino': true }, `Guardar em ${destino}?`),
      h('p', { class: conferido ? 'suave rotulo' : 'atencao rotulo' },
        conferido ? `CNPJ lido no arquivo: ${formatarCnpj(cliente.cnpj!)}` : 'Não consegui ler o CNPJ no arquivo: confira o cliente antes de guardar.'),
      c.portalDiverge && !conferido && h('p', { class: 'atencao rotulo' }, 'O portal mostrava o CNPJ de outra empresa há pouco.'),
      c.variasEmpresas && !conferido && h('p', { class: 'atencao rotulo' }, 'Você abriu mais de uma empresa neste portal há pouco.'),
      h('div', { class: 'linha' }, guardar, dispensar()),
    )
  }

  const carregar = async () => {
    mostrar(h('p', { class: 'suave' }, `Baixado do ${p.portalNome}. Conferindo…`))
    try {
      const c = await pedir<Ctx | null>({ tipo: 'contexto', id: p.id })
      if (!c) return caixa.remove()
      if (arrastando) return mostrar(areaDeSoltar((a) => void decidir(c, a)), h('div', { class: 'linha' }, dispensar()))
      const a = await buscarDeNovo(c)
      if (a) return decidir(c, a)
      mostrar(
        h('p', { class: 'suave' }, 'Este download não dá para buscar de novo.'),
        h('div', { class: 'linha' }, botao('Arrastar o arquivo', () => chrome.tabs.create({ url: chrome.runtime.getURL(`arquivo.html?id=${p.id}`) }), true), dispensar()),
      )
    } catch (e) {
      falhou(e, carregar)
    }
  }
  void carregar()
  return caixa
}

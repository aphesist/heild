/**
 * O aviso de um download: para onde iria, o CNPJ lido no arquivo e o envio, só com clique.
 * Os bytes ficam na memória desta página; nada é guardado em disco.
 */
import { sha256Hex } from '../contrato.ts'
import { formatarCnpj } from '../nucleo/cnpj.ts'
import { classificar, competenciaDoNome, conferirDestino, copiaConfere, TAMANHO_MAXIMO, type Bloqueio, type ClienteDoArquivo } from '../nucleo/downloads.ts'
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

/** Uma cópia pequena fica na memória da sessão: reabrir o aviso não pede o arquivo de novo ao portal. */
const MAXIMO_EM_SESSAO = 2 * 1024 * 1024
/** A área de sessão tem 10 MB, e os pulsos e pendentes também moram nela. */
const SESSAO_CHEIA = 6 * 1024 * 1024
const chaveDoArquivo = (id: number) => `arquivo:${id}`

async function lembrarArquivo(id: number, a: Arquivo) {
  if (a.dados.length > MAXIMO_EM_SESSAO || (await chrome.storage.session.getBytesInUse(null)) > SESSAO_CHEIA) return
  let s = ''
  for (let i = 0; i < a.dados.length; i += 0x8000) s += String.fromCharCode(...a.dados.subarray(i, i + 0x8000))
  // Sem espaço, paciência: na próxima vez a pessoa arrasta o arquivo.
  await chrome.storage.session.set({ [chaveDoArquivo(id)]: { dados: btoa(s), nome: a.nome, mime: a.mime } }).catch(() => {})
}

async function arquivoLembrado(id: number): Promise<Arquivo | null> {
  const chave = chaveDoArquivo(id)
  const v = (await chrome.storage.session.get(chave))[chave] as { dados: string; nome: string; mime: string } | undefined
  return v ? { nome: v.nome, mime: v.mime, dados: Uint8Array.from(atob(v.dados), (x) => x.charCodeAt(0)) } : null
}

/** `ja`: o arquivo que já subiu. Repetir só o registro não cria o documento duas vezes. */
async function enviar(c: Ctx, cliente: ClienteDoArquivo, a: Arquivo, competencia: string, ja: { envio_id?: string }) {
  const nome = a.nome.slice(-200)
  if (!ja.envio_id) {
    const sha = await sha256Hex(a.dados)
    const envio = await pedir<{ envio_id: string; url: string; cabecalhos: Record<string, string> }>({
      tipo: 'preparar',
      entrada: { cliente_id: cliente.id, nome_arquivo: nome, tipo_conteudo: a.mime, tamanho_bytes: a.dados.length, sha256: sha },
    })
    const r = await fetch(envio.url, { method: 'PUT', headers: envio.cabecalhos, body: a.dados as BodyInit, redirect: 'error', signal: AbortSignal.timeout(60_000) })
    // 412: o arquivo já subiu por esta URL; segue para o registro.
    if (!r.ok && r.status !== 412) throw new Error('O envio do arquivo falhou. Tente de novo.')
    ja.envio_id = envio.envio_id
  }
  await pedir({ tipo: 'registrar', id: c.id, entrada: { envio_id: ja.envio_id, nome_arquivo: nome, origem_portal: c.portal, ...(competencia ? { competencia } : {}) } })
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
  let titulo = p.nome
  const mostrar = (...n: (Node | string | false)[]) => caixa.replaceChildren(h('h2', {}, titulo), ...n.filter((x): x is Node | string => !!x))
  const dispensar = () => botao('Dispensar', () => pedir({ tipo: 'dispensar', id: p.id }).then(depois))
  const falhou = (e: unknown, de_novo: () => unknown) =>
    mostrar(h('p', { class: 'erro' }, e instanceof Error ? e.message : 'Algo deu errado.'), h('div', { class: 'linha' }, botao('Tentar de novo', de_novo, true), dispensar()))

  const lista = (cnpjs: string[]) => cnpjs.map((x) => formatarCnpj(x)).join(', ')
  /** Só o que se sabe: sem resposta não é o mesmo que sem tarefa. */
  const porqueSemCliente = (c: Ctx) => {
    const noDownload = !c.cliente
    const motivo = (noDownload ? c.semCliente : c.semClienteAgora) ?? 'sem_resposta'
    const texto = {
      sem_resposta: noDownload ? 'Não consegui saber a tarefa no momento do download.' : 'Não consegui saber a tarefa agora.',
      sem_tarefa: noDownload ? 'Não havia tarefa aberta no download.' : 'Não há tarefa aberta agora.',
      tarefa_sem_cliente: noDownload ? 'A tarefa do download não tinha cliente.' : 'A tarefa de agora não tem cliente.',
    }
    return texto[motivo]
  }
  const noArquivo = (cnpjs: string[]) =>
    cnpjs.length > 1 ? ` (o arquivo tem mais de um CNPJ: ${lista(cnpjs)})` : ''
  const bloqueado = (b: Bloqueio, c: Ctx, cnpjs: string[] = []) => {
    const nome = c.agora?.nome ?? 'este cliente'
    const texto: Record<Bloqueio, string> = {
      sem_cliente: porqueSemCliente(c),
      sem_cnpj: `${nome} não tem CNPJ no cadastro: não há como conferir de quem é o arquivo.`,
      cliente_mudou: `Quando você baixou este arquivo, a tarefa era de ${c.cliente?.nome}; agora é de ${c.agora?.nome}. Não vou sugerir destino.`,
      arquivo_diverge: `Atenção: ${cnpjs.length > 1 ? `os CNPJs no arquivo (${lista(cnpjs)}) não são` : `o CNPJ no arquivo (${lista(cnpjs)}) não é`} o de ${nome}. Não vou sugerir destino.`,
      portal_diverge: `Atenção: o portal mostrou o CNPJ ${formatarCnpj([c.cnpjPortal, ...c.cnpjsAntes].find((x) => x && x !== c.agora?.cnpj))}, que não é o de ${nome}${noArquivo(cnpjs)}. Não vou sugerir destino.`,
      varias_empresas: `Você abriu mais de uma empresa neste portal antes deste download${noArquivo(cnpjs)}. Não vou sugerir destino.`,
      sem_confirmacao: `Nem o arquivo nem o portal confirmam de qual cliente ele é${noArquivo(cnpjs)}. Não vou sugerir destino.`,
    }
    mostrar(
      h('p', { class: b === 'sem_cliente' ? 'suave' : 'atencao', 'data-divergencia': b === 'sem_cliente' ? false : b }, `${texto[b]} Guarde pelo Arquivos da Heild.`),
      h('div', { class: 'linha' }, dispensar()),
    )
  }
  const situacao = (c: Ctx) => ({ noDownload: c.cliente, agora: c.agora, cnpjPortal: c.cnpjPortal, cnpjsAntes: c.cnpjsAntes, exigirArquivo: !(c.tamanho > 0) })

  const subido: { envio_id?: string } = {}
  const decidir = async (c: Ctx, a: Arquivo) => {
    const cnpjs = await cnpjsDoArquivo(a.dados, a.nome)
    const d = conferirDestino(situacao(c), cnpjs)
    if ('bloqueio' in d) return bloqueado(d.bloqueio, c, cnpjs)
    const { cliente, conferido } = d
    const competencia = h('input', { type: 'month', 'data-competencia': true, value: competenciaDoNome(a.nome) ?? '' })
    const destino = () => [cliente.nome, ...(competencia.value ? competencia.value.split('-') : []), classificar(a.nome, c.portalNome)].join(' › ')
    const pergunta = h('p', { 'data-destino': true }, `Guardar em ${destino()}?`)
    competencia.addEventListener('input', () => (pergunta.textContent = `Guardar em ${destino()}?`))
    const guardar = botao('Guardar', async () => {
      guardar.disabled = true
      try {
        await enviar(c, cliente, a, competencia.value, subido)
        mostrar(h('p', { class: 'sucesso' }, `✓ Guardado em ${destino()}.`))
      } catch (e) {
        falhou(e, () => decidir(c, a))
      }
    }, true)
    mostrar(
      pergunta,
      h('p', { class: conferido ? 'suave rotulo' : 'atencao rotulo' },
        conferido ? `CNPJ lido no arquivo: ${formatarCnpj(cliente.cnpj)}`
          : `O portal mostrava o CNPJ deste cliente no download. ${cnpjs.length ? `O arquivo tem mais de um: ${lista(cnpjs)}.` : 'Não consegui ler o CNPJ no arquivo.'} Confira antes de guardar.`),
      h('label', { class: 'rotulo' }, 'Competência (deixe vazio se não souber) ', competencia),
      h('div', { class: 'linha' }, guardar, dispensar()),
    )
  }

  const pedirArraste = () =>
    mostrar(
      h('p', { class: 'suave' }, 'Este download não dá para buscar de novo.'),
      h('div', { class: 'linha' }, botao('Arrastar o arquivo', () => chrome.tabs.create({ url: chrome.runtime.getURL(`arquivo.html?id=${p.id}`) }), true), dispensar()),
    )

  /** Só o arquivo baixado: outro tamanho é outro arquivo, e o nome na tela é o do que foi solto. */
  const pedirSolto = (c: Ctx, recusado?: string) => {
    titulo = p.nome
    mostrar(
      !!recusado && h('p', { class: 'erro', 'data-outro-arquivo': true }, `"${recusado}" não é o arquivo que você baixou (o tamanho é outro).`),
      areaDeSoltar((a) => {
        if (c.tamanho > 0 && a.dados.length !== c.tamanho) return pedirSolto(c, a.nome)
        titulo = a.nome
        void decidir(c, a)
      }),
      h('div', { class: 'linha' }, dispensar()),
    )
  }

  const carregar = async () => {
    mostrar(h('p', { class: 'suave' }, `Baixado do ${p.portalNome}. Conferindo…`))
    try {
      const c = await pedir<Ctx | null>({ tipo: 'contexto', id: p.id })
      if (!c) return caixa.remove()
      const antes = conferirDestino(situacao(c))
      if ('bloqueio' in antes) return bloqueado(antes.bloqueio, c)
      if (arrastando) return pedirSolto(c)
      const lembrado = await arquivoLembrado(p.id)
      if (lembrado) return decidir(c, lembrado)
      if (!c.repetivel || c.buscado) return pedirArraste()
      // Só depois do clique: buscar de novo é um pedido ao portal com a sessão da pessoa.
      const conferir = botao('Conferir', async () => {
        conferir.disabled = true
        await pedir({ tipo: 'buscado', id: p.id })
        const a = await buscarDeNovo(c)
        if (!a) return pedirArraste()
        await lembrarArquivo(p.id, a)
        await decidir(c, a)
      }, true)
      mostrar(
        h('p', { class: 'suave' }, `Baixado do ${p.portalNome}. Para sugerir onde guardar, a extensão busca o arquivo mais uma vez no portal.`),
        h('div', { class: 'linha' }, conferir, dispensar()),
      )
    } catch (e) {
      falhou(e, carregar)
    }
  }
  void carregar()
  return caixa
}

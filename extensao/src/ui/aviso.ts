/**
 * O aviso de um download: para onde iria, o CNPJ lido no arquivo e o envio, só com clique.
 * Os bytes ficam na memória desta página; nada é guardado em disco.
 */
import { sha256Hex } from '../contrato.ts'
import { formatarCnpj } from '../nucleo/cnpj.ts'
import { classificar, competenciaDoNome, conferirDestino, conferirEscolha, copiaConfere, TAMANHO_MAXIMO, type Bloqueio, type ClienteDoArquivo } from '../nucleo/downloads.ts'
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
  const outroNoPortal = (c: Ctx, cliente: ClienteDoArquivo) => [c.cnpjPortal, ...c.cnpjsAntes].find((x) => x && x !== cliente.cnpj)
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
    const arquivos = 'guarde pelo Arquivos da Heild.'
    mostrar(
      h('p', { class: b === 'sem_cliente' ? 'suave' : 'atencao', 'data-divergencia': b === 'sem_cliente' ? false : b }, `${texto[b]} Escolha o cliente abaixo ou ${arquivos}`),
      busca(c),
      h('div', { class: 'linha' }, dispensar()),
    )
  }

  /** A pessoa escolhe o cliente; só depois o arquivo é pedido e o "Guardar" aparece. */
  const busca = (c: Ctx) => {
    const campo = h('input', { type: 'search', 'data-busca': true, maxlength: 80, placeholder: 'Nome ou começo do CNPJ', 'aria-label': 'Buscar cliente' })
    const saida = h('div', { 'data-clientes': true })
    const dizer = (classe: string, texto: string) => saida.replaceChildren(h('p', { class: classe }, texto))
    // Só no clique ou no Enter: o servidor limita as consultas.
    const procurar = async () => {
      if (campo.value.trim().length < 3) return dizer('suave rotulo', 'Escreva ao menos 3 caracteres.')
      try {
        const r = await pedir<{ clientes: ClienteDoArquivo[]; temMais: boolean }>({ tipo: 'clientes', busca: campo.value })
        if (!r.clientes.length) return dizer('suave rotulo', 'Nenhum cliente da sua carteira com esse texto.')
        saida.replaceChildren(
          ...r.clientes.map((x) => h('div', { class: 'linha' }, botao(`${x.nome}${x.cnpj ? ` (${formatarCnpj(x.cnpj)})` : ''}`, async () => {
            await pedir({ tipo: 'escolher', id: p.id, cliente: x })
            await obter({ ...c, escolhido: x })
          }))),
          ...(r.temMais ? [h('p', { class: 'suave rotulo' }, 'Há mais: escreva um pouco mais para refinar.')] : []),
        )
      } catch (e) {
        dizer('erro', e instanceof Error ? e.message : 'A busca falhou.')
      }
    }
    campo.addEventListener('keydown', (e) => void (e.key === 'Enter' && (e.preventDefault(), procurar())))
    return h('div', {}, h('div', { class: 'linha' }, campo, botao('Buscar', procurar)), saida)
  }
  const situacao = (c: Ctx) => ({ noDownload: c.cliente, agora: c.agora, cnpjPortal: c.cnpjPortal, cnpjsAntes: c.cnpjsAntes, exigirArquivo: !(c.tamanho > 0) })

  let subido: { envio_id?: string; cliente?: string } = {}
  /** O arquivo já recebido nesta página: trocar de cliente não pede de novo. */
  let naMao: Arquivo | null = null
  const decidir = async (c: Ctx, a: Arquivo) => {
    naMao = a
    const cnpjs = await cnpjsDoArquivo(a.dados, a.nome)
    const d = c.escolhido ? conferirEscolha(c.escolhido, cnpjs) : conferirDestino(situacao(c), cnpjs)
    if ('bloqueio' in d) return bloqueado(d.bloqueio, c, cnpjs)
    const { cliente, conferido } = d
    const competencia = h('input', { type: 'month', 'data-competencia': true, value: competenciaDoNome(a.nome) ?? '' })
    const destino = () => [cliente.nome, ...(competencia.value ? competencia.value.split('-') : []), classificar(a.nome, c.portalNome)].join(' › ')
    const pergunta = h('p', { 'data-destino': true }, `Guardar em ${destino()}?`)
    competencia.addEventListener('input', () => (pergunta.textContent = `Guardar em ${destino()}?`))
    const guardar = botao('Guardar', async () => {
      guardar.disabled = true
      // Um envio preparado para outro cliente não serve.
      if (subido.cliente !== cliente.id) subido = { cliente: cliente.id }
      try {
        await enviar(c, cliente, a, competencia.value, subido)
        mostrar(h('p', { class: 'sucesso' }, `✓ Guardado em ${destino()}.`))
      } catch (e) {
        falhou(e, () => decidir(c, a))
      }
    }, true)
    mostrar(
      pergunta,
      !!c.escolhido && !!outroNoPortal(c, cliente) && h('p', { class: 'atencao rotulo', 'data-portal-mostrou': true }, `O portal mostrou o CNPJ ${formatarCnpj(outroNoPortal(c, cliente))}, que não é o deste cliente.`),
      h('p', { class: conferido ? 'suave rotulo' : 'atencao rotulo' },
        conferido ? `CNPJ lido no arquivo: ${formatarCnpj(cliente.cnpj)}`
          : c.escolhido ? `Cliente escolhido por você. ${cnpjs.length ? `CNPJ no arquivo: ${lista(cnpjs)}.` : 'Não consegui ler CNPJ no arquivo.'} Confira antes de guardar.`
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

  /** Pega o arquivo: o que já está aqui, a cópia da sessão, o portal (com clique) ou a pessoa arrasta. */
  const obter = async (c: Ctx) => {
    if (naMao) return decidir(c, naMao)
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
  }

  const carregar = async () => {
    mostrar(h('p', { class: 'suave' }, `Baixado do ${p.portalNome}. Conferindo…`))
    try {
      const c = await pedir<Ctx | null>({ tipo: 'contexto', id: p.id })
      if (!c) return caixa.remove()
      if (!c.escolhido) {
        const antes = conferirDestino(situacao(c))
        if ('bloqueio' in antes) return bloqueado(antes.bloqueio, c)
      }
      await obter(c)
    } catch (e) {
      falhou(e, carregar)
    }
  }
  void carregar()
  return caixa
}

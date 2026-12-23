import type { Contexto } from '../permissoes/perfil'
import { nomesTabelas, type Fotografia, type Id, type NomeTabela, type Registro } from '../modelo/entidades'
import { classeDaTabela } from '../permissoes/leitura'
import { ErroAdaptador, type Adaptador } from './adaptador'
import type { Banco, MarcaEscrita } from './banco'
import { fotografiaVazia } from './navegador'
import { ErroRegra } from '../permissoes/autorizar'
import { avisoDeRecusa, recusaParaPessoa, SEM_RESPOSTA, SESSAO_CAIU } from './recusa'
import { corpoDaFerramenta, traduzirOperacao, type Traducao } from './traducao'
import { operacaoDoModulo } from './traducao/modulos'

/**
 * Adaptador da API do backend real (branch `backend`; servidor/). Liga com
 * `VITE_HEILD_BANCO=api` e `VITE_HEILD_API_URL` (padrão http://127.0.0.1:8787).
 *
 * As telas não mudam: continuam chamando `repos.*` e lendo o banco de forma síncrona.
 * O que muda é embaixo:
 *
 * - Ler: o escritório vem de `GET /v1/sincronizar` (a RLS do servidor só entrega o da sessão).
 * - Escrever é COMANDO, não diferença de linhas: cada chamada de repositório feita pela
 *   tela (`repos.tarefas.mudarStatus(...)`) vira `{ operacao, argumentos, ids }` e vai para
 *   `POST /v1/operacoes`, onde o servidor roda o MESMO método do repositório, com a mesma
 *   `autorizar`, e grava o efeito e o evento na cadeia. A escrita que a tela faz direto
 *   numa transação (motor da demonstração, loja) vai como `linhas`, e o servidor passa
 *   cada linha pela regra da tabela.
 * - Otimista como antes: a tela já mostra a mudança; a resposta traz as linhas como
 *   ficaram gravadas e o banco reconcilia. Se o servidor recusar, o banco relê o
 *   escritório inteiro (a verdade é a do servidor) e o erro aparece no console.
 * - Os ids que a tela gerou vão junto: a linha gravada fica com o mesmo id da otimista.
 * - Fila em ordem, uma chamada por vez, com Idempotency-Key por comando: repetir depois
 *   de uma queda de rede é seguro. A fila fica no localStorage até o servidor confirmar.
 * - Sessão de demonstração: o token sai de `POST /v1/auth/demonstracao` com a pessoa que
 *   está na tela (o integrante age em nome dela; o app do cliente, com a pessoa do cliente).
 *
 * F1 (B5):
 * - Os repositórios do núcleo viram clientes das ferramentas tipadas: a chamada da tela
 *   passa pelo tradutor (`traducao.ts`) e vai para `POST /v1/ferramentas/{nome}`, com os ids
 *   gerados e a frase do evento no envelope (`heild_tela`). O que não é da F1 segue como
 *   operação. O servidor recusa o patch genérico da F1 por operação.
 * - Ler é por classe (ARQUITETURA 6.1): `GET /v1/sincronizar?classes=1,2` traz a configuração
 *   e o trabalho aberto, já filtrados pela regra de leitura; a classe 3 (evento, mensagem
 *   interna) nunca vem inteira: o cache dela é a página mais recente que a pessoa pode ver,
 *   mais o que as telas consultarem (`consultar`, usado pelo `useConsulta`).
 * - Avisos de mudança pelo SSE (`/v1/eventos/fluxo`, lido com fetch porque precisa do token):
 *   classe 1 e 2 pedem o delta (`sincronizar?desde=`); classe 3 avisa as consultas abertas.
 */

export interface ConfigApi {
  url: string
}

type AtorComando =
  | { tipo: 'pessoa'; usuario_id: string }
  | { tipo: 'integrante'; integrante_id: string; dono_usuario_id: string | null }
  | { tipo: 'pessoa_cliente'; cliente_id: string | null; nome: string }
  | { tipo: 'sistema' }

type Comando =
  | { tipo: 'ferramenta'; ferramenta: string; entrada: Record<string, unknown>; ids: { p: string; id: string }[]; texto?: string }
  | { tipo: 'operacao'; operacao: string; argumentos: unknown[]; ids: { p: string; id: string }[] }
  | { tipo: 'linhas'; gravar: { tabela: NomeTabela; linha: Registro }[]; remover: { tabela: NomeTabela; id: Id }[] }

interface ItemFila {
  escritorio: Id
  chave: string
  comando: Comando
  ator: AtorComando
  /** As linhas que o comando mudou na tela (`tabela id`): enquanto ele espera, a versão do servidor não passa por cima. */
  toca?: string[]
  /** Linhas que a tela criou e que o servidor pode gravar com outro id (ou não gravar). */
  criou?: { tabela: NomeTabela; id: Id }[]
  silenciosa?: boolean
  reler?: boolean
  /** Instante a partir do qual não se envia mais (sinal de presença). */
  vence?: number
}

const chaveLinha = (tabela: string, id: string) => `${tabela} ${id}`

const chaveFila = (escritorioId: Id) => `heild:fila-api:${escritorioId}`
const novaChave = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`)

function lerFila(escritorioId: Id): ItemFila[] {
  try {
    return JSON.parse(window.localStorage.getItem(chaveFila(escritorioId)) ?? '[]') as ItemFila[]
  } catch {
    return []
  }
}
function guardarFila(escritorioId: Id, fila: ItemFila[]) {
  try {
    if (fila.length) window.localStorage.setItem(chaveFila(escritorioId), JSON.stringify(fila))
    else window.localStorage.removeItem(chaveFila(escritorioId))
  } catch {
    /* sem armazenamento: a fila vale só nesta aba */
  }
}

/** Resposta de uma consulta paginada (ferramenta de lista). */
export interface PaginaConsulta {
  linhas: Registro[]
  totais: Record<string, number>
  cursor: string | null
  haMais: boolean
  total: number
}

/** O que uma ferramenta chamada pela tela respondeu (sucesso ou recusa: quem chama decide o que mostrar). */
export interface RespostaFerramenta<T = Record<string, unknown>> {
  status: number
  /** `dados` do envelope (só no sucesso). */
  dados: T | null
  /** Código e mensagem do erro acionável (API_INTERNA 4), quando não deu certo. */
  codigo: string | null
  mensagem: string | null
  campo: string | null
  detalhes: Record<string, unknown> | null
}

export interface OpcoesChamada {
  /** Cancela a chamada (a pessoa continuou digitando, saiu da tela). */
  sinal?: AbortSignal
  /** Muda alguma coisa no servidor: espera a fila sair antes, leva chave de idempotência e pede o delta depois. */
  escreve?: boolean
  /** Chave de idempotência (só com `escreve`); repetir com a mesma é seguro. */
  chave?: string
  /** A pessoa que age, dita por quem chama: para o que não pode depender do contexto da tela (a credencial da extensão). */
  usuarioId?: Id
  /** Com `escreve`: não espera a fila. Só para o que não pode ficar atrás dela (o "Sair"). */
  foraDaFila?: boolean
}

/** Linha que sai da tela, com a versão da saída. */
interface Saida {
  tabela: NomeTabela
  id: Id
  versao: number
}

const rotuloDe = (c: Comando) => (c.tipo === 'ferramenta' ? c.ferramenta : c.tipo === 'operacao' ? c.operacao : 'linhas')

/** O que o adaptador expõe além do Adaptador (para a captura instalada pelos repositórios e para o useConsulta). */
export interface AdaptadorApi extends Adaptador {
  nome: 'api'
  enfileirar(escritorio: Id, comando: Comando, ator: AtorComando, toca?: string[], mais?: Pick<ItemFila, 'criou' | 'silenciosa' | 'reler' | 'vence'>): void
  /**
   * Chama uma ferramenta e espera a resposta, como a pessoa da tela: para o que não é otimista
   * (decidir um cartão do servidor, falar com o Assistente). Recusa não é exceção: volta em
   * `codigo`/`mensagem`. Exceção é só a falta de resposta (rede) e o cancelamento (`AbortError`).
   */
  chamarFerramenta<T = Record<string, unknown>>(ferramenta: string, entrada: Record<string, unknown>, opcoes?: OpcoesChamada): Promise<RespostaFerramenta<T>>
  /** Uma página de uma ferramenta de lista, como a pessoa da tela; as linhas entram no cache da classe 3. */
  consultar(ferramenta: string, entrada: Record<string, unknown>): Promise<PaginaConsulta>
  /** Avisa quando chega mudança de uma tabela da classe 3 (o useConsulta relê a primeira página). */
  aoMudarConsulta(ouvinte: (tabela: NomeTabela) => void): () => void
  /** Quem lê agora (a pessoa da tela), para o token das consultas e do SSE. */
  definirLeitor(quem: () => AtorComando): void
  /**
   * Demonstração: aceitar o convite (tocar na conta convidada é abrir o link do e-mail). O servidor
   * ativa a conta e devolve o token dela. Na produção, o aceite é o fluxo do Supabase Auth.
   */
  primeiroAcessoDemonstracao(escritorio: Id, usuarioId: Id, nome: string): Promise<void>
}

/** Ferramenta de lista de cada tabela da classe 3 (a que o useConsulta e o aquecimento usam). */
export const LISTA_DA_TABELA: Partial<Record<NomeTabela, string>> = { evento: 'evento.listar', mensagem_interna: 'mensagem_interna.listar', pulso_portal: 'timesheet.listar_pulsos' }
/** Quanto da classe 3 já vem ao abrir: a página mais recente, por tabela (o resto, por consulta). */
const AQUECER_PAGINAS = 5

export function adaptadorApi(config: ConfigApi): AdaptadorApi {
  const base = config.url.replace(/\/$/, '')
  const tokens = new Map<string, Promise<string>>()
  /** Última pessoa da equipe de cada escritório (age pelo "Sistema" do motor da demonstração). */
  const ultimaPessoa = new Map<Id, string>()
  let corrente: Promise<void> = Promise.resolve()
  const recusas: { tecnica: string; pessoa: string }[] = []
  /** Escritórios a reler depois da fila (a resposta não bastou). */
  const aReler = new Set<Id>()
  const geracao = new Map<Id, number>()
  let banco: Banco | null = null
  /** Última versão sincronizada de cada escritório (para o delta). */
  const versoes = new Map<Id, number>()
  const ouvintesConsulta = new Set<(tabela: NomeTabela) => void>()
  let leitor: (() => AtorComando) | null = null
  let fluxo: { chave: string; parar: () => void } | null = null

  const chamar = async (metodo: 'GET' | 'POST', caminho: string, corpo?: unknown, cabecalhos: Record<string, string> = {}, sinal?: AbortSignal) => {
    const r = await fetch(`${base}${caminho}`, { method: metodo, headers: { ...(corpo !== undefined ? { 'content-type': 'application/json' } : {}), ...cabecalhos }, body: corpo !== undefined ? JSON.stringify(corpo) : undefined, keepalive: metodo === 'POST' && !sinal && JSON.stringify(corpo ?? '').length < 60_000, signal: sinal })
    const texto = await r.text()
    let json: unknown = null
    try {
      json = texto ? JSON.parse(texto) : null
    } catch {
      json = { mensagem: texto }
    }
    return { status: r.status, json: json as Record<string, unknown> }
  }

  /** Token de demonstração para quem age (cacheado por pessoa). */
  const token = (escritorio: Id, ator: AtorComando): Promise<string> => {
    const pedido =
      ator.tipo === 'pessoa'
        ? { escritorio_id: escritorio, usuario_id: ator.usuario_id }
        : ator.tipo === 'integrante' && ator.dono_usuario_id
          ? { escritorio_id: escritorio, usuario_id: ator.dono_usuario_id }
          : ator.tipo === 'pessoa_cliente' && ator.cliente_id
            ? { escritorio_id: escritorio, cliente_id: ator.cliente_id, ...(ator.nome ? { nome: ator.nome } : {}) }
            : ator.tipo !== 'pessoa_cliente' && ultimaPessoa.get(escritorio)
              ? { escritorio_id: escritorio, usuario_id: ultimaPessoa.get(escritorio)! }
              : { escritorio_id: escritorio, papel: 'administrador' }
    const k = JSON.stringify(pedido)
    let t = tokens.get(k)
    if (!t) {
      t = chamar('POST', '/v1/auth/demonstracao', pedido).then((r) => {
        if (r.status !== 200) {
          tokens.delete(k)
          throw Object.assign(new ErroAdaptador('api', `Não entrou na API (${r.status}): ${String(r.json?.mensagem ?? '')}`), { status: r.status })
        }
        return String(r.json.token)
      })
      tokens.set(k, t)
    }
    return t
  }

  // Integrante age sempre como integrante, em nome do dono; sem dono no contexto (motor da
  // demonstração), em nome da pessoa da sessão. O servidor faz a interseção (R4).
  const cabecalhosDe = async (escritorio: Id, ator: AtorComando) => ({
    authorization: `Bearer ${await token(escritorio, ator)}`,
    ...(ator.tipo === 'integrante' ? { 'x-heild-integrante': ator.integrante_id } : {}),
  })

  const paraFotografia = (tabelas: Partial<Record<NomeTabela, Registro[]>>): Fotografia => {
    const foto = fotografiaVazia()
    for (const t of nomesTabelas) if (tabelas[t]) (foto as Record<string, Registro[]>)[t] = tabelas[t] as Registro[]
    return foto
  }

  /**
   * Põe no cache as linhas que o servidor mandou, menos as que ainda têm comando na fila: a versão
   * intermediária apagaria da tela o que a pessoa acabou de fazer (e o próximo clique partiria do
   * valor velho). Elas esperam em `adiadas` e entram quando o último comando da linha é respondido.
   * E nada volta no tempo: uma leitura pedida antes pode chegar depois da resposta da edição seguinte.
   * `versao_linha` vem de uma sequência só, que nunca recua (nem ao restaurar a demonstração).
   * A linha que sai segue a mesma regra: a saída atrasada não apaga a que voltou depois (desfazer),
   * e a leitura de antes da saída não traz de volta a que saiu.
   */
  const adiadas = new Map<string, { tabela: NomeTabela; linha: Registro }>()
  const saidas = new Map<string, Saida>()
  const sairam = new Map<string, number>()
  const esquecerPendencias = () => [adiadas, saidas, sairam].forEach((m) => m.clear())
  const versaoDa = (l: Registro) => Number((l as Registro & { versao_linha?: number }).versao_linha ?? 0)
  const aplicar = (escritorio: Id, linhas: { tabela: NomeTabela; linha: Registro }[], removidas: Saida[]) => {
    if (banco?.escritorioId !== escritorio) return
    const naFila = new Set(lerFila(escritorio).flatMap((x) => x.toca ?? []))
    const todas = new Map(adiadas)
    for (const l of linhas) {
      const k = chaveLinha(l.tabela, l.linha.id)
      const antes = todas.get(k)
      if (!antes || versaoDa(l.linha) >= versaoDa(antes.linha)) todas.set(k, l)
    }
    const saem = new Map(saidas)
    for (const x of removidas) saem.set(chaveLinha(x.tabela, x.id), x)
    adiadas.clear()
    saidas.clear()
    const fora: Saida[] = []
    for (const [k, x] of saem) {
      if (naFila.has(k)) {
        saidas.set(k, x)
        continue
      }
      const chegou = todas.get(k)?.linha
      const naTela = banco.obter(x.tabela, x.id) as Registro | undefined
      if (Math.max(chegou ? versaoDa(chegou) : 0, naTela ? versaoDa(naTela) : 0) > x.versao) continue
      todas.delete(k)
      sairam.set(k, x.versao)
      fora.push(x)
    }
    const prontas: { tabela: NomeTabela; linha: Registro }[] = []
    for (const [k, l] of todas) {
      const naTela = banco.obter(l.tabela, l.linha.id) as Registro | undefined
      // Menor, não igual: quem só perdeu o acesso à linha pode voltar a lê-la sem ela ter mudado.
      if (versaoDa(l.linha) < (sairam.get(k) ?? 0)) continue
      if (naFila.has(k)) adiadas.set(k, l)
      else if (!naTela || versaoDa(l.linha) >= versaoDa(naTela)) prontas.push(l)
    }
    banco.aplicarDoServidor(prontas, fora)
  }
  /** As linhas do cache que as marcas do servidor reconhecem (`marcaDaLinha`, em `sincronizar.ts`). */
  const reconhecer = async (marcas: { tabela: string; marca: string; versao: number }[]): Promise<Saida[]> => {
    const por = new Map<string, Map<string, number>>()
    for (const m of marcas) por.set(m.tabela, (por.get(m.tabela) ?? new Map<string, number>()).set(m.marca, m.versao))
    const achadas: Saida[] = []
    for (const [tabela, daTabela] of por) {
      const t = tabela as NomeTabela
      const ids = new Set([...((banco?.ler(t) ?? []) as Registro[]).map((l) => l.id), ...[...adiadas.values()].filter((l) => l.tabela === t).map((l) => l.linha.id)])
      await Promise.all(
        [...ids].map(async (id) => {
          const resumo = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${t}\n${id}`))
          const versao = daTabela.get([...new Uint8Array(resumo)].map((b) => b.toString(16).padStart(2, '0')).join(''))
          if (versao !== undefined) achadas.push({ tabela: t, id, versao })
        }),
      )
    }
    return achadas
  }
  const linhasDaResposta = (r: Record<string, unknown>) => ({
    linhas: Object.entries((r.linhas ?? {}) as Record<string, Registro[]>).flatMap(([tabela, ls]) => ls.map((linha) => ({ tabela: tabela as NomeTabela, linha }))),
    removidas: Object.entries((r.removidas ?? {}) as Record<string, string[]>).flatMap(([tabela, ids]) => ids.map((id) => ({ tabela: tabela as NomeTabela, id, versao: Number(r.versao ?? 0) }))),
  })

  /** Quanto esperar quando o servidor pede calma (429): até a hora que ele diz, no máximo um minuto. */
  const esperaDoLimite = (json: Record<string, unknown> | undefined) => {
    const em = Date.parse(String((json?.detalhes as { tentar_de_novo_em?: string } | undefined)?.tentar_de_novo_em ?? ''))
    return Math.min(60_000, Math.max(1000, Number.isNaN(em) ? 5000 : em - Date.now()))
  }
  /** Espera sem segurar quem restaura a demonstração (a fila dela mudou de geração). */
  const esperarNaFila = async (escritorio: Id, minha: number, ms: number) => {
    for (const fim = Date.now() + ms; Date.now() < fim && (geracao.get(escritorio) ?? 0) === minha; ) await new Promise((ok) => setTimeout(ok, Math.min(250, ms)))
  }

  /** Criadas pela tela que o servidor não devolveu (nem gravou antes): o cache não fica com elas. */
  const fantasmas = (escritorio: Id, item: ItemFila, linhas: { tabela: NomeTabela; linha: Registro }[]) => {
    if (!item.criou?.length || banco?.escritorioId !== escritorio) return []
    const vieram = new Set(linhas.map((l) => chaveLinha(l.tabela, l.linha.id)))
    return item.criou.filter((c) => !vieram.has(chaveLinha(c.tabela, c.id)) && !versaoDa((banco!.obter(c.tabela, c.id) as Registro | undefined) ?? ({} as Registro))).map((c) => ({ ...c, versao: 0 }))
  }

  /** Manda a fila do escritório, em ordem. O que o servidor confirmou sai; o recusado sai e é anotado. */
  const enviarFila = async (escritorio: Id) => {
    const minha = geracao.get(escritorio) ?? 0
    for (;;) {
      const fila = lerFila(escritorio)
      const item = fila[0]
      if (!item || (geracao.get(escritorio) ?? 0) !== minha) return
      // Sinal de presença vencido chegaria com a hora da chegada, não a do trabalho: sai sem ir.
      if (item.vence && Date.now() > item.vence) {
        guardarFila(escritorio, fila.slice(1))
        continue
      }
      let r: { status: number; json: Record<string, unknown> }
      const c = item.comando
      try {
        const cabecalhos = { ...(await cabecalhosDe(escritorio, item.ator)), 'idempotency-key': item.chave }
        r =
          c.tipo === 'ferramenta'
            ? await chamar('POST', `/v1/ferramentas/${c.ferramenta}`, corpoDaFerramenta(c), cabecalhos)
            : await chamar('POST', '/v1/operacoes', { comando: c }, cabecalhos)
      } catch (e) {
        // Login recusado (conta inativa, escritório errado) não é rede: o comando é recusado
        // e sai da fila, senão travaria todos os seguintes.
        const status = (e as { status?: number }).status
        if (status === 429) {
          await esperarNaFila(escritorio, minha, esperaDoLimite(undefined))
          continue
        }
        if (status && status >= 400 && status < 500) {
          guardarFila(escritorio, lerFila(escritorio).filter((x) => x.chave !== item.chave))
          recusas.push({ tecnica: `${rotuloDe(item.comando)}: ${e instanceof Error ? e.message : String(e)}`, pessoa: SESSAO_CAIU })
          continue
        }
        // Rede: fica na fila (mesma chave) para a próxima tentativa.
        throw new ErroAdaptador('api', `Sem resposta da API: ${e instanceof Error ? e.message : String(e)}`, SEM_RESPOSTA)
      }
      // Limite de taxa não é recusa: a escrita fica na fila e vai de novo, com a mesma chave.
      if (r.status === 429) {
        await esperarNaFila(escritorio, minha, esperaDoLimite(r.json))
        continue
      }
      if (r.status >= 500) throw new ErroAdaptador('api', `A API falhou (${r.status}): ${String(r.json?.mensagem ?? '')}`, SEM_RESPOSTA)
      guardarFila(escritorio, lerFila(escritorio).filter((x) => x.chave !== item.chave))
      if (r.status === 200 || r.status === 202) {
        const { linhas, removidas } = linhasDaResposta(r.json)
        if ((geracao.get(escritorio) ?? 0) === minha) aplicar(escritorio, linhas, [...removidas, ...fantasmas(escritorio, item, linhas)])
        // Lote: o que o servidor pulou a tela já mostrava como feito. O que só se encerrou (o tempo já
        // estava resolvido) não é erro.
        const pulados = (r.json.dados as { recusados?: { motivo?: string; encerrado?: boolean }[] } | undefined)?.recusados?.filter((x) => !x.encerrado)
        if (pulados?.length) {
          const motivos = [...new Set(pulados.map((x) => String(x.motivo ?? '')))].join(' · ')
          recusas.push({ tecnica: `${rotuloDe(item.comando)}: ${pulados.length} não entraram · ${motivos}`, pessoa: `${pulados.length === 1 ? '1 item do lote' : `${pulados.length} itens do lote`} · ${motivos}` })
        }
        if (item.reler) aReler.add(escritorio)
      } else {
        const tecnica = `${rotuloDe(item.comando)}: ${String(r.json?.codigo ?? r.status)} · ${String(r.json?.mensagem ?? '')}`
        // O sinal automático não vira aviso na tela, mas não some: fica no console.
        if (item.silenciosa) console.warn('[heild] o servidor recusou um sinal automático:', tecnica)
        else recusas.push({ tecnica, pessoa: recusaParaPessoa(r.json) })
      }
    }
  }

  const emSerie = (f: () => Promise<void>): Promise<void> => {
    const p = corrente.then(f, f)
    corrente = p.catch(() => undefined)
    return p
  }

  const atorLeitor = (): AtorComando => leitor?.() ?? { tipo: 'sistema' }

  /** Uma página de ferramenta de lista, como quem está na tela. */
  const pagina = async (escritorio: Id, ferramenta: string, entrada: Record<string, unknown>): Promise<PaginaConsulta> => {
    const r = await chamar('POST', `/v1/ferramentas/${ferramenta}`, entrada, await cabecalhosDe(escritorio, atorLeitor()))
    if (r.status !== 200) throw Object.assign(new ErroAdaptador('api', `A consulta ${ferramenta} falhou (${r.status}): ${String(r.json?.mensagem ?? '')}`), { status: r.status, codigo: r.json?.codigo })
    const dados = (r.json.dados ?? {}) as { linhas?: Registro[]; totais?: Record<string, number> }
    const p = (r.json.pagina ?? {}) as { cursor?: string | null; ha_mais?: boolean; total?: number }
    return { linhas: dados.linhas ?? [], totais: dados.totais ?? {}, cursor: p.cursor ?? null, haMais: !!p.ha_mais, total: Number(p.total ?? 0) }
  }

  /** A classe 3 ao abrir: a página mais recente que a pessoa pode ver, por tabela (nunca a tabela inteira). */
  const aquecer = async (escritorio: Id): Promise<Partial<Record<NomeTabela, Registro[]>>> => {
    const r: Partial<Record<NomeTabela, Registro[]>> = {}
    for (const [tabela, ferramenta] of Object.entries(LISTA_DA_TABELA) as [NomeTabela, string][]) {
      const linhas: Registro[] = []
      let cursor: string | null = null
      // Os pulsos são da equipe (o app do cliente nem pede), e "Meu tempo" mostra os de quem está na tela.
      const quem = atorLeitor()
      if (tabela === 'pulso_portal' && quem.tipo === 'pessoa_cliente') continue
      const recorte = tabela === 'pulso_portal' && quem.tipo === 'pessoa' ? { usuario_id: quem.usuario_id } : {}
      for (let i = 0; i < AQUECER_PAGINAS; i++) {
        const entrada: Record<string, unknown> = { visao: 'tela', limite: 100, ...recorte, ...(tabela === 'evento' ? { so_linha_do_tempo: false } : {}), ...(cursor ? { cursor } : {}) }
        const p = await pagina(escritorio, ferramenta, entrada).catch((e) => {
          console.warn(`[heild] não aqueci ${tabela}:`, e instanceof Error ? e.message : e)
          return null
        })
        if (!p) break
        linhas.push(...p.linhas)
        if (!p.haMais) break
        cursor = p.cursor
      }
      // O app lê em ordem de criação (como no banco local).
      r[tabela] = linhas.sort((a, b) => a.criado_em.localeCompare(b.criado_em) || a.id.localeCompare(b.id))
    }
    return r
  }

  /**
   * A foto é de quando foi pedida, e o histórico ainda leva um tempo para vir. O que chegou nesse meio
   * (o cartão novo, a resposta de uma escrita) está na tela e sai com a troca: a versão volta para a da
   * foto e o delta traz de novo. Chamada logo antes de devolver a foto: quem pediu troca antes do delta sair.
   */
  const retomarDaFoto = (escritorio: Id, versao: number) => {
    versoes.set(escritorio, versao)
    pedirDelta(escritorio)
  }

  /** `limpo`: quem lê mudou, ou o acesso dela; nem o histórico que estava no cache continua. */
  const sincronizar = async (escritorio: Id, limpo = false): Promise<Fotografia | null> => {
    const r = await chamar('GET', '/v1/sincronizar?classes=1,2', undefined, await cabecalhosDe(escritorio, atorLeitor()))
    if (r.status !== 200) throw new ErroAdaptador('api', `Não leu o escritório ${escritorio} (${r.status}): ${String(r.json?.mensagem ?? '')}`)
    const tabelas = (r.json.tabelas ?? {}) as Partial<Record<NomeTabela, Registro[]>>
    if (!tabelas.escritorio?.length) return null
    const versaoDaFoto = Number(r.json.versao ?? 0)
    versoes.set(escritorio, versaoDaFoto)
    leitorSincronizado = chaveDoLeitor()
    esquecerPendencias()
    // Classe 3: o que já estava no cache fica (é histórico consultado), mais a página mais recente.
    const quentes = await aquecer(escritorio)
    for (const t of Object.keys(LISTA_DA_TABELA) as NomeTabela[]) {
      const antes = !limpo && banco?.escritorioId === escritorio ? (banco.ler(t) as Registro[]) : []
      // Na demonstração, a fotografia também traz tabelas desta lista (pulso_portal): elas ficam.
      const porId = new Map([...antes, ...(tabelas[t] ?? [])].map((l) => [l.id, l]))
      for (const l of quentes[t] ?? []) porId.set(l.id, l)
      tabelas[t] = [...porId.values()].sort((a, b) => a.criado_em.localeCompare(b.criado_em) || a.id.localeCompare(b.id))
    }
    garantirFluxo(escritorio)
    retomarDaFoto(escritorio, versaoDaFoto)
    return paraFotografia(tabelas)
  }

  /** O delta das classes 1 e 2, depois de um aviso do SSE. */
  let deltaMarcado: ReturnType<typeof setTimeout> | null = null
  const pedirDelta = (escritorio: Id) => {
    if (deltaMarcado) return
    deltaMarcado = setTimeout(() => {
      deltaMarcado = null
      void (async () => {
        const desde = versoes.get(escritorio)
        if (desde === undefined || banco?.escritorioId !== escritorio) return
        const r = await chamar('GET', `/v1/sincronizar?classes=1,2&desde=${desde}`, undefined, await cabecalhosDe(escritorio, atorLeitor()))
        if (r.status === 429) setTimeout(() => pedirDelta(escritorio), esperaDoLimite(r.json))
        if (r.status !== 200 || banco?.escritorioId !== escritorio) return
        if (r.json.completa) {
          // O acesso da pessoa mudou: o que estava no navegador sai, e a fila dela vai antes para não se perder.
          await emSerie(() => enviarFila(escritorio))
          const foto = await sincronizar(escritorio, true)
          if (foto && banco?.escritorioId === escritorio) banco.recarregarDe(foto)
          return
        }
        const removidas = await reconhecer((r.json.removidas ?? []) as { tabela: string; marca: string; versao: number }[])
        // Se a versão mudou no caminho, uma foto entrou: quem conta dali em diante é o delta dela.
        if (versoes.get(escritorio) === desde) versoes.set(escritorio, Math.max(desde, Number(r.json.versao ?? desde)))
        const tabelas = (r.json.tabelas ?? {}) as Record<string, Registro[]>
        aplicar(
          escritorio,
          Object.entries(tabelas).flatMap(([tabela, ls]) => ls.map((linha) => ({ tabela: tabela as NomeTabela, linha }))),
          removidas,
        )
      })().catch((e) => console.warn('[heild] delta não veio:', e instanceof Error ? e.message : e))
    }, 150)
  }

  /**
   * A pessoa da tela mudou (login, "agindo como"): o escopo de leitura do servidor é outro, então
   * o cache das classes 1 e 2 é relido com o token dela e o fluxo troca de token.
   */
  let leitorSincronizado: string | null = null
  const chaveDoLeitor = () => JSON.stringify(atorLeitor())
  const relogioLeitor = typeof window !== 'undefined' ? window.setInterval(() => {
    const esc = banco?.escritorioId
    if (!esc || banco?.estado !== 'pronto' || leitorSincronizado === null) return
    const chave = chaveDoLeitor()
    if (chave === leitorSincronizado) return
    leitorSincronizado = chave
    void emSerie(() => enviarFila(esc))
      .then(() => sincronizar(esc, true))
      .then((foto) => {
        if (foto && banco?.escritorioId === esc) banco.recarregarDe(foto)
      })
      .catch((e) => console.warn('[heild] não reli o escritório para a pessoa nova:', e instanceof Error ? e.message : e))
  }, 1000) : null
  void relogioLeitor

  /** O SSE do escritório, com o token de quem está na tela (troca de pessoa, troca de fluxo). */
  const garantirFluxo = (escritorio: Id) => {
    if (typeof fetch === 'undefined' || typeof TextDecoder === 'undefined') return
    const quem = atorLeitor()
    const chave = `${escritorio}|${JSON.stringify(quem.tipo === 'integrante' ? { tipo: 'pessoa', usuario_id: quem.dono_usuario_id } : quem)}`
    if (fluxo?.chave === chave) return
    fluxo?.parar()
    const ctl = new AbortController()
    let vivo = true
    fluxo = { chave, parar: () => ((vivo = false), ctl.abort()) }
    const ligar = async (espera: number): Promise<void> => {
      if (!vivo) return
      try {
        const cab = await cabecalhosDe(escritorio, quem.tipo === 'integrante' ? { tipo: 'pessoa', usuario_id: quem.dono_usuario_id ?? '' } : quem)
        const r = await fetch(`${base}/v1/eventos/fluxo`, { headers: cab, signal: ctl.signal })
        if (!r.ok || !r.body) throw new Error(`SSE ${r.status}`)
        const leitor = r.body.getReader()
        const texto = new TextDecoder()
        let resto = ''
        for (;;) {
          const { value, done } = await leitor.read()
          if (done) break
          resto += texto.decode(value, { stream: true })
          let i: number
          while ((i = resto.indexOf('\n\n')) >= 0) {
            const bloco = resto.slice(0, i)
            resto = resto.slice(i + 2)
            const evento = /^event: (.+)$/m.exec(bloco)?.[1]
            const dados = /^data: (.+)$/m.exec(bloco)?.[1]
            if (banco?.escritorioId !== escritorio) continue
            if (evento === 'acesso') pedirDelta(escritorio)
            if (evento !== 'mudanca' || !dados) continue
            const m = JSON.parse(dados) as { tabela: NomeTabela; ids: Id[]; versao: number; marcas?: { marca: string; versao: number }[] }
            if (classeDaTabela(m.tabela) === 3) {
              if (m.marcas) void reconhecer(m.marcas.map((x) => ({ tabela: m.tabela, ...x }))).then((ls) => aplicar(escritorio, [], ls))
              for (const o of ouvintesConsulta) o(m.tabela)
            } else pedirDelta(escritorio)
          }
        }
        // O servidor fechou (conta mudou, reinício): liga de novo.
        if (vivo) setTimeout(() => void ligar(1000), 1000)
      } catch {
        if (vivo) setTimeout(() => void ligar(Math.min(espera * 2, 30_000)), espera)
      }
    }
    void ligar(1000)
  }

  const adaptador: AdaptadorApi = {
    async primeiroAcessoDemonstracao(escritorio, usuarioId, nome) {
      const r = await chamar('POST', '/v1/auth/demonstracao/primeiro-acesso', { escritorio_id: escritorio, usuario_id: usuarioId, nome })
      if (r.status !== 200) throw new ErroAdaptador('api', `Não aceitou o convite (${r.status}): ${String(r.json?.mensagem ?? '')}`)
      // O token já é da pessoa: as próximas chamadas em nome dela usam este.
      tokens.set(JSON.stringify({ escritorio_id: escritorio, usuario_id: usuarioId }), Promise.resolve(String(r.json.token)))
    },
    nome: 'api',
    descricao: `API do backend (${base})`,

    async carregar(escritorioId) {
      await emSerie(() => enviarFila(escritorioId)).catch((e) => console.error('[heild] fila da API não saiu:', e))
      return sincronizar(escritorioId)
    },

    async persistir(escritorioId) {
      // As escritas já foram como comandos (enfileirar); aqui só esperamos a fila sair.
      await emSerie(() => enviarFila(escritorioId))
      if (aReler.delete(escritorioId) && !recusas.length) {
        const foto = await sincronizar(escritorioId).catch(() => null)
        if (foto && banco?.escritorioId === escritorioId) banco.recarregarDe(foto)
      }
      if (recusas.length) {
        const lista = recusas.splice(0)
        // A verdade é a do servidor: relê o escritório e desfaz o otimista recusado.
        const foto = await sincronizar(escritorioId).catch(() => null)
        if (foto && banco?.escritorioId === escritorioId) banco.recarregarDe(foto)
        throw new ErroAdaptador('api', `A API recusou ${lista.length === 1 ? 'uma escrita' : `${lista.length} escritas`}: ${lista.map((x) => x.tecnica).join(' | ')}`, avisoDeRecusa(lista.map((x) => x.pessoa)))
      }
    },

    async substituir(escritorioId) {
      // Restaurar a demonstração: o servidor semeia com o mesmo código da semente e devolve o escritório.
      geracao.set(escritorioId, (geracao.get(escritorioId) ?? 0) + 1)
      guardarFila(escritorioId, [])
      esquecerPendencias()
      // A escrita que já estava a caminho termina antes (a fila para depois dela, pela geração):
      // senão ela corre junto com a restauração e espera a trava do escritório (com a API longe
      // do banco, passa do teto de trava e volta 500).
      await emSerie(async () => {})
      const r = await chamar('POST', '/v1/demonstracao/restaurar', {}, await cabecalhosDe(escritorioId, { tipo: 'sistema' }))
      if (r.status !== 200) throw new ErroAdaptador('api', `Não restaurou o escritório ${escritorioId} (${r.status}): ${String(r.json?.mensagem ?? '')}`)
      versoes.set(escritorioId, Number(r.json.versao ?? 0))
      // O servidor devolve as classes 1 e 2 do escritório semeado; a classe 3 começa da página mais recente (o cache antigo não vale mais).
      const tabelas = { ...((r.json.tabelas ?? {}) as Partial<Record<NomeTabela, Registro[]>>), ...(await aquecer(escritorioId)) }
      retomarDaFoto(escritorioId, Number(r.json.versao ?? 0))
      return paraFotografia(tabelas)
    },

    async esquecer(escritorioId) {
      guardarFila(escritorioId, [])
    },

    enfileirar(escritorio, comando, ator, toca, mais) {
      // Integrante que não existe no escritório aberto (o motor da demonstração do escritório
      // anterior, depois da troca): a ação não vale aqui; o servidor recusaria (NAO_ENCONTRADO).
      if (ator.tipo === 'integrante' && banco?.escritorioId === escritorio && !banco.obter('integrante', ator.integrante_id)) {
        console.warn(`[heild] ação do integrante ${ator.integrante_id}, que não é deste escritório, ignorada (${rotuloDe(comando)}).`)
        return
      }
      if (ator.tipo === 'pessoa') ultimaPessoa.set(escritorio, ator.usuario_id)
      guardarFila(escritorio, [...lerFila(escritorio), { escritorio, chave: novaChave(), comando, ator, ...(toca?.length ? { toca } : {}), ...mais }])
    },

    async chamarFerramenta<T>(ferramenta: string, entrada: Record<string, unknown>, opcoes: OpcoesChamada = {}): Promise<RespostaFerramenta<T>> {
      const escritorio = banco?.escritorioId
      if (!escritorio) throw new ErroAdaptador('api', 'Nenhum escritório aberto.')
      garantirFluxo(escritorio)
      let r: { status: number; json: Record<string, unknown> } | null = null
      const mandar = async () => {
        opcoes.sinal?.throwIfAborted()
        r = await chamar('POST', `/v1/ferramentas/${ferramenta}`, entrada, { ...(await cabecalhosDe(escritorio, opcoes.usuarioId ? { tipo: 'pessoa', usuario_id: opcoes.usuarioId } : atorLeitor())), ...(opcoes.escreve ? { 'idempotency-key': opcoes.chave ?? novaChave() } : {}) }, opcoes.sinal)
      }
      // Na mesma série da fila: o que a tela já mandou chega antes, e nada passa na frente.
      if (opcoes.escreve && !opcoes.foraDaFila) await emSerie(async () => (await enviarFila(escritorio), await mandar()))
      else await mandar()
      const { status, json } = r!
      const deu = status === 200 || status === 202
      if (deu) {
        const { linhas, removidas } = linhasDaResposta(json)
        if (linhas.length || removidas.length) aplicar(escritorio, linhas, removidas)
      }
      // O motor muda as linhas fora da resposta (e a recusa também pode mudar: o cartão novo do 409).
      if (opcoes.escreve) pedirDelta(escritorio)
      const texto = (v: unknown) => (typeof v === 'string' && v ? v : null)
      return { status, dados: deu ? ((json?.dados ?? {}) as T) : null, codigo: deu ? null : (texto(json?.codigo) ?? String(status)), mensagem: deu ? null : texto(json?.mensagem), campo: texto(json?.campo), detalhes: (json?.detalhes ?? null) as Record<string, unknown> | null }
    },

    async consultar(ferramenta, entrada) {
      const escritorio = banco?.escritorioId
      if (!escritorio) throw new ErroAdaptador('api', 'Nenhum escritório aberto.')
      garantirFluxo(escritorio)
      const p = await pagina(escritorio, ferramenta, entrada)
      // As linhas consultadas (visão de tela) entram no cache da classe 3: as telas que leem a tabela as veem.
      const tabela = (Object.entries(LISTA_DA_TABELA).find(([, f]) => f === ferramenta)?.[0] ?? null) as NomeTabela | null
      if (tabela && entrada.visao === 'tela' && banco?.escritorioId === escritorio) aplicar(escritorio, p.linhas.map((linha) => ({ tabela, linha })), [])
      return p
    },

    aoMudarConsulta(ouvinte) {
      ouvintesConsulta.add(ouvinte)
      return () => ouvintesConsulta.delete(ouvinte)
    },

    definirLeitor(quem) {
      leitor = quem
    },
  }

  /** O banco liga o adaptador a si (para reconciliar). */
  ;(adaptador as AdaptadorApi & { ligar(b: Banco): void }).ligar = (b: Banco) => {
    banco = b
  }
  return adaptador
}

/* ---------- Captura: cada chamada de repositório vira um comando ---------- */

/** Métodos que só leem (não viram comando). */
const SO_LEITURA = new Set(['constructor', 'listar', 'obter', 'pode', 'exigir', 'validar', 'autorizar', 'evento', 'exigirCliente', 'vigente', 'proposta', 'faixas', 'conferenciasNecessarias', 'motivoNaoConfere'])

interface DependenciasCaptura {
  repos: Record<string, unknown>
  /** Objetos de operação fora de `repos` (S08b): cada função vira um comando `nome.funcao`. */
  modulos?: Record<string, Record<string, unknown>>
  banco: Banco
  definirGeradorId: (g: ((prefixo: string) => string) | null) => void
  novoIdPadrao: (prefixo: string) => string
  contextoAtual: () => Contexto
}

function atorDe(ctx: Contexto): AtorComando {
  const a = ctx.ator
  if (a.tipo === 'pessoa') return { tipo: 'pessoa', usuario_id: a.perfil.usuario_id }
  if (a.tipo === 'integrante') return { tipo: 'integrante', integrante_id: a.id, dono_usuario_id: a.dono?.usuario_id ?? null }
  if (a.tipo === 'pessoa_cliente') return { tipo: 'pessoa_cliente', cliente_id: a.cliente_id ?? null, nome: a.nome }
  return { tipo: 'sistema' }
}

/**
 * Argumentos como JSON, sem o `ctx` (quem age vai à parte, e o servidor decide pelo token).
 * Campo `undefined` sai (como o JSON faz): no servidor, o valor gravado fica, que é o mesmo
 * resultado do modo local depois de recarregar. Trocar por `null` apagaria o campo.
 */
function serializar(args: unknown[]): unknown[] {
  return JSON.parse(JSON.stringify(args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) && 'ctx' in a ? (({ ctx: _c, ...resto }) => (void _c, resto))(a as Record<string, unknown>) : a)))) as unknown[]
}

/**
 * Instala a captura nos repositórios (só no modo `api`): a chamada de fora (a da tela)
 * vira um comando; as chamadas de dentro (uma transição chamando `atualizar`) fazem parte
 * dela. Transação direta no banco, fora de repositório, vira comando `linhas`.
 */
export function instalarCapturaApi(d: DependenciasCaptura) {
  const adaptador = d.banco.adaptador as AdaptadorApi & { ligar?: (b: Banco) => void }
  if (adaptador.nome !== 'api') return
  adaptador.ligar?.(d.banco)
  adaptador.definirLeitor(() => atorDe(d.contextoAtual()))
  let profundidade = 0
  let capturando: { marcas: MarcaEscrita[] } | null = null

  d.banco.aoTransacao = (marcas) => {
    if (capturando) {
      capturando.marcas.push(...marcas)
      return
    }
    const esc = d.banco.escritorioId
    if (!esc) return
    adaptador.enfileirar(
      esc,
      {
        tipo: 'linhas',
        gravar: marcas.filter((m) => m.linha).map((m) => ({ tabela: m.tabela, linha: m.linha! })),
        remover: marcas.filter((m) => m.removido).map((m) => ({ tabela: m.tabela, id: m.removido! })),
      },
      atorDe(d.contextoAtual()),
      tocadas(marcas),
    )
  }

  const tocadas = (marcas: MarcaEscrita[]) => [...new Set(marcas.map((m) => chaveLinha(m.tabela, m.linha?.id ?? m.removido!)))]

  const embrulhar = (repo: Record<string, unknown>, caminho: string, proprios = false) => {
    const metodos = new Set<string>()
    if (proprios) for (const n of Object.keys(repo)) if (!SO_LEITURA.has(n) && typeof repo[n] === 'function') metodos.add(n)
    for (let p = Object.getPrototypeOf(repo); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) for (const n of Object.getOwnPropertyNames(p)) if (!SO_LEITURA.has(n) && typeof repo[n] === 'function') metodos.add(n)
    for (const m of metodos) {
      const original = repo[m] as (...a: unknown[]) => unknown
      repo[m] = function (this: unknown, ...args: unknown[]) {
        if (profundidade > 0) return original.apply(repo, args)
        profundidade++
        const ids: { p: string; id: string }[] = []
        const atual = { marcas: [] as MarcaEscrita[] }
        // A tradução para a ferramenta tipada é feita ANTES de aplicar (o desfazer compara com a linha de agora).
        const operacao = `${caminho}.${m}`
        let traducoes: Traducao[] | null = null
        try {
          traducoes = traduzirOperacao(operacao, serializar(args), (t, id) => d.banco.obter(t, id) as Registro | undefined)
        } catch (e) {
          // Recusa da própria tradução (ação que não tem como ir ao servidor): nada muda e a pessoa lê o porquê.
          if (e instanceof ErroRegra) {
            profundidade--
            throw e
          }
          traducoes = null
        }
        capturando = atual
        d.definirGeradorId((p) => {
          const id = d.novoIdPadrao(p)
          ids.push({ p, id })
          return id
        })
        const mandar = () => {
          const esc = d.banco.escritorioId
          if (!atual.marcas.length || !esc || d.banco.estado !== 'pronto') return
          const comCtx = args.find((a) => a && typeof a === 'object' && !Array.isArray(a) && 'ctx' in a && (a as { ctx?: Contexto }).ctx) as { ctx: Contexto } | undefined
          const ator = atorDe(comCtx?.ctx ?? d.contextoAtual())
          // F1: a chamada vira a ferramenta tipada (os ids gerados vão com a primeira); fora da F1, operação.
          const criadas = atual.marcas.filter((m) => m.linha && ids.some((x) => x.id === m.linha!.id)).map((m) => ({ tabela: m.tabela, id: m.linha!.id }))
          if (traducoes) {
            traducoes.forEach((t, i) =>
              adaptador.enfileirar(esc, { tipo: 'ferramenta', ferramenta: t.ferramenta, entrada: t.entrada, ids: i === 0 ? ids : [], ...(t.texto !== undefined ? { texto: t.texto } : {}) }, ator, tocadas(atual.marcas), {
                // Em várias chamadas, o que foi criado se confere na última.
                ...(t.provisorias && i === traducoes!.length - 1 && criadas.length ? { criou: criadas } : {}),
                ...(t.silenciosa ? { silenciosa: true } : {}),
                ...(t.reler ? { reler: true } : {}),
                ...(t.vale_ms ? { vence: Date.now() + t.vale_ms } : {}),
              }),
            )
            if (!traducoes.length && operacaoDoModulo(operacao)?.semLinha) d.banco.aplicarDoServidor([], criadas.map((c) => ({ ...c, versao: 0 })))
          } else adaptador.enfileirar(esc, { tipo: 'operacao', operacao, argumentos: serializar(args), ids }, ator, tocadas(atual.marcas))
        }
        try {
          const r = original.apply(repo, args)
          mandar()
          return r
        } catch (e) {
          // Gravou parte e falhou no meio: o servidor roda a mesma operação, recusa do mesmo jeito
          // e o banco relê o escritório (o otimista parcial não fica).
          mandar()
          throw e
        } finally {
          profundidade--
          capturando = null
          d.definirGeradorId(null)
        }
      }
    }
  }

  const andar = (obj: Record<string, unknown>, caminho: string[]) => {
    for (const [k, v] of Object.entries(obj)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      const r = v as Record<string, unknown>
      // Repositório: tem as regras da entidade e sabe listar (o resto é agrupamento, como `bpo`).
      if (r.regras && typeof r.regras === 'object' && typeof r.listar === 'function') embrulhar(r, [...caminho, k].join('.'))
      else andar(r, [...caminho, k])
    }
  }
  andar(d.repos, [])
  for (const [nome, m] of Object.entries(d.modulos ?? {})) {
    const r = m as Record<string, unknown>
    if (r.regras && typeof r.listar === 'function') embrulhar(r, nome)
    else embrulhar(r, nome, true)
  }
}

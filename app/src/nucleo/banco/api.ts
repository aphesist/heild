import type { Contexto } from '../permissoes/perfil'
import { nomesTabelas, type Fotografia, type Id, type NomeTabela, type Registro } from '../modelo/entidades'
import { classeDaTabela } from '../permissoes/leitura'
import { ErroAdaptador, type Adaptador } from './adaptador'
import type { Banco, MaisDoAviso, MarcaEscrita } from './banco'
import { FOTO_POR_LER, fotografiaVazia } from './navegador'
import { aoEsperarEfeito, comecarDecisao, decisaoEmCurso, type DecisaoEmCurso, type EfeitoQueFalta, largarDecisao, type OndeRefazer } from '../continuar'
import { concluirSaida, contaGuardada } from '../sessao-guardada'
import { ErroRegra } from '../permissoes/autorizar'
import { AINDA_GRAVANDO, apagadoNestaMaquina, ARMAZENAMENTO_CHEIO, avisoApagado, avisoDeRecusa, CARTAO_CONFERINDO, correcaoNaoValeu, correcaoParada, correcaoValeu, decisaoNaoValeu, decisaoParada, decisaoSemResposta, decisaoValeu, desistiu, efeitoPorCima, efeitosApagados, efeitoVencido, faltaramDaDecisao, faltouDaDecisao, O_RESTO_ESPERA, passouDoPrazo, puladosDoLote, recusaParaPessoa, type RecusaDita, SEM_ACESSO, SEM_RESPOSTA, semSessao, SESSAO_ACABOU_ANTES, sessaoCaiuNoMeio } from './recusa'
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

/**
 * Quem fez a escrita. `sem_pessoa`: não havia ninguém na tela (o sistema da demonstração, na entrada). `assina`: no app
 * do cliente sem empresa dita, a conta da equipe cuja credencial leva a escrita (`null`, a do escritório).
 */
type Autor = AtorComando & { sem_pessoa?: true; assina?: string | null; /** App do cliente: a conta da equipe que estava com ele aberto. A recusa também é dela. */ aberto_por?: string }

type Comando =
  | { tipo: 'ferramenta'; ferramenta: string; entrada: Record<string, unknown>; ids: { p: string; id: string }[]; texto?: string }
  | { tipo: 'operacao'; operacao: string; argumentos: unknown[]; ids: { p: string; id: string }[] }
  | { tipo: 'linhas'; gravar: { tabela: NomeTabela; linha: Registro }[]; remover: { tabela: NomeTabela; id: Id }[] }

interface ItemFila {
  escritorio: Id
  chave: string
  comando: Comando
  /** Quem fez, decidido na hora em que fez. É com a credencial dessa conta que a escrita sai, e com nenhuma outra. */
  ator: Autor
  /** A sessão da tela em que foi feita, e quando. */
  sessao?: string
  feita_em?: number
  /** As linhas que o comando mudou na tela (`tabela id`): enquanto ele espera, a versão do servidor não passa por cima. */
  toca?: string[]
  /** O que era, para a pessoa ("a tarefa Fechar a folha"): só se diz quando a escrita não entra. */
  oque?: string
  /** Quantas vezes o servidor respondeu que não conseguiu gravar, e a partir de quando a próxima conta. */
  falhas?: number
  conta_em?: number
  /** Linhas que a tela criou e que o servidor pode gravar com outro id (ou não gravar). */
  criou?: { tabela: NomeTabela; id: Id }[]
  silenciosa?: boolean
  reler?: boolean
  /** O efeito de uma decisão de cartão, feito junto com ela na tela: a chave da decisão. Sem ela, não vai. */
  decorre?: string
  /**
   * A decisão de que decorre foi ao servidor e a resposta se perdeu: não vai, nem se perde, até ele dizer se ela valeu.
   * Sem comando nenhum, é a própria pergunta por fazer: há uma por decisão, tenha ela efeitos ou não.
   */
  duvida?: boolean
  /** A pergunta é sobre a correção de um cartão, e não sobre a decisão dele. */
  correcao?: boolean
  /** O cartão de cuja decisão isto decorre. */
  doCartao?: string
  /** Efeito de decisão: o cartão, para a pessoa, e quando ela decidiu. Ele vale por `HORAS_DO_EFEITO`. */
  efeito?: { de?: string; em: number }
  /** A versão que a decisão viu de cada linha que este efeito muda. Se já é outra, o servidor recusa. */
  vistas?: Record<string, Record<string, number>>
  /** Não é escrita: é o efeito que ainda espera um serviço responder. Se a página ou a sessão acabar antes, vira aviso. */
  espera?: EfeitoQueFalta
  /** Decisão ou correção de cartão: a sessão da tela em que foi feita. Só vai nela. */
  decidida?: string
  /** Correção de cartão: como ele estava antes. Se ela para, a tela volta a mostrar o que vale. */
  voltar?: { tabela: NomeTabela; linha: Registro }
  /** Instante a partir do qual não se envia mais (sinal de presença). */
  vence?: number
  /**
   * O servidor recusou (ou só fez uma parte), e a pessoa ainda não leu: não se manda mais, mas fica guardada na
   * fila até o aviso aparecer. Recarregar ou fechar a aba no meio não pode calar uma recusa.
   */
  recusa?: { tecnica: string; pessoa: string; talvez?: boolean; valeu?: boolean; /** A decisão em dúvida que este aviso resolve (a chave dela). */ resolve?: string; /** O efeito que faltou: onde se refaz. */ destino?: OndeRefazer; /** Lote: o motivo e o nome de cada item que ficou de fora. */ itens?: RecusaDita[] }
  /** Saiu, e a resposta ainda não chegou. Continua marcado se a página fecha ou a rede cai no meio. */
  enviado?: boolean
  /** Já foi mandado alguma vez sem que a resposta chegasse: pode ter sido gravado. */
  semResposta?: boolean
  /** Como ficaram as linhas que ele muda: quem recarrega antes da resposta vê de novo o que fez. */
  linhas?: { tabela: NomeTabela; linha: Registro }[]
  saem?: { tabela: NomeTabela; id: Id }[]
}

/** Dona da sessão da tela de entrada: ninguém. */
const ENTRADA = 'entrada'
/** O que voltou foi pedido por uma sessão que já acabou. */
const DE_OUTRA_SESSAO = Symbol('de outra sessão')
/** A sessão acabou antes de o pedido ir: nada saiu com a credencial dela. */
class SessaoAcabou extends ErroAdaptador {
  constructor() {
    super('api', 'A sessão de quem pediu acabou: o pedido não saiu.')
  }
}
/**
 * Quem pediu já saiu da tela: não há a quem responder. A chamada não volta, nem com erro, e nada do que viria depois
 * dela (um aviso, uma escrita) acontece na tela de outra pessoa.
 */
const semVolta = () => new Promise<never>(() => undefined)
/** Quanto o "Sair" e as trocas esperam o que falta mandar, antes de encerrar do mesmo jeito. */
export const PRAZO_DE_ESCOAR_MS = 5000
/** Quanto o "Sair" espera pelo efeito de decisão que depende de um serviço, com a pessoa avisada e o "Sair agora" à mão. */
export const PRAZO_DOS_EFEITOS_MS = 60_000
const PRAZO_DE_LEITURA_MS = 30_000
/** O servidor corta o pedido em 15 s: passado isto, a resposta não vem mais, e a escrita vai de novo com a mesma chave. */
const PRAZO_DE_ESCRITA_MS = 60_000
/** O servidor não aceita mais a conta de quem está na tela. Repetir não resolve: a pessoa sai e lê por quê. */
const semAcesso = (codigo: unknown) => (typeof codigo === 'string' ? SEM_ACESSO[codigo] : undefined)
/** Na entrada, sem ninguém, a memória só tem o que ela mostra: as contas da demonstração e a marca do escritório. */
const DA_ENTRADA = new Set<NomeTabela>(['escritorio', 'assinatura', 'usuario', 'vinculo_setor', 'excecao_tela', 'carteira_cliente', 'convite'])
const daEntrada = (x: { tabela: NomeTabela; linha: Registro }) => DA_ENTRADA.has(x.tabela) || (x.tabela === 'registro_tela' && x.linha.id === 'cfg.esc.subs')
const soDaEntrada = (tabelas: Partial<Record<NomeTabela, Registro[]>>) =>
  Object.fromEntries(Object.entries(tabelas).map(([t, ls]) => [t, ls.filter((linha) => daEntrada({ tabela: t as NomeTabela, linha }))])) as Partial<Record<NomeTabela, Registro[]>>
const chaveLinha = (tabela: string, id: string) => `${tabela} ${id}`
const partesDaLinha = (k: string): [string, string] => [k.slice(0, k.indexOf(' ')), k.slice(k.indexOf(' ') + 1)]
/** Acima disto (caracteres), a escrita não guarda a cópia das linhas: o armazenamento é da fila, e não da tela. */
const COPIA_MAX = 20_000
const naTelaDoItem = (x: ItemFila) =>
  x.comando.tipo === 'linhas' ? { linhas: x.comando.gravar.filter((l) => l.tabela !== 'evento'), saem: x.comando.remover } : { linhas: x.linhas ?? [], saem: x.saem ?? [] }

/**
 * A fila é de cada aba: a resposta (e a recusa) tem de voltar a quem fez. Ela fica no localStorage para não
 * se perder se a aba fechar, e aí outra aba a adota. Quem diz se a dona ainda está aberta é uma trava do
 * navegador (Web Locks), que ele solta sozinho quando a aba fecha, recarrega ou cai.
 */
const ABA = novaChaveDe('aba')
const PREFIXO_FILA = 'heild:fila-api:'
const PREFIXO_ABA = 'heild:aba:'
/** Quanto uma escrita que não saiu fica no navegador depois que a aba de quem fez fechou, ou que outra conta entrou. */
const DIAS_GUARDADA = 7
/** Quanto o efeito de uma decisão pode esperar para ir: depois disso, o mundo em que ela foi tomada já é outro. */
const HORAS_DO_EFEITO = 24
const efeitoPassou = (x: ItemFila) => !!x.efeito && !x.recusa && !ehPergunta(x) && Date.now() - x.efeito.em > HORAS_DO_EFEITO * 3_600_000
/** O aviso do efeito que não vai mais. O nome fica: a decisão valeu, e a pessoa precisa saber o que completar. Vale mais uma semana. */
const efeitoVenceu = (x: ItemFila): ItemFila => {
  const dia = new Date(x.efeito!.em).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
  return { escritorio: x.escritorio, chave: x.chave, ator: x.ator, feita_em: Date.now(), comando: { tipo: 'linhas', gravar: [], remover: [] }, oque: x.oque, efeito: x.efeito, recusa: { tecnica: `${rotuloDe(x.comando)}: passou de ${HORAS_DO_EFEITO} horas`, pessoa: efeitoVencido(x.efeito!.de, dia, HORAS_DO_EFEITO), ...(x.enviado || x.semResposta ? { talvez: true } : {}) } }
}
const chaveFila = (escritorioId: Id, aba = ABA) => `${PREFIXO_FILA}${escritorioId}:${aba}`
function novaChaveDe(p: string) {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}
export const novaChave = () => novaChaveDe('k')

const travas = typeof window !== 'undefined' && 'locks' in navigator ? navigator.locks : null
/** Segura a trava desta aba enquanto ela viver. A promessa resolve quando a trava já é dela. */
const abaAberta: Promise<void> = travas ? new Promise((pronta) => void travas.request(`${PREFIXO_ABA}${ABA}`, () => (pronta(), new Promise(() => {}))).catch(() => pronta())) : Promise.resolve()

/**
 * Toda leitura e gravação passa por aqui. Sem armazenamento (navegador fechado a ele, ou cheio), a fila vale só
 * nesta aba: enquanto houver cópia em memória, é ela que vale, porque a guardada ficou velha.
 */
const semArmazenamento = new Map<Id, ItemFila[]>()
let aoEncher: () => void = () => {}
const ouvintesDaFila = new Set<() => void>()
function guardada(chave: string): ItemFila[] {
  try {
    return JSON.parse(window.localStorage.getItem(chave) ?? 'null') ?? []
  } catch {
    return []
  }
}
const lerFila = (escritorioId: Id): ItemFila[] => semArmazenamento.get(escritorioId) ?? guardada(chaveFila(escritorioId))
function guardarFila(escritorioId: Id, fila: ItemFila[]) {
  try {
    if (fila.length) window.localStorage.setItem(chaveFila(escritorioId), JSON.stringify(fila))
    else window.localStorage.removeItem(chaveFila(escritorioId))
    semArmazenamento.delete(escritorioId)
  } catch {
    const primeira = !semArmazenamento.has(escritorioId)
    semArmazenamento.set(escritorioId, fila)
    if (primeira) aoEncher()
  }
  ouvintesDaFila.forEach((o) => o())
}
/** As filas do escritório que não são desta aba (a sem aba no nome é de antes desta versão). */
function filasDeOutras(escritorioId: Id): { chave: string; aba: string | null }[] {
  try {
    const base = `${PREFIXO_FILA}${escritorioId}`
    return Object.keys(window.localStorage)
      .filter((k) => (k === base || k.startsWith(`${base}:`)) && k !== chaveFila(escritorioId))
      .map((chave) => ({ chave, aba: chave === base ? null : chave.slice(base.length + 1) }))
  } catch {
    return []
  }
}
/** Restaurar ou esquecer o escritório: nada do que estava pendente vale, em aba nenhuma. */
function esquecerFilas(escritorioId: Id) {
  guardarFila(escritorioId, [])
  for (const { chave } of filasDeOutras(escritorioId)) window.localStorage.removeItem(chave)
}
/** Uma aba por vez mexe no que ficou das que fecharam. */
async function comTrava(f: () => Promise<void>) {
  await abaAberta
  if (travas) await travas.request('heild:adotar-fila', f)
  else await f()
}
const abasAbertas = async () => new Set(travas ? ((await travas.query()).held ?? []).map((t) => t.name) : [])
/** Traz para esta aba o que ficou das que fecharam, se é de quem está nela. O das outras contas continua lá, à espera delas. */
async function adotarFilas(escritorioId: Id, minha: (x: ItemFila) => boolean): Promise<boolean> {
  if (!filasDeOutras(escritorioId).length) return false
  let trouxe = false
  await comTrava(async () => {
    const abertas = await abasAbertas()
    for (const { chave, aba } of filasDeOutras(escritorioId)) {
      if (aba && abertas.has(`${PREFIXO_ABA}${aba}`)) continue
      const deixada = guardada(chave)
      const minhas = deixada.filter(minha)
      if (deixada.length && !minhas.length) continue
      const alheias = deixada.filter((x) => !minhas.includes(x))
      // Sai antes de entrar: com o armazenamento quase cheio, as duas cópias não caberiam.
      window.localStorage.removeItem(chave)
      if (alheias.length) window.localStorage.setItem(chave, JSON.stringify(alheias))
      // O que ela deixou é mais antigo do que o que esta aba acabou de fazer.
      guardarFila(escritorioId, [...minhas, ...lerFila(escritorioId)])
      trouxe ||= minhas.length > 0
    }
  })
  return trouxe
}
/** As filas deste navegador, de qualquer escritório, que nenhuma outra aba aberta está cuidando. */
async function filasSemAba(): Promise<string[]> {
  const abertas = await abasAbertas()
  return Object.keys(window.localStorage).filter((k) => k.startsWith(PREFIXO_FILA) && (k.endsWith(`:${ABA}`) || !abertas.has(`${PREFIXO_ABA}${k.slice(PREFIXO_FILA.length).split(':')[1]}`)))
}
/** O que sobra do "Apagar agora": só o aviso, para a dona. Não conta como guardado, e não se apaga de novo. */
const APAGADO = 'apagado neste navegador, na tela de entrada'
const apagavel = (x: ItemFila) => !x.silenciosa && x.recusa?.tecnica !== APAGADO
/** O que passou do prazo à espera de quem fez: o conteúdo é apagado, e fica só o aviso, sem ele, para se a pessoa voltar. */
async function apagarVencidas() {
  try {
    if (!Object.keys(window.localStorage).some((k) => k.startsWith(PREFIXO_FILA))) return
    await comTrava(async () => {
      for (const chave of await filasSemAba()) {
        if (chave.endsWith(`:${ABA}`)) continue
        const vencida = (x: ItemFila) => x.recusa?.tecnica !== APAGADO && Date.now() - (x.feita_em ?? Date.now()) > DIAS_GUARDADA * 86_400_000
        const itens = guardada(chave)
        const ficam = itens.flatMap((x): ItemFila[] => {
          if (efeitoPassou(x)) return x.silenciosa ? [] : [efeitoVenceu(x)]
          // De antes de a fila anotar quando foi: o prazo conta de agora.
          if (!vencida(x)) return [{ ...x, feita_em: x.feita_em ?? Date.now() }]
          if (x.silenciosa) return []
          const pessoa = passouDoPrazo(new Date(x.feita_em!).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), DIAS_GUARDADA)
          return [{ escritorio: x.escritorio, chave: x.chave, ator: x.ator, feita_em: x.feita_em, comando: { tipo: 'linhas', gravar: [], remover: [] }, recusa: { tecnica: 'passou do prazo no navegador', pessoa, ...(x.enviado || x.semResposta || x.recusa?.talvez ? { talvez: true } : {}) } }]
        })
        // Um aviso por dia e pessoa basta.
        const unicos = [...new Map(ficam.map((x) => [x.recusa?.tecnica === 'passou do prazo no navegador' ? `${JSON.stringify(x.ator)} ${x.recusa.pessoa} ${x.recusa.talvez}` : x.chave, x])).values()]
        window.localStorage.removeItem(chave)
        if (unicos.length) window.localStorage.setItem(chave, JSON.stringify(unicos))
      }
    })
  } catch (e) {
    console.warn('[heild] não conferi o prazo do que está guardado:', e)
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
  /** Como se diz à pessoa o que era ("o pedido …"), se a sessão dela acabar antes de isto ser enviado. */
  oque?: string
  /** Com `escreve`: o que fazer se a resposta não voltou antes de a sessão acabar. A pessoa lê quando já entrou de novo. */
  naDuvida?: string
  /** Com `escreve`: não espera a fila. Só para o que não pode ficar atrás dela (o "Sair"). */
  foraDaFila?: boolean
}

/** O que está guardado neste navegador à espera de alguém, sem dizer de quem nem o quê. */
export interface Guardadas {
  /** Nunca foram ao servidor. */
  porEnviar: number
  /** Já foram uma vez, e a resposta não chegou: podem estar gravadas. */
  semResposta: number
  /** Recusas que ninguém leu ainda. */
  avisos: number
  /** De quantas pessoas. */
  pessoas: number
}

/** Linha que sai da tela, com a versão da saída. */
interface Saida {
  tabela: NomeTabela
  id: Id
  versao: number
}

/** Decidir um cartão: vai na hora ou não vai. Depois, o cartão pode ser outro. (Aprovar ou recusar o lote de pagamento decide o cartão dele.) */
const DECIDE_CARTAO = new Set(['aprovacao.decidir', 'cartoes.decidir', 'bpo.lotes.aprovar', 'bpo.lotes.recusar'])
const ehDecisao = ({ comando: c }: ItemFila) => (c.tipo === 'linhas' ? c.gravar.some((l) => l.tabela === 'cartao_aprovacao' && (l.linha as Registro & { decidido_em?: string | null }).decidido_em) : DECIDE_CARTAO.has(rotuloDe(c)))
/** A decisão sem resposta, à espera de se perguntar ao servidor se ela gravou. */
const ehPergunta = (x: ItemFila) => !!x.duvida && !x.espera && x.comando.tipo === 'linhas' && !x.comando.gravar.length && !x.comando.remover.length
/** O cartão decidido. O id sai das linhas que a escrita mexe, como o resto da fila. */
const cartaoDe = ({ comando: c, toca }: ItemFila) => (c.tipo === 'ferramenta' && typeof c.entrada.cartao_id === 'string' ? c.entrada.cartao_id : toca?.find((k) => k.startsWith('cartao_aprovacao '))?.slice('cartao_aprovacao '.length))
/** A correção que uma pessoa faz no cartão antes de decidir. (O integrante que prepara o cartão de novo não corrige: refaz.) */
const ehCorrecao = ({ comando: c, ator }: ItemFila) => ator.tipo === 'pessoa' && c.tipo === 'ferramenta' && c.ferramenta === 'cartao.atualizar' && 'argumentos' in ((c.entrada.campos ?? {}) as object)
/** Vai na hora ou não vai. */
const naoEspera = (x: ItemFila) => ehDecisao(x) || ehCorrecao(x)
const paradaDita = (x: ItemFila, talvez: boolean): RecusaDita => ({ pessoa: (ehDecisao(x) ? decisaoParada : correcaoParada)(x.oque, talvez), ...(talvez ? { talvez } : {}) })
const rotuloDe = (c: Comando) => (c.tipo === 'ferramenta' ? c.ferramenta : c.tipo === 'operacao' ? c.operacao : 'linhas')

/** O que o adaptador expõe além do Adaptador (para a captura instalada pelos repositórios e para o useConsulta). */
export interface AdaptadorApi extends Adaptador {
  nome: 'api'
  enfileirar(escritorio: Id, comando: Comando, ator: AtorComando, toca?: string[], mais?: Pick<ItemFila, 'linhas' | 'saem' | 'oque' | 'criou' | 'silenciosa' | 'reler' | 'vence' | 'voltar'>): void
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
  /** O trabalho simulado dos integrantes pode rodar aqui? Quem diz é o servidor; até ele dizer, não. */
  simulacao(): boolean
  /** A conta de quem está na tela deixou de valer: os dados já saíram, falta a sessão sair. */
  aoPerderConta(ouvinte: (motivo?: string) => void): () => void
  /** Como se chama uma linha para a pessoa ("o item Conferir a folha"). */
  definirNomes(nome: (tabela: NomeTabela, id: Id) => string | undefined): void
  /** Quem lê agora (a pessoa da tela), para o token das consultas e do SSE. */
  definirLeitor(quem: () => AtorComando): void
  /** `esperarMs`: quanto esperar pelos efeitos de decisão que ainda dependem de um serviço. */
  escoar(esperarMs?: number): Promise<void>
  /** Quantas coisas da pessoa da tela ainda não foram respondidas. */
  faltaEnviar(): number
  /**
   * O que a tela ainda não pode dar por feito neste cartão. `conferindo`: a resposta da decisão se perdeu, e o servidor
   * ainda não disse se ela valeu. `enviando`: ela não foi respondida. `falta`: valeu, e um efeito dela ainda não chegou.
   */
  estadoDoCartao(cartao: Id): 'corrigindo' | 'conferindo' | 'enviando' | 'falta' | null
  /** Os efeitos de decisão que ainda esperam um serviço: se a pessoa sair agora, não vão ser feitos. */
  efeitosPorConcluir(): string[]
  /** Avisa quando a fila desta aba muda. */
  aoMudarFila(ouvinte: () => void): () => void
  /** O que está guardado neste navegador à espera de quem fez: escritas por enviar e avisos não lidos. */
  guardadasNoNavegador(): Promise<Guardadas>
  /** Apaga o que `guardadasNoNavegador` conta: não vai mais. Para cada dona fica só o aviso de que foi apagado, sem o conteúdo. */
  apagarGuardadas(): Promise<void>
  /** A pessoa da tela mudou: se a sessão é outra, a memória esvazia agora. */
  quemEstaNaTela(): void
  /** Quem está na tela já não é a dona da memória, e `quemEstaNaTela` ainda não passou: a página dela não pode aparecer. */
  outraNaTela(): boolean
  /** Ninguém entrou: a tela é a de entrada. */
  naEntrada(): boolean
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
  /** Escritórios a reler depois da fila (a resposta não bastou). */
  const aReler = new Set<Id>()
  /** As linhas que uma escrita recusada mexeu: a releitura não as aproveita do cache. */
  const desfeitas = new Set<string>()
  let nomeDe: (tabela: NomeTabela, id: Id) => string | undefined = () => undefined
  const trocarNaFila = (item: ItemFila) => guardarFila(item.escritorio, lerFila(item.escritorio).map((x) => (x.chave === item.chave ? item : x)))
  const tirarDaFila = (escritorio: Id, chaves: string[]) => guardarFila(escritorio, lerFila(escritorio).filter((x) => !chaves.includes(x.chave)))
  /** O comando não vai mais, e a pessoa tem de saber. O que ele levava sai: guardar o aviso não pode ocupar mais que a escrita. */
  const guardarAviso = (item: ItemFila, tecnica: string, dita: RecusaDita, itens?: RecusaDita[]) => {
    const aviso: ItemFila = { escritorio: item.escritorio, chave: item.chave, ator: item.ator, ...(item.feita_em ? { feita_em: item.feita_em } : {}), comando: { tipo: 'linhas', gravar: [], remover: [] }, ...(item.oque ? { oque: item.oque } : {}), ...(item.efeito ? { efeito: item.efeito } : {}), recusa: { tecnica: `${rotuloDe(item.comando)}: ${tecnica}`, pessoa: dita.pessoa, ...(dita.talvez ? { talvez: true } : {}), ...(dita.valeu ? { valeu: true } : {}), ...(ehPergunta(item) ? { resolve: item.decorre } : {}), ...(item.espera ? { destino: item.espera.destino } : {}), ...(itens ? { itens } : {}) } }
    trocarNaFila(aviso)
  }
  const recusar = (item: ItemFila, tecnica: string, dita: RecusaDita) => {
    item.toca?.forEach((k) => desfeitas.add(k))
    if (ehDecisao(item)) {
      const efeitos = lerFila(item.escritorio).filter((x) => x.decorre === item.chave && !x.recusa)
      efeitos.forEach((x) => x.toca?.forEach((k) => desfeitas.add(k)))
      // A resposta se perdeu: o servidor pode ter gravado a decisão, e aí os efeitos dela têm de ir. Quem diz é ele, pela chave.
      const d = emAndamento.get(item.chave)
      if (dita.talvez) {
        efeitos.forEach((x) => trocarNaFila({ ...x, duvida: true }))
        const cartao = cartaoDe(item)
        const { escritorio, ator, feita_em, sessao: daSessao, oque } = item
        if (!efeitos.some(ehPergunta)) guardarFila(escritorio, [...lerFila(escritorio), { escritorio, chave: novaChave(), comando: { tipo: 'linhas', gravar: [], remover: [] }, ator, feita_em, sessao: daSessao, oque, decorre: item.chave, duvida: true, semResposta: true, ...(cartao ? { doCartao: cartao } : {}) }])
        if (d) d.duvida = true
      } else {
        if (efeitos.length) tirarDaFila(item.escritorio, efeitos.map((x) => x.chave))
        // O efeito que ainda espera um serviço ou um tempo fica sabendo.
        if (d) d.parou = true
        emAndamento.delete(item.chave)
      }
    }
    if (ehCorrecao(item)) {
      // A resposta se perdeu: o servidor pode ter o valor novo, e a tela mostra o antigo. Até ele dizer, o cartão não se decide.
      const doCartao = cartaoDe(item)
      if (dita.talvez && doCartao) {
        const { escritorio, ator, feita_em, sessao: daSessao, oque } = item
        guardarFila(escritorio, [...lerFila(escritorio), { escritorio, chave: novaChave(), comando: { tipo: 'linhas', gravar: [], remover: [] }, ator, feita_em, sessao: daSessao, oque, decorre: item.chave, duvida: true, correcao: true, semResposta: true, doCartao }])
      }
      // A decisão que vinha atrás aprovava o cartão corrigido: sem a correção, seria outra.
      const cartao = item.toca?.find((k) => k.startsWith('cartao_aprovacao '))
      for (const x of lerFila(item.escritorio).filter((x) => !x.recusa && ehDecisao(x) && !!cartao && x.toca?.includes(cartao))) recusar(x, 'a correção de que ela dependia não valeu', paradaDita(x, !!(x.enviado || x.semResposta)))
    }
    if (!item.silenciosa) return guardarAviso(item, tecnica, dita)
    // O sinal automático não vira aviso na tela, mas não some: fica no console.
    console.warn('[heild] o servidor recusou um sinal automático:', `${rotuloDe(item.comando)}: ${tecnica}`)
    tirarDaFila(item.escritorio, [item.chave])
  }
  /** A decisão (ou a correção) que não foi, e o que a tela fez por causa dela: nada disso vai depois. A pessoa lê, e decide de novo olhando o cartão. */
  const pararDecisoes = (escritorio: Id, quais: (x: ItemFila) => boolean, tecnica: string) => {
    const eram = new Map<string, { tabela: NomeTabela; linha: Registro }>()
    for (const { chave } of lerFila(escritorio).filter((x) => !x.recusa && naoEspera(x) && quais(x))) {
      // Parar uma pode parar a que vinha atrás dela.
      const x = lerFila(escritorio).find((x) => x.chave === chave)
      if (!x || x.recusa) continue
      // Corrigido mais de uma vez: vale o de antes da primeira.
      if (x.voltar && !eram.has(x.voltar.linha.id)) eram.set(x.voltar.linha.id, x.voltar)
      recusar(x, tecnica, paradaDita(x, !!(x.enviado || x.semResposta)))
    }
    // A leitura que desfaz pode demorar (sem rede), e quem decidisse agora aprovaria o que a tela mostra, e não o que vale.
    if (eram.size && naTela(escritorio)) banco!.aplicarDoServidor([...eram.values()])
  }
  /** O efeito que esperava um serviço em outra sessão, ou em outra página, não tem mais quem o faça: a pessoa lê. */
  const desistirDasEsperas = (escritorio: Id, todas = false) => {
    for (const x of lerFila(escritorio)) if (x.espera && !x.recusa && !x.duvida && (todas || x.decidida !== nomeDaSessao())) guardarAviso(x, 'a página ou a sessão acabou antes do efeito', { pessoa: faltouDaDecisao(x.espera) })
  }
  aoEsperarEfeito((d, espera) => {
    const escritorio = banco?.escritorioId
    if (!escritorio || d.parou) return () => {}
    const item: ItemFila = { escritorio, chave: novaChave(), comando: { tipo: 'linhas', gravar: [], remover: [] }, ator: autorDe(escritorio, atorLeitor()), feita_em: Date.now(), sessao: nomeDaSessao(), decidida: nomeDaSessao(), espera, decorre: d.chave, efeito: { de: d.oque, em: d.em }, oque: espera.nome, ...(d.cartao ? { doCartao: d.cartao } : {}), ...(d.duvida ? { duvida: true } : {}) }
    guardarFila(escritorio, [...lerFila(escritorio), item])
    const de = sessao
    return () => {
      if (de === sessao) tirarDaFila(escritorio, [item.chave])
    }
  })
  /** A versão em que cada escrita desta aba deixou a linha: não é mudança de outra pessoa. */
  const deixadas = new Map<string, number>()
  /** O servidor gravou estas linhas a pedido desta aba. O efeito que ainda vai mudar uma delas parte daqui. */
  const deixou = (escritorio: Id, linhas: { tabela: NomeTabela; linha: Registro }[]) => {
    const novas = new Map(linhas.flatMap((l) => (versaoDa(l.linha) ? [[chaveLinha(l.tabela, l.linha.id), versaoDa(l.linha)] as const] : [])))
    if (!novas.size) return
    novas.forEach((v, k) => deixadas.set(k, v))
    const fila = lerFila(escritorio)
    if (!fila.some((x) => x.efeito && x.toca?.some((k) => novas.has(k)))) return
    guardarFila(escritorio, fila.map((x) => {
      const suas = x.efeito && !x.recusa ? (x.toca ?? []).filter((k) => novas.has(k)) : []
      if (!suas.length) return x
      const vistas = { ...x.vistas }
      for (const k of suas) {
        const [tabela, id] = partesDaLinha(k)
        vistas[tabela] = { ...vistas[tabela], [id]: novas.get(k)! }
      }
      return { ...x, vistas }
    }))
  }
  /** O que a pessoa está vendo ao decidir. A linha que outra pessoa mudar depois disto o efeito não muda. */
  const vistoAgora = () => {
    const retrato = banco!.retrato()
    return (tabela: string, id: string) => {
      const antes = (retrato[tabela as NomeTabela] as Registro[] | undefined)?.find((l) => l.id === id)
      const agora = banco?.obter(tabela as NomeTabela, id) as Registro | undefined
      if (!antes) return agora && versaoDa(agora) ? versaoDa(agora) : undefined
      const minha = deixadas.get(chaveLinha(tabela as NomeTabela, id)) ?? 0
      return (minha > versaoDa(antes) && (!agora || versaoDa(agora) === minha) ? minha : versaoDa(antes)) || undefined
    }
  }
  /** O cartão, lido agora: a tela passa a mostrar o que o servidor tem, e a pessoa fica sabendo quem o decidiu. */
  const lerCartao = async (de: number, escritorio: Id, cartao: Id | undefined, conta: string | null) => {
    const r = await pedirComo(de, escritorio, atorLeitor(), 'GET', '/v1/sincronizar?classes=1,2', undefined, {}, prazoDeLeitura())
    if (r.status !== 200) throw new ErroAdaptador('api', `Não li o cartão sem resposta (${r.status}).`, SEM_RESPOSTA)
    const tabelas = (r.json.tabelas ?? {}) as { cartao_aprovacao?: (Registro & { status?: string; decidido_por?: string | null; extras?: { decidido_por_nome?: string } })[]; usuario?: (Registro & { nome?: string })[] }
    const c = tabelas.cartao_aprovacao?.find((l) => l.id === cartao)
    if (c && de === sessao && naTela(escritorio)) banco!.aplicarDoServidor([{ tabela: 'cartao_aprovacao', linha: c }])
    if (!c?.decidido_por) return null
    const nome = c.decidido_por === conta ? 'Você' : (c.extras?.decidido_por_nome ?? tabelas.usuario?.find((u) => u.id === c.decidido_por)?.nome ?? 'Outra pessoa')
    return { nome, recusou: c.status === 'recusado' }
  }
  /**
   * A decisão foi ao servidor e a resposta se perdeu. Ela não vai de novo: a tela pergunta, pela chave do pedido, se ele
   * gravou. Se gravou, os efeitos vão; senão, saem, e a chave fica encerrada lá: o pedido que ainda estivesse a caminho
   * não vale mais. Conteúdo igual não basta (a mesma pessoa pode ter decidido em outra aba, com os efeitos de lá).
   * Lança se não deu para saber: a fila tenta de novo.
   */
  const conferirDuvidas = async (de: number, escritorio: Id) => {
    const chaves = new Set(esperamAntes(escritorio).flatMap((x) => (x.duvida && x.decorre ? [x.decorre] : [])))
    for (const chave of chaves) {
      const meus = () => lerFila(escritorio).filter((x) => x.duvida && !x.recusa && x.decorre === chave)
      const pergunta = meus().find(ehPergunta)
      if (!pergunta) continue
      const r = await pedirComo(de, escritorio, pergunta.ator, 'POST', '/v1/pedidos/encerrar', { chave }, {}, prazoDeLeitura())
      if (de !== sessao) return
      const codigo = r.json?.codigo
      // Só a resposta dele vale. O que passa sozinho (rede, limite, o pedido ainda gravando, a sessão) espera a próxima.
      if (r.status !== 200 && (!codigo || r.status >= 500 || [401, 403, 429].includes(r.status) || codigo === 'PEDIDO_EM_ANDAMENTO')) throw new ErroAdaptador('api', `Não soube se a decisão gravou (${r.status} ${String(codigo ?? '')}).`, codigo === 'PEDIDO_EM_ANDAMENTO' ? AINDA_GRAVANDO : SEM_RESPOSTA)
      const valeu = r.status === 200 && (r.json.dados as { gravado?: boolean } | undefined)?.gravado === true
      // A correção: os botões só voltam com o cartão relido, mostrando o valor que será aprovado.
      const quem = !pergunta.correcao && (valeu || r.status !== 200) ? null : await lerCartao(de, escritorio, pergunta.doCartao, contaDe(pergunta.ator))
      if (de !== sessao) return
      const efeitos = meus().filter((x) => !ehPergunta(x))
      if (valeu) efeitos.forEach(({ duvida: _lida, ...x }) => trocarNaFila(x))
      else tirarDaFila(escritorio, efeitos.map((x) => x.chave))
      const d = emAndamento.get(chave)
      if (d) {
        delete d.duvida
        d.parou = !valeu
        emAndamento.delete(chave)
      }
      // O aviso de que a resposta não chegou não pode ser a última palavra: ele sai, e, se já esteve à vista, vem o que houve.
      const naoLido = lerFila(escritorio).some((x) => x.chave === chave && x.recusa) && !(mostrando.has(chave) && banco?.temOuvinte)
      tirarDaFila(escritorio, [chave])
      if (valeu && naoLido) tirarDaFila(escritorio, [pergunta.chave])
      else
        guardarAviso(pergunta, `o servidor ${valeu ? '' : 'não '}gravou`, pergunta.correcao ? (valeu ? { pessoa: correcaoValeu(pergunta.oque), valeu: true } : { pessoa: correcaoNaoValeu(pergunta.oque) }) : valeu ? { pessoa: decisaoValeu(pergunta.oque), valeu: true } : { pessoa: r.status === 200 ? decisaoNaoValeu(pergunta.oque, quem) : decisaoSemResposta(pergunta.oque) })
      pedirDelta(escritorio)
    }
    if (!chaves.size) return
    desistirDasEsperas(escritorio)
    if (naTela(escritorio)) mostrarPendentes(escritorio)
  }
  const DE_OUTRA_HORA = 'a decisão é de uma sessão que já acabou'
  /** As decisões feitas aqui que ainda não tiveram resposta. */
  const emAndamento = new Map<string, DecisaoEmCurso>()
  const geracao = new Map<Id, number>()
  let banco: Banco | null = null
  let simulacao = false
  /** Última versão sincronizada de cada escritório (para o delta). */
  const versoes = new Map<Id, number>()
  /** O resumo do acesso com que o cache foi lido: se já não é o do servidor, ele manda tudo de novo. */
  const acessos = new Map<Id, string>()
  /** O que a última leitura enxergava: o servidor manda o que confirmou depois dela, mesmo com versão menor. */
  const fotos = new Map<Id, string>()
  /** O que toda leitura do escritório diz além das linhas. */
  const anotarLeitura = (escritorio: Id, json: Record<string, unknown>) => {
    simulacao = json.simulacao === true
    if (typeof json.acesso === 'string') acessos.set(escritorio, json.acesso)
    if (typeof json.foto === 'string') fotos.set(escritorio, json.foto)
  }
  const ouvintesConsulta = new Set<(tabela: NomeTabela) => void>()
  let leitor: (() => AtorComando) | null = null
  /**
   * A sessão da tela: muda quando alguém sai, entra, perde a conta ou abre outro escritório. Tudo que é lido (e a
   * resposta de tudo que é escrito) leva o número da sessão em que foi pedido. Se ela mudou, o que voltou é de outra
   * pessoa: não entra na memória e não conta como leitura feita.
   */
  let sessao = 0
  /** Os pedidos desta sessão: quando ela acaba, os que ainda não voltaram são cortados. */
  let pedidosDaSessao = new AbortController()
  /** Chamadas de escrita sem resposta ainda (as da fila se contam nela). */
  let chamadasAndando = 0
  /** De quem é esta sessão. */
  let dona: string | null = null
  /** A última sessão que tem na tela uma leitura inteira. */
  let sessaoLida: number | null = null
  let fluxo: { sessao: number; parar: () => void } | null = null
  aoEncher = () => banco?.avisarErro(ARMAZENAMENTO_CHEIO, true)

  /** Leitura e entrada sem resposta nenhuma: depois disto é falha, e tenta de novo. O servidor corta as dele antes. */
  const prazoDeLeitura = () => AbortSignal.timeout(PRAZO_DE_LEITURA_MS)

  /**
   * A sessão em que um pedido nasce, lida no mesmo instante em que se lê quem está na tela. Se a tela já é de outra
   * pessoa e a troca ainda não passou por aqui, ela passa agora.
   */
  const nascer = (): number => {
    if (outraNaTela()) conferirSessao()
    return sessao
  }
  /** A sessão em que o pedido nasceu ainda é a da tela? Enquanto o escritório abre, não há tela para ouvir a saída feita por outra aba: confere aqui. */
  const conferirNascida = (de: number) => {
    if (banco?.escritorioId && banco.estado !== 'pronto' && concluirSaida()) encerrarSessao(banco.escritorioId)
    if (de !== sessao) throw new SessaoAcabou()
  }
  /**
   * A única saída para o servidor: o app inteiro só tem este `fetch` (`scripts/regra-continuacao.mjs` confere). `de` é
   * a sessão em que o pedido nasceu, conferida antes de buscar a credencial e de novo no instante de usá-la, tenha o
   * pedido esperado o que for (a fila, a credencial, uma leitura, uma falha). Se ela mudou, nada sai.
   */
  const irAoServidor = async (de: number, credencial: (() => Promise<Record<string, string>>) | null, caminho: string, opcoes: RequestInit) => {
    conferirNascida(de)
    const cabecalhos = credencial ? await credencial() : {}
    conferirNascida(de)
    return { cabecalhos, resposta: await fetch(`${base}${caminho}`, { ...opcoes, headers: { ...(opcoes.headers as Record<string, string>), ...cabecalhos } }) }
  }
  const chamar = async (de: number, credencial: (() => Promise<Record<string, string>>) | null, metodo: 'GET' | 'POST', caminho: string, corpo?: unknown, extras: Record<string, string> = {}, sinal?: AbortSignal, daSessao?: AbortSignal) => {
    const { cabecalhos, resposta } = await irAoServidor(de, credencial, caminho, { method: metodo, headers: { ...(corpo !== undefined ? { 'content-type': 'application/json' } : {}), ...extras }, body: corpo !== undefined ? JSON.stringify(corpo) : undefined, keepalive: metodo === 'POST' && !sinal && JSON.stringify(corpo ?? '').length < 60_000, signal: sinal && daSessao ? AbortSignal.any([sinal, daSessao]) : (sinal ?? daSessao) })
    const texto = await resposta.text()
    let json: unknown = null
    try {
      json = texto ? JSON.parse(texto) : null
    } catch {
      json = { mensagem: texto }
    }
    return { cabecalhos, r: { status: resposta.status, json: json as Record<string, unknown> } }
  }

  /**
   * A primeira leitura sai antes de a tela saber quem é a pessoa: vale a da sessão guardada. Só no escritório
   * dela: depois de trocar de escritório, a guardada ainda é a do anterior, e o servidor a recusaria.
   */
  const pessoaGuardada = (escritorio: Id) => {
    const c = contaGuardada()
    return c?.escritorio === escritorio ? c.conta : null
  }
  const semConta = new Set<string>()
  /**
   * De quem é a credencial com que a tela lê. "Sistema" com uma conta guardada é ela (a página acabou de abrir); sem
   * nenhuma, é a tela de entrada. O app do cliente, enquanto não tem login próprio, lê com o acesso do escritório.
   */
  const pessoaDaTela = (escritorio: Id): string | null => {
    const quem = atorLeitor()
    if (quem.tipo === 'pessoa') return quem.usuario_id
    if (quem.tipo === 'integrante' && quem.dono_usuario_id) return quem.dono_usuario_id
    if (quem.tipo === 'pessoa_cliente' && quem.cliente_id) return null
    const guardada = pessoaGuardada(escritorio)
    return guardada && !semConta.has(`${escritorio}|${guardada}`) ? guardada : null
  }
  /** A conta de quem faz. No app, a mesma pessoa pode ter várias empresas, e nem toda escrita diz de qual é: vale o nome da ficha. */
  const contaDe = (a: Autor) => (a.sem_pessoa ? null : a.tipo === 'pessoa' ? a.usuario_id : a.tipo === 'pessoa_cliente' ? `cliente:${a.nome}` : a.tipo === 'integrante' ? a.dono_usuario_id : null)
  /** No app do cliente sem empresa dita, a credencial é a do escritório: a da conta que abriu o app. */
  const semCredencialPropria = (a: Autor) => a.tipo === 'pessoa_cliente' && !a.cliente_id
  /**
   * Quem fez, dito agora: "sistema", integrante sem dono e o app do cliente sem empresa vão com a conta que está na
   * tela, e não com a que estiver quando saírem.
   */
  const autorDe = (escritorio: Id, ator: AtorComando): Autor => {
    if (semCredencialPropria(ator)) return { ...ator, assina: pessoaDaTela(escritorio) }
    if (ator.tipo === 'pessoa_cliente') {
      const abriu = pessoaGuardada(escritorio)
      return abriu ? { ...ator, aberto_por: abriu } : ator
    }
    if (contaDe(ator)) return ator
    const pessoa = pessoaDaTela(escritorio)
    if (ator.tipo === 'integrante') return pessoa ? { ...ator, dono_usuario_id: pessoa } : { ...ator, sem_pessoa: true }
    return pessoa ? { tipo: 'pessoa', usuario_id: pessoa } : { ...ator, sem_pessoa: true }
  }
  /** Quem lê o que acontecer com isto: no app do cliente, a conta que estava com ele aberto. */
  const donaDoItem = (x: ItemFila) => x.ator.assina ?? x.ator.aberto_por ?? contaDe(x.ator)
  const nomeDaSessao = () => `${ABA} ${sessao}`
  /** É da conta que está nesta aba? (Quem abriu o app do cliente pelo sistema continua com a própria sessão aberta.) */
  const daMao = (x: ItemFila): boolean => {
    // Sem `assina` (guardada por uma versão anterior), não se sabe com que conta foi feita: não vai com nenhuma.
    if (semCredencialPropria(x.ator)) return x.ator.assina === pessoaDaTela(x.escritorio)
    // No app do cliente com a empresa dita, o nome é o da ficha, e não o da conta: vale quem estava com o app aberto.
    if (x.ator.aberto_por) return x.ator.aberto_por === pessoaDaTela(x.escritorio)
    const conta = contaDe(x.ator)
    return !conta || conta === contaDe(atorLeitor()) || conta === pessoaGuardada(x.escritorio) || conta === pessoaDaTela(x.escritorio)
  }
  /**
   * A regra da fila: a escrita só sai com a credencial de quem fez, e só com essa pessoa na tela. Vale o que foi feito
   * nesta sessão e o que é da conta que está aqui. Depois do "Sair", nada mais vai: o que faltou espera ela voltar.
   */
  const podeSair = (x: ItemFila): boolean => banco?.escritorioId === x.escritorio && (x.sessao === nomeDaSessao() || daMao(x))
  /** A recusa do que foi feito no app do cliente, para a conta da equipe que estava com ele aberto e agora está no sistema. */
  const recusaDoApp = (x: ItemFila): boolean => {
    const abriu = x.ator.assina ?? x.ator.aberto_por
    return !!x.recusa && x.ator.tipo === 'pessoa_cliente' && !!abriu && atorLeitor().tipo !== 'pessoa_cliente' && abriu === pessoaDaTela(x.escritorio)
  }
  /** O que esta aba pega das que fecharam: o que ela pode mandar, e a recusa que quem está aqui precisa ler. */
  const adotavel = (x: ItemFila) => daMao(x) || recusaDoApp(x)
  const adotar = async (escritorio: Id) => {
    const trouxe = await adotarFilas(escritorio, adotavel)
    if (trouxe) {
      pararDecisoes(escritorio, (x) => x.decidida !== nomeDaSessao(), DE_OUTRA_HORA)
      desistirDasEsperas(escritorio)
    }
    return trouxe
  }
  /** O que ainda falta mandar por esta aba (a recusada só espera o aviso, e a de outra conta espera por ela). */
  const porMandar = (escritorio: Id) => lerFila(escritorio).filter((x) => !x.recusa && !x.duvida && !x.espera && podeSair(x))
  const esperamAntes = (escritorio: Id) => lerFila(escritorio).filter((x) => !x.recusa && (!!x.duvida || !!x.espera) && podeSair(x))
  /** Os efeitos de decisão que esperam um serviço. */
  const esperasDe = (escritorio: Id) => lerFila(escritorio).filter((x) => x.espera && !x.recusa && podeSair(x))
  /** Outra conta entrou: o que a anterior deixou sai da fila desta aba, e fica guardado até ela voltar, nesta ou em outra. */
  const separarAsAlheias = (escritorio: Id) => {
    if (banco?.escritorioId !== escritorio || semArmazenamento.has(escritorio)) return
    const fila = lerFila(escritorio)
    const alheias = fila.filter((x) => !podeSair(x) && !recusaDoApp(x))
    if (!alheias.length) return
    const chave = chaveFila(escritorio, novaChaveDe('g'))
    try {
      window.localStorage.setItem(chave, JSON.stringify(alheias))
      guardarFila(escritorio, fila.filter((x) => !alheias.includes(x)))
    } catch {
      // Sem lugar para a cópia: continua na desta aba, que também não a manda.
      window.localStorage.removeItem(chave)
    }
  }
  const donaDaTela = (escritorio: Id): string => {
    const pessoa = pessoaDaTela(escritorio)
    if (pessoa) return `pessoa ${pessoa}`
    const quem = atorLeitor()
    return quem.tipo === 'pessoa_cliente' ? (quem.cliente_id ? `cliente ${quem.cliente_id} ${quem.nome}` : 'escritório') : ENTRADA
  }
  /** Token de demonstração para quem age (cacheado por pessoa). */
  const token = (de: number, escritorio: Id, ator: Autor): Promise<string> => {
    const pedido = ator.sem_pessoa || ator.assina === null
      ? { escritorio_id: escritorio, papel: 'administrador' }
      : ator.assina
        ? { escritorio_id: escritorio, usuario_id: ator.assina }
      :
      ator.tipo === 'pessoa'
        ? { escritorio_id: escritorio, usuario_id: ator.usuario_id }
        : ator.tipo === 'integrante' && ator.dono_usuario_id
          ? { escritorio_id: escritorio, usuario_id: ator.dono_usuario_id }
          : ator.tipo === 'pessoa_cliente' && ator.cliente_id
            ? { escritorio_id: escritorio, cliente_id: ator.cliente_id, ...(ator.nome ? { nome: ator.nome } : {}) }
            : ator.tipo !== 'pessoa_cliente' && ultimaPessoa.get(escritorio)
              ? { escritorio_id: escritorio, usuario_id: ultimaPessoa.get(escritorio)! }
              : pessoaGuardada(escritorio) && !semConta.has(`${escritorio}|${pessoaGuardada(escritorio)}`)
                ? { escritorio_id: escritorio, usuario_id: pessoaGuardada(escritorio)! }
                : { escritorio_id: escritorio, papel: 'administrador' }
    const k = JSON.stringify(pedido)
    let t = tokens.get(k)
    if (!t) {
      const esquecer = () => tokens.get(k) === t && tokens.delete(k)
      t = chamar(de, null, 'POST', '/v1/auth/demonstracao', pedido, {}, prazoDeLeitura(), pedidosDaSessao.signal).then(({ r }) => {
        if (r.status !== 200) {
          esquecer()
          if ('usuario_id' in pedido && ator.tipo !== 'pessoa' && r.json?.codigo === 'CONTA_INATIVA' && !semConta.has(`${escritorio}|${pedido.usuario_id}`)) {
            semConta.add(`${escritorio}|${pedido.usuario_id}`)
            return token(de, escritorio, ator)
          }
          throw Object.assign(new ErroAdaptador('api', `Não entrou na API (${r.status}): ${String(r.json?.mensagem ?? '')}`), { status: r.status, codigo: r.json?.codigo })
        }
        return String(r.json.token)
      })
      tokens.set(k, t)
      // Sem resposta, o próximo pedido tenta de novo, em vez de herdar a falha.
      t.catch(esquecer)
    }
    return t
  }

  // Integrante age sempre como integrante, em nome do dono; sem dono no contexto (motor da
  // demonstração), em nome da pessoa da sessão. O servidor faz a interseção (R4).
  const cabecalhosDe = async (de: number, escritorio: Id, ator: Autor): Promise<Record<string, string>> => ({
    authorization: `Bearer ${await token(de, escritorio, ator).catch((e: { codigo?: string; status?: number }) => {
      // Token vencido de uma conta desativada: a recusa vem do login, e não do pedido.
      conferirConta(escritorio, ator, { status: e.status ?? 0, json: { codigo: e.codigo } })
      throw e
    })}`,
    ...(ator.tipo === 'integrante' ? { 'x-heild-integrante': ator.integrante_id } : {}),
  })

  /**
   * Um pedido em nome de alguém. O token de demonstração vale 12 horas: com a aba aberta mais que isso, o
   * servidor responde 401 antes de olhar o pedido. Aí troca o token e pede de novo, uma vez. `de`: a sessão em que a
   * chamada nasceu, dita por quem chama (`nascer`), e não a de agora.
   */
  const pedirComo = async (de: number, escritorio: Id, ator: Autor, metodo: 'GET' | 'POST', caminho: string, corpo?: unknown, extras: Record<string, string> = {}, sinal?: AbortSignal) => {
    const daSessao = pedidosDaSessao.signal
    // Restaurar a demonstração é o único pedido sem prazo.
    const corte = () => (caminho === '/v1/demonstracao/restaurar' ? daSessao : AbortSignal.any([daSessao, AbortSignal.timeout(PRAZO_DE_ESCRITA_MS)]))
    const mandar = () => chamar(de, () => cabecalhosDe(de, escritorio, ator), metodo, caminho, corpo, extras, sinal, corte())
    const { cabecalhos, r } = await mandar()
    if (r.status !== 401) return conferirConta(escritorio, ator, r)
    await esquecerToken(cabecalhos.authorization)
    return conferirConta(escritorio, ator, (await mandar()).r)
  }
  /** Conta arquivada ou desativada com a tela aberta: o que ela tinha lido sai do navegador, e ela sai. */
  const ouvintesConta = new Set<(motivo?: string) => void>()
  const conferirConta = <R extends { status: number; json: Record<string, unknown> }>(escritorio: Id, ator: Autor, r: R): R => {
    if (r.json?.codigo !== 'CONTA_INATIVA' || ator.sem_pessoa) return r
    // Uma leitura que cruzou com a desativação já tirou a pessoa da tela: quem lê agora é o sistema, ainda com a
    // credencial dela. Sem largar essa credencial, toda leitura seguinte seria recusada.
    const pessoa = ator.tipo === 'pessoa' ? ator.usuario_id : ator.tipo === 'integrante' ? ator.dono_usuario_id : ator.tipo === 'sistema' ? (ultimaPessoa.get(escritorio) ?? pessoaGuardada(escritorio)) : null
    if (!pessoa) return r
    if (ultimaPessoa.get(escritorio) === pessoa) ultimaPessoa.delete(escritorio)
    const quem = atorLeitor()
    const daTela = quem.tipo === 'pessoa' ? quem.usuario_id : quem.tipo === 'integrante' ? quem.dono_usuario_id : quem.tipo === 'sistema' ? pessoaGuardada(escritorio) : null
    if (daTela !== pessoa || banco?.escritorioId !== escritorio) return r
    semConta.add(`${escritorio}|${pessoa}`)
    ouvintesConta.forEach((o) => o())
    // O que já estava a caminho com a credencial dela é da sessão que acabou.
    outraSessao(escritorio)
    return r
  }
  /** Só o que venceu: outro pedido pode já ter trocado. */
  const esquecerToken = async (authorization: string) => {
    for (const [k, t] of [...tokens]) if (`Bearer ${await t.catch(() => '')}` === authorization && tokens.get(k) === t) tokens.delete(k)
  }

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
  /** `de`: a sessão em que se pediu o que chegou. Antes da primeira leitura inteira, a tela não tem o que atualizar. */
  const aplicar = (escritorio: Id, recebidas: { tabela: NomeTabela; linha: Registro }[], removidas: Saida[], de: number) => {
    if (banco?.escritorioId !== escritorio || de !== sessao || banco.trocando) return
    const linhas = dona === ENTRADA ? recebidas.filter(daEntrada) : recebidas
    const naFila = new Set(porMandar(escritorio).flatMap((x) => x.toca ?? []))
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
    const de = sessao
    for (const fim = Date.now() + ms; Date.now() < fim && (geracao.get(escritorio) ?? 0) === minha && de === sessao; ) await new Promise((ok) => setTimeout(ok, Math.min(250, ms)))
  }

  /** Criadas pela tela que o servidor não devolveu (nem gravou antes): o cache não fica com elas. */
  const fantasmas = (escritorio: Id, item: ItemFila, linhas: { tabela: NomeTabela; linha: Registro }[]) => {
    if (!item.criou?.length || banco?.escritorioId !== escritorio) return []
    const vieram = new Set(linhas.map((l) => chaveLinha(l.tabela, l.linha.id)))
    return item.criou.filter((c) => !vieram.has(chaveLinha(c.tabela, c.id)) && !versaoDa((banco!.obter(c.tabela, c.id) as Registro | undefined) ?? ({} as Registro))).map((c) => ({ ...c, versao: 0 }))
  }

  /** Espera antes de mandar de novo o que não saiu, cada vez maior. */
  const ESPERAS_DA_FILA = [2, 5, 15, 30, 60]
  /** Depois de tantas respostas "não consegui gravar" à mesma escrita, o problema é dela: sai, e as de trás andam. */
  const MAX_FALHAS = 5
  /** Recusa sem código não é do servidor da Heild, é do caminho até ele (endereço que não responde, proxy): passa. */
  const semCodigo = (r: { status: number; json: Record<string, unknown> }) => r.status >= 400 && !r.json?.codigo
  /** A única que não passa: o caminho não deixa passar um pedido deste tamanho. */
  const NAO_CABE = [413, 414, 431]
  let filaParada = 0
  let filaDeNovo: ReturnType<typeof setTimeout> | null = null
  /** A fila que não saiu vai de novo sozinha: a pessoa pode não gravar mais nada. */
  const enviarFila = async (escritorio: Id) => {
    try {
      await esvaziarFila(escritorio)
      filaParada = 0
      naoSaiu = null
      jaDisse = false
    } catch (e) {
      // O resto vai na próxima tentativa. A decisão, não: quando a próxima der certo, o cartão pode ser outro.
      pararDecisoes(escritorio, () => true, 'a fila não saiu')
      const espera = ESPERAS_DA_FILA[Math.min(filaParada++, ESPERAS_DA_FILA.length - 1)]
      if (filaDeNovo) clearTimeout(filaDeNovo)
      filaDeNovo = setTimeout(() => {
        filaDeNovo = null
        if (banco && banco.escritorioId !== escritorio) return
        emSerie(() => enviarFila(escritorio))
          .catch(() => undefined)
          .then(() => resolverRecusas(escritorio))
      }, espera * 1000)
      throw e
    }
  }
  /** O servidor está de pé e lendo o banco? Só assim a falha é da escrita, e não dele. */
  const servidorResponde = async (de: number, escritorio: Id, ator: Autor) => {
    const desde = versoes.get(escritorio)
    if (desde === undefined) return false
    return (await pedirComo(de, escritorio, ator, 'GET', `/v1/sincronizar?classes=1&desde=${desde}`, undefined, {}, prazoDeLeitura()).catch(() => null))?.status === 200
  }

  /** Manda a fila do escritório, em ordem. O que o servidor confirmou sai; o recusado sai e é anotado. */
  const esvaziarFila = async (escritorio: Id) => {
    const minha = geracao.get(escritorio) ?? 0
    separarAsAlheias(escritorio)
    // O que veio de outra aba aparece antes de ir, seja qual for o envio que o trouxe.
    if ((await adotar(escritorio)) && naTela(escritorio)) mostrarPendentes(escritorio)
    await conferirDuvidas(nascer(), escritorio)
    for (;;) {
      // Olha de novo a cada uma: a conta pode ter trocado enquanto a anterior ia.
      const de = nascer()
      const proximo = porMandar(escritorio)[0]
      if (!proximo || (geracao.get(escritorio) ?? 0) !== minha) return
      if (naoEspera(proximo) && (proximo.decidida !== nomeDaSessao() || (typeof navigator !== 'undefined' && navigator.onLine === false))) {
        pararDecisoes(escritorio, (x) => x.chave === proximo.chave, proximo.decidida === nomeDaSessao() ? 'sem rede' : DE_OUTRA_HORA)
        continue
      }
      if (efeitoPassou(proximo)) {
        if (proximo.silenciosa) tirarDaFila(escritorio, [proximo.chave])
        else trocarNaFila(efeitoVenceu(proximo))
        proximo.toca?.forEach((k) => desfeitas.add(k))
        aReler.add(escritorio)
        continue
      }
      // Sinal de presença vencido chegaria com a hora da chegada, não a do trabalho: sai sem ir.
      if (proximo.vence && Date.now() > proximo.vence) {
        tirarDaFila(escritorio, [proximo.chave])
        continue
      }
      const item: ItemFila = { ...proximo, enviado: true, ...(proximo.enviado || proximo.semResposta ? { semResposta: true } : {}) }
      trocarNaFila(item)
      let r: { status: number; json: Record<string, unknown> }
      const c = item.comando
      try {
        const chave = { 'idempotency-key': item.chave }
        r =
          c.tipo === 'ferramenta'
            ? await pedirComo(de, escritorio, item.ator, 'POST', `/v1/ferramentas/${c.ferramenta}`, corpoDaFerramenta({ ...c, vistas: item.vistas }), chave)
            : await pedirComo(de, escritorio, item.ator, 'POST', '/v1/operacoes', { comando: c, ...(item.vistas ? { vistas: item.vistas } : {}) }, chave)
      } catch (e) {
        // Não chegou a ir: continua como estava, à espera de quem fez.
        if (e instanceof SessaoAcabou) {
          // A decisão já virou aviso quando a sessão acabou: agora se sabe que não foi.
          if (naoEspera(proximo)) recusar(proximo, DE_OUTRA_HORA, paradaDita(proximo, !!proximo.semResposta))
          else trocarNaFila(proximo)
          continue
        }
        // Login recusado (conta inativa, escritório errado) não é rede: o comando é recusado
        // e sai da fila, senão travaria todos os seguintes.
        const { status, codigo } = e as { status?: number; codigo?: string }
        if (status === 429) {
          await esperarNaFila(escritorio, minha, esperaDoLimite(undefined))
          continue
        }
        if (codigo && status && status >= 400 && status < 500) {
          recusar(item, e instanceof Error ? e.message : String(e), semSessao(item.oque, !!item.semResposta))
          continue
        }
        // Rede: fica na fila (mesma chave) para a próxima tentativa.
        throw new ErroAdaptador('api', `Sem resposta da API: ${e instanceof Error ? e.message : String(e)}`, SEM_RESPOSTA)
      }
      // Uma resposta do servidor da Heild diz que esta tentativa acabou; o caminho até ele e o "em andamento" não dizem.
      if (!semCodigo(r) && r.json?.codigo !== 'PEDIDO_EM_ANDAMENTO') item.enviado = false
      // Limite de taxa não é recusa: a escrita fica na fila e vai de novo, com a mesma chave.
      if (r.status === 429) {
        trocarNaFila(item)
        await esperarNaFila(escritorio, minha, esperaDoLimite(r.json))
        continue
      }
      // A primeira tentativa desta mesma escrita ainda está no servidor e pode gravar: espera o fim dela.
      if (r.json?.codigo === 'PEDIDO_EM_ANDAMENTO') throw new ErroAdaptador('api', `${rotuloDe(c)}: a tentativa anterior ainda está em andamento.`, AINDA_GRAVANDO)
      if (r.status >= 500 || (semCodigo(r) && !NAO_CABE.includes(r.status))) {
        const falhou = new ErroAdaptador('api', `A API falhou (${r.status}): ${String(r.json?.mensagem ?? '')}`, SEM_RESPOSTA)
        // Sem código, quem respondeu foi o caminho até o servidor (reinício, proxy, endereço fora do ar): a escrita espera o quanto for.
        if (!r.json?.codigo) throw falhou
        if (Date.now() < (item.conta_em ?? 0)) {
          trocarNaFila(item)
          throw falhou
        }
        const falhas = (item.falhas ?? 0) + 1
        const anotado = { ...item, falhas, conta_em: Date.now() + (ESPERAS_DA_FILA[falhas - 1] ?? 60) * 1000 }
        trocarNaFila(anotado)
        if (falhas < MAX_FALHAS || !(await servidorResponde(de, escritorio, item.ator))) throw falhou
        recusar(item, `desisti depois de ${falhas} respostas ${r.status} · ${String(r.json.mensagem ?? '')}`, { pessoa: desistiu(item.oque) })
        continue
      }
      if (r.status === 200 || r.status === 202) {
        emAndamento.delete(item.chave)
        // Lote: o que o servidor pulou a tela já mostrava como feito. O que só se encerrou (o tempo já
        // estava resolvido) não é erro.
        const pulados = puladosDoLote(r.json.dados)
        if (pulados.length) {
          const motivos = [...new Set(pulados.map((x) => x.motivo))].join(' · ')
          guardarAviso(item, `${pulados.length} não entraram · ${motivos}`, { pessoa: motivos }, pulados.map((x) => ({ pessoa: x.motivo, oque: x.item_id ? nomeDe('item_confirmacao', x.item_id) : undefined })))
        } else tirarDaFila(escritorio, [item.chave])
        const { linhas, removidas } = linhasDaResposta(r.json)
        deixou(escritorio, linhas)
        if ((geracao.get(escritorio) ?? 0) !== minha) continue
        if (respostaEDaTela(item)) aplicar(escritorio, linhas, [...removidas, ...fantasmas(escritorio, item, linhas)], de)
        else pedirDelta(escritorio)
        if (item.reler) aReler.add(escritorio)
      } else {
        recusar(item, `${String(r.json?.codigo ?? r.status)} · ${String(r.json?.mensagem ?? '')}`, r.json?.codigo === 'VERSAO_DESATUALIZADA' && item.efeito ? { pessoa: efeitoPorCima(item.oque, r.json.detalhes as Record<string, unknown> | undefined, item.efeito.de) } : recusaParaPessoa(r.json, item.oque, !!item.semResposta))
      }
    }
  }

  /** Avisos que já estão sendo levados à tela: dois caminhos não mostram o mesmo. */
  const mostrando = new Set<string>()
  /** Muda quando a tela dos avisos recomeça: o que estava a caminho da anterior, sem ter sido lido, volta para a fila. */
  let telaDosAvisos = 0
  /** O aviso é de quem escreveu: outra pessoa no mesmo navegador (ou a tela de entrada) não o lê, e ele a espera voltar. */
  const deOutraPessoa = (x: ItemFila) => {
    const quem = atorLeitor()
    const daTela = quem.tipo === 'sistema' ? pessoaGuardada(x.escritorio) : contaDe(quem)
    return !!contaDe(x.ator) && (contaDe(x.ator) !== daTela || (semCredencialPropria(x.ator) && !daMao(x)))
  }
  const recusaDeOutra = (x: ItemFila) => deOutraPessoa(x) && !recusaDoApp(x)
  /**
   * A resposta traz linhas lidas com a credencial de quem fez. Só entram na memória se a sessão da tela é dessa conta;
   * senão, o que a pessoa da tela pode ver chega pela leitura dela.
   */
  const respostaEDaTela = (x: ItemFila) => x.sessao === nomeDaSessao() || (contaDe(x.ator) !== null && (`pessoa ${x.ator.assina ?? contaDe(x.ator)}` === dona || !deOutraPessoa(x)))
  /**
   * A verdade é a do servidor: relê o escritório, desfaz o otimista recusado e devolve o que dizer à pessoa.
   * `lido`: quem chama já vai trocar, ou acabou de trocar, a tela inteira.
   */
  const colherRecusas = async (escritorio: Id, lido = false): Promise<{ ditas: RecusaDita[]; mais: MaisDoAviso; tecnica: string; mostrado: () => void; aTempo: () => boolean } | null> => {
    const tela = telaDosAvisos
    const falta = aReler.delete(escritorio)
    const achadas = lerFila(escritorio).filter((x) => x.recusa && !x.recusa.destino && !mostrando.has(x.chave) && !recusaDeOutra(x))
    achadas.forEach((x) => mostrando.add(x.chave))
    if (!lido && (falta || achadas.length)) {
      const de = sessao
      const leu = await reler(escritorio).catch(() => false)
      if (!leu && de === sessao && banco?.escritorioId === escritorio) {
        // Não leu agora: com um acesso que não confere, o próximo delta traz tudo.
        acessos.set(escritorio, '0'.repeat(32))
        pedirDelta(escritorio)
      }
    }
    // A tela recomeçou durante a leitura: ela já pediu o que faltava ler.
    if (tela !== telaDosAvisos) return null
    // A pessoa pode ter trocado durante a leitura: a recusa da outra volta a esperar por ela.
    const lista = achadas.filter((x) => !recusaDeOutra(x))
    achadas.filter((x) => !lista.includes(x)).forEach((x) => mostrando.delete(x.chave))
    if (!lista.length) return null
    const chaves = lista.map((x) => x.chave)
    const duvidas = lista.filter((x) => x.recusa!.talvez).map((x) => x.chave)
    return {
      mais: {
        certo: lista.every((x) => x.recusa!.valeu),
        // Com outra coisa junto, o aviso continua: ela ainda não foi lida.
        ...(duvidas.length === lista.length ? { duvidas } : {}),
        resolve: lista.flatMap((x) => (x.recusa!.resolve ? [x.recusa!.resolve] : [])),
      },
      ditas: lista.flatMap((x) => x.recusa!.itens ?? [{ pessoa: x.recusa!.pessoa, talvez: x.recusa!.talvez, valeu: x.recusa!.valeu, oque: x.oque }]),
      tecnica: `A API recusou ${lista.length === 1 ? 'uma escrita' : `${lista.length} escritas`}: ${lista.map((x) => x.recusa!.tecnica).join(' | ')}`,
      // Só sai do navegador depois de mostrado: a página que está recarregando também chega até aqui, e o aviso que
      // espera atrás de outro ninguém leu.
      mostrado: () => {
        tirarDaFila(escritorio, chaves)
        chaves.forEach((k) => mostrando.delete(k))
      },
      aTempo: () => tela === telaDosAvisos,
    }
  }
  /** O efeito que faltou numa decisão que valeu: o aviso abre o lugar de refazer. Vários da mesma tela (um lote) vão num só. */
  const mostrarFaltas = (escritorio: Id) => {
    if (!banco?.temOuvinte) return
    const porTela = new Map<string, ItemFila[]>()
    for (const x of lerFila(escritorio).filter((x) => x.recusa?.destino && !mostrando.has(x.chave) && !recusaDeOutra(x))) {
      const { modulo, aba } = x.recusa!.destino!
      const tela = `${modulo} ${aba}`
      porTela.set(tela, [...(porTela.get(tela) ?? []), x])
      mostrando.add(x.chave)
    }
    for (const xs of porTela.values()) {
      const { modulo, aba } = xs[0].recusa!.destino!
      const so = xs.length === 1
      banco.avisarErro(so ? xs[0].recusa!.pessoa : faltaramDaDecisao(xs.map((x) => x.oque ?? '')), true, () => (tirarDaFila(escritorio, xs.map((x) => x.chave)), xs.forEach((x) => mostrando.delete(x.chave))), { destino: so ? xs[0].recusa!.destino : { modulo, aba } })
    }
  }
  /** O mesmo, para a fila que saiu sem ninguém esperando por ela (ao abrir, ao reler, na nova tentativa). */
  const resolverRecusas = async (escritorio: Id, lido = false) => {
    // Sem tela para mostrar (ainda abrindo, abriu em erro, ou na entrada, sem ninguém), fica guardada: `aoTerOuvinte` volta aqui.
    if (!banco?.temOuvinte) return
    mostrarFaltas(escritorio)
    const r = await colherRecusas(escritorio, lido)
    if (!r?.aTempo()) return
    console[r.mais.certo ? 'warn' : 'error']('[heild]', r.tecnica)
    banco?.avisarErro(avisoDeRecusa(r.ditas), true, r.mostrado, r.mais)
  }

  /**
   * Quem recarrega com a escrita ainda no servidor abria a tela sem o que fez, e sem aviso: podia fazer de novo.
   * O que a fila guardou volta para a tela, menos onde o servidor já tem versão mais nova.
   */
  const mostrarPendentes = (escritorio: Id): boolean => {
    if (banco?.escritorioId !== escritorio) return false
    const meus = porMandar(escritorio).filter((x) => !x.silenciosa && !deOutraPessoa(x))
    const cabe = ({ tabela, linha }: { tabela: NomeTabela; linha: Registro }) => {
      const atual = banco!.obter(tabela, linha.id) as Registro | undefined
      return atual ? versaoDa(atual) <= versaoDa(linha) : !versaoDa(linha)
    }
    for (const { linhas, saem } of meus.map(naTelaDoItem)) banco.aplicarDoServidor(linhas.filter(cabe), saem)
    return meus.length > 0
  }
  /** Por que a fila não saiu, até haver quem leia. Dito uma vez: as novas tentativas não repetem, até ela sair. */
  let naoSaiu: string | null = null
  let jaDisse = false
  const dizerQueNaoSaiu = (escritorio: Id) => {
    // Na tela de entrada não há de quem seja o que está na fila.
    if (!banco?.temOuvinte || !mostrarPendentes(escritorio) || !naoSaiu) return
    banco.avisarErro(naoSaiu)
    naoSaiu = null
    jaDisse = true
  }
  const anotarQueNaoSaiu = (e: unknown) => {
    if (!jaDisse) naoSaiu = (e instanceof ErroAdaptador && e.paraPessoa) || SEM_RESPOSTA
  }
  /** A fila de quem acabou de abrir a tela (a dela e a da página anterior): aparece, e só então vai. */
  const enviarAoAbrir = async (escritorio: Id) => {
    separarAsAlheias(escritorio)
    await adotar(escritorio)
    mostrarPendentes(escritorio)
    try {
      await enviarFila(escritorio)
    } catch (e) {
      anotarQueNaoSaiu(e)
      dizerQueNaoSaiu(escritorio)
      throw e
    }
  }

  /**
   * A fila que está no navegador e não é desta aba: de uma que fechou, e quem abriu agora é quem precisa saber do que
   * não entrou. Ao recarregar, a trava da página anterior pode demorar a soltar: tenta logo, e depois em passo fixo,
   * enquanto houver fila guardada (a de outra aba aberta fica com ela).
   */
  const ESPERAS_PELAS_OUTRAS = [500, 500, 1000, 2000]
  let esperandoOutras: ReturnType<typeof setTimeout> | null = null
  const esperarAsOutras = (escritorio: Id, vez = 0) => {
    if (esperandoOutras) clearTimeout(esperandoOutras)
    esperandoOutras = null
    if (!filasDeOutras(escritorio).length) return
    const relogio = setTimeout(() => {
      // Outro escritório abriu, e a espera agora é dele.
      if (banco?.escritorioId !== escritorio) return
      emSerie(async () => {
        const tinha = lerFila(escritorio).length
        await adotar(escritorio)
        // Nada veio: a desta aba já tem a própria nova tentativa.
        if (lerFila(escritorio).length > tinha) await enviarAoAbrir(escritorio)
      })
        .catch(() => undefined)
        .then(() => resolverRecusas(escritorio))
        .finally(() => {
          if (esperandoOutras === relogio) esperarAsOutras(escritorio, vez + 1)
        })
    }, ESPERAS_PELAS_OUTRAS[vez] ?? 3000)
    esperandoOutras = relogio
  }

  const emSerie = (f: () => Promise<void>): Promise<void> => {
    const p = corrente.then(f, f)
    corrente = p.catch(() => undefined)
    return p
  }

  const atorLeitor = (): AtorComando => leitor?.() ?? { tipo: 'sistema' }

  /** Uma página de ferramenta de lista, como quem está na tela. */
  const pagina = async (de: number, escritorio: Id, ferramenta: string, entrada: Record<string, unknown>): Promise<PaginaConsulta> => {
    const r = await pedirComo(de, escritorio, atorLeitor(), 'POST', `/v1/ferramentas/${ferramenta}`, entrada, {}, prazoDeLeitura())
    if (r.status !== 200) throw Object.assign(new ErroAdaptador('api', `A consulta ${ferramenta} falhou (${r.status}): ${String(r.json?.mensagem ?? '')}`), { status: r.status, codigo: r.json?.codigo })
    const dados = (r.json.dados ?? {}) as { linhas?: Registro[]; totais?: Record<string, number> }
    const p = (r.json.pagina ?? {}) as { cursor?: string | null; ha_mais?: boolean; total?: number }
    return { linhas: dados.linhas ?? [], totais: dados.totais ?? {}, cursor: p.cursor ?? null, haMais: !!p.ha_mais, total: Number(p.total ?? 0) }
  }

  /** A classe 3 ao abrir: a página mais recente que a pessoa pode ver, por tabela (nunca a tabela inteira). */
  const aquecer = async (de: number, escritorio: Id): Promise<Partial<Record<NomeTabela, Registro[]>>> => {
    const r: Partial<Record<NomeTabela, Registro[]>> = {}
    for (const [tabela, ferramenta] of Object.entries(LISTA_DA_TABELA) as [NomeTabela, string][]) {
      if (de !== sessao) break
      const linhas: Registro[] = []
      let cursor: string | null = null
      // Os pulsos são da equipe (o app do cliente nem pede), e "Meu tempo" mostra os de quem está na tela.
      const pessoa = pessoaDaTela(escritorio)
      if (tabela === 'pulso_portal' && !pessoa && atorLeitor().tipo === 'pessoa_cliente') continue
      const recorte = tabela === 'pulso_portal' && pessoa ? { usuario_id: pessoa } : {}
      for (let i = 0; i < AQUECER_PAGINAS && de === sessao; i++) {
        const entrada: Record<string, unknown> = { visao: 'tela', limite: 100, ...recorte, ...(tabela === 'evento' ? { so_linha_do_tempo: false } : {}), ...(cursor ? { cursor } : {}) }
        const p = await pagina(de, escritorio, ferramenta, entrada).catch((e) => {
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

  /** A tela já mostra este escritório? Enquanto ele abre, o cache ainda é o do anterior. */
  const naTela = (escritorio: Id) => banco?.escritorioId === escritorio && banco.estado === 'pronto'

  /**
   * O que a pessoa fez enquanto a foto vinha não pode sumir da tela com a troca: a conversa que ela acabou de
   * criar fecharia na cara dela. Fica o que ainda está na fila e, se quem lê é a mesma pessoa, o que o servidor
   * confirmou depois da foto.
   */
  const manterOQueEDaTela = (escritorio: Id, tabelas: Partial<Record<NomeTabela, Registro[]>>, versaoDaFoto: number, mesmaPessoa: boolean) => {
    if (!naTela(escritorio)) return
    const quem = atorLeitor()
    const daqui = new Map<string, Registro | undefined>()
    if (mesmaPessoa)
      for (const t of Object.keys(tabelas) as NomeTabela[]) for (const l of banco!.ler(t) as Registro[]) if (versaoDa(l) > versaoDaFoto) daqui.set(chaveLinha(t, l.id), l)
    for (const x of porMandar(escritorio)) {
      if (!mesmaPessoa && !(x.ator.tipo === 'pessoa' && quem.tipo === 'pessoa' && x.ator.usuario_id === quem.usuario_id)) continue
      for (const k of x.toca ?? []) {
        const [t, id] = [k.slice(0, k.indexOf(' ')) as NomeTabela, k.slice(k.indexOf(' ') + 1)]
        const l = banco!.obter(t, id) as Registro | undefined
        // Com a memória esvaziada na troca, não estar nela não quer dizer que a pessoa apagou.
        if (!l && !mesmaPessoa && !naTelaDoItem(x).saem.some((y) => y.tabela === t && y.id === id)) continue
        daqui.set(k, l)
      }
    }
    for (const [k, l] of daqui) {
      const [t, id] = [k.slice(0, k.indexOf(' ')) as NomeTabela, k.slice(k.indexOf(' ') + 1)]
      const lista = tabelas[t]
      if (!lista) continue
      const i = lista.findIndex((x) => x.id === id)
      tabelas[t] = l ? (i >= 0 ? lista.map((x, j) => (j === i ? l : x)) : [...lista, l]) : lista.filter((x) => x.id !== id)
    }
  }

  /** `limpo`: o acesso de quem lê mudou; nem o histórico que estava no cache continua. */
  const sincronizar = async (escritorio: Id, limpo = false): Promise<Fotografia | null | typeof DE_OUTRA_SESSAO> => {
    const de = nascer()
    const r = await pedirComo(de, escritorio, atorLeitor(), 'GET', '/v1/sincronizar?classes=1,2', undefined, {}, prazoDeLeitura())
    if (de !== sessao) return DE_OUTRA_SESSAO
    if (r.status !== 200) throw Object.assign(new ErroAdaptador('api', `Não leu o escritório ${escritorio} (${r.status}): ${String(r.json?.mensagem ?? '')}`), { status: r.status, codigo: r.json?.codigo })
    let tabelas = (r.json.tabelas ?? {}) as Partial<Record<NomeTabela, Registro[]>>
    if (!tabelas.escritorio?.length) return null
    if (dona === ENTRADA) tabelas = soDaEntrada(tabelas)
    const versaoDaFoto = Number(r.json.versao ?? 0)
    // O acesso mudou desde a última leitura, peça quem pedir esta: o histórico de antes pode não ser mais dela.
    const outroAcesso = acessos.has(escritorio) && acessos.get(escritorio) !== r.json.acesso
    limpo ||= outroAcesso
    versoes.set(escritorio, versaoDaFoto)
    anotarLeitura(escritorio, r.json)
    esquecerPendencias()
    // Classe 3: o que já estava no cache fica (é histórico consultado), mais a página mais recente.
    const quentes = dona === ENTRADA ? {} : await aquecer(de, escritorio)
    if (de !== sessao) return DE_OUTRA_SESSAO
    const naFila = new Set(porMandar(escritorio).flatMap((x) => x.toca ?? []))
    const semEfeito = new Set([...desfeitas].filter((k) => !naFila.has(k)))
    for (const t of Object.keys(LISTA_DA_TABELA) as NomeTabela[]) {
      const antes = !limpo && naTela(escritorio) ? (banco!.ler(t) as Registro[]).filter((l) => !semEfeito.has(chaveLinha(t, l.id))) : []
      // Na demonstração, a fotografia também traz tabelas desta lista (pulso_portal): elas ficam.
      const porId = new Map([...antes, ...(tabelas[t] ?? [])].map((l) => [l.id, l]))
      for (const l of quentes[t] ?? []) porId.set(l.id, l)
      tabelas[t] = [...porId.values()].sort((a, b) => a.criado_em.localeCompare(b.criado_em) || a.id.localeCompare(b.id))
    }
    manterOQueEDaTela(escritorio, tabelas, versaoDaFoto, sessaoLida === sessao && !outroAcesso)
    // Só agora, com tudo na mão: se a rede cair antes, a leitura continua por fazer.
    sessaoLida = sessao
    semEfeito.forEach((k) => desfeitas.delete(k))
    garantirFluxo(escritorio)
    // `garantirFluxo` olha quem está na tela, e pode ser quem descobre que ela saiu: a fotografia já não é de ninguém aqui.
    if (de !== sessao) return DE_OUTRA_SESSAO
    retomarDaFoto(escritorio, versaoDaFoto)
    return paraFotografia(tabelas)
  }

  /** Lê o escritório inteiro e põe na tela. `false`: não leu, ou a sessão mudou no caminho (a nova faz a leitura dela). */
  const reler = async (escritorio: Id, limpo = false): Promise<boolean> => {
    const de = nascer()
    const foto = await sincronizar(escritorio, limpo)
    if (!foto || foto === DE_OUTRA_SESSAO || de !== sessao || banco?.escritorioId !== escritorio) return false
    banco.recarregarDe(foto)
    return true
  }

  /** O delta das classes 1 e 2, depois de um aviso do SSE. */
  let deltaMarcado: ReturnType<typeof setTimeout> | null = null
  /** O delta que não veio (rede, servidor fora) é pedido de novo, cada vez mais espaçado, até vir. */
  const ESPERAS_DO_DELTA = [2, 5, 15, 30, 60]
  let deltasPerdidos = 0
  let deltaDeNovo: ReturnType<typeof setTimeout> | null = null
  const repetirDelta = (escritorio: Id, motivo: string) => {
    const espera = ESPERAS_DO_DELTA[Math.min(deltasPerdidos++, ESPERAS_DO_DELTA.length - 1)]
    console.warn(`[heild] delta não veio (${motivo}); de novo em ${espera} s.`)
    if (deltaDeNovo) clearTimeout(deltaDeNovo)
    deltaDeNovo = setTimeout(() => ((deltaDeNovo = null), pedirDelta(escritorio)), espera * 1000)
  }
  /** A sessão que está sendo relida inteira: até acabar, o delta só pediria outra leitura inteira. */
  let relendoTudo: number | null = null
  const pedirDelta = (escritorio: Id) => {
    if (deltaMarcado || relendoTudo === sessao) return
    deltaMarcado = setTimeout(() => {
      deltaMarcado = null
      const de = nascer()
      void (async () => {
        const desde = versoes.get(escritorio)
        if (desde === undefined || banco?.escritorioId !== escritorio || sessaoLida !== de) return
        const acesso = acessos.get(escritorio)
        const vista = fotos.get(escritorio)
        const r = await pedirComo(de, escritorio, atorLeitor(), 'GET', `/v1/sincronizar?classes=1,2&desde=${desde}${acesso ? `&acesso=${acesso}` : ''}${vista ? `&foto=${vista}` : ''}`, undefined, {}, prazoDeLeitura())
        if (de !== sessao) return
        if (r.status === 429) setTimeout(() => pedirDelta(escritorio), esperaDoLimite(r.json))
        if (r.status >= 500 || semCodigo(r)) throw new Error(String(r.status))
        if (banco?.escritorioId !== escritorio) return
        if (r.status !== 200) return perderAcesso(escritorio, r.json?.codigo)
        deltasPerdidos = 0
        if (r.json.completa) {
          // Outro delta pode ter chegado à mesma conclusão antes.
          if (relendoTudo === de) return
          relendoTudo = de
          try {
            // O acesso da pessoa mudou: o que estava no navegador sai, e a fila dela vai antes para não se perder.
            // Se ela está presa numa resposta que não vem, a leitura não espera: a conta pode ter caído, e o que falta continua na fila.
            await Promise.race([emSerie(() => enviarFila(escritorio)), new Promise((r) => setTimeout(r, PRAZO_DE_ESCOAR_MS))])
            const leu = de === sessao && (await reler(escritorio, true))
            if (de !== sessao) return
            await resolverRecusas(escritorio, leu)
          } catch (e) {
            void resolverRecusas(escritorio, true)
            throw e
          } finally {
            if (relendoTudo === de) relendoTudo = null
          }
          // O que mudou enquanto ela vinha.
          pedirDelta(escritorio)
          return
        }
        const removidas = await reconhecer((r.json.removidas ?? []) as { tabela: string; marca: string; versao: number }[])
        if (de !== sessao) return
        // Se a versão mudou no caminho, uma foto entrou: quem conta dali em diante é o delta dela.
        if (versoes.get(escritorio) === desde && fotos.get(escritorio) === vista) {
          versoes.set(escritorio, Math.max(desde, Number(r.json.versao ?? desde)))
          if (typeof r.json.foto === 'string') fotos.set(escritorio, r.json.foto)
        }
        const tabelas = (r.json.tabelas ?? {}) as Record<string, Registro[]>
        aplicar(
          escritorio,
          Object.entries(tabelas).flatMap(([tabela, ls]) => ls.map((linha) => ({ tabela: tabela as NomeTabela, linha }))),
          removidas,
          de,
        )
      })().catch((e) => {
        if (de !== sessao) return
        // Login recusado não melhora com espera: quem trata é a escrita ou a próxima leitura.
        const { status, codigo } = e as { status?: number; codigo?: string }
        perderAcesso(escritorio, codigo)
        if (codigo && status && status >= 400 && status < 500 && status !== 429) console.warn('[heild] delta não veio:', e instanceof Error ? e.message : e)
        else repetirDelta(escritorio, e instanceof Error ? e.message : String(e))
      })
    }, 150)
  }

  /** A memória e tudo que se sabia da leitura são de quem saiu: vão embora agora, e não quando a leitura da próxima chegar. */
  const encerrarSessao = (escritorio: Id) => {
    pararDecisoes(escritorio, () => true, DE_OUTRA_HORA)
    desistirDasEsperas(escritorio, true)
    sessao++
    // A credencial dela não fica: nem guardada, nem nos pedidos que ainda não voltaram.
    tokens.clear()
    pedidosDaSessao.abort()
    filaParada = 0
    pedidosDaSessao = new AbortController()
    dona = donaDaTela(escritorio)
    esquecerPendencias()
    desfeitas.clear()
    aReler.clear()
    for (const m of [versoes, acessos, fotos]) m.clear()
    ultimaPessoa.clear()
    fluxo?.parar()
    fluxo = null
    naoSaiu = null
    jaDisse = false
  }
  const outraSessao = (escritorio: Id) => {
    encerrarSessao(escritorio)
    // Abrindo ou restaurando, quem lê é o Banco.
    if (banco?.escritorioId !== escritorio || banco.estado !== 'pronto') return
    // De quem entrou, fica só o que diz quem ela é: sem isso a tela não a reconhece.
    const eu = pessoaDaTela(escritorio)
    const minhas = (t: 'vinculo_setor' | 'excecao_tela' | 'carteira_cliente') => (banco!.ler(t) as (Registro & { usuario_id: string })[]).filter((l) => l.usuario_id === eu)
    banco.trocarSessao(
      paraFotografia({
        escritorio: banco.ler('escritorio'),
        assinatura: banco.ler('assinatura'),
        usuario: banco.ler('usuario').filter((u) => u.id === eu),
        vinculo_setor: minhas('vinculo_setor'),
        excecao_tela: minhas('excecao_tela'),
        carteira_cliente: minhas('carteira_cliente'),
      }),
    )
    void lerParaASessao(escritorio)
  }
  /** O servidor não aceita mais a conta da tela: ela sai, e lê o motivo na entrada. */
  const perderAcesso = (escritorio: Id, codigo: unknown) => {
    const motivo = semAcesso(codigo)
    const pessoa = pessoaDaTela(escritorio)
    if (!motivo || !pessoa) return
    semConta.add(`${escritorio}|${pessoa}`)
    ouvintesConta.forEach((o) => o(motivo))
  }
  /** A primeira leitura da sessão, até conseguir. Enquanto ela não vem, a tela diz que está abrindo. */
  const lerParaASessao = async (escritorio: Id) => {
    const de = sessao
    const minhas = [lerFila(escritorio), ...filasDeOutras(escritorio).map((f) => guardada(f.chave))].flat().some((x) => !x.recusa && !deOutraPessoa(x))
    const envio = emSerie(() => enviarAoAbrir(escritorio)).catch(() => undefined)
    // O que ela deixou por mandar vai antes, para já vir na leitura. O que é de outra pessoa não a faz esperar.
    // Presa numa resposta que não vem, a leitura não espera por ela: o que falta continua na fila, e na tela.
    if (minhas) await Promise.race([envio, new Promise((r) => setTimeout(r, PRAZO_DE_ESCOAR_MS))])
    while (de === sessao && banco?.escritorioId === escritorio) {
      try {
        if (await reler(escritorio, true)) break
        if (de === sessao) banco.semResposta('nao_abriu')
      } catch (e) {
        console.warn('[heild] não li o escritório para quem entrou:', e instanceof Error ? e.message : e)
        if (de !== sessao) return
        perderAcesso(escritorio, (e as { codigo?: string }).codigo)
        banco.semResposta((e as { status?: number }).status ? 'nao_abriu' : 'sem_resposta')
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
    if (de !== sessao) return
    dizerQueNaoSaiu(escritorio)
    await resolverRecusas(escritorio, true)
    void envio.then(() => de === sessao && pedirDelta(escritorio))
  }
  const outraNaTela = () => !!banco?.escritorioId && banco.estado === 'pronto' && dona !== null && donaDaTela(banco.escritorioId) !== dona
  /** Quem está na tela já não é a dona da sessão? A tela avisa ao trocar; o relógio cobre quem não avisou. */
  const conferirSessao = () => {
    const esc = banco?.escritorioId
    if (!esc || banco?.estado !== 'pronto' || dona === null) return
    // A leitura que diz que a conta caiu pode chegar antes de qualquer recusa: ela sai do mesmo jeito.
    // Só vale a leitura feita por ela: o que a entrada lia pode ser de antes de ela aceitar o convite ou ser reativada.
    const guardada = atorLeitor().tipo === 'sistema' && sessaoLida === sessao ? pessoaDaTela(esc) : null
    if (guardada && dona === `pessoa ${guardada}` && (banco.obter('usuario', guardada)?.situacao ?? 'ativo') !== 'ativo') {
      semConta.add(`${esc}|${guardada}`)
      ouvintesConta.forEach((o) => o())
    }
    if (!outraNaTela()) return
    // Quem entrou de novo tem conta outra vez.
    const quem = atorLeitor()
    if (quem.tipo === 'pessoa') semConta.delete(`${esc}|${quem.usuario_id}`)
    outraSessao(esc)
  }
  const relogioSessao = typeof window !== 'undefined' ? window.setInterval(conferirSessao, 1000) : null
  void relogioSessao
  /** A leitura de quando o Banco abre o escritório: ele precisa de uma foto, e não de saber que a sessão mudou no meio. */
  const lerAoAbrir = async (escritorio: Id): Promise<Fotografia | null> => {
    for (let vez = 0; ; vez++) {
      const de = sessao
      try {
        const foto = await sincronizar(escritorio)
        if (foto !== DE_OUTRA_SESSAO) return foto
      } catch (e) {
        // A conta guardada não entra mais: abre como na entrada, e a tela, ao reconhecê-la, diz por quê.
        const pessoa = semAcesso((e as { codigo?: string }).codigo) && de === sessao && vez < 2 ? pessoaDaTela(escritorio) : null
        if (pessoa) {
          semConta.add(`${escritorio}|${pessoa}`)
          encerrarSessao(escritorio)
        } else if (de === sessao || vez >= 2) throw e
      }
    }
  }

  /** O SSE do escritório, com o token de quem está na tela (troca de pessoa, troca de fluxo). */
  const garantirFluxo = (escritorio: Id) => {
    if (typeof fetch === 'undefined' || typeof TextDecoder === 'undefined') return
    const de = nascer()
    if (fluxo?.sessao === de) return
    const quem = atorLeitor()
    fluxo?.parar()
    const ctl = new AbortController()
    let vivo = true
    fluxo = { sessao: de, parar: () => ((vivo = false), ctl.abort()) }
    const ligar = async (espera: number): Promise<void> => {
      if (!vivo) return
      try {
        const { cabecalhos, resposta: r } = await irAoServidor(de, () => cabecalhosDe(de, escritorio, quem.tipo === 'integrante' ? { tipo: 'pessoa', usuario_id: quem.dono_usuario_id ?? '' } : quem), '/v1/eventos/fluxo', { signal: ctl.signal })
        if (r.status === 401) await esquecerToken(cabecalhos.authorization)
        if (!r.ok || !r.body) throw new Error(`SSE ${r.status}`)
        const leitor = r.body.getReader()
        const texto = new TextDecoder()
        let resto = ''
        for (;;) {
          const { value, done } = await leitor.read()
          if (done || !vivo) break
          resto += texto.decode(value, { stream: true })
          let i: number
          while ((i = resto.indexOf('\n\n')) >= 0) {
            const bloco = resto.slice(0, i)
            resto = resto.slice(i + 2)
            const evento = /^event: (.+)$/m.exec(bloco)?.[1]
            const dados = /^data: (.+)$/m.exec(bloco)?.[1]
            if (banco?.escritorioId !== escritorio) continue
            // `pronto`: o fluxo ligou agora; o que mudou enquanto ele estava fora não vem como aviso.
            // `fim`: o servidor desligou esta conta, ou reiniciou. A leitura diz qual dos dois.
            if (evento === 'acesso' || evento === 'pronto' || evento === 'fim') pedirDelta(escritorio)
            if (evento !== 'mudanca' || !dados) continue
            const m = JSON.parse(dados) as { tabela: NomeTabela; ids: Id[]; versao: number; marcas?: { marca: string; versao: number }[] }
            if (classeDaTabela(m.tabela) === 3) {
              if (m.marcas) void reconhecer(m.marcas.map((x) => ({ tabela: m.tabela, ...x }))).then((ls) => aplicar(escritorio, [], ls, de))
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
      const de = nascer()
      const { r } = await chamar(de, null, 'POST', '/v1/auth/demonstracao/primeiro-acesso', { escritorio_id: escritorio, usuario_id: usuarioId, nome })
      // A credencial é para quem tocou no convite, e a tela já é de outra sessão.
      if (de !== sessao) throw new SessaoAcabou()
      if (r.status !== 200) throw new ErroAdaptador('api', `Não aceitou o convite (${r.status}): ${String(r.json?.mensagem ?? '')}`)
      // O token já é da pessoa: as próximas chamadas em nome dela usam este.
      tokens.set(JSON.stringify({ escritorio_id: escritorio, usuario_id: usuarioId }), Promise.resolve(String(r.json.token)))
    },
    nome: 'api',
    descricao: `API do backend (${base})`,

    async carregar(escritorioId) {
      // "Tentar de novo" e "Abrindo o escritório": a conta guardada pode ter saído por outra aba, e sem ela não se lê nada.
      concluirSaida()
      encerrarSessao(escritorioId)
      await apagarVencidas()
      await emSerie(() => enviarFila(escritorioId)).catch((e) => {
        console.error('[heild] fila da API não saiu:', e)
        anotarQueNaoSaiu(e)
      })
      // Na entrada, a leitura tem prazo: a tela de quem quer entrar não espera um servidor que não responde.
      const prazo = new Promise<never>((_, demorou) => setTimeout(() => demorou(new Error('o servidor não respondeu a tempo')), PRAZO_DE_ESCOAR_MS))
      prazo.catch(() => undefined)
      const foto = await (dona === ENTRADA ? Promise.race([lerAoAbrir(escritorioId), prazo]) : lerAoAbrir(escritorioId)).catch((e) => {
        // Ninguém dentro: a tela de entrada aparece sem o servidor, e o que ela mostra dele chega quando ele responder.
        if (dona !== ENTRADA) throw e
        console.warn('[heild] a entrada abriu sem o servidor:', e instanceof Error ? e.message : e)
        setTimeout(() => dona === ENTRADA && naTela(escritorioId) && void lerParaASessao(escritorioId), 1000)
        return FOTO_POR_LER
      })
      esperarAsOutras(escritorioId)
      return foto
    },

    async persistir(escritorioId) {
      // As escritas já foram como comandos (enfileirar); aqui só esperamos a fila sair.
      const de = sessao
      const presa = await emSerie(() => enviarFila(escritorioId)).then(() => null, (e: unknown) => e ?? new Error('A fila não saiu.'))
      // Quem fez já saiu: o que faltou espera por ela, e não é assunto de quem está na tela.
      if (de !== sessao) return
      mostrarFaltas(escritorioId)
      const r = await colherRecusas(escritorioId)
      if (presa && banco?.temOuvinte) jaDisse = true
      else if (presa) anotarQueNaoSaiu(presa)
      // Uma foi recusada e as de trás ficaram: "está guardado" sozinho seria falso para a recusada.
      if (r?.aTempo()) throw new ErroAdaptador('api', r.tecnica, `${avisoDeRecusa(r.ditas)}${presa && porMandar(escritorioId).length ? ` ${O_RESTO_ESPERA}` : ''}`, { fica: true, guardado: true, mostrado: r.mostrado, mais: r.mais })
      if (presa) throw presa instanceof ErroAdaptador ? new ErroAdaptador('api', presa.message, presa.paraPessoa, { guardado: true }) : presa
    },

    async substituir(escritorioId) {
      // Restaurar a demonstração: o servidor semeia com o mesmo código da semente e devolve o escritório.
      geracao.set(escritorioId, (geracao.get(escritorioId) ?? 0) + 1)
      // A escrita que já estava a caminho termina antes (a fila para depois dela, pela geração), e nenhuma sai
      // durante: ela esperaria a trava do escritório. O que ainda não foi só se esquece quando a restauração
      // dá certo: recusada, nada mudou, e o que a pessoa fez continua valendo.
      const de = nascer()
      /** A sessão mudou no meio: a fotografia que serve é a de quem está aqui agora. */
      const deQuemEsta = async () => {
        const foto = await lerAoAbrir(escritorioId)
        if (!foto) throw new ErroAdaptador('api', `Não leu o escritório ${escritorioId} depois de restaurar.`)
        return foto
      }
      let r: { status: number; json: Record<string, unknown> } | null = null
      try {
        await emSerie(async () => {
          r = await pedirComo(de, escritorioId, { tipo: 'sistema' }, 'POST', '/v1/demonstracao/restaurar', {})
          if (r.status === 200) esquecerFilas(escritorioId)
        })
      } catch (e) {
        if (de === sessao) throw e
        return deQuemEsta()
      }
      r = r! as { status: number; json: Record<string, unknown> }
      if (r.status !== 200) void emSerie(() => enviarFila(escritorioId)).catch(() => undefined)
      if (r.status !== 200) throw new ErroAdaptador('api', `Não restaurou o escritório ${escritorioId} (${r.status}): ${String(r.json?.mensagem ?? '')}`)
      if (de !== sessao) return deQuemEsta()
      esquecerPendencias()
      versoes.set(escritorioId, Number(r.json.versao ?? 0))
      anotarLeitura(escritorioId, r.json)
      // O servidor devolve as classes 1 e 2 do escritório semeado; a classe 3 começa da página mais recente (o cache antigo não vale mais).
      const lidas = (r.json.tabelas ?? {}) as Partial<Record<NomeTabela, Registro[]>>
      const tabelas = dona === ENTRADA ? soDaEntrada(lidas) : { ...lidas, ...(await aquecer(de, escritorioId)) }
      if (de !== sessao) return deQuemEsta()
      sessaoLida = sessao
      retomarDaFoto(escritorioId, Number(r.json.versao ?? 0))
      return paraFotografia(tabelas)
    },

    async escoar(esperarMs = PRAZO_DE_ESCOAR_MS) {
      const escritorio = banco?.escritorioId
      if (!escritorio) return
      const de = sessao
      const noPrazo = (p: Promise<unknown>) => Promise.race([p.catch(() => undefined), new Promise((r) => setTimeout(r, PRAZO_DE_ESCOAR_MS))])
      await noPrazo(emSerie(() => enviarFila(escritorio)))
      // O efeito que espera um serviço ainda pode ficar pronto a tempo: aí vai também.
      const espera = () => de === sessao && esperasDe(escritorio).length > 0
      if (!espera()) return
      const ate = Date.now() + esperarMs
      while (espera() && Date.now() < ate) await new Promise((r) => setTimeout(r, 100))
      if (de === sessao) await noPrazo(emSerie(() => enviarFila(escritorio)))
    },
    faltaEnviar: () => (banco?.escritorioId ? [...porMandar(banco.escritorioId), ...esperamAntes(banco.escritorioId)].filter((x) => !x.silenciosa).length : 0) + chamadasAndando,

    estadoDoCartao(cartao) {
      const meus = banco?.escritorioId ? lerFila(banco.escritorioId).filter((x) => x.doCartao === cartao && !x.recusa && !x.silenciosa && podeSair(x)) : []
      return meus.some((x) => x.correcao) ? 'corrigindo' : meus.some((x) => x.duvida) ? 'conferindo' : meus.some((x) => ehDecisao(x)) ? 'enviando' : meus.length ? 'falta' : null
    },
    efeitosPorConcluir: () => (banco?.escritorioId ? esperasDe(banco.escritorioId).map((x) => x.espera!.nome) : []),
    aoMudarFila(ouvinte) {
      ouvintesDaFila.add(ouvinte)
      return () => ouvintesDaFila.delete(ouvinte)
    },

    simulacao: () => simulacao,

    async esquecer(escritorioId) {
      esquecerFilas(escritorioId)
    },

    enfileirar(escritorio, comando, ator, toca, mais) {
      // Integrante que não existe no escritório aberto (o motor da demonstração do escritório
      // anterior, depois da troca): a ação não vale aqui; o servidor recusaria (NAO_ENCONTRADO).
      if (ator.tipo === 'integrante' && banco?.escritorioId === escritorio && !banco.obter('integrante', ator.integrante_id)) {
        console.warn(`[heild] ação do integrante ${ator.integrante_id}, que não é deste escritório, ignorada (${rotuloDe(comando)}).`)
        return
      }
      const autor = autorDe(escritorio, ator)
      if (ator.tipo === 'pessoa') ultimaPessoa.set(escritorio, ator.usuario_id)
      const item: ItemFila = { escritorio, chave: novaChave(), comando, ator: autor, feita_em: Date.now(), ...(toca?.length ? { toca } : {}), ...mais }
      // No app do cliente aberto pelo sistema, a escrita não leva o carimbo da sessão (abaixo), mas a decisão é dela.
      if (naoEspera(item) && (daMao(item) || (item.ator.aberto_por && item.ator.aberto_por === pessoaGuardada(escritorio)))) item.decidida = nomeDaSessao()
      // O que a tela faz em seguida, no mesmo passo ou no que ela adiou, é efeito da decisão. Num lote, cada efeito segue a sua.
      if (ehDecisao(item)) {
        const cartao = cartaoDe(item)
        if (cartao) item.doCartao = cartao
        const d: DecisaoEmCurso = { chave: item.chave, parou: false, em: item.feita_em!, ...(item.oque ? { oque: item.oque } : {}), ...(cartao ? { cartao } : {}), versaoVista: vistoAgora() }
        emAndamento.set(item.chave, d)
        comecarDecisao(d)
      } else {
        const d = decisaoEmCurso()
        if (d?.parou) {
          // A decisão não valeu, e este efeito dela só ficou pronto agora: não entra na fila, e a próxima leitura o desfaz na tela.
          toca?.forEach((k) => desfeitas.add(k))
          acessos.set(escritorio, '0'.repeat(32))
          return pedirDelta(escritorio)
        }
        if (d) {
          item.decorre = d.chave
          item.efeito = { de: d.oque, em: d.em }
          for (const [tabela, id] of (toca ?? []).map(partesDaLinha)) {
            const v = d.versaoVista?.(tabela, id)
            if (v) ((item.vistas ??= {})[tabela] ??= {})[id] = v
          }
        }
        if (d?.cartao) item.doCartao = d.cartao
        if (d?.duvida) item.duvida = true
      }
      // A sessão da tela só responde pelo que é de quem está nela. O que chega em nome de outra conta (algo que ela
      // deixou para depois) não leva este carimbo: sem ele nada sai, e a escrita espera a dona voltar.
      guardarFila(escritorio, [...lerFila(escritorio), daMao(item) ? { ...item, sessao: nomeDaSessao() } : item])
    },

    async chamarFerramenta<T>(ferramenta: string, entrada: Record<string, unknown>, opcoes: OpcoesChamada = {}): Promise<RespostaFerramenta<T>> {
      const escritorio = banco?.escritorioId
      if (!escritorio) throw new ErroAdaptador('api', 'Nenhum escritório aberto.')
      const de = nascer()
      // Dita por quem chama, a pessoa tem de ser a que está aqui: a chamada pode ter nascido depois de ela sair.
      if (opcoes.usuarioId && ![contaDe(atorLeitor()), pessoaGuardada(escritorio), pessoaDaTela(escritorio)].includes(opcoes.usuarioId)) throw new SessaoAcabou()
      garantirFluxo(escritorio)
      let r: { status: number; json: Record<string, unknown> } | null = null
      // Quem age é quem pediu, mesmo que outra pessoa entre enquanto isto espera a fila.
      const quem: Autor = opcoes.usuarioId ? { tipo: 'pessoa', usuario_id: opcoes.usuarioId } : opcoes.escreve ? autorDe(escritorio, atorLeitor()) : atorLeitor()
      const pedida: ItemFila = { escritorio, chave: opcoes.chave ?? novaChave(), comando: { tipo: 'ferramenta', ferramenta, entrada: {}, ids: [] }, ator: quem, sessao: nomeDaSessao(), feita_em: Date.now(), ...(opcoes.oque ? { oque: opcoes.oque } : {}) }
      /** A sessão de quem pediu acabou no meio: ela lê isso quando voltar. */
      const avisarQuemPediu = (tecnica: string, dita: RecusaDita) => {
        guardarFila(escritorio, [...lerFila(escritorio), pedida])
        guardarAviso(pedida, tecnica, dita)
        separarAsAlheias(escritorio)
      }
      // O que o próprio "Sair" pede não tem tela a quem responder: a resposta, ou a falta dela, volta a ele.
      const daTela = !opcoes.foraDaFila
      const daFila = !!opcoes.escreve && daTela
      const mandar = async () => {
        opcoes.sinal?.throwIfAborted()
        r = await pedirComo(de, escritorio, quem, 'POST', `/v1/ferramentas/${ferramenta}`, entrada, opcoes.escreve ? { 'idempotency-key': pedida.chave } : {}, opcoes.sinal)
      }
      // Na mesma série da fila: o que a tela já mandou chega antes, e nada passa na frente.
      if (daFila) {
        let foi = false
        chamadasAndando++
        await emSerie(async () => {
          await enviarFila(escritorio)
          foi = de === sessao
          await mandar()
        })
          .finally(() => chamadasAndando--)
          .catch((e) => {
            if (de === sessao) {
              void resolverRecusas(escritorio)
              throw e
            }
            if (foi && !(e instanceof SessaoAcabou)) avisarQuemPediu('a sessão acabou antes da resposta', { pessoa: sessaoCaiuNoMeio(opcoes.oque, opcoes.naDuvida ?? 'Confira antes de refazer.'), talvez: true })
            else avisarQuemPediu('a sessão acabou antes de sair', { pessoa: SESSAO_ACABOU_ANTES })
            return semVolta()
          })
      } else
        await mandar().catch((e) => {
          if (de === sessao || !daTela) throw e
          return semVolta()
        })
      const { status, json } = r!
      const deu = status === 200 || status === 202
      if (de !== sessao && daTela) {
        // A resposta chegou no instante da troca. O que deu certo ela vê feito quando voltar; o que foi recusado, ela lê.
        if (daFila && !deu) avisarQuemPediu(`${String(json?.codigo ?? status)} · ${String(json?.mensagem ?? '')}`, recusaParaPessoa(json, opcoes.oque))
        return semVolta()
      }
      if (opcoes.escreve) void resolverRecusas(escritorio)
      if (deu) {
        const { linhas, removidas } = linhasDaResposta(json)
        if (linhas.length || removidas.length) aplicar(escritorio, linhas, removidas, de)
      }
      // O motor muda as linhas fora da resposta (e a recusa também pode mudar: o cartão novo do 409).
      if (opcoes.escreve) pedirDelta(escritorio)
      const texto = (v: unknown) => (typeof v === 'string' && v ? v : null)
      return { status, dados: deu ? ((json?.dados ?? {}) as T) : null, codigo: deu ? null : (texto(json?.codigo) ?? String(status)), mensagem: deu || !json?.codigo ? null : texto(json.mensagem), campo: texto(json?.campo), detalhes: (json?.detalhes ?? null) as Record<string, unknown> | null }
    },

    async consultar(ferramenta, entrada) {
      const escritorio = banco?.escritorioId
      if (!escritorio) throw new ErroAdaptador('api', 'Nenhum escritório aberto.')
      const de = nascer()
      garantirFluxo(escritorio)
      const p = await pagina(de, escritorio, ferramenta, entrada).catch((e) => {
        if (de === sessao) throw e
        return semVolta()
      })
      if (de !== sessao) return semVolta()
      // As linhas consultadas (visão de tela) entram no cache da classe 3: as telas que leem a tabela as veem.
      const tabela = (Object.entries(LISTA_DA_TABELA).find(([, f]) => f === ferramenta)?.[0] ?? null) as NomeTabela | null
      if (tabela && entrada.visao === 'tela') aplicar(escritorio, p.linhas.map((linha) => ({ tabela, linha })), [], de)
      return p
    },

    aoMudarConsulta(ouvinte) {
      ouvintesConsulta.add(ouvinte)
      return () => ouvintesConsulta.delete(ouvinte)
    },

    aoPerderConta(ouvinte) {
      ouvintesConta.add(ouvinte)
      return () => ouvintesConta.delete(ouvinte)
    },

    definirLeitor(quem) {
      leitor = quem
    },

    quemEstaNaTela: conferirSessao,
    outraNaTela,
    naEntrada: () => dona === ENTRADA && !outraNaTela(),

    async guardadasNoNavegador() {
      const itens = (await filasSemAba().catch(() => [])).flatMap(guardada).filter((x) => apagavel(x) && contaDe(x.ator))
      // O efeito que esperava um serviço não vai mais: vira aviso quando ela voltar.
      const avisos = itens.filter((x) => x.recusa || (x.espera && !x.duvida)).length
      const semResposta = itens.filter((x) => !x.recusa && !x.espera && (x.enviado || x.semResposta)).length
      return { porEnviar: itens.length - avisos - semResposta, semResposta, avisos, pessoas: new Set(itens.map((x) => `${x.escritorio}|${donaDoItem(x)}`)).size }
    },
    async apagarGuardadas() {
      const agora = new Date()
      const quando = `${agora.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
      await comTrava(async () => {
        for (const chave of await filasSemAba()) {
          const itens = guardada(chave)
          // Um aviso por dona e por tipo, sem o conteúdo: ela precisa saber que havia algo.
          const avisos = new Map<string, ItemFila>()
          // O efeito de uma decisão que valeu fica pelo nome: sem ele, a pessoa não tem como saber o que completar.
          const efeitos = new Map<string, ItemFila[]>()
          for (const x of itens.filter((x) => apagavel(x) && contaDe(x.ator))) {
            if (x.efeito && !ehPergunta(x)) {
              const conta = donaDoItem(x)!
              efeitos.set(conta, [...(efeitos.get(conta) ?? []), x])
              continue
            }
            const talvez = !!(x.enviado || x.semResposta || x.recusa?.talvez)
            const nome = `${donaDoItem(x)} ${!!x.recusa} ${talvez}`
            avisos.set(nome, { escritorio: x.escritorio, chave: x.chave, ator: x.ator, feita_em: agora.getTime(), comando: { tipo: 'linhas', gravar: [], remover: [] }, recusa: { tecnica: APAGADO, pessoa: x.recusa ? avisoApagado(quando) : apagadoNestaMaquina(quando), ...(talvez ? { talvez } : {}) } })
          }
          for (const [dona, xs] of efeitos) {
            const talvez = xs.some((x) => x.enviado || x.semResposta || x.recusa?.talvez)
            avisos.set(`${dona} efeitos`, { escritorio: xs[0].escritorio, chave: xs[0].chave, ator: xs[0].ator, feita_em: agora.getTime(), comando: { tipo: 'linhas', gravar: [], remover: [] }, recusa: { tecnica: APAGADO, pessoa: efeitosApagados([...new Set(xs.map((x) => x.oque ?? 'um registro'))], quando), ...(talvez ? { talvez } : {}) } })
          }
          const ficam = [...itens.filter((x) => x.recusa?.tecnica === APAGADO), ...avisos.values()]
          window.localStorage.removeItem(chave)
          if (ficam.length) window.localStorage.setItem(chave, JSON.stringify(ficam))
        }
      })
    },

    definirNomes(nome) {
      nomeDe = nome
    },
  }

  /** O banco liga o adaptador a si (para reconciliar). */
  ;(adaptador as AdaptadorApi & { ligar(b: Banco): void }).ligar = (b: Banco) => {
    banco = b
    b.antesDeDecidir = (cartao) => {
      largarDecisao()
      return ['corrigindo', 'conferindo'].includes(String(adaptador.estadoDoCartao(cartao))) ? CARTAO_CONFERINDO : null
    }
    b.aoTerOuvinte = () => {
      if (!b.escritorioId) return
      telaDosAvisos++
      mostrando.clear()
      dizerQueNaoSaiu(b.escritorioId)
      void resolverRecusas(b.escritorioId, true)
    }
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
      { oque: descrever(marcas) },
    )
  }

  /** A cópia das linhas que mudaram, se for pequena. O evento fica de fora: o servidor grava o dele. */
  const copia = (marcas: MarcaEscrita[]): Pick<ItemFila, 'linhas' | 'saem'> => {
    const linhas = [...new Map(marcas.filter((m) => m.linha && m.tabela !== 'evento').map((m) => [chaveLinha(m.tabela, m.linha!.id), { tabela: m.tabela, linha: m.linha! }])).values()]
    const saem = marcas.filter((m) => m.removido).map((m) => ({ tabela: m.tabela, id: m.removido! }))
    return JSON.stringify([linhas, saem]).length <= COPIA_MAX ? { ...(linhas.length ? { linhas } : {}), ...(saem.length ? { saem } : {}) } : {}
  }
  const tocadas = (marcas: MarcaEscrita[]) => [...new Set(marcas.map((m) => chaveLinha(m.tabela, m.linha?.id ?? m.removido!)))]

  /** A primeira linha que tem nome para a pessoa ("a tarefa Fechar a folha"). */
  type ComRegras = { regras?: { tabela: string; artigo: string; semEvento?: boolean; rotulo: (r: Registro) => string } }
  const porTabela = new Map((Object.values(d.repos) as ComRegras[]).flatMap((r) => (r?.regras?.tabela ? [[r.regras.tabela, r.regras] as const] : [])))
  const nome = (tabela: NomeTabela, linha: Registro | null | undefined): string | undefined => {
    const r = porTabela.get(tabela)
    if (!r || r.semEvento || !linha || tabela === 'evento') return undefined
    try {
      const rotulo = r.rotulo(linha)
      // A pessoa lê nome, e não código: rótulo feito de ids diz só o que é.
      const ids = Object.entries(linha).flatMap(([campo, v]) => (campo === 'id' || campo.endsWith('_id')) && typeof v === 'string' && v ? [v] : [])
      return rotulo && !rotulo.split(/[\s·]+/).some((p) => ids.includes(p)) ? `${r.artigo} ${rotulo}` : r.artigo
    } catch {
      return undefined
    }
  }
  /** A resposta do Timesheet cria a sessão antes de fechar o item: "a sessão" não diz qual, e o item diz. */
  const descrever = (marcas: MarcaEscrita[]): string | undefined => {
    const nomes = marcas.flatMap((m) => [{ dita: nome(m.tabela, m.linha), so: porTabela.get(m.tabela)?.artigo }]).filter((x) => x.dita)
    return (nomes.find((x) => x.dita !== x.so) ?? nomes[0])?.dita
  }
  adaptador.definirNomes((tabela, id) => nome(tabela, d.banco.obter(tabela, id) as Registro | undefined))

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
        // Corrigir um cartão: se a correção parar, a tela volta a este.
        const eraCartao = operacao === 'cartoes.atualizar' ? (d.banco.obter('cartao_aprovacao', String(args[0])) as Registro | undefined) : undefined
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
          const oque = descrever(atual.marcas)
          const nomeado = oque ? { oque } : {}
          const criadas = atual.marcas.filter((m) => m.linha && ids.some((x) => x.id === m.linha!.id)).map((m) => ({ tabela: m.tabela, id: m.linha!.id }))
          if (traducoes) {
            traducoes.forEach((t, i) =>
              adaptador.enfileirar(esc, { tipo: 'ferramenta', ferramenta: t.ferramenta, entrada: t.entrada, ids: i === 0 ? ids : [], ...(t.texto !== undefined ? { texto: t.texto } : {}) }, ator, tocadas(atual.marcas), {
                ...nomeado,
                ...(t.oque ? { oque: t.oque } : {}),
                ...(i === 0 && !t.silenciosa ? copia(atual.marcas) : {}),
                // Em várias chamadas, o que foi criado se confere na última.
                ...(t.provisorias && i === traducoes!.length - 1 && criadas.length ? { criou: criadas } : {}),
                ...(t.silenciosa ? { silenciosa: true } : {}),
                ...(t.reler ? { reler: true } : {}),
                ...(eraCartao && 'argumentos' in ((args[1] ?? {}) as object) ? { voltar: { tabela: 'cartao_aprovacao' as const, linha: eraCartao } } : {}),
                ...(t.vale_ms ? { vence: Date.now() + t.vale_ms } : {}),
              }),
            )
            if (!traducoes.length && operacaoDoModulo(operacao)?.semLinha) d.banco.aplicarDoServidor([], criadas.map((c) => ({ ...c, versao: 0 })))
          } else adaptador.enfileirar(esc, { tipo: 'operacao', operacao, argumentos: serializar(args), ids }, ator, tocadas(atual.marcas), { ...nomeado, ...copia(atual.marcas) })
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

/**
 * A conta que está nesta aba, guardada no `sessionStorage` (recarregar continua na mesma pessoa), e o aviso de saída
 * que as outras abas leem no `localStorage`. "Sair" vale para todas as abas da mesma conta neste navegador.
 *
 * - `heild:sessao`, `heild:sessao-escritorio`, `heild:sessao-desde`: quem está aqui, de que escritório, e quando entrou;
 * - `heild:saindo`: a pessoa já pediu para sair (ou trocar), e a aba ainda está mandando o que falta. Se a página
 *   recarrega no meio, a saída se completa ao abrir, antes de qualquer leitura;
 * - `heild:saiu`: por conta, a hora da última saída neste navegador. Uma aba que entrou antes dela já não está dentro,
 *   mesmo que estivesse fechada, suspensa ou descartada quando a pessoa saiu.
 */
const CONTA = 'heild:sessao'
const ESCRITORIO = 'heild:sessao-escritorio'
const DESDE = 'heild:sessao-desde'
const SAINDO = 'heild:saindo'
export const SAIU = 'heild:saiu'

export interface ContaGuardada {
  conta: string
  escritorio: string
}
interface Saida {
  em: number
  /** Por que a conta caiu (a pessoa não clicou em "Sair"). */
  motivo?: string
}

const ler = (onde: 'sessionStorage' | 'localStorage', chave: string): string | null => {
  try {
    return window[onde].getItem(chave)
  } catch {
    return null
  }
}
const gravar = (onde: 'sessionStorage' | 'localStorage', chave: string, valor: string | null) => {
  try {
    if (valor === null) window[onde].removeItem(chave)
    else window[onde].setItem(chave, valor)
  } catch {
    /* sem armazenamento */
  }
}
const deJson = <T>(texto: string | null): T | null => {
  try {
    return texto ? (JSON.parse(texto) as T) : null
  } catch {
    return null
  }
}

export function contaGuardada(): ContaGuardada | null {
  const conta = ler('sessionStorage', CONTA)
  return conta ? { conta, escritorio: ler('sessionStorage', ESCRITORIO) ?? '' } : null
}

const saidas = () => deJson<Record<string, Saida>>(ler('localStorage', SAIU)) ?? {}
const nomeDe = (c: ContaGuardada) => `${c.escritorio}|${c.conta}`

/** Guarda quem está nesta aba (`null`, ninguém). A saída pendente, se havia, está feita. */
export function guardarConta(conta: string | null, escritorio = '') {
  gravar('sessionStorage', SAINDO, null)
  gravar('sessionStorage', CONTA, conta)
  gravar('sessionStorage', DESDE, null)
  if (!conta) return
  gravar('sessionStorage', ESCRITORIO, escritorio)
  carimbar({ conta, escritorio })
}
/** Quem entra de novo depois de sair está dentro, mesmo que o relógio da máquina tenha voltado no meio. */
const carimbar = (c: ContaGuardada) => gravar('sessionStorage', DESDE, String(Math.max(Date.now(), (saidas()[nomeDe(c)]?.em ?? 0) + 1)))

/** A conta saiu deste navegador: as outras abas dela ficam sabendo agora, ou quando abrirem. */
export function avisarSaida(c: ContaGuardada, motivo?: string) {
  gravar('localStorage', SAIU, JSON.stringify({ ...saidas(), [nomeDe(c)]: { em: Date.now(), ...(motivo ? { motivo } : {}) } }))
}
/** A pessoa pediu para sair (ou para outra conta entrar). Fica gravado antes de mandar o que falta. */
export function pedirSaida(para: string | null, escritorio: string) {
  const c = contaGuardada()
  gravar('sessionStorage', SAINDO, JSON.stringify({ para, escritorio }))
  // A conta guardada pode ser de outro escritório, de antes de trocar: quem entra aqui não tira ninguém de lá.
  if (c?.escritorio === escritorio) avisarSaida(c)
}

/** A conta desta aba saiu por outra (ou caiu) depois de ter entrado aqui? */
export function saiuPorOutraAba(): Saida | null {
  const c = contaGuardada()
  if (!c) return null
  const saida = saidas()[nomeDe(c)]
  return saida && saida.em > Number(ler('sessionStorage', DESDE) ?? Infinity) ? saida : null
}

/**
 * Chama `conferir` já, e sempre que a saída por outra aba puder ter acontecido: o aviso na hora, e a volta de uma aba
 * que estava suspensa ou guardada pelo navegador. Devolve quem deixa de ouvir.
 */
export function ouvirSaida(conferir: () => void): () => void {
  const noAviso = (e: StorageEvent) => e.key === SAIU && conferir()
  window.addEventListener('storage', noAviso)
  window.addEventListener('pageshow', conferir)
  document.addEventListener('visibilitychange', conferir)
  // A saída que aconteceu antes de haver quem ouvisse.
  conferir()
  return () => {
    window.removeEventListener('storage', noAviso)
    window.removeEventListener('pageshow', conferir)
    document.removeEventListener('visibilitychange', conferir)
  }
}

/** Por que ninguém está dentro, quando a página abre e a conta tinha caído em outra aba. */
export let motivoAoAbrir: string | null = null

/**
 * Antes de ler ou pedir qualquer coisa com a conta guardada, enquanto não há tela para ouvir a saída: completa a que a
 * página anterior deixou no meio e a que outra aba fez. `true`: quem estava guardado já não é quem está aqui.
 */
export function concluirSaida(): boolean {
  const c = contaGuardada()
  const saindo = deJson<{ para: string | null; escritorio: string }>(ler('sessionStorage', SAINDO))
  if (saindo) {
    guardarConta(saindo.para, saindo.escritorio)
    return saindo.para !== c?.conta || saindo.escritorio !== c?.escritorio
  }
  if (!c) return false
  const saida = saiuPorOutraAba()
  if (saida) {
    motivoAoAbrir = saida.motivo ?? null
    guardarConta(null)
    return true
  }
  if (!ler('sessionStorage', DESDE)) carimbar(c)
  return false
}
if (typeof window !== 'undefined') concluirSaida()

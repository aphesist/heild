/**
 * O que a tela deixa para depois morre com a sessão. Um temporizador, um serviço simulado ou uma promessa que nasceu
 * com uma pessoa na tela não pode escrever, avisar nem abrir nada quando já há outra (ou ninguém): ele ainda tem na
 * mão o perfil e os dados de quem saiu.
 *
 * Toda espera das telas (`await`, `.then`) já passa por `naSessao`: quem a põe é o Vite, em cada arquivo
 * (`protegerEsperas`, em `scripts/regra-continuacao.mjs`). O que tem de seguir depois da troca leva na linha, ou na de
 * cima, `não é da sessão: <motivo>`.
 *
 * As telas usam `adiar`, `repetir` e `daSessao` no lugar de `setTimeout`, `setInterval` e `new Promise`; quem confere é
 * `scripts/regra-continuacao.mjs`, no build. As ferramentas da API já se comportam assim (`chamarFerramenta`).
 */
let sessao = 0
const temporizadores = new Set<number>()
const ouvintes = new Set<() => void>()

/** O número da sessão de agora: quem o guardou sabe depois se ainda é a mesma. */
export const sessaoDaTela = () => sessao

/** O banco chama ao esvaziar a memória: saiu, trocou de conta, perdeu a conta ou abriu outro escritório. */
export function encerrarContinuacoes() {
  sessao++
  for (const id of temporizadores) window.clearTimeout(id)
  temporizadores.clear()
  for (const f of [...ouvintes]) f()
}

/** Chama `f` quando a sessão acaba: larga uma espera, fecha um diálogo. Devolve quem deixa de ouvir. */
export function aoEncerrarContinuacoes(f: () => void): () => void {
  ouvintes.add(f)
  return () => void ouvintes.delete(f)
}

/** A decisão de um cartão enquanto não se sabe se valeu. `parou`: não foi ao servidor, ou ele a recusou. */
export interface DecisaoEmCurso {
  chave: string
  parou: boolean
  /** Foi ao servidor e a resposta não chegou: o que ela faz espera ele dizer, pela chave, se ela valeu. */
  duvida?: boolean
  /** O cartão decidido: a tela diz nele o que ainda falta ir. */
  cartao?: string
  /** O cartão, para a pessoa, e quando ela o decidiu: vão no aviso do efeito que não foi. */
  oque?: string
  em: number
  /** A versão da linha que a decisão viu, ou a que um efeito dela deixou. O servidor recusa o efeito se a linha já é outra. */
  versaoVista?: (tabela: string, id: string) => number | undefined
}
/** Um `Destino` da loja, sem trazer as telas para cá. */
export interface OndeRefazer {
  modulo: string
  aba?: string
  cliente?: string
  fatura?: string
  contrato?: string
}
/** O efeito que ainda espera um serviço, em palavras de quem lê: "a parcela da cobrança X" "não foi criada", e onde se refaz. */
export interface EfeitoQueFalta {
  nome: string
  semEle: string
  destino: OndeRefazer
}
let emCurso: DecisaoEmCurso | null = null
/** A decisão que a tela está fazendo agora: o que ela escreve neste passo é efeito dela, e só vale se ela valer. */
export const decisaoEmCurso = () => emCurso
/** Vale até o fim deste passo. Num lote, cada decisão começa a sua, e os efeitos seguintes são dela. */
export function comecarDecisao(d: DecisaoEmCurso) {
  emCurso = d
  queueMicrotask(() => {
    if (emCurso === d) emCurso = null
  })
}
/** A pessoa vai decidir outro cartão: o que vier não é efeito do anterior, nem se este for recusado antes de sair da tela. */
export const largarDecisao = () => void (emCurso = null)
/** Roda `f` como efeito de `d`. */
export function comDecisao(d: DecisaoEmCurso | null, f: () => void) {
  const antes = emCurso
  emCurso = d
  try {
    f()
  } finally {
    emCurso = antes
  }
}
/**
 * O efeito que espera um serviço ou um tempo para acontecer, preso à decisão de agora: se ela não valeu, ou se a sessão
 * de quem decidiu acabou, ele não roda. Sem decisão em curso, é a própria função.
 */
export function efeitoDaDecisao<A extends unknown[]>(f: (...a: A) => void): (...a: A) => void {
  const d = emCurso
  const de = sessao
  return d ? (...a) => void (d.parou || de !== sessao || comDecisao(d, () => f(...a))) : f
}

let guardarEspera: (d: DecisaoEmCurso, falta: EfeitoQueFalta) => () => void = () => () => {}
/** Quem guarda no navegador que falta um efeito: o adaptador da API. */
export const aoEsperarEfeito = (f: typeof guardarEspera) => void (guardarEspera = f)
/**
 * A decisão de agora ainda vai gravar isto, quando um serviço responder. Se a página fechar ou a pessoa sair antes,
 * ela lê o que faltou e abre o lugar de refazer: a decisão valeu, e ninguém mais tem como completar. Chame o que volta
 * quando ele tiver respondido.
 */
export const faltaDaDecisao = (falta: EfeitoQueFalta): (() => void) => (emCurso ? guardarEspera(emCurso, falta) : () => {})

/** `setTimeout` da sessão. O id serve para `clearTimeout`. O que `f` escreve continua sendo da decisão que a adiou. */
export function adiar(f: () => void, ms = 0): number {
  const d = emCurso
  const id = window.setTimeout(() => {
    temporizadores.delete(id)
    comDecisao(d, f)
  }, ms)
  temporizadores.add(id)
  return id
}

/** Espera `ms` e segue, se a sessão ainda for a mesma. */
export const esperar = (ms: number) => new Promise<void>((ok) => adiar(ok, ms))

/** `setInterval` da sessão. O id serve para `clearInterval`. */
export function repetir(f: () => void, ms: number): number {
  const id = window.setInterval(f, ms)
  temporizadores.add(id)
  return id
}

/** A mesma promessa, que não volta (nem com erro) se a sessão mudou enquanto ela andava. */
export function daSessao<T>(promessa: Promise<T>): Promise<T> {
  const de = sessao
  return new Promise<T>((ok, falhou) => {
    promessa.then(
      (v) => de === sessao && ok(v),
      (e: unknown) => de === sessao && falhou(e),
    )
  })
}

/** `daSessao` para o que pode não ser promessa: o que o Vite põe em volta de cada espera da tela. */
export function naSessao<T>(espera: T): T {
  const promessa = espera as { then?: unknown } | null | undefined
  return typeof promessa?.then === 'function' ? (daSessao(espera as Promise<unknown>) as T) : espera
}

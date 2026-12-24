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

/** `setTimeout` da sessão. O id serve para `clearTimeout`. */
export function adiar(f: () => void, ms = 0): number {
  const id = window.setTimeout(() => {
    temporizadores.delete(id)
    f()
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

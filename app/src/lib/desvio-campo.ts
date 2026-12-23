import { useCallback } from 'react'

/**
 * `--desvio-campo` (proposta aprovada da UI-1, QA_INTERFACE.md, 5): o que ocupa o
 * canto de baixo da tela (o campo de escrever do CRM › Conversas, o rodapé de
 * ações de uma gaveta de formulário) mede a própria altura e põe a variável no
 * documento. O botão Chat (`GavetaChat`) e os avisos (`Toasts`) sobem essa altura
 * e nunca cobrem o campo nem o botão de enviar. Medida por ResizeObserver, sem
 * salto; vale a maior altura entre os registrados (uma gaveta aberta sobre o CRM
 * não apaga o desvio da tela ao fechar) e sai quando o último desmonta.
 */
const registrados = new Set<HTMLElement>()

function aplicar() {
  const raiz = document.documentElement
  let maior = 0
  for (const el of registrados) maior = Math.max(maior, Math.ceil(el.getBoundingClientRect().height))
  if (maior) raiz.style.setProperty('--desvio-campo', `${maior}px`)
  else raiz.style.removeProperty('--desvio-campo')
}

/**
 * `--espaco-chat`: o lugar do botão Chat no canto. Os avisos somam essa altura e ficam acima dele, em
 * vez de por cima. No celular o botão some (o menu inferior faz esse papel) e a variável sai junto.
 */
export function refEspacoChat(el: HTMLElement | null) {
  if (!el || typeof ResizeObserver === 'undefined') return
  const raiz = document.documentElement
  const medir = () => {
    const altura = Math.ceil(el.getBoundingClientRect().height)
    // 16px: a folga do botão até a borda é 8px maior que a dos avisos, e sobram 8px entre os dois.
    if (altura) raiz.style.setProperty('--espaco-chat', `${altura + 16}px`)
    else raiz.style.removeProperty('--espaco-chat')
  }
  medir()
  const ro = new ResizeObserver(medir)
  ro.observe(el)
  return () => {
    ro.disconnect()
    raiz.style.removeProperty('--espaco-chat')
  }
}

/**
 * Ref de callback (React 19, com limpeza): registra o elemento quando ele entra
 * no DOM e o tira quando sai, inclusive dentro de gavetas e modais que só montam
 * o conteúdo quando abrem.
 */
export function useDesvioCampo<T extends HTMLElement = HTMLDivElement>() {
  return useCallback((el: T | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return
    registrados.add(el)
    aplicar()
    const ro = new ResizeObserver(aplicar)
    ro.observe(el)
    return () => {
      ro.disconnect()
      registrados.delete(el)
      aplicar()
    }
  }, [])
}

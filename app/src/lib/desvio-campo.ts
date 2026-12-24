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
let janela: HTMLElement | null = null

function definir(nome: string, altura: number) {
  const { style } = document.documentElement
  if (altura > 0) style.setProperty(nome, `${Math.ceil(altura)}px`)
  else style.removeProperty(nome)
}

function aplicar() {
  let maior = 0
  let naJanela: HTMLElement | null = janela
  for (const el of registrados) {
    if (janela?.contains(el)) naJanela = el
    else maior = Math.max(maior, el.getBoundingClientRect().height)
  }
  definir('--desvio-campo', maior)
  if (!janela || !naJanela) return definir('--desvio-janela', 0)
  // A posição da janela sai do layout (offsetTop), e não da tela: ela entra deslizando.
  const topo = (janela.offsetParent?.getBoundingClientRect().top ?? 0) + janela.offsetTop
  definir('--desvio-janela', innerHeight - topo - (naJanela.getBoundingClientRect().top - janela.getBoundingClientRect().top))
}

/**
 * `--desvio-janela`: a janela flutuante de conversa fica solta do canto, então conta a distância do
 * campo dela (ou da barra, minimizada) até o fim da tela. Só os avisos usam; o botão Chat não sobe.
 */
export function refDesvioJanela(el: HTMLElement | null) {
  if (!el || typeof ResizeObserver === 'undefined') return
  janela = el
  aplicar()
  const ro = new ResizeObserver(aplicar)
  ro.observe(el)
  return () => {
    ro.disconnect()
    if (janela === el) janela = null
    aplicar()
  }
}

/**
 * `--espaco-chat`: o lugar do botão Chat no canto. Os avisos somam essa altura e ficam acima dele, em
 * vez de por cima. No celular o botão some (o menu inferior faz esse papel) e a variável sai junto.
 */
export function refEspacoChat(el: HTMLElement | null) {
  if (!el || typeof ResizeObserver === 'undefined') return
  const medir = () => {
    const { height } = el.getBoundingClientRect()
    // 16px: a folga do botão até a borda é 8px maior que a dos avisos, e sobram 8px entre os dois.
    definir('--espaco-chat', height && height + 16)
  }
  medir()
  const ro = new ResizeObserver(medir)
  ro.observe(el)
  return () => {
    ro.disconnect()
    definir('--espaco-chat', 0)
  }
}

/**
 * `--altura-avisos`: quanto a pilha de avisos em repouso ocupa no canto. A página e o corpo das gavetas
 * (`pe-pagina` e `pe-aviso`, no index.css) somam essa altura à folga de baixo, e o que está no fim sempre rola para fora dos avisos.
 */
export function refAlturaAvisos(el: HTMLElement | null) {
  if (!el || typeof ResizeObserver === 'undefined') return
  // Aberta com o mouse em cima, a pilha cresce por um instante: a página não acompanha.
  const guardar = (altura: number) => {
    definir('--altura-avisos', altura)
    // `--ha-aviso` (1 ou nada) liga, na conta do pé, o que o aviso salta: sem aviso, a página não ganha folga por isso.
    if (altura > 0) document.documentElement.style.setProperty('--ha-aviso', '1')
    else document.documentElement.style.removeProperty('--ha-aviso')
  }
  const medir = () => el.dataset.pilhaAvisos === 'repouso' && guardar(el.offsetHeight)
  medir()
  const ro = new ResizeObserver(medir)
  ro.observe(el)
  return () => {
    ro.disconnect()
    guardar(0)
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

/**
 * O aviso do app do cliente mora dentro da moldura do celular, e não na pilha do canto: diz a altura dele (mais os
 * 12px até o menu e 8px de respiro) só para a área que o contém. O corpo da tela, ao lado, usa a mesma `pe-aviso`.
 */
export function alturaDoAviso(el: HTMLElement | null) {
  const caixa = el?.parentElement
  if (!el || !caixa || typeof ResizeObserver === 'undefined') return
  const medir = () => caixa.style.setProperty('--altura-avisos', `${el.offsetHeight + 20}px`)
  medir()
  const ro = new ResizeObserver(medir)
  ro.observe(el)
  return () => {
    ro.disconnect()
    caixa.style.removeProperty('--altura-avisos')
  }
}

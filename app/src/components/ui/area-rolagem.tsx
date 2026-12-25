import { useCallback, useEffect, useRef, type ComponentProps, type ElementType, type Ref } from 'react'
import { medirAreaRolagem, recuarCorte } from '@/lib/esmaecer-rolagem'
import { cn } from '@/lib/utils'

export type EixoRolagem = 'y' | 'x' | 'ambos'

const classesDoEixo: Record<EixoRolagem, string> = {
  // Vertical: topo e fim esmaecem (44px) quando há conteúdo para aquele lado; o lado nunca rola.
  y: 'area-rolagem-dupla min-h-0 overflow-x-hidden overflow-y-auto',
  // Horizontal: as bordas esmaecem 24px quando há mais conteúdo daquele lado.
  x: 'esmaecer-lados min-w-0 overflow-x-auto overflow-y-hidden',
  // As duas direções (tabela larga com cabeçalho fixo).
  ambos: 'area-rolagem-ambos min-h-0 min-w-0 overflow-auto',
}

type Props<T extends ElementType> = {
  /** Direção da rolagem (padrão: vertical). */
  eixo?: EixoRolagem
  /** Elemento que rola (padrão: div). */
  as?: T
  ref?: Ref<HTMLElement>
} & Omit<ComponentProps<T>, 'as' | 'ref'>

/**
 * A primitiva única de rolagem do sistema. Toda área que rola (página, card,
 * tabela com cabeçalho fixo, lista, gaveta, modal, abas, faixa lateral) passa
 * por aqui, e o esmaecido vem sempre junto: o topo e o fim (ou os lados)
 * esmaecem quando há conteúdo para aquele lado, e parado nada é cortado.
 * Numa lista, o corte recua até um texto, que some no esmaecido: nunca parece
 * que a lista acabou (`recuarCorte`; `data-conversa` e `data-sem-recuo` desligam).
 * Com cabeçalho fixo dentro (marque com `data-cabecalho-fixo`), o esmaecido
 * começa abaixo dele. A regra `scripts/regra-rolagem.cjs` acusa qualquer
 * `overflow-*-auto`/`overflow-scroll` fora deste arquivo.
 */
export function AreaRolagem<T extends ElementType = 'div'>({ eixo = 'y', as, className, ref, ...props }: Props<T>) {
  const Comp: ElementType = as ?? 'div'
  const interno = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = interno.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const medir = () => {
      recuarCorte(el)
      medirAreaRolagem(el)
    }
    const ro = new ResizeObserver(medir)
    ro.observe(el)
    // Recuada, a área não percebe que ganhou espaço: quem diz é o pai.
    if (el.parentElement) ro.observe(el.parentElement)
    // O conteúdo que cresce ou encolhe (a lista que chega, a tabela que ganha linhas) muda o que há para rolar.
    for (const filho of el.children) ro.observe(filho)
    medir()
    return () => ro.disconnect()
  })
  // Estável: quem reage ao elemento (a conversa que abre no fim) só é chamado quando ele troca de verdade.
  const juntarRef = useCallback((no: HTMLElement | null) => {
    interno.current = no
    if (typeof ref === 'function') ref(no)
    else if (ref) (ref as { current: HTMLElement | null }).current = no
  }, [ref])
  return <Comp ref={juntarRef} data-area-rolagem={eixo} {...(eixo !== 'y' ? { 'data-rolagem-horizontal': '' } : {})} className={cn(classesDoEixo[eixo], className)} {...props} />
}

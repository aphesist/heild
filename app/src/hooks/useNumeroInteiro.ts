import { useLayoutEffect, useRef, type ReactNode } from 'react'

/** "1.234,56", "R$ 9.999.999,99", "19.997 h", "87%", "117/698": um número com a unidade, sem frase junto. */
const SO_NUMERO = /^(R\$\s?)?[−+-]?[\d.,]+(\/[\d.,]+)?\s?(h|min|%|mil|mi)?$/

/**
 * O número grande fica numa linha só: se não cabe na coluna, a letra diminui o
 * que falta (até pouco mais da metade). Nunca parte no meio ("119980" e "0 min").
 * O que não é só número (frase, seletor, selo) quebra como texto comum.
 */
export function useNumeroInteiro<T extends HTMLElement>(valor: ReactNode) {
  const ref = useRef<T>(null)
  const numero = typeof valor === 'number' || (typeof valor === 'string' && SO_NUMERO.test(valor.trim()))
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !numero) return
    let largura = -1
    const medir = () => {
      if (el.clientWidth === largura) return
      el.style.whiteSpace = 'nowrap'
      el.style.fontSize = ''
      largura = el.clientWidth
      if (el.scrollWidth <= largura + 1) return
      const base = parseFloat(getComputedStyle(el).fontSize)
      el.style.fontSize = `${Math.max(base * 0.55, Math.floor(((base * largura) / el.scrollWidth) * 10) / 10)}px`
    }
    medir()
    const observador = new ResizeObserver(medir)
    observador.observe(el)
    return () => {
      observador.disconnect()
      el.style.whiteSpace = ''
      el.style.fontSize = ''
    }
  }, [numero, valor])
  return ref
}

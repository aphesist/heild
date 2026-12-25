import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/**
 * Conversa que rola: abre na última mensagem e acompanha a nova quando a pessoa
 * está no fim ou foi ela quem escreveu. Quem subiu para reler não é puxado.
 * A lista que sai da tela e volta (fechou o fio, na conversa estreita) volta onde estava.
 * `noLugar` abre sem ir ao fim (um link para uma mensagem, o fio que se lê do começo).
 */
export function useConversaNoFim({ conversa, ultima, minha, noLugar }: { conversa: string; ultima?: string; minha?: boolean; noLugar?: boolean }) {
  // O elemento, e não só uma referência: quando a lista é montada de novo, os efeitos rodam de novo.
  const [el, area] = useState<HTMLElement | null>(null)
  const topo = useRef(0)
  const noFim = useRef(!noLugar)
  const vista = useRef<{ conversa?: string; ultima?: string; el?: HTMLElement }>({})

  useLayoutEffect(() => {
    if (!el) return
    const abriu = vista.current.conversa !== conversa
    const voltou = !abriu && vista.current.el !== el
    const chegou = !abriu && vista.current.ultima !== ultima
    vista.current = { conversa, ultima, el }
    if (abriu) noFim.current = !noLugar
    if (chegou && minha) noFim.current = true
    if ((abriu || voltou || chegou) && noFim.current) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
    else if (voltou) el.scrollTo({ top: topo.current, behavior: 'instant' })
  }, [el, conversa, ultima, minha, noLugar])

  // A conversa muda de altura depois de abrir (fonte, imagem, campo que cresce): quem está no fim continua no fim.
  useEffect(() => {
    if (!el) return
    const aoRolar = () => {
      topo.current = el.scrollTop
      noFim.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    }
    el.addEventListener('scroll', aoRolar, { passive: true })
    const ro = new ResizeObserver(() => {
      if (noFim.current) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
    })
    ro.observe(el)
    if (el.lastElementChild) ro.observe(el.lastElementChild)
    return () => {
      el.removeEventListener('scroll', aoRolar)
      ro.disconnect()
    }
  }, [el, conversa, ultima])

  return area
}

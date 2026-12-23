import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Conversa que rola: abre na última mensagem e acompanha a nova quando a pessoa
 * está no fim ou foi ela quem escreveu. Quem subiu para reler não é puxado.
 * `noLugar` abre sem ir ao fim (um link para uma mensagem, o fio que se lê do começo).
 */
export function useConversaNoFim({ conversa, ultima, minha, noLugar }: { conversa: string; ultima?: string; minha?: boolean; noLugar?: boolean }) {
  const area = useRef<HTMLElement | null>(null)
  const noFim = useRef(!noLugar)
  const vista = useRef<{ conversa?: string; ultima?: string }>({})

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const abriu = vista.current.conversa !== conversa
    const chegou = !abriu && vista.current.ultima !== ultima
    vista.current = { conversa, ultima }
    if (abriu) noFim.current = !noLugar
    if (chegou && minha) noFim.current = true
    if ((abriu || chegou) && noFim.current) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
  }, [conversa, ultima, minha, noLugar])

  // A conversa muda de altura depois de abrir (fonte, imagem, campo que cresce): quem está no fim continua no fim.
  useEffect(() => {
    const el = area.current
    if (!el) return
    const aoRolar = () => {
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
  }, [conversa, ultima])

  return area
}

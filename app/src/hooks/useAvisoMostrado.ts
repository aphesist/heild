import { useEffect, useRef } from 'react'
import { LEITURA_MS } from '@/nucleo/banco'
import { adiar } from '@/nucleo/continuar'

/** O aviso ficou à vista o bastante para ser lido: só então quem o guarda pode esquecê-lo. */
export function useAvisoMostrado(id: string | number | undefined, mostrado: (() => void) | undefined) {
  const avisar = useRef(mostrado)
  useEffect(() => void (avisar.current = mostrado))
  useEffect(() => {
    if (id === undefined) return
    const relogio = adiar(() => avisar.current?.(), LEITURA_MS)
    return () => clearTimeout(relogio)
  }, [id])
}

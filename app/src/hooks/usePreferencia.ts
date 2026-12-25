import { useCallback, useEffect, useRef, useState } from 'react'
import { gravarPreferencia, lerPreferencia, ouvirPreferencia } from '@/lib/preferencias'

/**
 * Preferência do usuário guardada no navegador (ex.: barra lateral aberta).
 * Conveniência local: se o armazenamento falhar, vale o padrão.
 * Em produção vira `usuario.preferencias` (subplano 03).
 */
export function usePreferencia<T>(chave: string, padrao: T) {
  const [valor, setValor] = useState<T>(() => lerPreferencia(chave, padrao))
  const atual = useRef(valor)
  useEffect(
    () =>
      ouvirPreferencia(chave, (v) => {
        atual.current = v as T
        setValor(v as T)
      }),
    [chave],
  )
  const definir = useCallback(
    (novo: T | ((v: T) => T)) => {
      const proximo = typeof novo === 'function' ? (novo as (v: T) => T)(lerPreferencia(chave, atual.current)) : novo
      atual.current = proximo
      setValor(proximo)
      gravarPreferencia(chave, proximo)
    },
    [chave],
  )
  return [valor, definir] as const
}

import { useCallback, useEffect, useRef, useState } from 'react'

/** Quem está na tela lendo cada chave: mudou por fora (um "Desfazer" depois de sair e voltar), todos ficam sabendo. */
const leitores = new Map<string, Set<(v: unknown) => void>>()

/**
 * Preferência do usuário guardada no navegador (ex.: barra lateral aberta).
 * Conveniência local: se o armazenamento falhar, vale o padrão.
 * Em produção vira `usuario.preferencias` (subplano 03).
 */
export function usePreferencia<T>(chave: string, padrao: T) {
  const [valor, setValor] = useState<T>(() => {
    try {
      const bruto = window.localStorage.getItem(chave)
      return bruto == null ? padrao : (JSON.parse(bruto) as T)
    } catch {
      return padrao
    }
  })
  const atual = useRef(valor)
  useEffect(() => {
    const ouvir = (v: unknown) => {
      atual.current = v as T
      setValor(v as T)
    }
    const todos = leitores.get(chave) ?? new Set()
    leitores.set(chave, todos.add(ouvir))
    return () => void todos.delete(ouvir)
  }, [chave])
  const definir = useCallback(
    (novo: T | ((v: T) => T)) => {
      const ultimo = () => {
        try {
          const bruto = window.localStorage.getItem(chave)
          return bruto == null ? atual.current : (JSON.parse(bruto) as T)
        } catch {
          return atual.current
        }
      }
      const proximo = typeof novo === 'function' ? (novo as (v: T) => T)(ultimo()) : novo
      atual.current = proximo
      try {
        window.localStorage.setItem(chave, JSON.stringify(proximo))
      } catch {
        /* sem armazenamento: só não lembra */
      }
      setValor(proximo)
      for (const ouvir of leitores.get(chave) ?? []) ouvir(proximo)
    },
    [chave],
  )
  return [valor, definir] as const
}

import { useEffect, useState } from 'react'

/** Redesenha quando a próxima espera acaba, para o "muitas tentativas" sair sozinho da tela. */
export function useFimDaEspera(esperas: (string | null | undefined)[]) {
  const [vez, redesenhar] = useState(0)
  const futuras = esperas.map((e) => (e ? Date.parse(e) : 0)).filter((t) => t > Date.now())
  const proxima = futuras.length ? Math.min(...futuras) : 0
  useEffect(() => {
    if (!proxima) return
    const t = window.setTimeout(() => redesenhar((n) => n + 1), Math.max(0, proxima - Date.now()) + 500)
    return () => window.clearTimeout(t)
  }, [proxima, vez])
}

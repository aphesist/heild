import type { KeyboardEvent, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** O que os seletores do ValorEditavel dividem: a linha de opção, o "limpar", as setas na grade e a data local. */

export const classeItem = 'flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent aria-selected:font-medium pointer-coarse:min-h-11'

/** "Sem prazo", "Fora do paralelo": tira o valor. Sempre à esquerda, discreto, longe do Aplicar. */
export function BotaoLimpar({ onLimpar, className, children }: { onLimpar: () => void; className?: string; children: ReactNode }) {
  return (
    <Button type="button" size="sm" variant="ghost" className={cn('-ml-2 max-w-full self-start rounded-full', className)} onClick={onLimpar}>
      <span data-corte-livre className="min-w-0 truncate" title={typeof children === 'string' ? children : undefined}>
        {children}
      </span>
    </Button>
  )
}

/** Setas, Home e End entre as opções (radio ou option) de uma grade com `colunas` colunas. Devolve a opção que recebeu o foco. */
export function moverNaGrade(e: KeyboardEvent<HTMLElement>, colunas: number): HTMLElement | null {
  const passo: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -colunas, ArrowDown: colunas }
  if (!(e.key in passo) && e.key !== 'Home' && e.key !== 'End') return null
  const itens = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"],[role="option"]')]
  const i = itens.indexOf(document.activeElement as HTMLButtonElement)
  if (i < 0) return null
  e.preventDefault()
  let alvo = e.key === 'Home' ? 0 : e.key === 'End' ? itens.length - 1 : i + passo[e.key]
  const sentido = e.key === 'Home' ? 1 : e.key === 'End' ? -1 : Math.sign(passo[e.key]) * (Math.abs(passo[e.key]) > 1 ? colunas : 1)
  // Opção desabilitada (hora fora do expediente) é pulada.
  while (itens[alvo]?.disabled) alvo += sentido
  if (!itens[alvo]) return null
  itens[alvo].focus()
  return itens[alvo]
}

/** AAAA-MM-DD no fuso da pessoa (o toISOString vira o dia às 21h em Brasília). */
export const isoLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

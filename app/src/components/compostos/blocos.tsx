import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { semQuebrarCodigo } from '@/lib/siglas'
import { useNumeroInteiro } from '@/hooks/useNumeroInteiro'
import { type Legenda, type Unidade, type ValorComLegenda, comMilhar, legendaDe, unidadeDe } from '@/lib/plural'
import { cn } from '@/lib/utils'

/** Caixa padrão de bloco de tela (mesma camada dos widgets: superfície sobre o fundo). */
export function Caixa({ children, className, ...props }: { children: ReactNode; className?: string } & Omit<ComponentProps<'section'>, 'children' | 'className'>) {
  return (
    <section className={cn('bg-surface shadow-cartao rounded-cartao flex min-w-0 flex-col gap-3 p-4 sm:p-5', className)} {...props}>
      {children}
    </section>
  )
}

/** O número grande sozinho, numa linha só: a letra diminui quando não cabe (`useNumeroInteiro`). */
export function NumeroInteiro({ valor, className }: { valor: ReactNode; className?: string }) {
  const numero = useNumeroInteiro<HTMLSpanElement>(valor)
  return (
    <span ref={numero} className={cn('font-heading block min-w-0 font-light tabular-nums', className)}>
      {comMilhar(valor)}
    </span>
  )
}

type ComRotulo<T> = T extends { valor: infer V; legenda: infer L } ? { valor: V; rotulo: L } : never
export type PropsNumero = ComRotulo<ValorComLegenda<string | ReactElement>> & { detalhe?: ReactNode }

/** Número com rótulo, para faixas de resumo. Contagem pede o par: `rotulo={['divergência', 'divergências']}`. */
export function Numero({ valor, rotulo, detalhe }: PropsNumero) {
  return (
    <div className="flex min-w-0 flex-col">
      <NumeroInteiro valor={valor} className="text-2xl sm:text-3xl" />
      <span className="text-muted-foreground text-xs">{semQuebrarCodigo(legendaDe<string>(valor, rotulo))}</span>
      {detalhe && <span className="text-muted-foreground text-xs">{semQuebrarCodigo(detalhe)}</span>}
    </div>
  )
}

/** Contagem de uma faixa de contagens (enviadas, lidas, pagas): o número e, embaixo, a legenda que concorda com ele. */
export function Contagem({ valor, legenda, detalhe, className }: { valor: number; legenda: Legenda; detalhe?: string; className?: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className={cn('font-heading text-2xl font-light tabular-nums', className)}>{comMilhar(valor)}</span>
      <span className="text-muted-foreground text-xs [overflow-wrap:normal]">
        {semQuebrarCodigo(legendaDe(valor, legenda))}
        {detalhe && ` · ${detalhe}`}
      </span>
    </span>
  )
}

/** Título de bloco com ação à direita. */
export function TituloBloco({ children, acao, descricao }: { children: ReactNode; acao?: ReactNode; descricao?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 grow basis-40">
        <h3 className="text-sm font-medium text-balance">{semQuebrarCodigo(children)}</h3>
        {descricao && <p className="text-muted-foreground text-xs">{semQuebrarCodigo(descricao)}</p>}
      </div>
      {acao}
    </header>
  )
}

/** Linha de propriedade: rótulo à esquerda, valor à direita. */
export function Propriedade({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 py-2 text-sm first:pt-0 last:pb-0">
      <dt className="text-muted-foreground">{semQuebrarCodigo(rotulo)}</dt>
      <dd className="min-w-0">{semQuebrarCodigo(children)}</dd>
    </div>
  )
}

/** Barra de uso com rótulo (cota, limites). Âmbar a partir de 90%. */
export function BarraUso({ rotulo, usado, total, unidade }: { rotulo: string; usado: number; total: number; unidade?: Unidade }) {
  const pct = Math.min(100, Math.round((usado / total) * 100))
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap justify-between gap-x-3 text-sm">
        <span className="min-w-0">{semQuebrarCodigo(rotulo)}</span>
        <span className="whitespace-nowrap tabular-nums">
          {usado.toLocaleString('pt-BR')}
          {unidadeDe(usado, unidade)}{' '}
          <span className="text-muted-foreground">
            de {total.toLocaleString('pt-BR')}
            {unidadeDe(total, unidade)}
          </span>
        </span>
      </div>
      <div className="bg-sunken h-2 overflow-hidden rounded-full" role="meter" aria-valuenow={usado} aria-valuemax={total} aria-label={rotulo}>
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            background: pct >= 90 ? 'var(--warning)' : 'color-mix(in oklab, var(--foreground) 65%, transparent)',
          }}
        />
      </div>
    </div>
  )
}

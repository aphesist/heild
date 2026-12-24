import type { ComponentProps, ReactNode } from 'react'
import { semQuebrarCodigo } from '@/components/compostos/texto-linha'
import { useNumeroInteiro } from '@/hooks/useNumeroInteiro'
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
      {valor}
    </span>
  )
}

/** Número com rótulo, para faixas de resumo. */
export function Numero({ valor, rotulo, detalhe }: { valor: ReactNode; rotulo: string; detalhe?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <NumeroInteiro valor={valor} className="text-2xl sm:text-3xl" />
      <span className="text-muted-foreground text-xs">{rotulo}</span>
      {detalhe && <span className="text-muted-foreground text-xs">{detalhe}</span>}
    </div>
  )
}

/** Título de bloco com ação à direita. */
export function TituloBloco({ children, acao, descricao }: { children: ReactNode; acao?: ReactNode; descricao?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 grow basis-40">
        <h3 className="text-sm font-medium text-balance">{children}</h3>
        {descricao && <p className="text-muted-foreground text-xs">{typeof descricao === 'string' ? semQuebrarCodigo(descricao) : descricao}</p>}
      </div>
      {acao}
    </header>
  )
}

/** Linha de propriedade: rótulo à esquerda, valor à direita. */
export function Propriedade({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 py-2 text-sm first:pt-0 last:pb-0">
      <dt className="text-muted-foreground">{rotulo}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}

/** Barra de uso com rótulo (cota, limites). Âmbar a partir de 90%. */
export function BarraUso({ rotulo, usado, total, unidade = '' }: { rotulo: string; usado: number; total: number; unidade?: string }) {
  const pct = Math.min(100, Math.round((usado / total) * 100))
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap justify-between gap-x-3 text-sm">
        <span className="min-w-0">{rotulo}</span>
        <span className="whitespace-nowrap tabular-nums">
          {usado.toLocaleString('pt-BR')}
          {unidade}{' '}
          <span className="text-muted-foreground">
            de {total.toLocaleString('pt-BR')}
            {unidade}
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

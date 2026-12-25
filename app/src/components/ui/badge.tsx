import { cva, type VariantProps } from 'class-variance-authority'
import { Children, type ComponentProps, type ReactNode } from 'react'
import { cn, textoDoNo } from '@/lib/utils'

export const badgeVariants = cva(
  'inline-flex w-fit max-w-full min-w-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium [&_svg]:size-3 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        neutro: 'border-transparent bg-sunken text-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        outline: 'text-foreground',
        destaque: 'border-transparent bg-warning/15 text-foreground [&_svg]:text-warning',
        sucesso: 'border-transparent bg-success/15 text-foreground [&_svg]:text-success',
        erro: 'border-transparent bg-destructive/15 text-foreground [&_svg]:text-destructive',
      },
    },
    defaultVariants: { variant: 'secondary' },
  },
)

/**
 * Selo de estado (cores.md: fundo do estado a 15%, texto em `texto`, ícone na cor
 * do estado). Nunca passa da largura do contêiner: sem lugar, o texto trunca com
 * reticências e o selo inteiro vai no `title` (INVENTARIO_UI.md, 9).
 */
export function Badge({ className, variant, children, title, ...props }: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  const partes: ReactNode[] = []
  let texto: ReactNode[] = []
  const fechar = () => {
    if (texto.length) partes.push(<span key={`t${partes.length}`} className="min-w-0 truncate">{texto}</span>)
    texto = []
  }
  for (const f of Children.toArray(children)) {
    if (typeof f === 'string' || typeof f === 'number') texto.push(f)
    else {
      fechar()
      partes.push(f)
    }
  }
  fechar()
  return (
    <span data-slot="badge" title={title ?? (textoDoNo(children) || undefined)} className={cn(badgeVariants({ variant }), className)} {...props}>
      {partes}
    </span>
  )
}

/**
 * Bolinha de contagem (abas, sino). Zero não mostra nada (subplano 03, 2.3). Sobre um ícone, prenda pela esquerda
 * (`left-*`, nunca `right-*`): com "99+" ela cresce para fora e não cobre o desenho.
 */
export function Contador({ valor, className }: { valor: number; className?: string }) {
  if (!valor) return null
  return (
    <span
      className={cn(
        'bg-destructive text-destructive-foreground inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-none font-medium whitespace-nowrap tabular-nums',
        className,
      )}
    >
      {valor > 99 ? '99+' : valor}
    </span>
  )
}

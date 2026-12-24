import { CaretDownIcon } from '@phosphor-icons/react'
import type { ComponentProps, ReactNode } from 'react'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

/**
 * Gaveta de ajustes: reúne valores que já existem, cada um editado no lugar e
 * gravado na hora. Não tem Salvar nem Cancelar (EDICAO_NO_LUGAR.md); quem cria
 * coisa nova continua na GavetaFormulario.
 */
export function GavetaAjustes({ titulo, descricao, onFechar, largura = 'md', children }: { titulo: string; descricao?: string; onFechar: () => void; largura?: 'md' | 'lg'; children: ReactNode }) {
  return (
    <Sheet open onOpenChange={(v) => !v && onFechar()}>
      <SheetContent
        className={cn('gap-0', largura === 'lg' ? 'sm:max-w-xl' : 'sm:max-w-md')}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <SheetHeader>
          <SheetTitle>{titulo}</SheetTitle>
          {descricao && <SheetDescription>{descricao}</SheetDescription>}
        </SheetHeader>
        <AreaRolagem className="flex min-h-0 flex-1 flex-col gap-6 p-4 pe-aviso [--pe:2.5rem]">{children}</AreaRolagem>
      </SheetContent>
    </Sheet>
  )
}

/** Um grupo de ajustes, com título. */
export function GrupoAjustes({ titulo, detalhe, children, ...resto }: { titulo?: string; detalhe?: string; children: ReactNode; 'data-testid'?: string }) {
  return (
    <section className="flex flex-col gap-1" {...resto}>
      {titulo && <h3 className="text-sm font-medium">{titulo}</h3>}
      {detalhe && <p className="text-muted-foreground text-xs text-pretty">{detalhe}</p>}
      <div className="flex flex-col divide-y">{children}</div>
    </section>
  )
}

/** Um valor com o seu nome: o nome à esquerda, o valor à direita e, se preciso, a explicação embaixo. */
export function Ajuste({ rotulo, ajuda, children }: { rotulo: ReactNode; ajuda?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-2.5 text-sm">
      <div className="flex min-w-0 items-baseline justify-between gap-4">
        <span className="max-w-[65%] shrink-0 text-pretty">{rotulo}</span>
        <span className="min-w-0 text-right break-words">{children}</span>
      </div>
      {ajuda && <p className="text-muted-foreground text-xs text-pretty">{ajuda}</p>}
    </div>
  )
}

/** Escolha curta dentro de widget ou barra de ações (o select do navegador, com a forma e a seta do sistema). */
export function EscolhaCurta({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <span className={cn('relative inline-flex max-w-full min-w-0 items-center', className)}>
      <select {...props} className="bg-popover h-8 w-full max-w-full min-w-0 cursor-pointer appearance-none truncate rounded-full border pr-7 pl-3 text-xs">
        {children}
      </select>
      <CaretDownIcon aria-hidden className="text-muted-foreground pointer-events-none absolute right-2.5 size-3" />
    </span>
  )
}

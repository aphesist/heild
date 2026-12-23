import { CheckIcon, MinusIcon, WarningIcon, XCircleIcon } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import type { Situacao } from '@/dados/painel-abas'
import { cn, textoDoNo } from '@/lib/utils'
import { AreaRolagem } from '@/components/ui/area-rolagem'

/**
 * Tabela compacta dos widgets do Painel: rola de lado e para baixo dentro da caixa quando não cabe.
 * O cabeçalho fica fixo e o esmaecido do topo começa abaixo dele (a primeira linha nunca é cortada seca).
 */
export function Tabela({ colunas, minimo = 480, children }: { colunas: { rotulo: string; direita?: boolean; centro?: boolean }[]; minimo?: number; children: ReactNode }) {
  return (
    <AreaRolagem eixo="ambos" className="h-full">
      {/* Números tabulares em toda a tabela (tipografia.md); cabeçalho no estilo rótulo (12/400), fixo ao rolar, separado das linhas pela borda. */}
      <table className="w-full text-sm tabular-nums" style={{ minWidth: minimo }}>
        <thead data-cabecalho-fixo className="bg-surface sticky top-0 z-[1]">
          <tr className="text-muted-foreground text-left text-xs">
            {colunas.map((c, i) => (
              <th key={i} scope="col" className={cn('border-border border-b pt-1 pr-2 pb-2 font-normal last:pr-0', c.direita && 'text-right', c.centro && 'text-center')}>
                {c.rotulo}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-border divide-y">{children}</tbody>
      </table>
    </AreaRolagem>
  )
}

/** Linha de lista dos widgets: ícone/selo à esquerda, texto, ação à direita. */
export function Linha({ inicio, titulo, detalhe, fim, className }: { inicio?: ReactNode; titulo: ReactNode; detalhe?: ReactNode; fim?: ReactNode; className?: string }) {
  return (
    <li className={cn('flex items-center gap-3 py-2 first:pt-0 last:pb-0', className)}>
      {inicio}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm" title={textoDoNo(titulo) || undefined}>
          {titulo}
        </span>
        {detalhe && (
          <span className="text-muted-foreground block truncate text-xs" title={textoDoNo(detalhe) || undefined}>
            {detalhe}
          </span>
        )}
      </span>
      {/* O fim (selo, valor, ação) fica com no máximo 60% da linha: o título nunca some. O limite é daqui; o do filho seria 60% dele mesmo (cortava "2 dias"). */}
      {fim && <span className="flex max-w-[60%] min-w-0 shrink-0 items-center justify-end gap-3 *:max-w-full!">{fim}</span>}
    </li>
  )
}

/** Número grande com legenda, para widgets pequenos. */
export function Numero({ valor, legenda, alerta }: { valor: ReactNode; legenda: ReactNode; alerta?: boolean }) {
  return (
    // O número e a legenda não encolhem por causa do texto ao lado (o texto do lado é que quebra ou corta).
    <div className="flex h-full max-w-full shrink-0 flex-col justify-end">
      <span className={cn('font-heading text-4xl font-light tabular-nums', alerta && 'text-warning-text')}>{valor}</span>
      <span className="text-muted-foreground text-xs">{legenda}</span>
    </div>
  )
}

/** Ícone de situação (ok, atenção, erro, neutro), igual em todas as abas. */
export function IconeSituacao({ s, className }: { s: Situacao; className?: string }) {
  const c = cn('size-4 shrink-0', className)
  if (s === 'ok') return <CheckIcon weight="bold" className={cn(c, 'text-success-text')} aria-label="ok" />
  if (s === 'atencao') return <WarningIcon weight="fill" className={cn(c, 'text-warning-text')} aria-label="atenção" />
  if (s === 'erro') return <XCircleIcon weight="fill" className={cn(c, 'text-destructive-text')} aria-label="erro" />
  return <MinusIcon className={cn(c, 'text-muted-foreground')} aria-label="sem prazo" />
}

/** Dias até vencer: vermelho vencido, âmbar até 30 dias. */
export function Dias({ dias }: { dias: number }) {
  return (
    <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs whitespace-nowrap tabular-nums', dias < 0 ? 'bg-destructive/12 text-foreground' : dias <= 30 ? 'bg-warning/15' : 'bg-sunken text-muted-foreground')}>
      {dias < 0 ? `vencido há ${-dias} ${dias === -1 ? 'dia' : 'dias'}` : `${dias} dias`}
    </span>
  )
}

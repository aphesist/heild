import { Children, Fragment, type ReactNode } from 'react'
import { cn, textoDoNo } from '@/lib/utils'

/** Data, competência, hora, valor e percentual (a mesma lista do `corte-esconde-dado`, em `scripts/lib/detector.cjs`). */
const DADO = /(?<![\d./])\d{1,2}\/\d{2,4}|\d{1,2}:\d{2}|\d{1,2}h(\d{2})?(?![\p{L}\d])|R\$\s?[\d.,]*\d|\d[\d.,]*\s?%/u
export const temDado = (texto: string) => DADO.test(texto)

/** Código de atividade ("FIS-019") não quebra no hífen, e "R$" não se separa do valor. */
const CODIGO = /(\p{Lu}{2,4}-\d{2,4}(?!\d)|R\$\s?[\d.,]*\d)/u
export const semQuebrarCodigo = (texto: string): ReactNode =>
  texto.split(CODIGO).map((p, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {p}
      </span>
    ) : (
      p
    ),
  )

/**
 * Linha de texto de lista. Nome, empresa e e-mail terminam em reticências
 * quando não cabem; data, hora, prazo e valor nunca somem: a linha quebra e só
 * o pedaço sem dado é cortado ("Metalúrgica Aurora Comé… · legal 30/11").
 * Os pedaços se separam por " · ".
 */
export function TextoLinha({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  const texto = textoDoNo(children)
  const dica = title ?? (texto || undefined)
  if (!temDado(texto)) {
    return (
      <span className={cn('block min-w-0 truncate', className)} title={dica}>
        {children}
      </span>
    )
  }
  const soTexto = Children.toArray(children).every((f) => typeof f === 'string' || typeof f === 'number')
  return (
    <span className={cn('block min-w-0 whitespace-normal text-pretty', className)} title={dica}>
      {soTexto
        ? texto.split(' · ').map((p, i, todos) => {
            const ponto = i < todos.length - 1 && '\u00a0·'
            return (
              <Fragment key={i}>
                {temDado(p) || CODIGO.test(p) ? (
                  <>
                    {semQuebrarCodigo(p)}
                    {ponto}
                  </>
                ) : (
                  // O separador anda com o pedaço cortado: nunca começa a linha de baixo.
                  <span className="inline-flex max-w-full align-bottom">
                    <span className="min-w-0 truncate">{p}</span>
                    {ponto && <span className="shrink-0">{ponto}</span>}
                  </span>
                )}{' '}
              </Fragment>
            )
          })
        : Children.map(children, (f) => (typeof f === 'string' ? semQuebrarCodigo(f) : f))}
    </span>
  )
}

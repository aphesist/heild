import { MinusIcon, PlusIcon } from '@phosphor-icons/react'
import { useId, useState, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { BotaoLimpar, moverNaGrade } from './comum'
import type { ConfigValor, PropsSeletor } from './tipos'
import { plural } from '@/lib/plural'

const dd = (n: number) => String(n).padStart(2, '0')
const texto = (min: number) => `${dd(Math.floor(min / 60))}:${dd(min % 60)}`

/** Minutos desde a meia-noite, lendo do jeito que a pessoa escreve: "8", "830", "8h", "8h30", "08:30". */
export function lerHora(t: string): number | null {
  const s = t.trim().toLowerCase().replace(/\s/g, '')
  const m = s.match(/^(\d{1,2})(?:[:h.](\d{2})?)?(?:min|m)?$/) ?? s.match(/^(\d{1,2})(\d{2})$/)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2] ?? 0)
  return h < 24 && min < 60 ? h * 60 + min : null
}

/**
 * Hora do dia, em 24 h: campo que aceita o jeito de escrever ("8h30", "830"),
 * botões que somam o passo, e a hora e os minutos à vista para escolher num
 * toque. Setas para cima e para baixo no campo somam o passo (com Shift, uma
 * hora); nas grades, as setas andam e já escolhem. Enter aplica.
 */
export function SeletorHora({ config, valor, rotulo, aplicar }: PropsSeletor) {
  const c = config as Extract<ConfigValor, { tipo: 'hora' }>
  const passo = Math.max(1, Math.min(60, c.passo ?? 15))
  const min = lerHora(c.min ?? '') ?? 0
  const max = lerHora(c.max ?? '') ?? 24 * 60 - 1
  const [escrito, setEscrito] = useState(typeof valor === 'string' ? valor.slice(0, 5) : '')
  const [erro, setErro] = useState<string | null>(null)
  const id = useId()
  const atual = lerHora(escrito)
  const hora = atual === null ? null : Math.floor(atual / 60)
  const minuto = atual === null ? null : atual % 60
  const limitar = (m: number) => Math.max(min, Math.min(max, m))
  const por = (m: number) => (setEscrito(texto(limitar(m))), setErro(null))
  // Sem valor, o primeiro passo cai no começo do expediente (ou às 8h), não à meia-noite.
  const inicio = limitar(c.min ? min : 8 * 60)
  // Vai para o próximo múltiplo do passo: de 08:10, "mais 15" dá 08:15.
  const somar = (d: number) => por(atual === null ? inicio : d > 0 ? Math.floor(atual / d) * d + d : Math.ceil(atual / -d) * -d + d)
  const confirmar = () => {
    if (atual === null) return setErro('Escreva a hora assim: 08:30')
    if (atual < min) return setErro(`O mais cedo é ${texto(min)}`)
    if (atual > max) return setErro(`O mais tarde é ${texto(max)}`)
    aplicar(texto(atual), true)
  }
  const minutos = passo >= 5 ? Array.from({ length: Math.ceil(60 / passo) }, (_, i) => i * passo) : []
  const colunasMin = Math.min(6, minutos.length)
  const horaVale = (h: number) => h * 60 + 59 >= min && h * 60 <= max
  const minutoVale = (m: number) => hora === null || (hora * 60 + m >= min && hora * 60 + m <= max)
  const primeiraHora = Math.floor(inicio / 60)
  const classe = (sim: boolean) => cn('h-8 cursor-pointer rounded-md text-sm tabular-nums outline-none transition-colors focus-visible:ring-ring/60 focus-visible:ring-2 disabled:cursor-default disabled:opacity-35 pointer-coarse:h-11', sim ? 'bg-foreground text-background font-medium' : 'enabled:hover:bg-accent')
  const andar = (colunas: number) => (e: KeyboardEvent<HTMLElement>) => moverNaGrade(e, colunas)?.click()
  return (
    <form
      className="flex flex-col gap-3 p-1"
      noValidate
      onSubmit={(e) => {
        // O seletor vive num portal, mas o submit sobe pela árvore do React: sem isto, fecharia a gaveta em volta.
        e.preventDefault()
        e.stopPropagation()
        confirmar()
      }}
    >
      <div className="flex items-center gap-1.5">
        <Button type="button" size="icon-sm" variant="outline" className="rounded-full" aria-label={`Menos ${plural(passo, 'minuto', 'minutos')}`} disabled={atual !== null && atual <= min} onClick={() => somar(-passo)}>
          <MinusIcon />
        </Button>
        <input
          autoFocus data-foco
          aria-label={rotulo}
          aria-invalid={!!erro}
          aria-describedby={erro ? `${id}-erro` : undefined}
          value={escrito}
          placeholder="00:00"
          maxLength={7}
          onChange={(e) => (setEscrito(e.target.value), setErro(null))}
          onBlur={() => atual !== null && setEscrito(texto(atual))}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
            e.preventDefault()
            const d = e.shiftKey ? 60 : passo
            if (e.shiftKey && atual !== null) por(atual + (e.key === 'ArrowUp' ? d : -d))
            else somar(e.key === 'ArrowUp' ? d : -d)
          }}
          className="bg-raised shadow-contorno aria-invalid:ring-destructive/50 h-9 min-w-0 flex-1 rounded-md px-2.5 text-center text-base font-medium tabular-nums outline-none aria-invalid:ring-2 pointer-coarse:h-11"
        />
        <Button type="button" size="icon-sm" variant="outline" className="rounded-full" aria-label={`Mais ${plural(passo, 'minuto', 'minutos')}`} disabled={atual !== null && atual >= max} onClick={() => somar(passo)}>
          <PlusIcon />
        </Button>
      </div>
      {erro && (
        <p id={`${id}-erro`} role="alert" className="text-destructive-text text-xs">
          {erro}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <p id={`${id}-h`} className="text-muted-foreground px-1 text-xs">
          Hora
        </p>
        <div role="radiogroup" aria-labelledby={`${id}-h`} onKeyDown={andar(6)} className="grid grid-cols-6 gap-0.5">
          {Array.from({ length: 24 }, (_, h) => (
            <button key={h} type="button" role="radio" aria-checked={h === hora} aria-label={`${plural(h, 'hora', 'horas')}`} tabIndex={h === (hora !== null && horaVale(hora) ? hora : primeiraHora) ? 0 : -1} disabled={!horaVale(h)} onClick={() => por(h * 60 + (minuto ?? 0))} className={classe(h === hora)}>
              {dd(h)}
            </button>
          ))}
        </div>
      </div>
      {minutos.length > 1 && (
        <div className="flex flex-col gap-1">
          <p id={`${id}-m`} className="text-muted-foreground px-1 text-xs">
            Minutos
          </p>
          <div role="radiogroup" aria-labelledby={`${id}-m`} onKeyDown={andar(colunasMin)} className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${colunasMin}, minmax(0, 1fr))` }}>
            {minutos.map((m, i) => (
              <button key={m} type="button" role="radio" aria-checked={m === minuto} aria-label={plural(m, 'minuto', 'minutos')} tabIndex={m === minuto || (i === 0 && !minutos.includes(minuto ?? -1)) ? 0 : -1} disabled={!minutoVale(m)} onClick={() => por((hora ?? primeiraHora) * 60 + m)} className={classe(m === minuto)}>
                {dd(m)}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex items-center justify-end gap-1">
        {c.limpar && valor && (
          <BotaoLimpar className="mr-auto" onLimpar={() => aplicar('', true)}>
            {c.limpar}
          </BotaoLimpar>
        )}
        <Button type="submit" size="sm" className="rounded-full">
          Aplicar
        </Button>
      </div>
    </form>
  )
}

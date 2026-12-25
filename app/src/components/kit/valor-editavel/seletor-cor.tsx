import { PlusIcon } from '@phosphor-icons/react'
import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { BotaoLimpar, classeItem, moverNaGrade } from './comum'
import type { ConfigValor, PropsSeletor } from './tipos'
import { plural } from '@/lib/plural'
import { porcento } from '@/lib/numeros'

/** Matiz de 0 a 359; saturação e brilho de 0 a 1. */
interface Hsv {
  h: number
  s: number
  v: number
}

/** '#rrggbb' em minúsculas, lendo "3D86F7", "#3d86f7" ou "#38f"; nulo se não for cor. */
export function lerCor(t: string): string | null {
  const m = t.trim().toLowerCase().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/)
  if (!m) return null
  return `#${m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1]}`
}

function hsvDe(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const v = Math.max(r, g, b)
  const d = v - Math.min(r, g, b)
  const h = d === 0 ? 0 : v === r ? ((g - b) / d) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: (Math.round(h * 60) + 360) % 360, s: v ? d / v : 0, v }
}

function hexDe({ h, s, v }: Hsv): string {
  const canal = (n: number) => {
    const k = (n + h / 60) % 6
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${canal(5)}${canal(3)}${canal(1)}`
}

export const Amostra = ({ cor, className }: { cor: string; className?: string }) => <span className={cn('shadow-contorno inline-block size-5 shrink-0 rounded-full', className)} style={{ background: cor }} aria-hidden />

const limitar = (n: number) => Math.max(0, Math.min(1, n))
const pct = (n: number) => porcento(Math.round(n * 100))

/** Qualquer cor: área de saturação e brilho, faixa de matiz e o código. Tudo anda também pelo teclado. */
function CorLivre({ valor, rotulo, aplicar, limpar, focar }: { valor: string | null; rotulo: string; aplicar: PropsSeletor['aplicar']; limpar?: string; focar: boolean }) {
  // Guarda matiz, saturação e brilho, não só o código: no cinza e no preto o matiz se perderia ao arrastar.
  const [cor, setCor] = useState<Hsv>(() => hsvDe(valor ?? '#3d86f7'))
  const [codigo, setCodigo] = useState((valor ?? hexDe(cor)).toUpperCase())
  const [erro, setErro] = useState<string | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const id = useId()
  const hex = hexDe(cor)
  const por = (nova: Partial<Hsv>) => {
    const c = { ...cor, ...nova }
    setCor(c)
    setCodigo(hexDe(c).toUpperCase())
    setErro(null)
  }
  const doPonteiro = (e: PointerEvent) => {
    const r = area.current!.getBoundingClientRect()
    por({ s: limitar((e.clientX - r.left) / r.width), v: limitar(1 - (e.clientY - r.top) / r.height) })
  }
  const teclas = (e: KeyboardEvent) => {
    const d = e.shiftKey ? 0.1 : 0.02
    const mudar: Record<string, Partial<Hsv>> = { ArrowLeft: { s: limitar(cor.s - d) }, ArrowRight: { s: limitar(cor.s + d) }, ArrowUp: { v: limitar(cor.v + d) }, ArrowDown: { v: limitar(cor.v - d) } }
    if (!mudar[e.key]) return
    e.preventDefault()
    por(mudar[e.key])
  }
  return (
    <form
      className="flex flex-col gap-3 p-1"
      onSubmit={(e) => {
        // O seletor vive num portal, mas o submit sobe pela árvore do React: sem isto, fecharia a gaveta em volta.
        e.preventDefault()
        e.stopPropagation()
        const c = lerCor(codigo)
        if (!c) return setErro('Escreva o código assim: #3D86F7')
        aplicar(c, true)
      }}
    >
      <div
        ref={area}
        role="slider"
        tabIndex={0}
        autoFocus={focar} data-foco={focar || undefined}
        aria-label={`${rotulo}: saturação e brilho`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(cor.s * 100)}
        aria-valuetext={`saturação ${pct(cor.s)}, brilho ${pct(cor.v)}`}
        onKeyDown={teclas}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture?.(e.pointerId)
          doPonteiro(e)
        }}
        onPointerMove={(e) => e.buttons && doPonteiro(e)}
        className="shadow-contorno focus-visible:ring-ring/60 relative h-36 w-full cursor-crosshair touch-none rounded-lg outline-none focus-visible:ring-[3px]"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${cor.h} 100% 50%))` }}
      >
        <span className="absolute size-5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-white shadow-md" style={{ left: `clamp(10px, ${cor.s * 100}%, calc(100% - 10px))`, bottom: `clamp(10px, ${cor.v * 100}%, calc(100% - 10px))`, background: hex }} aria-hidden />
      </div>
      <div className="relative flex h-6 items-center pointer-coarse:h-11">
        <span className="shadow-contorno absolute inset-x-0 h-3 rounded-full" style={{ background: 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)' }} aria-hidden />
        <input
          type="range"
          min={0}
          max={359}
          value={cor.h}
          aria-label={`${rotulo}: matiz`}
          aria-valuetext={`matiz ${plural(cor.h, 'grau', 'graus')}`}
          onChange={(e) => por({ h: Number(e.target.value) })}
          className="deslizante-matiz relative h-full w-full cursor-pointer appearance-none bg-transparent outline-none"
        />
      </div>
      <div className="flex items-center gap-2">
        <Amostra cor={lerCor(codigo) ?? hex} className="size-9 rounded-md pointer-coarse:size-11" />
        <input
          aria-label={`${rotulo}: código da cor`}
          aria-invalid={!!erro}
          aria-describedby={erro ? `${id}-erro` : undefined}
          value={codigo}
          maxLength={7}
          spellCheck={false}
          autoCapitalize="characters"
          onBlur={() => lerCor(codigo) && setCodigo(lerCor(codigo)!.toUpperCase())}
          onChange={(e) => {
            setCodigo(e.target.value)
            setErro(null)
            const c = lerCor(e.target.value)
            if (c && e.target.value.trim().length >= 6) setCor(hsvDe(c))
          }}
          className="bg-raised shadow-contorno aria-invalid:ring-destructive/50 h-9 min-w-0 flex-1 rounded-md px-2.5 text-sm tabular-nums outline-none aria-invalid:ring-2 pointer-coarse:h-11"
        />
      </div>
      {erro && (
        <p id={`${id}-erro`} role="alert" className="text-destructive-text text-xs">
          {erro}
        </p>
      )}
      <div className="flex items-center justify-end gap-1">
        {limpar && (
          <BotaoLimpar className="mr-auto" onLimpar={() => aplicar('', true)}>
            {limpar}
          </BotaoLimpar>
        )}
        <Button type="submit" size="sm" className="rounded-full">
          Aplicar
        </Button>
      </div>
    </form>
  )
}

/** Paleta com o nome de cada cor e, quando `livre`, "Outra cor", que abre a cor livre ali mesmo. */
export function SeletorCor({ config, valor, rotulo, aplicar }: PropsSeletor) {
  const c = config as Extract<ConfigValor, { tipo: 'cor' }>
  const atual = typeof valor === 'string' && valor ? valor : null
  const naPaleta = c.opcoes.some((o) => o.valor === atual)
  const [aberta, setAberta] = useState(!!c.livre && (!c.opcoes.length || (!!atual && !naPaleta)))
  const [pediu, setPediu] = useState(false)
  const limpar = atual ? c.limpar : undefined
  return (
    <div className="flex flex-col gap-1">
      {c.opcoes.length > 0 && (
        <div role="radiogroup" aria-label={rotulo} onKeyDown={(e) => moverNaGrade(e, 2)} className="grid grid-cols-2 gap-1 p-0.5">
          {c.opcoes.map((o, i) => (
            <button key={o.valor} type="button" role="radio" aria-checked={o.valor === atual} tabIndex={o.valor === atual || (!naPaleta && i === 0) ? 0 : -1} autoFocus={!aberta && (o.valor === atual || (!naPaleta && i === 0))} data-foco={(!aberta && (o.valor === atual || (!naPaleta && i === 0))) || undefined} onClick={() => aplicar(o.valor, true)} className={cn(classeItem, 'aria-checked:bg-accent')}>
              <Amostra cor={o.cor ?? o.valor} />
              <span className="min-w-0 truncate" title={o.rotulo}>
                {o.rotulo}
              </span>
            </button>
          ))}
        </div>
      )}
      {!c.opcoes.length && !c.livre && <p className="text-muted-foreground px-2.5 py-2 text-sm">Nada para escolher ainda.</p>}
      {c.livre && !aberta && (
        <button type="button" className={cn(classeItem, 'text-muted-foreground')} onClick={() => (setAberta(true), setPediu(true))}>
          <PlusIcon className="size-4 shrink-0" aria-hidden /> Outra cor
        </button>
      )}
      {aberta && (
        <div className={cn(c.opcoes.length > 0 && 'border-t pt-2')}>
          <CorLivre valor={atual ? lerCor(atual) : null} rotulo={rotulo} aplicar={aplicar} limpar={limpar} focar={pediu || !c.opcoes.length} />
        </div>
      )}
      {!aberta && limpar && <BotaoLimpar onLimpar={() => aplicar('', true)}>{limpar}</BotaoLimpar>}
    </div>
  )
}

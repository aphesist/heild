import { CaretLeftIcon, CaretRightIcon, CheckIcon, MagnifyingGlassIcon, MinusIcon, PlusIcon } from '@phosphor-icons/react'
import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { TextoLinha } from '@/components/compostos/texto-linha'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Button } from '@/components/ui/button'
import { unidadeDe } from '@/lib/plural'
import { cn } from '@/lib/utils'
import { HOJE_TS } from '@/dados/timesheet-tempo'
import { BotaoLimpar, classeItem, isoLocal, moverNaGrade } from './comum'
import { SeletorCor } from './seletor-cor'
import { SeletorHora } from './seletor-hora'
import type { ConfigValor, EstadoOpcoes, Opcao, PontoPlano, PropsSeletor } from './tipos'
import { conferirNumero, decimal, lerNumero, paraCampo, porcento, type FaixaNumero } from '@/lib/numeros'

/**
 * Os seletores do ValorEditavel, um por tipo de dado. Todos recebem o valor
 * atual e devolvem o novo por `aplicar(valor, fechar)`. Lista longa rola por
 * dentro do contêiner (Popover ou folha inferior, que já são AreaRolagem).
 * Todo seletor de opções tem carregando, erro, vazio e "+ Outra coisa".
 */
export type { PropsSeletor } from './tipos'

function EstadoDasOpcoes({ estado, children }: { estado: EstadoOpcoes; children: React.ReactNode }) {
  if (estado.carregando)
    return (
      <div role="status" aria-label="Carregando as opções" className="flex flex-col gap-1.5 p-1">
        {[0, 1, 2].map((i) => (
          <div key={i} className="bg-sunken h-8 animate-pulse rounded-md motion-reduce:animate-none" style={{ animationDelay: `${i * 90}ms` }} />
        ))}
      </div>
    )
  if (estado.erro)
    return (
      <div role="alert" className="flex flex-col items-start gap-2 p-2 text-sm">
        <p>{estado.erro}</p>
        {estado.onTentar && (
          <Button size="sm" variant="outline" className="rounded-full" onClick={estado.onTentar}>
            Tentar de novo
          </Button>
        )}
      </div>
    )
  return <>{children}</>
}

/** "+ Outra coisa": escreve um valor que não está na lista. */
function OutraCoisa({ onCriar, rotulo }: { onCriar: (texto: string) => void; rotulo: string }) {
  const [aberto, setAberto] = useState(false)
  const [texto, setTexto] = useState('')
  if (!aberto)
    return (
      <button type="button" className={cn(classeItem, 'text-muted-foreground')} onClick={() => setAberto(true)}>
        <PlusIcon className="size-4 shrink-0" aria-hidden /> Outra coisa
      </button>
    )
  return (
    <form
      className="flex items-center gap-1.5 p-1"
      onSubmit={(e) => {
        // O seletor vive num portal, mas o submit sobe pela árvore do React: sem isto, fecharia a gaveta em volta.
        e.preventDefault()
        e.stopPropagation()
        if (texto.trim()) onCriar(texto.trim())
      }}
    >
      <input autoFocus data-foco aria-label={`Outro valor para ${rotulo}`} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escreva" className="bg-raised shadow-contorno h-8 min-w-0 flex-1 rounded-md px-2 text-sm outline-none pointer-coarse:h-11" />
      <Button type="submit" size="sm" className="rounded-full" disabled={!texto.trim()}>
        Usar
      </Button>
    </form>
  )
}

/** Lista com check (escolha única) e busca quando passa de 7 opções ou quando é entidade. */
function SeletorLista({ config, valor, rotulo, aplicar }: PropsSeletor) {
  const c = config as Extract<ConfigValor, { tipo: 'escolha' | 'entidade' }>
  const [busca, setBusca] = useState('')
  const lista = useRef<HTMLDivElement>(null)
  const comBusca = c.tipo === 'entidade' || c.opcoes.length > 7
  const q = busca.trim().toLowerCase()
  const visiveis = q ? c.opcoes.filter((o) => `${o.rotulo} ${o.detalhe ?? ''}`.toLowerCase().includes(q)) : c.opcoes
  const mover = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const itens = [...(lista.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    const i = itens.indexOf(document.activeElement as HTMLElement)
    itens[Math.max(0, Math.min(itens.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }
  return (
    <div className="flex flex-col gap-1" onKeyDown={mover}>
      {comBusca && (
        <label className="bg-raised shadow-contorno flex h-9 items-center gap-2 rounded-md px-2.5 pointer-coarse:h-11">
          <MagnifyingGlassIcon className="text-muted-foreground size-4 shrink-0" aria-hidden />
          <input autoFocus data-foco aria-label={`Buscar ${rotulo.toLowerCase()}`} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder={c.tipo === 'entidade' ? (c.buscar ?? 'Buscar') : 'Buscar'} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
        </label>
      )}
      <EstadoDasOpcoes estado={c}>
        <div ref={lista} role="listbox" aria-label={rotulo} className="flex flex-col">
          {visiveis.map((o, i) => (
            <button key={o.valor} type="button" role="option" aria-selected={o.valor === valor} autoFocus={!comBusca && (o.valor === valor || (!valor && i === 0))} data-foco={(!comBusca && (o.valor === valor || (!valor && i === 0))) || undefined} className={classeItem} onClick={() => aplicar(o.valor, true)}>
              {o.icone ? <o.icone className="text-muted-foreground size-4 shrink-0" aria-hidden /> : null}
              <span className="min-w-0 flex-1">
                <TextoLinha>{o.rotulo}</TextoLinha>
                {o.detalhe && <TextoLinha className="text-muted-foreground text-xs">{o.detalhe}</TextoLinha>}
              </span>
              {o.valor === valor && <CheckIcon className="size-4 shrink-0" weight="bold" aria-hidden />}
            </button>
          ))}
          {!visiveis.length && <p className="text-muted-foreground px-2.5 py-2 text-sm">{q ? `Nada com “${busca}”.` : 'Nada para escolher ainda.'}</p>}
        </div>
      </EstadoDasOpcoes>
      {c.outra !== false && <OutraCoisa rotulo={rotulo} onCriar={(t) => aplicar(t, true)} />}
    </div>
  )
}

/** Chips com ícone, escolha múltipla; "Pronto" aplica. */
function SeletorMultipla({ config, valor, rotulo, aplicar }: PropsSeletor) {
  const c = config as Extract<ConfigValor, { tipo: 'multipla' }>
  const [marcados, setMarcados] = useState<string[]>(Array.isArray(valor) ? (valor as string[]) : [])
  const [extras, setExtras] = useState<Opcao[]>(() => marcados.filter((m) => !c.opcoes.some((o) => o.valor === m)).map((m) => ({ valor: m, rotulo: m })))
  const todas = [...c.opcoes, ...extras]
  // Lista longa (a carteira inteira, por exemplo): busca em cima, fichas rolando por dentro e "Pronto" sempre à vista.
  const longa = todas.length > 7
  const [busca, setBusca] = useState('')
  const q = longa ? busca.trim().toLowerCase() : ''
  const visiveis = q ? todas.filter((o) => `${o.rotulo} ${o.detalhe ?? ''}`.toLowerCase().includes(q)) : todas
  const alternar = (v: string) => setMarcados((xs) => (xs.includes(v) ? xs.filter((x) => x !== v) : [...xs, v]))
  // Na lista curta, o foco abre no "Pronto": numa ficha, Enter mudaria a escolha em vez de confirmar. Na longa, abre na busca; no
  // toque, também no "Pronto", porque o teclado cobriria a lista.
  const toque = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  const pronto = (
    <Button size="sm" className="shrink-0 rounded-full" autoFocus={!longa || toque} data-foco={!longa || toque || undefined} onClick={() => aplicar(marcados, true)}>
      Pronto{marcados.length ? ` (${marcados.length})` : ''}
    </Button>
  )
  return (
    <div className="flex flex-col gap-2">
      {/* Na lista longa, "Pronto" vem antes das fichas: à vista e a um Tab, com o teclado aberto ou não. */}
      {longa && (
        <div className="flex shrink-0 items-center gap-2">
          <label className="bg-raised shadow-contorno flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 pointer-coarse:h-11">
            <MagnifyingGlassIcon className="text-muted-foreground size-4 shrink-0" aria-hidden />
            <input aria-label={`Buscar ${rotulo.toLowerCase()}`} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
          </label>
          {pronto}
        </div>
      )}
      <EstadoDasOpcoes estado={c}>
        {/* Até 7 opções também têm teto: com nomes longos, o "Pronto" continua à vista embaixo. */}
        <AreaRolagem className={longa ? 'max-h-[min(12rem,25dvh)]' : 'max-h-[min(17rem,40dvh)]'}>
          <div role="group" aria-label={rotulo} className="flex flex-wrap gap-1.5 p-1">
            {visiveis.map((o) => {
              const sim = marcados.includes(o.valor)
              return (
                <button key={o.valor} type="button" aria-pressed={sim} onClick={() => alternar(o.valor)} className={cn('flex min-h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1 text-left text-sm transition-colors pointer-coarse:min-h-11', sim ? 'bg-foreground text-background' : 'bg-sunken hover:bg-raised shadow-contorno')}>
                  {o.icone ? <o.icone className="size-4 shrink-0" aria-hidden /> : null}
                  {/* Quebra em vez de cortar: a ficha pode terminar num valor em reais. */}
                  <span className="min-w-0 break-words">{o.rotulo}</span>
                </button>
              )
            })}
            {!visiveis.length && <p className="text-muted-foreground px-1 py-1 text-sm">{q ? `Nada com “${busca}”.` : 'Nada para escolher ainda.'}</p>}
          </div>
        </AreaRolagem>
      </EstadoDasOpcoes>
      {c.outra !== false && (
        <OutraCoisa
          rotulo={rotulo}
          onCriar={(t) => {
            setExtras((xs) => [...xs, { valor: t, rotulo: t }])
            setMarcados((xs) => [...xs, t])
          }}
        />
      )}
      {!longa && <div className="flex justify-end">{pronto}</div>}
    </div>
  )
}

/** Intervalo: dois polos (de, até), sempre de < até. */
function SeletorIntervalo({ config, valor, rotulo, aplicar }: PropsSeletor) {
  const c = config as Extract<ConfigValor, { tipo: 'intervalo' }>
  const [par, setPar] = useState<[number, number]>(Array.isArray(valor) && typeof valor[0] === 'number' ? (valor as [number, number]) : [c.min, c.max])
  const id = useId()
  const polo = (i: 0 | 1, v: number) => setPar((p) => (i === 0 ? [Math.min(v, p[1]), p[1]] : [p[0], Math.max(v, p[0])]))
  return (
    <div className="flex flex-col gap-3 p-1">
      <p className="text-center font-medium tabular-nums" aria-live="polite">
        {par[0]}–{par[1]}
        {unidadeDe(par[1], c.unidade)}
      </p>
      {(['de', 'até'] as const).map((r, i) => (
        <label key={r} htmlFor={`${id}-${i}`} className="flex items-center gap-3 text-sm">
          <span className="text-muted-foreground w-8 shrink-0">{r}</span>
          <input id={`${id}-${i}`} type="range" aria-label={`${rotulo}: ${r}`} min={c.min} max={c.max} step={c.passo ?? 1} value={par[i]} onChange={(e) => polo(i as 0 | 1, Number(e.target.value))} className="accent-foreground h-6 min-w-0 flex-1 cursor-pointer pointer-coarse:h-11" />
          <output className="w-10 shrink-0 text-right tabular-nums">{par[i]}</output>
        </label>
      ))}
      <div className="flex justify-end">
        <Button size="sm" className="rounded-full" onClick={() => aplicar(par, true)}>
          Aplicar
        </Button>
      </div>
    </div>
  )
}

/** A faixa do campo pelo que a configuração já diz: a unidade dá o tipo, e o tipo dá o mínimo e o máximo que faltam. */
const faixaDe = (c: Extract<ConfigValor, { tipo: 'numero' | 'dinheiro' }>): FaixaNumero => {
  const { min, max } = c
  if (c.tipo === 'dinheiro') return { tipo: 'dinheiro', min, max }
  const u = Array.isArray(c.unidade) ? c.unidade[0] : c.unidade
  const tipo = u === '%' ? 'porcento' : u === 'h' ? 'horas' : u === 'min' ? 'minutos' : u === 'dia' ? 'dias' : 'quantidade'
  return { tipo, min, max, ...(c.passo && !Number.isInteger(c.passo) ? { fracao: true } : {}) }
}

/** Número e dinheiro: campo com passos; Enter aplica. */
function SeletorNumero({ config, valor, rotulo, aplicar }: PropsSeletor) {
  const c = config as Extract<ConfigValor, { tipo: 'numero' | 'dinheiro' }>
  const dinheiro = c.tipo === 'dinheiro'
  const passo = c.tipo === 'numero' ? (c.passo ?? 1) : 1
  const fmt = (n: number) => (dinheiro ? decimal(n, 2) : paraCampo(n))
  const [texto, setTexto] = useState(typeof valor === 'number' ? fmt(valor) : '')
  const [erro, setErro] = useState<string | null>(null)
  const confirmar = () => {
    // Sem mexer, volta o que estava: um valor antigo fora da faixa não impede a pessoa de fechar.
    if (typeof valor === 'number' && texto === fmt(valor)) return aplicar(valor, true)
    const lido = conferirNumero(texto, faixaDe(c), rotulo)
    if (lido.valor === null) return setErro(lido.erro ?? 'Escreva um número')
    aplicar(lido.valor, true)
  }
  const somar = (d: number) => {
    const n = texto.trim() ? lerNumero(texto) : 0
    if (Number.isNaN(n)) return confirmar()
    setErro(null)
    setTexto(fmt(n + d))
  }
  return (
    <form
      className="flex flex-col gap-2 p-1"
      onSubmit={(e) => {
        // O seletor vive num portal, mas o submit sobe pela árvore do React: sem isto, fecharia a gaveta em volta.
        e.preventDefault()
        e.stopPropagation()
        confirmar()
      }}
    >
      <div className="flex items-center gap-1.5">
        {!dinheiro && (
          <Button type="button" size="icon-sm" variant="outline" className="rounded-full" aria-label={`Menos ${passo}`} onClick={() => somar(-passo)}>
            <MinusIcon />
          </Button>
        )}
        <label className="bg-raised shadow-contorno flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2.5 pointer-coarse:h-11">
          {dinheiro && <span className="text-muted-foreground text-sm">R$</span>}
          <input autoFocus data-foco inputMode="decimal" aria-label={rotulo} aria-invalid={!!erro} value={texto} onChange={(e) => (setTexto(e.target.value), setErro(null))} className="min-w-0 flex-1 bg-transparent text-right text-sm tabular-nums outline-none" />
          {c.tipo === 'numero' && c.unidade && <span className="text-muted-foreground text-sm">{unidadeDe(lerNumero(texto) || 0, c.unidade).trim()}</span>}
        </label>
        {!dinheiro && (
          <Button type="button" size="icon-sm" variant="outline" className="rounded-full" aria-label={`Mais ${passo}`} onClick={() => somar(passo)}>
            <PlusIcon />
          </Button>
        )}
      </div>
      {erro && (
        <p role="alert" className="text-destructive-text text-xs">
          {erro}
        </p>
      )}
      <div className="flex items-center justify-end gap-1">
        {c.limpar && (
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

const meses = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/** Data: campo de data e atalhos. Competência: os 12 meses do ano, com o ano ao lado. */
function SeletorData({ config, valor, rotulo, aplicar }: PropsSeletor) {
  // "Hoje" é o da demonstração, como nas telas: o relógio da máquina não muda os atalhos nem o mês padrão.
  const hoje = new Date(`${HOJE_TS}T12:00:00`)
  const iso = isoLocal
  const limpar = config.tipo === 'data' || config.tipo === 'competencia' ? config.limpar : undefined
  if (config.tipo === 'competencia') {
    const atual = typeof valor === 'string' && /^\d{2}\/\d{4}$/.test(valor) ? valor : `${String(hoje.getMonth() + 1).padStart(2, '0')}/${hoje.getFullYear()}`
    return <SeletorCompetencia atual={atual} marcada={!!valor} rotulo={rotulo} aplicar={aplicar} limpar={valor ? limpar : undefined} />
  }
  const somar = (dias: number) => {
    const d = new Date(hoje)
    d.setDate(d.getDate() + dias)
    return iso(d)
  }
  const fimDoMes = iso(new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0))
  return (
    <div className="flex flex-col gap-2 p-1">
      {/* Ano com quatro dígitos: enquanto a pessoa digita 2-0-2-6, o navegador já entrega 0002, 0020 e 0202. Enter confirma e fecha. */}
      <input type="date" autoFocus data-foco aria-label={rotulo} min="1900-01-01" max="2999-12-31" defaultValue={typeof valor === 'string' ? valor.slice(0, 10) : ''} onChange={(e) => e.target.value >= '1900' && aplicar(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.value >= '1900' && (e.preventDefault(), aplicar(e.currentTarget.value, true))} className="bg-raised shadow-contorno h-9 rounded-md px-2.5 text-sm outline-none pointer-coarse:h-11" />
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ['Hoje', iso(hoje)],
            ['Amanhã', somar(1)],
            ['Em uma semana', somar(7)],
            ['Fim do mês', fimDoMes],
          ] as const
        ).map(([r, v]) => (
          <button key={r} type="button" onClick={() => aplicar(v, true)} className="bg-sunken hover:bg-raised shadow-contorno h-8 cursor-pointer rounded-full px-3 text-sm pointer-coarse:h-11">
            {r}
          </button>
        ))}
      </div>
      {limpar && valor && <BotaoLimpar onLimpar={() => aplicar('', true)}>{limpar}</BotaoLimpar>}
    </div>
  )
}

function SeletorCompetencia({ atual, marcada, rotulo, aplicar, limpar }: { atual: string; marcada: boolean; rotulo: string; aplicar: PropsSeletor['aplicar']; limpar?: string }) {
  const [ano, setAno] = useState(Number(atual.slice(3)))
  const mesAtual = atual.slice(0, 2)
  const anoAtual = Number(atual.slice(3))
  return (
    <div className="flex flex-col gap-2 p-1">
      <div className="flex items-center justify-between">
        <Button size="icon-sm" variant="ghost" className="rounded-full" aria-label="Ano anterior" onClick={() => setAno((a) => a - 1)}>
          <CaretLeftIcon />
        </Button>
        <span className="font-medium tabular-nums" aria-live="polite">
          {ano}
        </span>
        <Button size="icon-sm" variant="ghost" className="rounded-full" aria-label="Próximo ano" onClick={() => setAno((a) => a + 1)}>
          <CaretRightIcon />
        </Button>
      </div>
      <div role="listbox" aria-label={rotulo} onKeyDown={(e) => moverNaGrade(e, 4)} className="grid grid-cols-4 gap-1">
        {meses.map((m, i) => {
          const mm = String(i + 1).padStart(2, '0')
          const daVez = mm === mesAtual && ano === anoAtual
          const sim = daVez && marcada
          return (
            <button key={m} type="button" role="option" aria-selected={sim} autoFocus={daVez} data-foco={daVez || undefined} onClick={() => aplicar(`${mm}/${ano}`, true)} className={cn('h-9 cursor-pointer rounded-md text-sm capitalize pointer-coarse:h-11', sim ? 'bg-foreground text-background font-medium' : 'hover:bg-accent')}>
              {m}
            </button>
          )
        })}
      </div>
      {limpar && <BotaoLimpar onLimpar={() => aplicar('', true)}>{limpar}</BotaoLimpar>}
    </div>
  )
}

/** Texto curto (ou várias linhas): Enter aplica (Ctrl+Enter no de várias linhas). */
function SeletorTexto({ config, valor, rotulo, aplicar }: PropsSeletor) {
  const c = config as Extract<ConfigValor, { tipo: 'texto' }>
  const [texto, setTexto] = useState(typeof valor === 'string' ? valor : '')
  const [erro, setErro] = useState<string | null>(null)
  const confirmar = () => {
    const e = c.validar?.(texto) ?? null
    if (e) return setErro(e)
    aplicar(texto, true)
  }
  const classe = 'bg-raised shadow-contorno w-full rounded-md px-2.5 py-2 text-sm outline-none'
  return (
    <form
      className="flex flex-col gap-2 p-1"
      onSubmit={(e) => {
        // O seletor vive num portal, mas o submit sobe pela árvore do React: sem isto, fecharia a gaveta em volta.
        e.preventDefault()
        e.stopPropagation()
        confirmar()
      }}
    >
      {c.multilinha ? (
        <textarea autoFocus data-foco rows={4} aria-label={rotulo} aria-invalid={!!erro} value={texto} placeholder={c.placeholder} onChange={(e) => (setTexto(e.target.value), setErro(null))} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && confirmar()} className={cn(classe, 'resize-none')} />
      ) : (
        <input autoFocus data-foco aria-label={rotulo} aria-invalid={!!erro} value={texto} placeholder={c.placeholder} onChange={(e) => (setTexto(e.target.value), setErro(null))} className={cn(classe, 'h-9 pointer-coarse:h-11')} />
      )}
      {erro && (
        <p role="alert" className="text-destructive-text text-xs">
          {erro}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" size="sm" className="rounded-full">
          Aplicar
        </Button>
      </div>
    </form>
  )
}

/** Plano de dois eixos (tom: curto ↔ longo, brincalhão ↔ emotivo), com prévia. Setas movem o ponto. */
function SeletorPlano({ config, valor, rotulo, aplicar }: PropsSeletor) {
  const c = config as Extract<ConfigValor, { tipo: 'plano' }>
  const [p, setP] = useState<PontoPlano>(valor && typeof valor === 'object' && 'x' in valor ? (valor as PontoPlano) : { x: 0.5, y: 0.5 })
  const area = useRef<HTMLDivElement>(null)
  const limitar = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 20) / 20
  const doPonteiro = (e: PointerEvent) => {
    const r = area.current!.getBoundingClientRect()
    setP({ x: limitar((e.clientX - r.left) / r.width), y: limitar(1 - (e.clientY - r.top) / r.height) })
  }
  const teclas = (e: KeyboardEvent) => {
    const d = e.shiftKey ? 0.2 : 0.05
    const mudar: Record<string, Partial<PontoPlano>> = { ArrowLeft: { x: p.x - d }, ArrowRight: { x: p.x + d }, ArrowUp: { y: p.y + d }, ArrowDown: { y: p.y - d } }
    if (!mudar[e.key]) return
    e.preventDefault()
    setP((q) => ({ x: limitar(mudar[e.key].x ?? q.x), y: limitar(mudar[e.key].y ?? q.y) }))
  }
  const previa = useMemo(() => c.previa?.(p), [c, p])
  return (
    <div className="flex flex-col gap-2 p-1">
      <div className="text-muted-foreground grid grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)_auto] items-center gap-1 text-xs">
        <span />
        <span className="text-center">{c.eixoY[1]}</span>
        <span />
        <span className="max-w-16 text-right">{c.eixoX[0]}</span>
        <div
          ref={area}
          role="slider"
          tabIndex={0}
          aria-label={rotulo}
          aria-valuetext={`${porcento(Math.round(p.x * 100))} ${c.eixoX[1]}, ${porcento(Math.round(p.y * 100))} ${c.eixoY[1]}`}
          onKeyDown={teclas}
          onPointerDown={(e) => {
            ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
            doPonteiro(e)
          }}
          onPointerMove={(e) => e.buttons && doPonteiro(e)}
          className="bg-sunken shadow-contorno focus-visible:ring-ring/40 relative aspect-square w-full cursor-crosshair touch-none rounded-lg outline-none focus-visible:ring-[3px]"
        >
          <span className="bg-border absolute inset-x-0 top-1/2 h-px" aria-hidden />
          <span className="bg-border absolute inset-y-0 left-1/2 w-px" aria-hidden />
          <span className="bg-foreground shadow-pilula absolute size-4 -translate-x-1/2 translate-y-1/2 rounded-full" style={{ left: `${p.x * 100}%`, bottom: `${p.y * 100}%` }} aria-hidden />
        </div>
        <span className="max-w-16">{c.eixoX[1]}</span>
        <span />
        <span className="text-center">{c.eixoY[0]}</span>
        <span />
      </div>
      {previa && <div className="bg-raised rounded-md p-2 text-sm">{previa}</div>}
      <div className="flex justify-end">
        <Button size="sm" className="rounded-full" onClick={() => aplicar(p, true)}>
          Aplicar
        </Button>
      </div>
    </div>
  )
}

/** O seletor de cada tipo. */
export function Seletor(props: PropsSeletor) {
  switch (props.config.tipo) {
    case 'escolha':
    case 'entidade':
      return <SeletorLista {...props} />
    case 'multipla':
      return <SeletorMultipla {...props} />
    case 'intervalo':
      return <SeletorIntervalo {...props} />
    case 'numero':
    case 'dinheiro':
      return <SeletorNumero {...props} />
    case 'data':
    case 'competencia':
      return <SeletorData {...props} />
    case 'hora':
      return <SeletorHora {...props} />
    case 'cor':
      return <SeletorCor {...props} />
    case 'texto':
      return <SeletorTexto {...props} />
    case 'plano':
      return <SeletorPlano {...props} />
  }
}

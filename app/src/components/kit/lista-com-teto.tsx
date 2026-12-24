import { Children, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { classeSoLeitura, travarLeitura, useSoLeitura } from '@/components/compostos/edite-no-computador'
import { useTamanhoWidget, useTituloWidget } from '@/components/widgets/widget'
import type { TamanhoWidget } from '@/components/widgets/tipos'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

/**
 * Contrato de transbordo das listas dos widgets (PADRAO_DE_INTERFACE.md, 3):
 *   - mostra até o teto do tamanho (P 3, M 5, G 8, L 5, XL 12 itens), dentro do
 *     corpo do widget, que rola com o esmaecido quando passa da altura;
 *   - além do teto, "Ver todos (N)" abre a lista completa numa gaveta;
 *   - na gaveta, acima de 150 itens, só a janela visível é desenhada (virtualização);
 *   - com 0, o estado vazio com a próxima ação.
 * Nada cresce sem limite nem corta seco.
 */
export const TETO_ITENS: Record<TamanhoWidget, number> = { P: 3, M: 5, G: 8, L: 5, XL: 12 }

export function ListaComTeto<T>({
  itens,
  render,
  chave,
  titulo,
  descricao,
  vazio,
  teto,
  className,
  classeLista = 'divide-border/70 flex flex-col divide-y',
}: {
  itens: T[]
  render: (item: T, i: number) => ReactNode
  chave: (item: T, i: number) => string
  /** Título da gaveta da lista completa (o do widget). */
  titulo: string
  descricao?: string
  /** Estado vazio (EstadoVazio compacto com a próxima ação). */
  vazio: ReactNode
  /** Teto próprio; sem ele, o do tamanho do widget. */
  teto?: number
  className?: string
  classeLista?: string
}) {
  const tamanho = useTamanhoWidget()
  const soLeitura = useSoLeitura()
  const limite = teto ?? TETO_ITENS[tamanho] ?? 8
  const [aberta, setAberta] = useState(false)
  if (!itens.length) return <>{vazio}</>
  const mostrados = itens.slice(0, limite)
  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <ul className={classeLista} data-total={itens.length}>
        {mostrados.map((it, i) => (
          <li key={chave(it, i)} className="min-w-0">
            {render(it, i)}
          </li>
        ))}
      </ul>
      {itens.length > limite && (
        <Button variant="ghost" size="sm" className="self-start rounded-full" data-leitura-livre onClick={() => setAberta(true)}>
          Ver todos ({itens.length.toLocaleString('pt-BR')})
        </Button>
      )}
      {aberta && (
        <Sheet open onOpenChange={(v) => !v && setAberta(false)}>
          <SheetContent className="gap-0 sm:max-w-xl">
            <SheetHeader>
              <SheetTitle>
                {/* plural: o total vem depois do título, e a descrição embaixo é outra frase */}
                {titulo} · {itens.length.toLocaleString('pt-BR')}
              </SheetTitle>
              {descricao && <SheetDescription>{descricao}</SheetDescription>}
            </SheetHeader>
            <div ref={soLeitura ? travarLeitura : undefined} className={cn('contents', soLeitura && classeSoLeitura)}>
              <ListaVirtual itens={itens} render={render} chave={chave} classeLista={classeLista} />
            </div>
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}

/**
 * O mesmo contrato para uma lista já montada (filhos `<li>`): até o teto do
 * tamanho; além dele, "Ver todos (N)" abre todos numa gaveta com o título do widget.
 */
export function TetoDeFilhos({ children, vazio, teto, classeLista = 'divide-border/70 flex flex-col divide-y', descricao, titulo: tituloProprio }: { /** Título da gaveta; sem ele, o do widget. */ titulo?: string; children: ReactNode; vazio: ReactNode; teto?: number; classeLista?: string; descricao?: string }) {
  const tamanho = useTamanhoWidget()
  const doWidget = useTituloWidget()
  const titulo = tituloProprio ?? doWidget
  const soLeitura = useSoLeitura()
  const [aberta, setAberta] = useState(false)
  const itens = Children.toArray(children)
  const limite = teto ?? TETO_ITENS[tamanho] ?? 8
  if (!itens.length) return <>{vazio}</>
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul className={classeLista} data-total={itens.length}>
        {itens.slice(0, limite)}
      </ul>
      {itens.length > limite && (
        <Button variant="ghost" size="sm" className="self-start rounded-full" data-leitura-livre onClick={() => setAberta(true)}>
          Ver todos ({itens.length.toLocaleString('pt-BR')})
        </Button>
      )}
      {aberta && (
        <Sheet open onOpenChange={(v) => !v && setAberta(false)}>
          <SheetContent className="gap-0 sm:max-w-xl">
            <SheetHeader>
              <SheetTitle>
                {/* plural: o total vem depois do título, e a descrição embaixo é outra frase */}
                {titulo || 'Todos'} · {itens.length.toLocaleString('pt-BR')}
              </SheetTitle>
              {descricao && <SheetDescription>{descricao}</SheetDescription>}
            </SheetHeader>
            <div ref={soLeitura ? travarLeitura : undefined} className={cn('contents', soLeitura && classeSoLeitura)}>
              <ListaVirtual itens={itens} render={(x) => x} chave={(_, i) => String(i)} classeLista={classeLista} filhosProntos />
            </div>
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}

/**
 * Lista que só desenha a janela visível quando passa de 150 itens. Mede as linhas
 * desenhadas: a altura média e quantas colunas a grade tem (a lista em grade anda
 * de linha inteira em linha inteira, senão metade ficaria em branco ao rolar).
 */
export function ListaVirtual<T>({ itens, render, chave, classeLista, acima = 150, filhosProntos }: { itens: T[]; render: (item: T, i: number) => ReactNode; chave: (item: T, i: number) => string; classeLista?: string; acima?: number; /** Os itens já são `<li>` montados. */ filhosProntos?: boolean }) {
  const area = useRef<HTMLElement | null>(null)
  const lista = useRef<HTMLUListElement | null>(null)
  const [janela, setJanela] = useState({ ini: 0, fim: Math.min(itens.length, 60), altura: 56, colunas: 1 })
  const virtual = itens.length > acima
  useLayoutEffect(() => {
    const el = area.current
    const ul = lista.current
    if (!el || !ul || !virtual) return
    const medir = () => {
      const lis = [...ul.children] as HTMLElement[]
      if (!lis.length || !el.clientHeight) return
      const topo = lis[0].offsetTop
      const colunas = Math.max(1, lis.filter((l) => l.offsetTop === topo).length)
      const linhas = Math.ceil(lis.length / colunas)
      const altura = Math.max(24, ul.offsetHeight / linhas)
      const ini = Math.min(itens.length - 1, Math.max(0, Math.floor(el.scrollTop / altura) - 10) * colunas)
      const inicio = ini - (ini % colunas)
      const fim = Math.min(itens.length, inicio + (Math.ceil(el.clientHeight / altura) + 20) * colunas)
      setJanela((j) => (j.ini === inicio && j.fim === fim && j.colunas === colunas && Math.abs(j.altura - altura) < 1 ? j : { ini: inicio, fim, altura, colunas }))
    }
    medir()
    el.addEventListener('scroll', medir, { passive: true })
    const observador = new ResizeObserver(medir)
    observador.observe(el)
    return () => {
      el.removeEventListener('scroll', medir)
      observador.disconnect()
    }
  }, [virtual, itens.length])
  const ini = virtual ? janela.ini : 0
  const fim = virtual ? janela.fim : itens.length
  return (
    <AreaRolagem ref={area} className="flex-1 p-4 pe-aviso">
      {virtual && <div aria-hidden style={{ height: (ini / janela.colunas) * janela.altura }} />}
      <ul ref={lista} className={classeLista} aria-rowcount={itens.length}>
        {itens.slice(ini, fim).map((it, k) =>
          filhosProntos ? (
            render(it, ini + k)
          ) : (
            <li key={chave(it, ini + k)} data-indice={ini + k} className="min-w-0">
              {render(it, ini + k)}
            </li>
          ),
        )}
      </ul>
      {virtual && <div aria-hidden style={{ height: Math.ceil((itens.length - fim) / janela.colunas) * janela.altura }} />}
    </AreaRolagem>
  )
}

import { CaretDownIcon, CheckIcon } from '@phosphor-icons/react'
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { TextoLinha } from '@/components/compostos/texto-linha'
import { conferirNumero, paraCampo, type FaixaNumero } from '@/lib/numeros'
import { semQuebrarCodigo } from '@/lib/siglas'
import { cn } from '@/lib/utils'
import { Button } from './button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './sheet'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { useDesvioCampo } from '@/lib/desvio-campo'

/**
 * Os campos de número com erro dentro de um formulário: enquanto houver um, a ação principal espera. Assim ninguém salva um
 * número diferente do que está escrito na tela.
 */
const NumerosComErro = createContext<((id: string, erro: boolean) => void) | null>(null)
export function useNumerosComErro() {
  const [ids, setIds] = useState<string[]>([])
  const [registrar] = useState(() => (id: string, erro: boolean) => setIds((xs) => (xs.includes(id) === erro ? xs : erro ? [...xs, id] : xs.filter((x) => x !== id))))
  return { comErro: ids.length > 0, registrar }
}
export const ProvedorDeNumeros = NumerosComErro.Provider

/**
 * Kit de formulário do sistema: a gaveta de cadastro e edição e os campos.
 * Todo cadastro (modelo, etiqueta, horário, lead, régua…) usa estas peças, para
 * que criar e editar tenha sempre a mesma cara: gaveta à direita, campos com
 * rótulo e ajuda, rodapé fixo com Cancelar e a ação principal.
 */
export function GavetaFormulario({
  aberta,
  onFechar,
  titulo,
  descricao,
  children,
  acao,
  onAcao,
  acaoDesabilitada,
  secundaria,
  largura = 'md',
}: {
  aberta: boolean
  onFechar: () => void
  titulo: string
  descricao?: string
  children: ReactNode
  /** Rótulo da ação principal ("Salvar", "Enviar à Meta"). */
  acao: string
  onAcao: () => void
  acaoDesabilitada?: boolean
  /** Ação à esquerda do rodapé (ex.: "Excluir", "Arquivar"). */
  secundaria?: ReactNode
  largura?: 'md' | 'lg'
}) {
  const refRodape = useDesvioCampo<HTMLElement>()
  const { comErro, registrar } = useNumerosComErro()
  const parada = acaoDesabilitada || comErro
  return (
    <Sheet open={aberta} onOpenChange={(v) => !v && onFechar()}>
      {/* Abre com o foco na gaveta, não no primeiro campo (senão o valor aparece todo selecionado). */}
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
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault()
            if (!parada) onAcao()
          }}
        >
          <AreaRolagem className="pe-aviso flex flex-1 flex-col gap-5 p-4">
            <ProvedorDeNumeros value={registrar}>{children}</ProvedorDeNumeros>
          </AreaRolagem>
          {/* O rodapé empurra os avisos e o botão Chat para cima (--desvio-campo): nada cobre a ação principal. */}
          <footer ref={refRodape} className="flex items-center gap-2 border-t p-3">
            {secundaria}
            <Button type="button" variant="ghost" className="ml-auto rounded-full" onClick={onFechar}>
              Cancelar
            </Button>
            <Button type="submit" className="rounded-full" disabled={parada}>
              {acao}
            </Button>
          </footer>
        </form>
      </SheetContent>
    </Sheet>
  )
}

/** Um campo: rótulo, controle e ajuda (ou erro). */
export function Campo({ rotulo, ajuda, erro, children, className }: { rotulo: string; ajuda?: ReactNode; erro?: string; children: (id: string) => ReactNode; className?: string }) {
  const id = useId()
  return (
    <div className={cn('flex flex-col gap-1.5 has-[[data-erro-campo]]:[&>p]:hidden', className)}>
      <label htmlFor={id} className="text-sm font-medium">
        {semQuebrarCodigo(rotulo)}
      </label>
      {children(id)}
      {erro ? <p className="text-destructive-text text-xs">{semQuebrarCodigo(erro)}</p> : ajuda ? <p className="text-muted-foreground text-xs">{semQuebrarCodigo(ajuda)}</p> : null}
    </div>
  )
}

const baseControle = 'bg-raised shadow-contorno placeholder:text-muted-foreground w-full rounded-md px-3 text-sm outline-none focus-visible:ring-ring/40 focus-visible:ring-[3px] disabled:opacity-50'

export function CampoTexto({
  id,
  valor,
  onMudar,
  placeholder,
  tipo = 'text',
  mono,
  className,
  ...resto
}: {
  id?: string
  valor: string
  onMudar: (v: string) => void
  placeholder?: string
  tipo?: string
  mono?: boolean
  className?: string
  min?: number
  max?: number
  'aria-label'?: string
  disabled?: boolean
  readOnly?: boolean
}) {
  return <input id={id} type={tipo} value={valor} onChange={(e) => onMudar(e.target.value)} placeholder={placeholder} className={cn(baseControle, 'h-10', mono && 'font-mono', className)} {...resto} />
}

/**
 * O campo de número do sistema (nada de `type="number"`, que lê "2.300" como 2,3): texto com teclado decimal, lido por
 * `conferirNumero`. Num formulário entrega (`onMudar`) o número lido, ou `null` quando está vazio ou não vale; nunca zero nem o valor
 * de antes no lugar. Onde o próprio campo grava (`onGravar`), espera a pessoa confirmar: nunca grava um pedaço do que ela digita.
 * Cada campo diz o que é (`tipo`) e, quando a faixa do tipo é larga demais, `min` e `max`.
 */
export function CampoNumero({
  id,
  valor,
  onMudar,
  onGravar,
  nome,
  className,
  placeholder,
  disabled,
  opcional,
  solto,
  'aria-label': rotulo,
  ...faixa
}: FaixaNumero & {
  id?: string
  valor: number | null
  /** Como a frase do erro chama o campo ("Juros"). */
  nome?: string
  className?: string
  placeholder?: string
  disabled?: boolean
  /** Vazio também vale (sem limite, sem valor). Sem isto, apagar o que havia segura a ação principal da gaveta. */
  opcional?: boolean
  /** Dentro de uma linha estreita (grade ou flex que quebra): a frase do erro ocupa a linha inteira de baixo. */
  solto?: boolean
  'aria-label'?: string
} & (
    | {
        /** Num formulário com botão de salvar: a cada tecla, o número lido ou `null`. O segundo argumento é o porquê do `null`. */
        onMudar: (v: number | null, erro?: string) => void
        onGravar?: never
      }
    | {
        /** Sem botão de salvar: só ao sair do campo ou no Enter, e só se o texto inteiro vale. Enquanto não vale, fica o que estava gravado. */
        onGravar: (v: number) => void
        onMudar?: never
      }
  )) {
  const proprio = useId()
  const [texto, setTexto] = useState(() => paraCampo(valor))
  const [saiu, setSaiu] = useState(false)
  const [mexeu, setMexeu] = useState(false)
  const entregue = useRef(valor)
  // O valor mudou por fora (um padrão escolhido, o desfazer): o campo mostra o novo. O que a pessoa digita não volta reescrito.
  useEffect(() => {
    if (valor === entregue.current) return
    entregue.current = valor
    setTexto(paraCampo(valor))
    setMexeu(false)
  }, [valor])
  const lido = conferirNumero(texto, faixa, nome ?? rotulo ?? 'Este valor')
  // O número que já estava guardado não vira erro só porque a tela abriu.
  const falta = mexeu && !texto.trim() && !opcional
  const erro = falta ? 'Escreva um número.' : lido.valor === null && texto !== paraCampo(entregue.current) ? lido.erro : undefined
  // Quem ainda está digitando passa pelo vazio, pela vírgula solta ("2,") e por abaixo do mínimo ("1" a caminho de "15"): essas frases esperam a saída do campo.
  const esperar = falta || /^(?:R\$|[-−\s])*$|[.,]$/.test(texto) || (lido.valor === null && lido.fora === 'min')
  const mostrar = erro && (saiu || !esperar) ? erro : undefined
  const registrar = useContext(NumerosComErro)
  useEffect(() => {
    registrar?.(proprio, !!erro)
    return () => registrar?.(proprio, false)
  }, [registrar, proprio, erro])
  // Onde o campo grava ao sair, Escape cancela: volta o valor guardado, e sair depois não grava nada. Na captura da janela, para a
  // gaveta em volta não fechar junto; sem nada digitado, o Escape segue para ela.
  const campo = useRef<HTMLInputElement>(null)
  const aGravar = !!onGravar && texto !== paraCampo(valor)
  useEffect(() => {
    if (!aGravar) return
    const cancelar = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.activeElement !== campo.current) return
      e.stopPropagation()
      setTexto(paraCampo(valor))
      setMexeu(false)
      setSaiu(false)
    }
    window.addEventListener('keydown', cancelar, true)
    return () => window.removeEventListener('keydown', cancelar, true)
  }, [aGravar, valor])
  const confirmar = () => {
    setSaiu(true)
    if (!onGravar || lido.valor === null || lido.valor === valor || texto === paraCampo(valor)) return
    entregue.current = lido.valor
    onGravar(lido.valor)
  }
  return (
    <span className={solto ? 'contents' : 'flex min-w-0 flex-col gap-1'}>
      <input
        ref={campo}
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        data-numero={faixa.tipo}
        data-valor={valor ?? ''}
        data-grava={onGravar ? '' : undefined}
        aria-label={rotulo}
        aria-invalid={mostrar ? true : undefined}
        aria-describedby={mostrar ? `${proprio}-erro` : undefined}
        value={texto}
        placeholder={placeholder}
        disabled={disabled}
        onBlur={confirmar}
        onKeyDown={(e) => {
          if (!onGravar || e.key !== 'Enter') return
          e.preventDefault()
          confirmar()
        }}
        onChange={(e) => {
          const t = e.target.value
          setTexto(t)
          setSaiu(false)
          setMexeu(true)
          if (!onMudar) return
          const novo = conferirNumero(t, faixa)
          entregue.current = novo.valor
          onMudar(novo.valor, novo.erro)
        }}
        className={cn(baseControle, 'h-10 tabular-nums', className)}
      />
      {mostrar && (
        <span id={`${proprio}-erro`} data-erro-campo role="alert" className={cn('text-destructive-text text-xs', solto && 'order-last col-span-full basis-full')}>
          {semQuebrarCodigo(mostrar)}
        </span>
      )}
    </span>
  )
}

export function CampoArea({ id, valor, onMudar, placeholder, linhas = 4 }: { id?: string; valor: string; onMudar: (v: string) => void; placeholder?: string; linhas?: number }) {
  return <textarea id={id} value={valor} onChange={(e) => onMudar(e.target.value)} placeholder={placeholder} rows={linhas} className={cn(baseControle, 'resize-y py-2.5 leading-relaxed')} />
}

export function CampoEscolha<T extends string>({
  id,
  valor,
  onMudar,
  opcoes,
  rotulo,
}: {
  id?: string
  valor: T
  onMudar: (v: T) => void
  opcoes: { valor: T; rotulo: string }[]
  /** Rótulo acessível quando não há Campo em volta. */ rotulo?: string
}) {
  return (
    <span className="relative">
      <select id={id} aria-label={rotulo} title={opcoes.find((o) => o.valor === valor)?.rotulo} value={valor} onChange={(e) => onMudar(e.target.value as T)} className={cn(baseControle, 'h-10 cursor-pointer appearance-none truncate pr-9')}>
        {opcoes.map((o) => (
          <option key={o.valor} value={o.valor}>
            {o.rotulo}
          </option>
        ))}
      </select>
      <CaretDownIcon className="text-muted-foreground pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2" />
    </span>
  )
}

/** Escolha única em pílulas (poucas opções). */
export function Segmentado<T extends string>({ valor, onMudar, opcoes, rotulo }: { valor: T; onMudar: (v: T) => void; opcoes: { valor: T; rotulo: string; /** Por que esta opção não pode ser escolhida agora: ela fica apagada e diz o motivo. */ impedida?: string }[]; rotulo: string }) {
  return (
    <div role="radiogroup" aria-label={rotulo} className="bg-sunken flex w-fit flex-wrap rounded-lg p-0.5 text-xs">
      {opcoes.map((o) => (
        <button
          key={o.valor}
          type="button"
          role="radio"
          aria-checked={valor === o.valor}
          aria-disabled={o.impedida ? true : undefined}
          aria-description={o.impedida}
          title={o.impedida}
          onClick={() => !o.impedida && onMudar(o.valor)}
          className={cn('grid cursor-pointer rounded-full px-3 py-1.5', valor === o.valor ? 'bg-raised shadow-pilula' : 'text-muted-foreground hover:text-foreground', o.impedida && 'hover:text-muted-foreground cursor-not-allowed opacity-60')}
        >
          {/* Reserva a largura do negrito: escolher uma opção não empurra as outras. */}
          <span aria-hidden className="invisible col-start-1 row-start-1 font-medium">
            {o.rotulo}
          </span>
          <span className={cn('col-start-1 row-start-1 text-center', valor === o.valor && 'font-medium')}>{o.rotulo}</span>
        </button>
      ))}
    </div>
  )
}

/** Escolha múltipla em fichas (setores, dias da semana, números). */
export function Fichas<T extends string>({ valores, onMudar, opcoes, rotulo }: { valores: T[]; onMudar: (v: T[]) => void; opcoes: { valor: T; rotulo: string }[]; rotulo: string }) {
  return (
    <div role="group" aria-label={rotulo} className="flex flex-wrap gap-1.5">
      {opcoes.map((o) => {
        const ativo = valores.includes(o.valor)
        return (
          <button
            key={o.valor}
            type="button"
            aria-pressed={ativo}
            onClick={() => onMudar(ativo ? valores.filter((v) => v !== o.valor) : [...valores, o.valor])}
            className={cn(
              'flex cursor-pointer items-center gap-1 rounded-full border px-3 py-1 text-xs transition-colors',
              ativo ? 'border-foreground/30 bg-raised text-foreground font-medium' : 'text-muted-foreground border-border hover:text-foreground',
            )}
          >
            {ativo && <CheckIcon weight="bold" className="size-3" />}
            {o.rotulo}
          </button>
        )
      })}
    </div>
  )
}

/** Liga/desliga com rótulo e detalhe. */
export function Interruptor({ ligado, onMudar, rotulo, detalhe, desabilitado, ocultarRotulo }: { ligado: boolean; onMudar: (v: boolean) => void; rotulo: string; detalhe?: ReactNode; desabilitado?: boolean; ocultarRotulo?: boolean }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-3', desabilitado && 'cursor-not-allowed opacity-60')}>
      <span className={cn('min-w-0 flex-1', ocultarRotulo && 'sr-only')}>
        <span className="block text-sm">{semQuebrarCodigo(rotulo)}</span>
        {detalhe && <span className="text-muted-foreground block text-xs">{detalhe}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={ligado}
        aria-label={rotulo}
        disabled={desabilitado}
        onClick={() => onMudar(!ligado)}
        className={cn('relative h-6 w-10 shrink-0 cursor-pointer rounded-full transition-colors disabled:cursor-not-allowed', ligado ? 'bg-foreground' : 'bg-sunken shadow-contorno')}
      >
        {/* Desligado, a bolinha é do texto suave: aparece sobre o trilho no claro e no escuro (3:1, WCAG 1.4.11). */}
        <span className={cn('shadow-pilula absolute top-0.5 size-5 rounded-full transition-all', ligado ? 'bg-background left-[18px]' : 'bg-muted-foreground left-0.5')} />
      </button>
    </label>
  )
}

/** Cabeçalho de seção de configuração com o botão de adicionar. */
export function CabecalhoSecao({ titulo, descricao, acao }: { titulo: string; descricao?: string; acao?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end gap-2">
      <div className="min-w-0 grow basis-40">
        <h3 className="text-base font-medium">{titulo}</h3>
        {descricao && <p className="text-muted-foreground text-sm">{descricao}</p>}
      </div>
      {acao}
    </header>
  )
}

/** Passos de um fluxo em gaveta (conectar, importar, reajustar): barras com o nome de cada etapa. */
export function Passos({ passos, atual }: { passos: string[]; atual: number }) {
  return (
    <ol className="flex gap-1.5" aria-label="Passos">
      {passos.map((p, i) => (
        <li key={`${i}-${p}`} className="flex min-w-0 flex-1 flex-col gap-1" aria-current={i === atual ? 'step' : undefined}>
          <span className={cn('h-1.5 rounded-full', i < atual ? 'bg-success' : i === atual ? 'bg-foreground' : 'bg-sunken')} />
          <TextoLinha className={cn('text-xs', i === atual ? 'font-medium' : 'text-muted-foreground')}>{p}</TextoLinha>
        </li>
      ))}
    </ol>
  )
}

/** Texto que fica em negrito quando ativo sem mudar de largura (pílulas e abas não "pulam"). */
export function TextoFixo({ children, ativo }: { children: ReactNode; ativo: boolean }) {
  return (
    <span className="inline-grid">
      <span aria-hidden className="invisible col-start-1 row-start-1 font-medium">
        {children}
      </span>
      <span className={cn('col-start-1 row-start-1 text-center', ativo && 'font-medium')}>{children}</span>
    </span>
  )
}

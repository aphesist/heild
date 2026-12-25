import { ArrowLeftIcon, CopyIcon } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import { useLoja } from '@/ambiente/loja'
import { Button } from '@/components/ui/button'
import { Campo, CampoTexto, Interruptor } from '@/components/ui/formulario'
import { cn } from '@/lib/utils'
import { sortearCodigosRecuperacao } from '@/nucleo/repositorios/equipe'

/**
 * Verificação em duas etapas (01, 2.5): aplicativo autenticador (QR e chave
 * simulados) e códigos de recuperação mostrados uma vez. A mesma peça serve o
 * primeiro acesso, o convite, a entrada de quem ainda não configurou e
 * "Minha conta".
 *
 * Simulação: qualquer sequência de 6 números vale, menos 000000 (para mostrar o
 * código errado).
 */

export const codigoDoAppValido = (c: string) => /^\d{6}$/.test(c) && c !== '000000'
export const AJUDA_DEMONSTRACAO = 'Na demonstração, qualquer sequência de 6 números vale, menos 000000.'

/** Só os 6 números do aplicativo (aceita colar "123 456"). */
export const so6 = (v: string) => v.replace(/\D/g, '').slice(0, 6)

export async function copiar(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto)
    return true
  } catch {
    return false
  }
}

/** Sorteio estável a partir de um texto: o mesmo e-mail desenha sempre o mesmo QR simulado. */
function sementeDe(texto: string) {
  let s = 2166136261
  for (let i = 0; i < texto.length; i++) s = Math.imul(s ^ texto.charCodeAt(i), 16777619) >>> 0
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function chaveSimulada(texto: string) {
  const r = sementeDe(`chave:${texto}`)
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => BASE32[Math.floor(r() * 32)]).join('')).join(' ')
}

/** Desenho com a cara de um QR (três marcas de canto e módulos), sem nenhum dado dentro. */
export function QrSimulado({ semente, className }: { semente: string; className?: string }) {
  const n = 25
  const modulos = useMemo(() => {
    const r = sementeDe(semente)
    const canto = (x: number, y: number) => (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8)
    const l: string[] = []
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!canto(x, y) && r() < 0.47) l.push(`M${x} ${y}h1v1h-1z`)
    // plural: desenho do QR
    for (const [cx, cy] of [[0, 0], [n - 7, 0], [0, n - 7]]) l.push(`M${cx} ${cy}h7v7h-7zM${cx + 1} ${cy + 1}v5h5v-5zM${cx + 2} ${cy + 2}h3v3h-3z`)
    return l.join('')
  }, [semente])
  return (
    <svg viewBox={`-2 -2 ${n + 4} ${n + 4}`} role="img" aria-label="QR code do aplicativo autenticador (simulado)" className={cn('bg-raised shadow-contorno dark:bg-foreground size-36 shrink-0 rounded-md', className)} shapeRendering="crispEdges">
      {/* Sempre escuro sobre claro, também no modo escuro: é o que os leitores esperam. */}
      <path d={modulos} className="fill-foreground dark:fill-background" fillRule="evenodd" />
    </svg>
  )
}

/** Lista dos códigos de recuperação com "copiar todos". */
export function CodigosRecuperacao({ codigos }: { codigos: string[] }) {
  const loja = useLoja()
  return (
    <div className="bg-sunken/60 flex min-w-0 flex-col gap-2 rounded-lg p-3">
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-x-4 gap-y-1" data-codigos-recuperacao>
        {codigos.map((c, i) => (
          <li key={`${i}-${c}`} className="font-mono text-sm tabular-nums">
            {c}
          </li>
        ))}
      </ul>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="w-fit rounded-full"
        onClick={async () => ((await copiar(codigos.join('\n'))) ? loja.toast('Códigos copiados.') : loja.toastErro('Não deu para copiar. Selecione e copie à mão.'))}
      >
        <CopyIcon /> Copiar todos
      </Button>
    </div>
  )
}

/**
 * Configurar o aplicativo autenticador: QR, 6 números, códigos de recuperação.
 * `onPronto` recebe os códigos que a pessoa acabou de ver; quem chama grava.
 */
export function ConfigurarVerificacao({ conta, escritorio, motivo, rotuloFinal = 'Continuar', onPronto, onVoltar, inicioEm, codigosIniciais }: { conta: string; escritorio: string; motivo?: string; rotuloFinal?: string; onPronto: (codigos: string[]) => void | Promise<void>; onVoltar?: () => void; /** UI Lab: começa no passo dos códigos. */ inicioEm?: 'app' | 'codigos'; codigosIniciais?: string[] }) {
  const [etapa, setEtapa] = useState<'app' | 'codigos'>(inicioEm ?? 'app')
  const [digitos, setDigitos] = useState('')
  const [codigos] = useState(() => codigosIniciais ?? sortearCodigosRecuperacao())
  const [guardei, setGuardei] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const chave = chaveSimulada(conta)

  return (
    <form
      className="flex min-w-0 flex-col gap-4 text-sm"
      data-verificacao={etapa}
      onSubmit={async (e) => {
        e.preventDefault()
        // Aberto num modal por cima de outro formulário (Minha conta): o envio não sobe para ele.
        e.stopPropagation()
        setErro(null)
        if (etapa === 'app') {
          if (!/^\d{6}$/.test(digitos)) return setErro('Digite os 6 números do app autenticador.')
          if (!codigoDoAppValido(digitos)) return setErro('Código errado. Espere o próximo aparecer no aplicativo e digite de novo.')
          return setEtapa('codigos')
        }
        if (!guardei) return setErro('Confirme que guardou os códigos.')
        try {
          await onPronto(codigos)
        } catch (x) {
          setErro(x instanceof Error ? x.message : String(x))
        }
      }}
    >
      {motivo && <p className="text-muted-foreground text-pretty">{motivo}</p>}
      {etapa === 'app' ? (
        <>
          <p className="text-pretty">Abra o aplicativo autenticador no celular (Google Authenticator, Microsoft Authenticator, 1Password) e leia o código abaixo.</p>
          <div className="bg-sunken/60 flex min-w-0 flex-wrap items-center justify-center gap-4 rounded-lg p-4">
            <QrSimulado semente={conta} />
            <div className="flex min-w-0 grow basis-40 flex-col gap-1">
              <span className="text-muted-foreground text-xs">Sem câmera? Digite a chave no aplicativo:</span>
              <span className="font-mono text-sm break-words" data-chave-autenticador>
                {chave}
              </span>
              <span className="text-muted-foreground truncate text-xs" title={escritorio}>
                {escritorio}
              </span>
              <span className="text-muted-foreground truncate text-xs" title={conta}>
                {conta}
              </span>
            </div>
          </div>
          <Campo rotulo="Código do app" erro={erro ?? undefined} ajuda={AJUDA_DEMONSTRACAO}>
            {(id) => <CampoTexto id={id} valor={digitos} onMudar={(v) => setDigitos(so6(v))} mono placeholder="000000" />}
          </Campo>
        </>
      ) : (
        <>
          <p className="text-pretty">Guarde estes códigos de recuperação. Cada um entra uma vez no lugar do aplicativo, se você perder o celular. Eles não aparecem de novo.</p>
          <CodigosRecuperacao codigos={codigos} />
          <Interruptor ligado={guardei} onMudar={setGuardei} rotulo="Guardei os códigos" />
          {erro && (
            <p role="alert" className="text-destructive-text text-sm">
              {erro}
            </p>
          )}
        </>
      )}
      <div className="flex items-center gap-2">
        {(onVoltar || etapa === 'codigos') && (
          <Button type="button" variant="ghost" className="rounded-full" onClick={() => (etapa === 'codigos' ? setEtapa('app') : onVoltar?.())}>
            <ArrowLeftIcon /> Voltar
          </Button>
        )}
        <Button type="submit" className="ml-auto rounded-full">
          {etapa === 'app' ? 'Confirmar código' : rotuloFinal}
        </Button>
      </div>
    </form>
  )
}

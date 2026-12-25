import { ArrowCounterClockwiseIcon, ClockIcon, FlagCheckeredIcon, PaperPlaneRightIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { desfechoEmPalavras, iniciarFluxo, passarTempo, responderFluxo, type CtxFluxo, type ExecucaoFluxo, type FluxoAtendimento, type PassoFluxo } from './fluxo'
import { comMilhar } from '@/lib/plural'

interface Fala {
  de: 'cliente' | 'chatbot' | 'tempo'
  texto: string
}

/**
 * Teste do fluxo (04, A.4): a pessoa responde como o cliente e vê o que sai e
 * em que setor a conversa abre. Usa o rascunho e o mesmo motor da conversa de
 * verdade; nada é gravado nem enviado.
 */
export function SimuladorFluxo({ fluxo, ctx, bloqueado, className }: { fluxo: FluxoAtendimento; ctx: CtxFluxo; /** Com erro no fluxo, o teste avisa que o caminho pode parar. */ bloqueado?: boolean; className?: string }) {
  const [falas, setFalas] = useState<Fala[]>([])
  const [exec, setExec] = useState<ExecucaoFluxo | null>(null)
  const [texto, setTexto] = useState('')
  const [parado, setParado] = useState(0)
  const fim = useRef<HTMLDivElement>(null)
  // Mudou o fluxo, o teste recomeça: não dá para continuar de um bloco que mudou.
  const versao = JSON.stringify(fluxo)
  useEffect(() => {
    setFalas([])
    setExec(null)
    setParado(0)
  }, [versao])
  useEffect(() => {
    const area = fim.current?.parentElement
    area?.scrollTo?.({ top: area.scrollHeight })
  }, [falas.length])

  const receber = (antes: Fala[], p: PassoFluxo) => {
    setExec(p.execucao)
    setFalas([...antes, ...p.mensagens.map((t): Fala => ({ de: 'chatbot', texto: t }))])
  }
  const enviar = () => {
    const t = texto.trim()
    if (!t) return
    setTexto('')
    setParado(0)
    const com: Fala[] = [...falas, { de: 'cliente', texto: t }]
    receber(com, exec ? responderFluxo(fluxo, exec, t, ctx) : iniciarFluxo(fluxo, ctx))
  }
  const esperar = () => {
    if (!exec) return
    const minutos = exec.lembrete_enviado ? fluxo.tempos.expiracao : fluxo.tempos.lembrete
    const passou = minutos - parado
    setParado(minutos)
    receber([...falas, { de: 'tempo', texto: `${comMilhar(passou)} min sem resposta` }], passarTempo(exec, minutos, fluxo, ctx))
  }
  const acabou = !!exec?.resultado

  return (
    <section aria-label="Testar o fluxo" className={cn('bg-surface shadow-cartao rounded-cartao flex min-w-0 flex-col gap-3 p-4 sm:p-5', className)}>
      <header className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 grow basis-40">
          <h3 className="text-sm font-medium">Testar como cliente</h3>
          <p className="text-muted-foreground text-xs">Escreva como ele escreveria. Nada é gravado nem enviado.</p>
        </div>
        {falas.length > 0 && (
          <Button size="sm" variant="ghost" className="rounded-full" onClick={() => (setFalas([]), setExec(null), setParado(0))}>
            <ArrowCounterClockwiseIcon /> Recomeçar
          </Button>
        )}
      </header>
      <AreaRolagem as="div" className="bg-sunken flex max-h-96 min-h-56 flex-col gap-2 rounded-lg p-3" aria-live="polite">
        {falas.length === 0 && <p className="text-muted-foreground m-auto max-w-60 text-center text-xs text-pretty">{bloqueado ? 'O fluxo ainda tem acertos a fazer: o teste mostra até onde ele vai.' : 'Mande um “Oi” para começar.'}</p>}
        {falas.map((f, i) =>
          f.de === 'tempo' ? (
            <span key={i} className="text-muted-foreground self-center text-xs">
              {f.texto}
            </span>
          ) : (
            <p key={i} data-fala={f.de} className={cn('max-w-[88%] rounded-lg px-3 py-2 text-sm break-words whitespace-pre-wrap', f.de === 'cliente' ? 'bg-secondary text-secondary-foreground self-end rounded-tr-sm' : 'bg-raised shadow-contorno self-start rounded-tl-sm')}>
              {f.texto}
            </p>
          ),
        )}
        {acabou && exec && (
          <p role="status" data-desfecho={exec.resultado} className="text-foreground flex items-start gap-1.5 self-stretch border-t pt-2 text-xs">
            <FlagCheckeredIcon className="mt-px size-4 shrink-0" aria-hidden /> <span className="min-w-0">{desfechoEmPalavras(exec)}</span>
          </p>
        )}
        <div ref={fim} />
      </AreaRolagem>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          enviar()
        }}
      >
        <input value={texto} onChange={(e) => setTexto(e.target.value)} disabled={acabou} aria-label="Mensagem como cliente no teste do fluxo" placeholder={acabou ? 'O teste terminou' : falas.length ? 'Responda com o número ou uma palavra' : 'Oi'} className="bg-raised shadow-contorno placeholder:text-muted-foreground h-10 min-w-0 flex-1 rounded-full px-4 text-sm outline-none disabled:opacity-60" />
        <Button type="submit" size="icon" className="shrink-0 rounded-full" aria-label="Enviar no teste" disabled={acabou || !texto.trim()}>
          <PaperPlaneRightIcon />
        </Button>
      </form>
      {exec && !acabou && (
        <Button size="sm" variant="ghost" className="text-muted-foreground w-fit rounded-full" onClick={esperar}>
          <ClockIcon /> {exec.lembrete_enviado ? 'Continuar sem responder' : `Ficar ${comMilhar(fluxo.tempos.lembrete)} min sem responder`}
        </Button>
      )}
    </section>
  )
}

import { PaperclipIcon } from '@phosphor-icons/react'
import type { AoCliente } from '@/dados/tipos'
import { cn } from '@/lib/utils'

const rotuloCanal: Record<AoCliente['canal'], string> = { whatsapp: 'WhatsApp', email: 'e-mail', app: 'app do cliente' }

/** *texto* do WhatsApp em negrito (o nome de quem atende sai assim, C2-07). */
export function negritoWhatsApp(texto: string) {
  return texto.split(/(\*[^*\n]+\*)/g).map((p, i) => (/^\*[^*\n]+\*$/.test(p) ? <strong key={i} className="font-semibold">{p.slice(1, -1)}</strong> : p))
}

/**
 * O que chega ao cliente, inteiro, antes do botão de aprovar: para quem e por
 * onde, o assunto, a mensagem e os anexos. Nunca corta nem rola por dentro; o
 * cartão cresce e os botões ficam depois do fim do texto. Só `span`, para
 * caber também na descrição de um diálogo (um parágrafo).
 */
export function OQueClienteRecebe({ envio, className }: { envio: AoCliente; className?: string }) {
  const endereco = envio.endereco ?? (envio.canal === 'app' ? undefined : `sem ${envio.canal === 'email' ? 'e-mail' : 'número'} no cadastro`)
  return (
    <span data-ao-cliente className={cn('text-foreground flex min-w-0 flex-col gap-1.5 text-left', className)}>
      <span className="min-w-0 text-xs wrap-anywhere">
        <span className="text-muted-foreground">Vai para</span> <span className="font-medium">{envio.para}</span>
        <span className="text-muted-foreground">
          {' '}
          · {rotuloCanal[envio.canal]}
          {endereco && ' · '}
          {/* O número não quebra no meio; o e-mail comprido, sim. */}
          {endereco && <span className={envio.canal === 'whatsapp' ? 'whitespace-nowrap' : undefined}>{endereco}</span>}
        </span>
      </span>
      {(envio.texto || envio.anexos?.length) && (
        <span data-previa-envio className="bg-secondary text-secondary-foreground flex w-fit max-w-full min-w-0 flex-col gap-1.5 rounded-lg rounded-tr-sm px-3 py-2 text-sm">
          {envio.assunto && (
            <span className="min-w-0 text-xs wrap-anywhere">
              Assunto: <span className="font-medium">{envio.assunto}</span>
            </span>
          )}
          {envio.texto && <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">{negritoWhatsApp(envio.texto)}</span>}
          {envio.anexos?.map((a, i) => (
            <span key={`${i}-${a.nome}`} data-anexo-envio className="flex min-w-0 items-start gap-1.5 text-xs">
              <PaperclipIcon className="mt-px size-3.5 shrink-0" aria-label="Anexo" />
              <span className="min-w-0 wrap-anywhere">
                {a.nome} · {a.tipo}
                {a.competencia && ` · ${a.competencia}`}
              </span>
            </span>
          ))}
        </span>
      )}
    </span>
  )
}

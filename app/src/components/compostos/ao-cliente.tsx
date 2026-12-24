import { BarcodeIcon, PaperclipIcon } from '@phosphor-icons/react'
import type { AoCliente } from '@/dados/tipos'
import { cn } from '@/lib/utils'

const rotuloCanal: Record<AoCliente['canal'], string> = { whatsapp: 'WhatsApp', email: 'e-mail', app: 'app do cliente' }

/** *texto* do WhatsApp em negrito (o nome de quem atende sai assim, C2-07). */
export function negritoWhatsApp(texto: string) {
  return texto.split(/(\*[^*\n]+\*)/g).map((p, i) => (/^\*[^*\n]+\*$/.test(p) ? <strong key={i} className="font-semibold">{p.slice(1, -1)}</strong> : p))
}

/** Para quem e por onde: "Rita Campos, Metalúrgica · WhatsApp · +55 11 …". */
function Destinatario({ envio, rotulo }: { envio: AoCliente; rotulo?: string }) {
  const endereco = envio.endereco ?? (envio.canal === 'app' ? undefined : `sem ${envio.canal === 'email' ? 'e-mail' : 'número'} no cadastro`)
  return (
    <span className="min-w-0 text-xs wrap-anywhere">
      {rotulo && <span className="text-muted-foreground">{rotulo} </span>}
      <span className="font-medium">{envio.para}</span>
      <span className="text-muted-foreground">
        {' '}
        · {rotuloCanal[envio.canal]}
        {endereco && ' · '}
        {/* O número não quebra no meio; o e-mail comprido, sim. */}
        {endereco && <span className={envio.canal === 'whatsapp' ? 'whitespace-nowrap' : undefined}>{endereco}</span>}
      </span>
    </span>
  )
}

/** O que o cliente paga: "Boleto · R$ 1.390,00 · vence em 20/12/2026 · pagador …". */
export function Cobranca({ c }: { c: NonNullable<AoCliente['cobranca']> }) {
  return (
    <span data-cobranca-envio className="flex min-w-0 items-start gap-1.5 text-xs">
      <BarcodeIcon className="mt-px size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 wrap-anywhere">
        {c.meio} · <span className="font-medium tabular-nums">{c.valor}</span> · vence em {c.vencimento} · pagador {c.pagador}
        {c.documento && <span className="whitespace-nowrap">, {c.documento}</span>}
      </span>
    </span>
  )
}

/** O balão: assunto, mensagem, cobrança e anexos, como saem. */
function Balao({ assunto, cobranca, anexos, children }: Pick<AoCliente, 'assunto' | 'cobranca' | 'anexos'> & { children: React.ReactNode }) {
  return (
    <span data-previa-envio className="bg-secondary text-secondary-foreground flex w-fit max-w-full min-w-0 flex-col gap-1.5 rounded-lg rounded-tr-sm px-3 py-2 text-sm">
      {assunto && (
        <span className="min-w-0 text-xs wrap-anywhere">
          Assunto: <span className="font-medium">{assunto}</span>
        </span>
      )}
      {children}
      {cobranca && <Cobranca c={cobranca} />}
      {anexos?.map((a) => (
        <span key={a.nome} data-anexo-envio className="flex min-w-0 items-start gap-1.5 text-xs">
          <PaperclipIcon className="mt-px size-3.5 shrink-0" aria-label="Anexo" />
          <span className="min-w-0 wrap-anywhere">
            {a.nome} · {a.tipo}
            {a.competencia && ` · ${a.competencia}`}
          </span>
        </span>
      ))}
    </span>
  )
}

const textoInteiro = 'min-w-0 wrap-anywhere whitespace-pre-wrap'

function Um({ envio }: { envio: AoCliente }) {
  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      <Destinatario envio={envio} rotulo="Vai para" />
      {(envio.texto || !!envio.anexos?.length) && (
        <Balao assunto={envio.assunto} cobranca={envio.cobranca} anexos={envio.anexos}>
          {envio.texto && <span className={textoInteiro}>{negritoWhatsApp(envio.texto)}</span>}
        </Balao>
      )}
      {!!envio.botoes?.length && (
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Para tocar:</span>
          {envio.botoes.map((b) => (
            <span key={b} data-botao-envio className="shadow-contorno rounded-full px-2.5 py-1">
              {b}
            </span>
          ))}
        </span>
      )}
    </span>
  )
}

/** Vários clientes com o mesmo modelo: a mensagem uma vez, com os campos marcados, e o valor de cada campo por cliente. */
function Lote({ modelo, envios }: { modelo: string; envios: AoCliente[] }) {
  const igual = envios.every((e) => JSON.stringify(e.anexos) === JSON.stringify(envios[0].anexos))
  return (
    <span data-envio-lote={envios.length} className="flex min-w-0 flex-col gap-1.5">
      <span className="text-muted-foreground text-xs">Cada um recebe a mensagem com os dados dele</span>
      <Balao assunto={envios[0].assunto} anexos={igual ? envios[0].anexos : undefined}>
        <span className={textoInteiro}>
          {modelo.split(/(\{\{[^}]+\}\})/g).map((p, i) =>
            p.startsWith('{{') ? (
              <span key={i} className="decoration-muted-foreground underline decoration-dotted underline-offset-4">
                {p.slice(2, -2)}
              </span>
            ) : (
              p
            ),
          )}
        </span>
      </Balao>
      {envios.map((e, i) => (
        <span key={i} data-envio-do-lote className="flex min-w-0 flex-col border-t pt-1.5 text-xs">
          <Destinatario envio={e} />
          <span className="min-w-0 wrap-anywhere">
            {Object.entries(e.modelo!.campos)
              .map(([k, v]) => `${k}: ${v}`)
              .join(' · ')}
          </span>
          {e.cobranca && <Cobranca c={e.cobranca} />}
          {!igual && e.anexos?.map((a) => <span key={a.nome} data-anexo-envio className="text-muted-foreground min-w-0 wrap-anywhere">anexo: {a.nome}</span>)}
        </span>
      ))}
    </span>
  )
}

/**
 * O que chega ao cliente, inteiro, antes do botão de aprovar: para quem e por
 * onde, o assunto, a mensagem e os anexos. Nunca corta nem rola por dentro; o
 * cartão cresce e os botões ficam depois do fim do texto. A partir de quatro
 * clientes com o mesmo modelo, a mensagem aparece uma vez e os dados de cada
 * um, em lista. Só `span`, para caber também na descrição de um diálogo.
 */
export function OQueClienteRecebe({ envio, className }: { envio: AoCliente | AoCliente[]; className?: string }) {
  const todos = [envio].flat()
  if (!todos.length) return null
  // Quem não tem endereço só fica de fora quando há outros; sozinho, o cartão inteiro espera.
  const recebem = todos.filter((e) => !e.falta)
  const fora = recebem.length ? todos.filter((e) => e.falta) : []
  const vao = recebem.length ? recebem : todos
  const grupos = new Map<string, AoCliente[]>()
  vao.forEach((e, i) => {
    const chave = e.modelo?.texto ?? `#${i}`
    grupos.set(chave, [...(grupos.get(chave) ?? []), e])
  })
  const mais = todos.find((e) => e.mais)?.mais
  return (
    <span data-ao-cliente className={cn('text-foreground flex min-w-0 flex-col gap-3 text-left', className)}>
      {[...grupos].map(([chave, lista]) => (lista.length > 3 ? <Lote key={chave} modelo={chave} envios={lista} /> : lista.map((e, i) => <Um key={`${chave}${i}`} envio={e} />)))}
      {mais && <span className="text-muted-foreground min-w-0 text-xs wrap-anywhere">{mais}</span>}
      {fora.length > 0 && (
        <span data-ficam-de-fora className="text-warning-text min-w-0 text-xs wrap-anywhere">
          {fora.length === 1 ? 'Não recebe' : 'Não recebem'}: {fora.map((e) => `${e.para} (falta ${e.falta})`).join('; ')}.
        </span>
      )}
    </span>
  )
}

import { SealCheckIcon, WarningIcon } from '@phosphor-icons/react'
import { Aviso } from '@/components/kit'
import { Button } from '@/components/ui/button'
import type { ConversaCrm, ItemConversa } from '@/dados/crm'
import { cn } from '@/lib/utils'

/**
 * E-mail cujo endereço o provedor não comprovou (`remetente_nao_confirmado` em
 * cada mensagem): alguém pode estar se passando pelo cliente. Enquanto uma pessoa
 * não confirma, a conversa não oferece enviar documento nem mudar cadastro.
 */

const diaEHora = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(', ', ', às ')

type Mensagem = Extract<ItemConversa, { tipo: 'mensagem' }>

const pendente = (i: ItemConversa) => i.tipo === 'mensagem' && !!i.remetente_nao_confirmado && !i.remetente_confirmado

/** Há mensagem de remetente que ninguém confirmou ainda. */
export const semConfirmacao = (c: Pick<ConversaCrm, 'itens'>) => c.itens.some(pendente)

/** Confirma as mensagens que já chegaram; a próxima sem comprovação volta a pedir. */
export const confirmarRemetente = (c: ConversaCrm, por: string, em: string): ConversaCrm => ({
  ...c,
  itens: c.itens.map((i) => (pendente(i) ? ({ ...i, remetente_confirmado: { por, em } } as Mensagem) : i)),
})

export const TRAVA_REMETENTE = 'depois de confirmar o remetente'

/** O aviso no alto da conversa, com o que significa, o que fica travado e a saída. */
export function AvisoRemetente({ endereco, onConfirmar, className }: { endereco: string; /** Ausente para quem não pode confirmar. */ onConfirmar?: () => void; className?: string }) {
  return (
    <Aviso tom="atencao" className={cn('[&>span]:basis-full', className)}>
      <span className="flex flex-col items-start gap-x-4 gap-y-2 sm:flex-row">
        <span className="min-w-0">
          <strong className="font-medium">O endereço não foi confirmado;</strong> alguém pode estar se passando pelo cliente. Documento e cadastro ficam travados até a confirmação.
          <span className="text-muted-foreground hidden text-xs break-words sm:block">{endereco}</span>
        </span>
        {onConfirmar && (
          <Button size="sm" variant="outline" className="shrink-0 rounded-full sm:ml-auto" onClick={onConfirmar}>
            Confirmar remetente
          </Button>
        )}
      </span>
    </Aviso>
  )
}

/** Na lista de conversas: por extenso, não só um ícone. */
export function SeloRemetente({ className }: { className?: string }) {
  return (
    <span className={cn('text-warning-text flex min-w-0 items-center gap-1 text-xs font-medium', className)}>
      <WarningIcon className="size-3.5 shrink-0" aria-hidden /> <span className="min-w-0 truncate">remetente não confirmado</span>
    </span>
  )
}

/** Na mensagem: não confirmado, ou quem confirmou e quando. */
export function MarcaRemetente({ m }: { m: Mensagem }) {
  if (!m.remetente_nao_confirmado) return null
  if (!m.remetente_confirmado) return <SeloRemetente />
  return (
    <span className="text-muted-foreground flex min-w-0 items-start gap-1 text-xs">
      <SealCheckIcon className="text-success mt-px size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">
        remetente confirmado por {m.remetente_confirmado.por}, {diaEHora(m.remetente_confirmado.em)}
      </span>
    </span>
  )
}

import { CheckIcon, CircleNotchIcon, XIcon } from '@phosphor-icons/react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { adaptadorDaApi } from '@/ambiente/cartoes-servidor'
import { useSessao } from '@/ambiente/sessao'
import { Button } from '@/components/ui/button'
import { banco } from '@/nucleo/banco'
import { adiar } from '@/nucleo/continuar'

/** Decisões do cartão de aprovação (Fundações 6.4: aprovado, recusado, editado_e_aprovado). */
export type Decisao = 'aprovar' | 'recusar' | 'editar_e_aprovar'

/**
 * Aprovar / Recusar. Em produção os dois chamam `aprovacao.decidir` (02, 9.3);
 * não há botão de cartão que chame outra coisa. O antigo "Editar e aprovar"
 * saiu (fase 6): onde o cartão não mostra os argumentos (sino, aviso da Home),
 * `onCorrigir` põe o botão "Corrigir", que leva à central de aprovações com o
 * cartão aberto, e lá o argumento se corrige no lugar.
 */
export function BotoesDecisao({
  onDecidir,
  onCorrigir,
  lote,
  semEditar,
  tamanho = 'sm',
  rotuloAprovar,
}: {
  onDecidir?: (d: Decisao) => void
  /** Leva aonde se corrige (a central de aprovações focada no cartão). */
  onCorrigir?: () => void
  /** Quantidade num cartão em lote ("Aprovar os 14"). */
  lote?: number
  /** Sem o "Corrigir" mesmo com `onCorrigir` (o cartão já corrige no lugar). */
  semEditar?: boolean
  tamanho?: 'sm' | 'default'
  /** Rótulo próprio do aprovar ("Aprovar com a correção"). */
  rotuloAprovar?: string
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button size={tamanho} onClick={() => onDecidir?.('aprovar')}>
        <CheckIcon weight="bold" /> {rotuloAprovar ?? (lote ? `Aprovar os ${lote}` : 'Aprovar')}
      </Button>
      {onCorrigir && !semEditar && (
        <Button size={tamanho} variant="outline" onClick={onCorrigir}>
          Corrigir
        </Button>
      )}
      <Button size={tamanho} variant="ghost" onClick={() => onDecidir?.('recusar')}>
        <XIcon /> Recusar
      </Button>
    </div>
  )
}

const semFila = () => () => {}
const ESPERA = new Set(['conferindo', 'corrigindo'])
const useEstado = (cartao?: string) => {
  const api = adaptadorDaApi()
  return useSyncExternalStore(api?.aoMudarFila ?? semFila, () => (cartao ? (api?.estadoDoCartao(cartao) ?? null) : null))
}
/** A resposta da decisão se perdeu, e o servidor ainda não disse se ela valeu: o cartão não pede outra, nem se diz decidido. */
export const useConferindo = (cartao?: string) => ESPERA.has(useEstado(cartao) ?? '')
/** Dos cartões da lista, os que esperam o servidor dizer o que valeu: o lote não os decide. */
export function useConferindoEntre(cartoes: string[]): Set<string> {
  const api = adaptadorDaApi()
  const ids = useSyncExternalStore(api?.aoMudarFila ?? semFila, () => cartoes.filter((c) => ESPERA.has(api?.estadoDoCartao(c) ?? '')).join(' '))
  return new Set(ids.split(' '))
}
/** A decisão foi recusada (aqui ou pelo servidor): o cartão não pode lembrar que foi decidido. */
export function seNaoValeu(resposta: unknown, f: () => void) {
  const olhar = (r: unknown) => {
    const { resultado } = (r ?? {}) as { resultado?: string }
    if (resultado && resultado !== 'decidido') f()
  }
  if (resposta instanceof Promise) void resposta.then(olhar)
  else olhar(resposta)
}

/** O que já se disse por mais de um segundo: na ida normal, a frase piscaria. */
function useEstadoQueDura(cartao?: string) {
  const estado = useEstado(cartao)
  const [dura, setDura] = useState(false)
  useEffect(() => {
    if (!estado) return setDura(false)
    const id = adiar(() => setDura(true), 1000)
    return () => window.clearTimeout(id)
  }, [estado])
  return ESPERA.has(estado ?? '') || dura ? estado : null
}

/** `cartao`: o cartão decidido, para dizer também o que o servidor ainda não confirmou. Sem `decisao`, só se confere. */
export function ResultadoDecisao({ decisao, cartao }: { decisao?: Decisao; cartao?: string }) {
  const estado = useEstadoQueDura(cartao)
  const { usuario } = useSessao()
  // Outra pessoa decidiu antes: o nome é o dela.
  const outra = cartao && !estado && adaptadorDaApi() ? String(banco.obter('cartao_aprovacao', cartao)?.extras?.decidido_por_nome ?? '') : ''
  const quem = outra && outra !== usuario.nome ? `por ${outra}` : 'por você agora'
  const textos: Record<Decisao, string> = {
    aprovar: `Aprovado ${quem}`,
    recusar: `Recusado ${quem}`,
    editar_e_aprovar: `Aprovado ${quem}, com a ${quem === 'por você agora' ? 'sua ' : ''}correção`,
  }
  const ainda = {
    corrigindo: 'O servidor ainda não respondeu à sua correção. Assim que ele responder, este cartão mostra o valor que ficou, e você decide.',
    conferindo: 'O servidor ainda não respondeu à sua decisão. Assim que ele responder, este cartão mostra o que valeu.',
    enviando: 'Enviando a sua decisão…',
    falta: 'A sua decisão está confirmada. Falta enviar o resto do que ela faz, e isso continua sozinho.',
  }
  const recusou = decisao === 'recusar'
  return (
    // Ocupa a mesma altura da linha de botões que substitui e entra com um esmaecer: o cartão não pula.
    <div data-estado-decisao={estado ?? undefined} className="surgir text-muted-foreground flex min-h-8 items-center gap-1.5 text-xs">
      {ESPERA.has(estado ?? '') || estado === 'enviando' || !decisao ? <CircleNotchIcon className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden /> : recusou ? <XIcon className="size-3.5 shrink-0" /> : <CheckIcon className="text-success size-3.5 shrink-0" />}
      <span role={estado ? 'status' : undefined}>{estado ? ainda[estado] : decisao && textos[decisao]}</span>
    </div>
  )
}

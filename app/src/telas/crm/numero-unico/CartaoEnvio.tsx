import { CheckIcon, PaperclipIcon, XIcon } from '@phosphor-icons/react'
import { argumentosDaLinha, expiraDaLinha, podeAprovarCartao, setorDaLinha } from '@/ambiente/cartoes-aprovacao'
import { useEfeitosCartao } from '@/ambiente/efeitos'
import { useLoja } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { CartaoAprovacao } from '@/components/compostos/cartoes-chat'
import { Badge } from '@/components/ui/badge'
import type { CartaoAprovacao as LinhaCartao } from '@/nucleo/modelo/entidades'
import { useTabela } from '@/nucleo/react'
import { cn } from '@/lib/utils'
import { semConfirmacao } from '../remetente'
import { anexoDoEnvio, textoDoEnvio, type ArgumentosEnvio } from './envio'
import { usePerguntas } from './usePerguntas'

/** A mensagem como o cliente recebe, com o que está no cartão agora. */
export function PreviaEnvio({ args, className }: { args: ArgumentosEnvio; className?: string }) {
  const anexo = anexoDoEnvio(args)
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span className="text-muted-foreground text-xs">O cliente recebe</span>
      <div data-previa-envio className="bg-secondary text-secondary-foreground flex w-fit max-w-full flex-col gap-1.5 rounded-lg rounded-tr-sm px-3 py-2 text-sm">
        <p className="min-w-0 break-words whitespace-pre-wrap">{textoDoEnvio(args)}</p>
        {anexo && (
          <span className="flex min-w-0 items-center gap-1.5 text-xs">
            <PaperclipIcon className="size-3.5 shrink-0" aria-label="Anexo" /> <span className="min-w-0 wrap-anywhere">{anexo}</span>
          </span>
        )}
      </div>
    </div>
  )
}

/** O cartão de um envio (A.11): os valores mudam no lugar, a prévia acompanha e aprovar manda. Peça pura. */
export function CartaoEnvioVista({ linha, nomeCliente, podeDecidir, travado, onDecidir, className }: { linha: LinhaCartao; /** O que falta antes de aprovar ("confirmar o remetente"): mostra o envio, sem oferecer a aprovação. */ travado?: string; nomeCliente: (id: string) => string | undefined; podeDecidir: boolean; onDecidir: (d: 'aprovar' | 'recusar' | 'editar_e_aprovar', comentario?: string) => void; className?: string }) {
  const args = linha.argumentos as unknown as ArgumentosEnvio
  const exibidos = argumentosDaLinha(linha, nomeCliente)
  const pendente = linha.status === 'pendente'
  return (
    <div data-cartao-envio={linha.id} className={cn('mx-auto flex w-full max-w-xl min-w-0 flex-col gap-2', className)}>
      {pendente && !!textoDoEnvio(args) && <PreviaEnvio args={args} className="px-1" />}
      {pendente && podeDecidir && !travado ? (
        <CartaoAprovacao cartao={{ tipo: 'aprovacao', id: linha.id, resumo: linha.resumo_humano, argumentos: exibidos, expiraEm: expiraDaLinha(linha) }} onDecidir={onDecidir} className="bg-raised" />
      ) : (
        <div className="bg-raised shadow-cartao flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg p-3 text-sm">
          <span className="min-w-0 grow basis-40 font-medium break-words">{linha.resumo_humano}</span>
          {pendente ? (
            <Badge variant="destaque">{travado ? `espera ${travado}` : 'espera quem cuida da conversa'}</Badge>
          ) : linha.status === 'recusado' ? (
            <Badge variant="outline">
              <XIcon /> recusado: nada foi enviado
            </Badge>
          ) : linha.status === 'expirado' || linha.status === 'cancelado' ? (
            <Badge variant="outline">{linha.status === 'expirado' ? 'passou do prazo' : 'cancelado'}: nada foi enviado</Badge>
          ) : (
            <Badge variant="sucesso">
              <CheckIcon /> aprovado e enviado
            </Badge>
          )}
        </div>
      )}
    </div>
  )
}

/** O cartão dentro da conversa: o mesmo da central de aprovações e do sino. */
export function CartaoEnvio({ id }: { id: string }) {
  const linha = useTabela('cartao_aprovacao').find((x) => x.id === id)
  const { usuario, permissoes } = useSessao()
  const loja = useLoja()
  const efeitos = useEfeitosCartao()
  const { aprovadas } = usePerguntas()
  if (!linha) return null
  const args = linha.argumentos as unknown as ArgumentosEnvio
  const conversa = loja.conversas.find((c) => c.id === args.conversa_id)
  const semResposta = args.categoria === 'resposta_factual' && !aprovadas.some((p) => p.id === args.pergunta)
  return (
    <CartaoEnvioVista
      linha={linha}
      travado={conversa && semConfirmacao(conversa) ? 'confirmar o remetente' : semResposta ? 'aprovar a resposta na base de perguntas' : undefined}
      nomeCliente={(k) => loja.clientes.find((c) => c.id === k)?.nome}
      podeDecidir={podeAprovarCartao({ pode_aprovar: linha.pode_aprovar, setor: setorDaLinha(linha) }, usuario, permissoes.gere)}
      onDecidir={(d, comentario) => {
        try {
          efeitos(id, d, { comentario })
        } catch (e) {
          loja.toastErro(e instanceof Error ? e.message : String(e))
        }
      }}
    />
  )
}

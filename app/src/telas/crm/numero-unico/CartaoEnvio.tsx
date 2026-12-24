import { CheckIcon, XIcon } from '@phosphor-icons/react'
import { argumentosDaLinha, expiraDaLinha, podeAprovarCartao, setorDaLinha } from '@/ambiente/cartoes-aprovacao'
import { useEfeitosCartao } from '@/ambiente/efeitos'
import { useLoja } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { OQueClienteRecebe } from '@/components/compostos/ao-cliente'
import { CartaoAprovacao } from '@/components/compostos/cartoes-chat'
import { Badge } from '@/components/ui/badge'
import type { AoCliente } from '@/dados/tipos'
import type { CartaoAprovacao as LinhaCartao } from '@/nucleo/modelo/entidades'
import { useTabela } from '@/nucleo/react'
import { cn } from '@/lib/utils'
import { aoClienteDoCartao } from './motor'
import { usePerguntas } from './usePerguntas'

/** O cartão de um envio (A.11): os valores mudam no lugar, a mensagem acompanha e aprovar manda. Peça pura. */
export function CartaoEnvioVista({ linha, aoCliente, nomeCliente, podeDecidir, onDecidir, className }: { linha: LinhaCartao; /** O que sai; com `falta`, mostra o envio sem oferecer a aprovação. */ aoCliente?: AoCliente; nomeCliente: (id: string) => string | undefined; podeDecidir: boolean; onDecidir: (d: 'aprovar' | 'recusar' | 'editar_e_aprovar', comentario?: string) => void; className?: string }) {
  const exibidos = argumentosDaLinha(linha, nomeCliente)
  const pendente = linha.status === 'pendente'
  const travado = aoCliente?.falta
  const decide = pendente && podeDecidir && !travado
  return (
    <div data-cartao-envio={linha.id} className={cn('mx-auto flex w-full max-w-xl min-w-0 flex-col gap-2', className)}>
      {pendente && !decide && aoCliente && <OQueClienteRecebe envio={aoCliente} className="px-1" />}
      {decide ? (
        <CartaoAprovacao cartao={{ tipo: 'aprovacao', id: linha.id, resumo: linha.resumo_humano, argumentos: exibidos, expiraEm: expiraDaLinha(linha), aoCliente }} onDecidir={onDecidir} className="bg-raised" />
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
  usePerguntas() // a resposta que volta a rascunho na base trava o cartão na hora
  if (!linha) return null
  return (
    <CartaoEnvioVista
      linha={linha}
      aoCliente={aoClienteDoCartao(linha)}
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

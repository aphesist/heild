import type { ReactNode } from 'react'
import { OQueClienteRecebe } from '@/components/compostos/ao-cliente'
import { useConfirmar } from '@/components/kit'
import { banco } from '@/nucleo/banco'
import { contextoAtual, registrarEvento } from '@/nucleo/repositorios'
import { enviar, oQueFalta } from './envios'
import type { Envio } from './envios-registro'
import { useFluxos } from './fluxos'
import { useLoja } from './loja'

/**
 * Envio direto: a própria pessoa manda ao cliente, sem cartão de aprovação. A
 * regra é a mesma do cartão, porque é do que chega ao cliente, não de quem
 * aperta: a confirmação mostra para quem vai, a mensagem inteira e os anexos, e
 * o que sai é o que ela mostrou. A lista fechada dos envios diretos está em
 * `scripts/lib/envios-diretos.cjs`, conferida no build.
 *
 *   const { enviarDireto } = useEnvioDireto()
 *   if (!(await enviarDireto('fiscal.das', { titulo: 'Enviar o DAS?', acao: 'Enviar', envio }))) return
 */

export interface PedidoEnvioDireto {
  titulo: string
  /** O que mais muda ao enviar, antes da mensagem. */
  detalhe?: ReactNode
  acao: string
  envio: Envio | Envio[]
}

/** Quem não tem conversa no CRM (contratante, contador de fora, lead novo): a mensagem inteira fica no registro. */
function anotar({ para, canal, endereco, assunto, texto, anexos, cobranca, setor, clienteId }: Envio): string[] {
  banco.transacao((tx) =>
    registrarEvento(tx, contextoAtual(), {
      nome: 'mensagem.enviar',
      ferramenta: 'conversa.atualizar',
      texto: `Mensagem enviada a ${para}`,
      setor_id: setor,
      cliente_id: clienteId ?? null,
      argumentos_resumo: { para, canal, endereco, assunto, texto, anexos: anexos?.map((a) => a.nome), ...(cobranca ? { cobranca } : {}) },
    }),
  )
  return []
}

export function useEnvioDireto() {
  const loja = useLoja()
  const fluxos = useFluxos()
  const confirmar = useConfirmar()

  /** Manda o que o formulário já mostra em `<OQueClienteRecebe>`. Devolve as conversas em que entrou. */
  const mandar = (_id: string, envio: Envio | Envio[]): string[] =>
    [envio]
      .flat()
      .filter((e) => !e.falta)
      .flatMap((e) => (e.semConversa ? anotar(e) : [enviar(loja, e)]))

  /** Mostra e, confirmado, manda. Devolve as conversas, ou nulo se nada saiu. */
  const enviarDireto = async (id: string, p: PedidoEnvioDireto): Promise<string[] | null> => {
    const envios = [p.envio].flat()
    const falta = oQueFalta(envios)
    const ficha = falta ? envios.find((e) => e.ficha)?.ficha : undefined
    if (!envios.length) return null
    const ok = await confirmar({
      titulo: p.titulo,
      descricao: (
        <span className="flex flex-col gap-3">
          {p.detalhe && <span>{p.detalhe}</span>}
          <OQueClienteRecebe envio={envios} />
          {falta && <span className="text-foreground text-xs">Não dá para enviar: falta {falta}.</span>}
        </span>
      ),
      acao: !falta ? p.acao : ficha ? 'Abrir a ficha' : 'Entendi',
    })
    if (ok !== true) return null
    if (falta) {
      if (ficha) fluxos.fichaCliente(ficha)
      return null
    }
    return mandar(id, envios)
  }
  return { enviarDireto, mandar }
}

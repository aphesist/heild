import type { Suposicao } from '@/lib/suposicoes'
import { useState } from 'react'
import { anexosDasSuposicoes, assistenteNoServidor, pedirAoAssistente } from '@/ambiente/assistente-servidor'
import { simulacaoLigada } from '@/ambiente/cartoes-servidor'
import { useLoja } from '@/ambiente/loja'
import { fluxos, respostasProntas } from '@/dados/simulacao'
import type { Anexo, Integrante, Mensagem } from '@/dados/tipos'
import { useSessao } from '@/ambiente/sessao'
import { esperandoResposta, usePedidosEmAberto } from '../pedidosEmAberto'
import { agora, respostaDeExemplo } from '../useConversa'
import { guardarAnexo, respostaDoIntegrante } from './roteador'
import { adiar } from '@/nucleo/continuar'

/**
 * Envio no chat de um integrante (Time e gaveta do Chat): o pedido que é
 * trabalho (as sugestões dele) vira trabalho simulado, com etapas e aviso ao
 * terminar; o resto ele responde (resposta pronta, roteiro da S01 ou exemplo).
 * A conversa mora na loja (sair e voltar mantém o que foi dito).
 */
export function useEnviarAoIntegrante(integrante: Integrante, nomeUsuario: string, guardadas: Mensagem[]) {
  const loja = useLoja()
  const { usuario } = useSessao()
  const mensagens = usePedidosEmAberto(guardadas, usuario.id, (id, patch) => loja.ajustarMensagemTime(integrante.id, id, patch))
  const [pensando, setPensando] = useState(false)
  const enviar = (texto: string, anexos: Anexo[], suposicoes?: Suposicao[]) => {
    loja.mensagemTimeComId(integrante.id, { id: crypto.randomUUID(), autor: { tipo: 'usuario', nome: nomeUsuario }, hora: agora(), texto, anexos })
    const fluxo = Object.values(fluxos).find((f) => f.integrante === integrante.id && f.gatilho?.test(texto))
    if (fluxo && !anexos.length && simulacaoLigada()) return loja.iniciarTrabalho(fluxo)
    const pronta = respostasProntas.find((r) => r.re.test(texto))
    const roteiro = respostaDoIntegrante(integrante, texto, anexos)
    const aoServidor = assistenteNoServidor() && !!texto.trim() && (anexos.length > 0 || !simulacaoLigada() || (!roteiro && !pronta))
    const id = crypto.randomUUID()
    loja.mensagemTimeComId(integrante.id, { id, autor: { tipo: 'integrante', setor: integrante.setor, nome: integrante.nome, cor: integrante.cor }, hora: agora(), pendente: true, em: Date.now(), ...(aoServidor ? { pedido: { texto, de: usuario.id } } : {}) })
    setPensando(true)
    if (aoServidor) {
      // Modo `api`: o pedido é do Assistente, que chama o integrante certo; a resposta dele aparece aqui como veio.
      const supostos = anexosDasSuposicoes(suposicoes)
      const documentos = anexos.map((a) => guardarAnexo(loja, a, supostos.clienteId, nomeUsuario))
      void esperandoResposta(id, () => pedirAoAssistente(texto, { ...supostos, documentoId: documentos[0]?.id })).then((r) => {
        setPensando(false)
        loja.ajustarMensagemTime(integrante.id, id, { pendente: false, hora: agora(), ...('erro' in r ? { texto: r.erro } : { pedidoId: r.pedidoId }) })
      })
      return
    }
    adiar(() => {
      setPensando(false)
      const r = roteiro ?? { texto: !anexos.length && pronta ? pronta.texto : respostaDeExemplo(anexos) }
      loja.ajustarMensagemTime(integrante.id, id, { pendente: false, escrever: true, escreverDesde: Date.now(), hora: agora(), texto: r.texto, cartoes: r.cartoes, demonstracao: true, suposicoes })
    }, 2200)
  }
  return { mensagens, enviar, pensando }
}

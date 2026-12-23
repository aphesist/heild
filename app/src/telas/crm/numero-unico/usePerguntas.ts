import { useLoja, usePersistente } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { registrar } from '@/nucleo/repositorios'
import { useEnvio } from './envio'
import { CHAVE_PERGUNTAS, exemplosDePerguntas, pedeDadoDoCliente, perguntasIniciais, type PerguntaFrequente } from './perguntas'
import { agoraCrm } from './relogio'

type Base = PerguntaFrequente[]

/** A base de perguntas do escritório e o que se faz com ela. Toda mudança fica no histórico e pode ser desfeita. */
export function usePerguntas() {
  const [perguntas, setPerguntas] = usePersistente<Base>(CHAVE_PERGUNTAS, perguntasIniciais)
  const [envio, setEnvio] = useEnvio()
  const loja = useLoja()
  const { usuario } = useSessao()

  const gravar = (fazer: (xs: Base) => Base, desfazer: (xs: Base) => Base, aviso: string, evento: string, ferramenta = 'memoria.propor') => {
    // Sem nenhuma aprovada não há o que mandar sozinho: o automático volta ao cartão.
    const volta = envio.resposta_factual === 'automatico' && !fazer(perguntas).some((p) => p.aprovada)
    setPerguntas(fazer)
    if (volta) setEnvio((x) => ({ ...x, resposta_factual: 'cartao' }))
    registrar(`${usuario.nome} ${evento}`, ferramenta, { setor_id: 'gestao_atendimento' })
    loja.toastDesfazer(volta ? `${aviso} Sem pergunta aprovada, o envio voltou ao cartão.` : aviso, () => {
      setPerguntas(desfazer)
      if (volta) setEnvio((x) => ({ ...x, resposta_factual: 'automatico' }))
      registrar(`${usuario.nome} desfez: ${evento}`, ferramenta, { setor_id: 'gestao_atendimento' })
    })
  }
  const trocar = (p: PerguntaFrequente) => (xs: Base) => xs.map((x) => (x.id === p.id ? p : x))
  const achar = (id: string) => perguntas.find((x) => x.id === id)

  return {
    perguntas,
    aprovadas: perguntas.filter((p) => p.aprovada),
    criar: (pergunta: string, resposta: string) => {
      const nova = { id: `pf${Date.now().toString(36)}`, pergunta: pergunta.trim(), resposta: resposta.trim() }
      gravar((xs) => [...xs, nova], (xs) => xs.filter((x) => x.id !== nova.id), 'Pergunta salva como rascunho.', `escreveu a pergunta frequente “${nova.pergunta}”`)
    },
    comecarPelosExemplos: () => {
      const ids = exemplosDePerguntas.map((x) => x.id)
      gravar((xs) => [...xs, ...exemplosDePerguntas], (xs) => xs.filter((x) => !ids.includes(x.id)), 'Três exemplos em rascunho: revise e aprove.', 'começou a base de perguntas pelos exemplos')
    },
    /** Texto novo é outro texto: volta a rascunho até alguém aprovar. */
    mudar: (id: string, m: Partial<Pick<PerguntaFrequente, 'pergunta' | 'resposta'>>) => {
      const p = achar(id)
      if (p) gravar(trocar({ ...p, ...m, aprovada: undefined }), trocar(p), p.aprovada ? 'Voltou a rascunho: aprove de novo para usar.' : 'Rascunho atualizado.', `mudou a pergunta frequente “${p.pergunta}”`)
    },
    aprovar: (id: string) => {
      const p = achar(id)
      if (p && !pedeDadoDoCliente(p.pergunta)) gravar(trocar({ ...p, aprovada: { por: usuario.nome, em: agoraCrm() } }), trocar(p), 'Aprovada: o integrante já pode responder com ela.', `aprovou a pergunta frequente “${p.pergunta}”`, 'memoria.aprovar')
    },
    tirar: (id: string) => {
      const p = achar(id)
      const k = perguntas.findIndex((x) => x.id === id)
      if (p) gravar((xs) => xs.filter((x) => x.id !== id), (xs) => [...xs.slice(0, k), p, ...xs.slice(k)], 'Pergunta tirada da base.', `tirou da base a pergunta frequente “${p.pergunta}”`)
    },
  }
}

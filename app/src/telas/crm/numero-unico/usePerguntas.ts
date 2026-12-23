import { useLoja, usePersistente } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { registrar } from '@/nucleo/repositorios'
import { useEnvio } from './envio'
import { CHAVE_PERGUNTAS, exemplosDePerguntas, pedeDadoDoCliente, perguntasIniciais, type PerguntaFrequente } from './perguntas'
import { agoraCrm } from './relogio'

type Base = PerguntaFrequente[]
/** O que o último aviso de retirada desfaz: as perguntas, na ordem em que saíram, e o lugar de cada uma. */
interface Retirada {
  texto: string
  saidas: { p: PerguntaFrequente; lugar: number }[]
  volta: boolean
}
/** Fora do hook: quem sai da tela e volta ainda encontra o mesmo aviso. */
let retirada: Retirada | null = null

const curta = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s)

/** A base de perguntas do escritório e o que se faz com ela. Toda mudança fica no histórico e pode ser desfeita. */
export function usePerguntas() {
  const [perguntas, setPerguntas] = usePersistente<Base>(CHAVE_PERGUNTAS, perguntasIniciais)
  const [envio, setEnvio] = useEnvio()
  const loja = useLoja()
  const { usuario } = useSessao()

  const gravar = (fazer: (xs: Base) => Base, desfazer: (xs: Base) => Base, avisar: (limite: number) => string, evento: string, ferramenta = 'base_perguntas.salvar') => {
    // Sem nenhuma aprovada não há o que mandar sozinho: o automático volta ao cartão.
    const volta = envio.resposta_factual === 'automatico' && !fazer(perguntas).some((p) => p.aprovada)
    // O aviso tem duas linhas: quando também diz que voltou ao cartão, sobra menos para a pergunta.
    const aviso = avisar(volta ? 14 : 40)
    setPerguntas(fazer)
    if (volta) setEnvio((x) => ({ ...x, resposta_factual: 'cartao' }))
    registrar(`${usuario.nome} ${evento}`, ferramenta, { setor_id: 'gestao_atendimento' })
    loja.toastDesfazer(volta ? `${aviso}${/[?.…!]$/.test(aviso) ? '' : '.'} O envio voltou ao cartão.` : aviso, () => {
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
      gravar((xs) => [...xs, nova], (xs) => xs.filter((x) => x.id !== nova.id), (n) => `Em rascunho: ${curta(nova.pergunta, n)}`, `escreveu a pergunta frequente “${nova.pergunta}”`)
    },
    comecarPelosExemplos: () => {
      const ids = exemplosDePerguntas.map((x) => x.id)
      gravar((xs) => [...xs, ...exemplosDePerguntas], (xs) => xs.filter((x) => !ids.includes(x.id)), () => 'Três exemplos em rascunho: revise e aprove.', 'começou a base de perguntas pelos exemplos')
    },
    /** Texto novo é outro texto: volta a rascunho até alguém aprovar. */
    mudar: (id: string, m: Partial<Pick<PerguntaFrequente, 'pergunta' | 'resposta'>>) => {
      const p = achar(id)
      if (p) gravar(trocar({ ...p, ...m, aprovada: undefined }), trocar(p), (n) => `${p.aprovada ? 'Voltou a rascunho' : 'Rascunho atualizado'}: ${curta(m.pergunta ?? p.pergunta, n)}`, `mudou a pergunta frequente “${p.pergunta}”`)
    },
    aprovar: (id: string) => {
      const p = achar(id)
      if (p && !pedeDadoDoCliente(p.pergunta)) gravar(trocar({ ...p, aprovada: { por: usuario.nome, em: agoraCrm() } }), trocar(p), (n) => `Aprovada: ${curta(p.pergunta, n)}`, `aprovou a pergunta frequente “${p.pergunta}”`, 'base_perguntas.aprovar')
    },
    /** Retiradas seguidas trocam o aviso em vez de empilhar: um só, que diz o que saiu e desfaz tudo. */
    tirar: (id: string) => {
      const p = achar(id)
      if (!p) return
      const anterior = retirada && loja.estado.toasts.find((t) => t.texto === retirada?.texto)
      const antes = anterior ? retirada : null
      const saidas = [...(antes?.saidas ?? []), { p, lugar: perguntas.indexOf(p) }]
      const caiu = envio.resposta_factual === 'automatico' && !perguntas.some((x) => x.id !== id && x.aprovada)
      const volta = caiu || !!antes?.volta
      const cartao = volta ? ' O envio voltou ao cartão.' : ''
      const texto = saidas.length > 1 ? `${saidas.length} perguntas tiradas da base.${cartao}` : `Tirada da base: ${curta(p.pergunta, volta ? 17 : 40)}${cartao}`

      setPerguntas((xs) => xs.filter((x) => x.id !== id))
      if (caiu) setEnvio((x) => ({ ...x, resposta_factual: 'cartao' }))
      registrar(`${usuario.nome} tirou da base a pergunta frequente “${p.pergunta}”`, 'base_perguntas.tirar', { setor_id: 'gestao_atendimento' })
      if (anterior) loja.fecharToast(anterior.id)
      retirada = { texto, saidas, volta }
      loja.toastDesfazer(texto, () => {
        retirada = null
        setPerguntas((xs) => saidas.reduceRight((ys, s) => [...ys.slice(0, s.lugar), s.p, ...ys.slice(s.lugar)], xs))
        if (volta) setEnvio((x) => ({ ...x, resposta_factual: 'automatico' }))
        for (const s of saidas) registrar(`${usuario.nome} desfez: a pergunta frequente “${s.p.pergunta}” voltou à base`, 'base_perguntas.tirar', { setor_id: 'gestao_atendimento' })
      })
    },
  }
}

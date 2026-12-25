import { useLoja, usePersistente } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { anotando, devolverTodas, registrar, type Devolver, type PontoDesfazer } from '@/nucleo/repositorios'
import { useEnvio } from './envio'
import { CHAVE_PERGUNTAS, comAprovacaoValida, exemplosDePerguntas, pedeDadoDoCliente, perguntasIniciais, textoAprovado, type PerguntaFrequente } from './perguntas'
import { agoraCrm } from './relogio'

type Base = PerguntaFrequente[]
/** O que o último aviso de retirada desfaz: cada retirada, na ordem em que aconteceu. */
interface Retirada {
  texto: string
  saidas: Devolver[]
  volta: boolean
}
/** Fora do hook: quem sai da tela e volta ainda encontra o mesmo aviso. */
let retirada: Retirada | null = null

const curta = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s)

/** A base de perguntas do escritório e o que se faz com ela. Toda mudança fica no histórico e pode ser desfeita. */
export function usePerguntas() {
  const [gravadas, setPerguntas] = usePersistente<Base>(CHAVE_PERGUNTAS, perguntasIniciais)
  const perguntas = gravadas.map(comAprovacaoValida)
  const [envio, setEnvio] = useEnvio()
  const loja = useLoja()
  const { usuario } = useSessao()

  const gravar = (ponto: PontoDesfazer, fazer: (xs: Base) => Base, avisar: (limite: number) => string, evento: string, ferramenta = 'base_perguntas.salvar') => {
    // Sem nenhuma aprovada não há o que mandar sozinho: o automático volta ao cartão.
    const volta = envio.resposta_factual === 'automatico' && !fazer(gravadas).map(comAprovacaoValida).some((p) => p.aprovada)
    // O aviso tem duas linhas: quando também diz que voltou ao cartão, sobra menos para a pergunta.
    const aviso = avisar(volta ? 14 : 40)
    loja.fazerComDesfazer(ponto, volta ? `${aviso}${/[?.…!]$/.test(aviso) ? '' : '.'} O envio voltou ao cartão.` : aviso, () => {
      setPerguntas(fazer)
      if (volta) setEnvio((x) => ({ ...x, resposta_factual: 'cartao' }))
      registrar(`${usuario.nome} ${evento}`, ferramenta, { setor_id: 'gestao_atendimento' })
    })
  }
  const trocar = (p: PerguntaFrequente) => (xs: Base) => xs.map((x) => (x.id === p.id ? p : x))
  const achar = (id: string) => perguntas.find((x) => x.id === id)

  return {
    perguntas,
    aprovadas: perguntas.filter((p) => p.aprovada),
    criar: (pergunta: string, resposta: string) => {
      const nova = { id: `pf${Date.now().toString(36)}`, pergunta: pergunta.trim(), resposta: resposta.trim() }
      gravar('crm/pergunta/criar', (xs) => [...xs, nova], (n) => `Em rascunho: ${curta(nova.pergunta, n)}`, `escreveu a pergunta frequente “${nova.pergunta}”`)
    },
    comecarPelosExemplos: () => {
      gravar('crm/pergunta/exemplos', (xs) => [...xs, ...exemplosDePerguntas], () => 'Três exemplos em rascunho: revise e aprove.', 'começou a base de perguntas pelos exemplos')
    },
    /** Texto novo é outro texto: volta a rascunho até alguém aprovar. */
    mudar: (id: string, m: Partial<Pick<PerguntaFrequente, 'pergunta' | 'resposta'>>) => {
      const p = gravadas.find((x) => x.id === id)
      if (!p) return
      // A aprovação fica com o texto dela: quem volta ao texto aprovado (ou desfaz) não precisa aprovar de novo.
      const nova = { ...p, ...m, ...(p.aprovada ? { aprovada: { ...p.aprovada, texto: p.aprovada.texto ?? textoAprovado(p) } } : {}) }
      const era = comAprovacaoValida(p).aprovada
      gravar('crm/pergunta/mudar', trocar(nova), (n) => `${comAprovacaoValida(nova).aprovada ? 'De volta ao texto aprovado' : era ? 'Voltou a rascunho' : 'Rascunho atualizado'}: ${curta(m.pergunta ?? p.pergunta, n)}`, `mudou a pergunta frequente “${p.pergunta}”`)
    },
    aprovar: (id: string) => {
      const p = achar(id)
      if (p && !pedeDadoDoCliente(p.pergunta)) gravar('crm/pergunta/aprovar', trocar({ ...p, aprovada: { por: usuario.nome, em: agoraCrm(), texto: textoAprovado(p) } }), (n) => `Aprovada: ${curta(p.pergunta, n)}`, `aprovou a pergunta frequente “${p.pergunta}”`, 'base_perguntas.aprovar')
    },
    /** Retiradas seguidas trocam o aviso em vez de empilhar: um só, que diz o que saiu e desfaz tudo. */
    tirar: (id: string) => {
      const p = achar(id)
      if (!p) return
      const anterior = retirada && loja.estado.toasts.find((t) => t.texto === retirada?.texto)
      const antes = anterior ? retirada : null
      const quantas = (antes?.saidas.length ?? 0) + 1
      const caiu = envio.resposta_factual === 'automatico' && !perguntas.some((x) => x.id !== id && x.aprovada)
      const volta = caiu || !!antes?.volta
      const cartao = volta ? ' O envio voltou ao cartão.' : ''
      const texto = quantas > 1 ? `${quantas} perguntas tiradas da base.${cartao}` : `Tirada da base: ${curta(p.pergunta, volta ? 17 : 40)}${cartao}`

      const { desfazer } = anotando('crm/pergunta/tirar', `a pergunta frequente “${p.pergunta}” saiu da base`, () => {
        setPerguntas((xs) => xs.filter((x) => x.id !== id))
        if (caiu) setEnvio((x) => ({ ...x, resposta_factual: 'cartao' }))
        registrar(`${usuario.nome} tirou da base a pergunta frequente “${p.pergunta}”`, 'base_perguntas.tirar', { setor_id: 'gestao_atendimento' })
      })
      const saidas = [...(antes?.saidas ?? []), desfazer]
      if (anterior) loja.fecharToast(anterior.id)
      retirada = { texto, saidas, volta }
      loja.toastDesfazer(texto, devolverTodas(saidas))
    },
  }
}

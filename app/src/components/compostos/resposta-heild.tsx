import { BuildingsIcon, CalendarBlankIcon, ClockIcon, CurrencyCircleDollarIcon, FileTextIcon, ListChecksIcon, SquaresFourIcon, TextTIcon, type Icon } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import { partesDaResposta, preencherLacunas, usePedidoRespondido } from '@/ambiente/assistente-servidor'
import { competenciaParaTela } from '@/ambiente/cartoes-servidor'
import { useLoja } from '@/ambiente/loja'
import { RascunhoComLacunas, textoDoValor, type QualquerValor } from '@/components/kit/valor-editavel'
import type { CartaoVisual, PedidoRespondido, SuposicaoServidor, TipoDadoResposta } from '@/dados/resposta-heild'
import { rotuloSetorCurto } from '@/nucleo/permissoes'
import { useTabela } from '@/nucleo/react'
import type { SetorIntegrante } from '@/theme/tipos'
import { CartaoChat, type AcoesCartao } from './cartoes-chat'
import { adiar } from '@/nucleo/continuar'

const ICONES: Partial<Record<TipoDadoResposta, Icon>> = { cliente: BuildingsIcon, competencia: CalendarBlankIcon, data: ClockIcon, valor: CurrencyCircleDollarIcon, setor: SquaresFourIcon, procedimento: ListChecksIcon, documento: FileTextIcon }

/**
 * A resposta de um pedido feito ao servidor (modo `api`), no formato `heild.resposta@2`: o que o
 * integrante supôs, o texto dele sem reescrever (com as lacunas no lugar), os cartões visuais e o
 * cartão que espera uma decisão. É relida enquanto o pedido anda.
 */
export function RespostaDoServidor({ pedidoId, pedido, acoes }: { pedidoId: string; /** O que a pessoa escreveu (para escolher o setor e pedir de novo). */ pedido?: string; acoes?: AcoesCartao }) {
  const leitura = usePedidoRespondido(pedidoId)
  const r = leitura?.dados?.resposta
  // A resposta pode chegar antes do cartão dela. Sem a linha, a tela o trataria como cartão da demonstração.
  const cartaoChegou = useTabela('cartao_aprovacao').some((c) => c.id === r?.acao?.cartao_id)
  if (!r) return leitura?.erro ? <p className="text-muted-foreground text-sm">{leitura.erro}</p> : <p className="text-muted-foreground text-sm" aria-live="polite">Buscando a resposta…</p>
  const destino = leitura.dados!.encaminhado_para
  return (
    <div className="flex min-w-0 flex-col gap-2" data-pedido={pedidoId} data-tipo={r.tipo}>
      {destino && <p className="text-muted-foreground text-xs">{r.de.tipo === 'integrante' ? `${r.de.nome} respondeu` : `Passei para ${destino.nome}`}</p>}
      <Suposicoes dados={leitura.dados!} />
      {r.lacunas.length > 0 ? <ComLacunas key={r.acao?.cartao_id ?? pedidoId} pedidoId={pedidoId} dados={leitura.dados!} /> : <p className="text-sm leading-relaxed whitespace-pre-wrap">{r.texto}</p>}
      {r.cartoes.map((c, i) => (
        <Visual key={i} cartao={c} id={`${pedidoId}-v${i}`} acoes={acoes} />
      ))}
      {/* Com lacunas, preencher é a decisão; o mesmo cartão também está na central de aprovações. */}
      {r.acao && !r.lacunas.length && !cartaoChegou && <EsperaDoCartao />}
      {r.acao && !r.lacunas.length && cartaoChegou && <CartaoChat cartao={{ tipo: 'aprovacao', id: r.acao.cartao_id, resumo: r.acao.resumo_humano, argumentos: [], ...(r.acao.expira_em ? { expiraEm: expira(r.acao.expira_em) } : {}) }} acoes={acoes} />}
      {r.opcoes.length > 0 &&
        (acoes?.onEnviar && pedido ? (
          <CartaoChat cartao={{ tipo: 'escolha', id: `${pedidoId}-opcoes`, pergunta: r.titulo, opcoes: r.opcoes.map((o) => ({ rotulo: o.rotulo, texto: `${pedido} (${o.rotulo})` })) }} acoes={acoes} />
        ) : (
          <Visual cartao={{ tipo: 'lista', titulo: r.titulo, itens: r.opcoes.map((o) => o.rotulo) }} id={`${pedidoId}-opcoes`} />
        ))}
    </div>
  )
}

/** O cartão chega em segundos. Se não chegar (a rede caiu, ou ele é de outro setor), a bolha diz isso e para de esperar. */
const LIMITE_DO_CARTAO_MS = 20_000
function EsperaDoCartao() {
  const [passou, setPassou] = useState(false)
  useEffect(() => {
    const t = adiar(() => setPassou(true), LIMITE_DO_CARTAO_MS)
    return () => clearTimeout(t)
  }, [])
  return (
    <p className="text-muted-foreground text-sm" aria-live="polite">
      {passou ? 'O cartão não chegou aqui. Procure por ele em Aprovações; se não estiver lá, quem decide é outra pessoa.' : 'Buscando o cartão…'}
    </p>
  )
}

function expira(iso: string) {
  const dias = Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000)
  return dias <= 0 ? 'expirado' : dias === 1 ? 'expira em 1 dia' : `expira em ${dias} dias`
}

function ComLacunas({ pedidoId, dados }: { pedidoId: string; dados: PedidoRespondido }) {
  const loja = useLoja()
  const r = dados.resposta
  const [valores, setValores] = useState<Record<string, QualquerValor | undefined>>({})
  const [enviando, setEnviando] = useState(false)
  const continuar = async () => {
    if (enviando) return
    setEnviando(true)
    const erro = await preencherLacunas(pedidoId, r.lacunas, valores)
    setEnviando(false)
    if (erro) loja.toastErro(erro)
  }
  return (
    <div className="bg-card shadow-contorno rounded-lg p-3" aria-busy={enviando}>
      <RascunhoComLacunas
        partes={partesDaResposta(r.texto, r.lacunas)}
        valores={valores}
        onPreencher={(id, v) => setValores((x) => ({ ...x, [id]: v }))}
        onContinuar={() => void continuar()}
        rotuloContinuar={enviando ? 'Retomando…' : 'Continuar'}
      />
    </div>
  )
}

/** O que o integrante supôs (e o destino que o Assistente escolheu), só para ler: o servidor não refaz um pedido já aberto. */
function Suposicoes({ dados }: { dados: PedidoRespondido }) {
  const loja = useLoja()
  const lacunas = new Set(dados.resposta.lacunas.map((l) => l.campo))
  const lista = [...(dados.suposicao_de_rota ? [dados.suposicao_de_rota] : []), ...dados.resposta.suposicoes].filter((s) => s.valor !== null && !lacunas.has(s.campo))
  if (!lista.length) return null
  const texto = (s: SuposicaoServidor) => {
    const v = String(s.valor)
    if (s.tipo === 'cliente') return loja.clientes.find((c) => c.id === v)?.nome ?? s.opcoes.find((o) => o.valor === s.valor)?.rotulo ?? v
    if (s.tipo === 'documento') return loja.documentos.find((d) => d.id === v)?.nome ?? 'o arquivo anexado'
    if (s.tipo === 'setor') return rotuloSetorCurto[v as SetorIntegrante] ?? v
    if (s.tipo === 'competencia') return competenciaParaTela(v)
    if (s.tipo === 'data') return textoDoValor({ tipo: 'data' }, v)
    if (s.tipo === 'categoria') return v.replace(/_/g, ' ')
    return s.opcoes.find((o) => o.valor === s.valor)?.rotulo ?? v
  }
  return (
    <ul aria-label="O que eu supus" className="bg-sunken/60 flex flex-col gap-1 rounded-lg px-3 py-2 text-sm">
      {lista.map((s) => {
        const I = ICONES[s.tipo] ?? TextTIcon
        return (
          <li key={s.campo} className="flex min-w-0 items-center gap-2">
            <I className="text-muted-foreground size-4 shrink-0" aria-hidden />
            <span className="min-w-0">
              {s.rotulo} <b className="font-medium">{texto(s)}</b>
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function Visual({ cartao, id, acoes }: { cartao: CartaoVisual; id: string; acoes?: AcoesCartao }) {
  if (cartao.tipo === 'tabela')
    return <CartaoChat cartao={{ tipo: 'tabela', id, titulo: cartao.titulo, colunas: cartao.colunas.map((c, i) => ({ chave: `c${i}`, rotulo: c })), linhas: cartao.linhas.map((l) => Object.fromEntries(l.map((v, i) => [`c${i}`, String(v)]))) }} acoes={acoes} />
  return (
    <div className="bg-card shadow-contorno flex flex-col gap-1 rounded-lg p-3 text-sm">
      <p className="font-medium">{cartao.titulo}</p>
      {cartao.tipo === 'aviso' ? (
        <p>{cartao.texto}</p>
      ) : (
        <ul className="list-disc pl-5">
          {cartao.itens.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

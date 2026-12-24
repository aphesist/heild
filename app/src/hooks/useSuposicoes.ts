import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { assistenteNoServidor, preverSuposicoes, suposicoesParaTela } from '@/ambiente/assistente-servidor'
import { useLoja } from '@/ambiente/loja'
import type { LinhaSuposicao, QualquerValor } from '@/components/kit/valor-editavel'
import { HOJE_DEMO } from '@/dados/obrigacoes-setor'
import { COMPETENCIA } from '@/dados/painel-s03'
import type { PreviaServidor } from '@/dados/resposta-heild'
import { suporDoTexto, type CampoSuposicao, type Suposicao } from '@/lib/suposicoes'
import { configDoCampo, contextoSuposicoes } from '@/lib/suposicoes-heild'
import { suporComIa, type PadroesSuposicao } from '@/lib/suposicoes-ia'
import { adiar } from '@/nucleo/continuar'

/** Pausa entre teclas antes de perguntar ao servidor. */
const ESPERA_TECLAS = 350

const ORDEM: CampoSuposicao[] = ['cliente', 'competencia', 'setor', 'valor', 'prazo']

/**
 * Feedforward de um pedido (fase 6): a regra supõe na hora, enquanto a pessoa
 * escreve; o serviço simulado de IA completa o que faltou um instante depois;
 * o que a pessoa corrigir na faixa vale até o pedido ser enviado.
 */
export function useSuposicoes(texto: string, padroes: PadroesSuposicao = {}, ativo = true) {
  const loja = useLoja()
  const ctx = useMemo(() => contextoSuposicoes(loja.clientes, COMPETENCIA, HOJE_DEMO), [loja.clientes])
  const curto = !ativo || texto.trim().length < 4
  const daRegra = useMemo(() => (curto ? [] : suporDoTexto(texto, ctx)), [curto, texto, ctx])
  const [daIa, setDaIa] = useState<Suposicao[]>([])
  const [carregando, setCarregando] = useState(false)
  // Modo `api`: o que o servidor supõe do mesmo texto (o destino do pedido e o que falta anexar).
  const [doServidor, setDoServidor] = useState<PreviaServidor | null>(null)
  const [daPessoa, setDaPessoa] = useState<Partial<Record<CampoSuposicao, Suposicao>>>({})
  const rodada = useRef(0)
  const { clienteId, setor } = padroes

  useEffect(() => {
    const minha = ++rodada.current
    if (curto) {
      setDaIa([])
      setCarregando(false)
      return
    }
    setCarregando(true)
    const t = adiar(() => {
      void suporComIa(texto, daRegra, ctx, { clienteId, setor }).then((extra) => {
        if (minha !== rodada.current) return
        setDaIa(extra)
        setCarregando(false)
      })
    }, 250)
    return () => window.clearTimeout(t)
  }, [curto, texto, daRegra, ctx, clienteId, setor])

  // A cada pausa de digitação a prévia é pedida de novo; a anterior é cancelada, e uma resposta velha nunca passa na frente.
  const clienteSuposto = String(daPessoa.cliente?.valor ?? daRegra.find((s) => s.campo === 'cliente')?.valor ?? daIa.find((s) => s.campo === 'cliente')?.valor ?? clienteId ?? '')
  const competenciaDita = daPessoa.competencia?.valor
  useEffect(() => {
    if (!assistenteNoServidor()) return
    if (curto) {
      setDoServidor(null)
      return
    }
    const corte = new AbortController()
    const t = adiar(() => {
      preverSuposicoes(texto, { clienteId: clienteSuposto || undefined, competencia: competenciaDita ? String(competenciaDita) : undefined }, corte.signal).then(
        (p) => !corte.signal.aborted && setDoServidor(p),
        // Cancelada ou sem conexão: as suposições da própria tela continuam valendo.
        () => {},
      )
    }, ESPERA_TECLAS)
    return () => {
      window.clearTimeout(t)
      corte.abort()
    }
  }, [curto, texto, clienteSuposto, competenciaDita])

  useEffect(() => {
    if (curto) setDaPessoa({})
  }, [curto])

  const suposicoes = useMemo(() => {
    const porCampo = new Map<CampoSuposicao, Suposicao>()
    for (const s of [...daIa, ...daRegra]) if (!porCampo.has(s.campo) || s.origem === 'regra') porCampo.set(s.campo, s)
    // O servidor diz para onde o pedido vai de verdade: o setor dele vale mais que o palpite da tela. Nos outros campos, só completa.
    for (const s of suposicoesParaTela(doServidor?.suposicoes ?? [])) {
      const antes = porCampo.get(s.campo)
      if (!antes || antes.origem === 'padrao' || s.campo === 'setor') porCampo.set(s.campo, { ...s, trecho: antes?.trecho })
    }
    for (const s of Object.values(daPessoa)) if (s) porCampo.set(s.campo, { ...s, trecho: porCampo.get(s.campo)?.trecho })
    return ORDEM.map((c) => porCampo.get(c)).filter(Boolean) as Suposicao[]
  }, [daRegra, daIa, daPessoa, doServidor])

  const linhas: LinhaSuposicao[] = useMemo(() => suposicoes.map((s) => ({ s, ...configDoCampo(s.campo, loja.clientes) })), [suposicoes, loja.clientes])
  const mudar = useCallback((campo: CampoSuposicao, valor: QualquerValor) => setDaPessoa((x) => ({ ...x, [campo]: { campo, valor: valor as string | number, origem: 'pessoa' } })), [])
  const limpar = useCallback(() => setDaPessoa({}), [])
  const previa = useMemo(() => (curto || !doServidor ? undefined : { procedimento: doServidor.procedimento?.nome, faltam: doServidor.lacunas.filter((l) => l.campo !== 'cliente_id' || !clienteSuposto).map((l) => l.rotulo.toLowerCase()) }), [curto, doServidor, clienteSuposto])
  return { suposicoes, linhas, carregando: carregando && !curto, previa, mudar, limpar }
}

/** As linhas de um resumo já gravado (na resposta), com o seletor de cada campo. */
export function useLinhasSuposicao(suposicoes: Suposicao[] | undefined): LinhaSuposicao[] {
  const loja = useLoja()
  return useMemo(() => (suposicoes ?? []).map((s) => ({ s, ...configDoCampo(s.campo, loja.clientes) })), [suposicoes, loja.clientes])
}

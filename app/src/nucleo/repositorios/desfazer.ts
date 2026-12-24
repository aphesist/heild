import { banco } from '../banco'
import { comOQueMostrava, igual, mesmoConteudo, MudouDepois, semAMudanca, semOQueMostrava, type Mudanca } from '../banco/diario'
import type { NomeTabela, Registro, RegistroTela } from '../modelo/entidades'
import { ErroPermissao } from '../permissoes/autorizar'
import { nomeDoAtor } from '../permissoes/perfil'
import { contextoAtual } from './contexto'
import { repos } from './index'
import { agora, registrarEvento, Repositorio } from './repositorio'

declare const doDiario: unique symbol
/**
 * O que o aviso com "Desfazer" aceita. Só as funções deste arquivo produzem: uma
 * volta escrita à mão (a cópia de antes regravada, a ação refeita ao contrário)
 * não compila, porque apaga o que mudou no meio.
 */
export type Devolver = (() => void) & { readonly [doDiario]: true }
const devolver = (f: () => void) => f as Devolver

export interface OpcoesDesfazer {
  /** Confere, na hora de desfazer, o que a comparação das linhas não vê. Lança o erro com o motivo. */
  conferir?: () => void
  /** Depois de voltar: o que é só da tela (fechar um aviso, soltar uma seleção). */
  aoVoltar?: () => void
  /** Valor que vive só na tela: roda no lugar, e só quando a ação não gravou nada no banco. */
  soDaTela?: () => void
}

/**
 * Desfazer pela linha inteira. `anotando` roda a ação e devolve, junto do
 * resultado, a função que põe de volta tudo o que ela gravou. Um só caminho
 * para o `ValorEditavel` e para os avisos com "Desfazer" das telas.
 *
 *   loja.fazerComDesfazer('Prazo mudado', () => acoesTarefa.reprogramar(t.id, data))
 */
export function anotando<R>(fazer: () => R, oQue: string, { conferir, aoVoltar, soDaTela }: OpcoesDesfazer = {}): { resultado: R; desfazer: Devolver; gravou: boolean } {
  const { resultado, mudancas } = banco.comDiario(fazer)
  const gravou = mudancas.length > 0
  // A prova do desfazer (scripts/qa-desfazer.cjs) confere cada ação na hora em que ela acontece.
  ;(globalThis as { __provaDesfazer?: (p: object) => void }).__provaDesfazer?.({ mudancas, oQue, banco, desfazer: () => desfazerMudancas(mudancas, oQue) })
  return {
    resultado,
    gravou,
    desfazer: devolver(() => {
      if (!gravou) return soDaTela?.()
      conferir?.()
      desfazerMudancas(mudancas, oQue)
      aoVoltar?.()
    }),
  }
}

/** Várias ações num aviso só: a última volta primeiro. */
export const devolverTodas = (voltas: Devolver[], aoVoltar?: () => void): Devolver =>
  devolver(() => {
    for (const v of [...voltas].reverse()) v()
    aoVoltar?.()
  })

/** Valor que muda ao longo de um gesto (arrastar um widget), e não numa ação só: volta o que o gesto levou. */
export const devolverValor = <T,>({ antes, depois, mudar }: { antes: T; depois: T; mudar: (f: (atual: T) => T) => void }): Devolver => devolver(() => mudar((atual) => semAMudanca(antes, depois, atual) as T))

const porTabela = () => {
  const m = new Map<NomeTabela, Repositorio<NomeTabela>>()
  for (const r of [...Object.values(repos), ...Object.values(repos.bpo)]) if (r instanceof Repositorio) m.set(r.tabela, r as unknown as Repositorio<NomeTabela>)
  return m
}

const sem = (r: object) => ({ ...r, atualizado_em: null })

export function desfazerMudancas(mudancas: Mudanca[], oQue: string) {
  // Confere tudo antes de gravar: ou volta inteiro, ou não volta nada.
  const voltas = mudancas.map((m) => {
    const atual = banco.obter(m.tabela, m.id) as Registro | undefined
    if (!m.antes) {
      if (!atual) return { m, linha: undefined, tirar: false }
      if (m.inicial === undefined) {
        // Linha que a ação criou: sai inteira, a não ser que alguém já tenha mexido nela.
        if (!mesmoConteudo(atual, m.depois)) throw new MudouDepois()
        return { m, linha: undefined, tirar: true }
      }
      const [d, a] = [m.depois as RegistroTela, atual as RegistroTela]
      const base = comOQueMostrava(m.inicial, d.valor, m.inicial)
      const valor = semOQueMostrava(semAMudanca(base, d.valor, a.valor), m.inicial, base)
      return igual(valor, m.inicial) ? { m, linha: undefined, tirar: true } : { m, linha: { ...a, valor }, tirar: false }
    }
    // A ação tirou a linha: ela volta, a não ser que outra já esteja no lugar.
    if (!m.depois) {
      if (atual && !mesmoConteudo(atual, m.antes)) throw new MudouDepois()
      return { m, linha: m.antes, tirar: false }
    }
    // Excluída depois: desfazer a edição não a traz de volta.
    if (!atual) throw new MudouDepois(true)
    const antes = comOQueMostrava(m.antes, m.depois, m.tabela === 'registro_tela' ? { valor: m.inicial } : m.padrao) as Record<string, unknown>
    const volta = semAMudanca(sem(antes), sem(m.depois), sem(atual))
    // O que voltou ao padrão deixa de estar gravado, como era antes.
    const linha = semOQueMostrava(volta, m.antes, antes) as Record<string, unknown>
    return { m, linha: { ...linha, atualizado_em: agora() } as unknown as typeof m.antes, tirar: false }
  })
  const repositorios = porTabela()
  const ctx = contextoAtual()
  for (const { m, linha, tirar } of voltas) {
    if (!m.ferramenta || (!linha && !tirar)) continue
    const alvo = repositorios.get(m.tabela)
    if (alvo && !alvo.permite(m.ferramenta, (linha ?? m.depois) as never)) throw new ErroPermissao(m.ferramenta, 'Você não pode mais mudar isto.')
  }
  // Uma transação só: uma recusa no meio não deixa metade desfeita.
  banco.transacao((tx) => {
    let contou = false
    for (const { m, linha, tirar } of voltas) {
      const alvo = m.ferramenta ? repositorios.get(m.tabela) : undefined
      if (linha && alvo) {
        alvo.reverter(linha as never, { ferramenta: m.ferramenta, tx })
        contou = true
      } else if (linha) tx.gravar(m.tabela, linha as never)
      else if (tirar) tx.remover(m.tabela, m.id)
    }
    const cliente_id = voltas.map(({ m }) => (m.antes ?? m.depois) as { cliente_id?: string | null }).find((r) => r?.cliente_id)?.cliente_id ?? mudancas[0]?.cliente_id ?? null
    if (!contou) registrarEvento(tx, ctx, { cliente_id, nome: 'tela.desfazer', ferramenta: 'evento.listar', texto: `${nomeDoAtor(ctx.ator)} desfez: ${oQue}` })
  })
}

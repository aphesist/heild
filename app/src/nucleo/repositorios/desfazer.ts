import { banco } from '../banco'
import { semAMudanca, type Mudanca } from '../banco/diario'
import type { NomeTabela, Registro, RegistroTela } from '../modelo/entidades'
import { ErroPermissao } from '../permissoes/autorizar'
import { nomeDoAtor } from '../permissoes/perfil'
import { contextoAtual } from './contexto'
import { repos } from './index'
import { agora, registrarEvento, Repositorio } from './repositorio'

/**
 * Desfazer pela linha inteira. `anotando` roda a ação e devolve, junto do
 * resultado, a função que põe de volta tudo o que ela gravou. Um só caminho
 * para o `ValorEditavel` e para os avisos com "Desfazer" das telas.
 *
 *   const { desfazer } = anotando(() => acoesTarefa.reprogramar(t.id, data), 'Prazo interno')
 *   loja.toastDesfazer(`Prazo interno: ${data}`, desfazer)
 */
export function anotando<R>(fazer: () => R, oQue: string): { resultado: R; desfazer: () => void; gravou: boolean } {
  const { resultado, mudancas } = banco.comDiario(fazer)
  return { resultado, gravou: mudancas.length > 0, desfazer: () => desfazerMudancas(mudancas, oQue) }
}

const porTabela = () => {
  const m = new Map<NomeTabela, Repositorio<NomeTabela>>()
  for (const r of [...Object.values(repos), ...Object.values(repos.bpo)]) if (r instanceof Repositorio) m.set(r.tabela, r as unknown as Repositorio<NomeTabela>)
  return m
}

export function desfazerMudancas(mudancas: Mudanca[], oQue: string) {
  // Confere tudo antes de gravar: ou volta inteiro, ou não volta nada.
  const voltas = mudancas.map((m) => {
    const atual = banco.obter(m.tabela, m.id) as Registro | undefined
    if (!m.antes) {
      if (!atual || m.inicial === undefined) return { m, linha: undefined, tirar: !!atual }
      const [d, a] = [m.depois as RegistroTela, atual as RegistroTela]
      const valor = semAMudanca(m.inicial, d.valor, a.valor)
      return valor === m.inicial ? { m, linha: undefined, tirar: true } : { m, linha: { ...a, valor }, tirar: false }
    }
    if (!atual || !m.depois) return { m, linha: m.antes, tirar: false }
    // O carimbo de quando mudou não é conteúdo: não conta como mudança de outra pessoa.
    const sem = (r: object) => ({ ...r, atualizado_em: null })
    return { m, linha: { ...(semAMudanca(sem(m.antes), sem(m.depois), sem(atual)) as typeof m.antes), atualizado_em: agora() }, tirar: false }
  })
  const repositorios = porTabela()
  const ctx = contextoAtual()
  for (const { m, linha } of voltas) {
    if (!m.ferramenta || !linha) continue
    const alvo = repositorios.get(m.tabela)
    if (alvo && !alvo.permite(m.ferramenta, linha as never)) throw new ErroPermissao(m.ferramenta, 'Você não pode mais mudar isto.')
  }
  let contou = false
  for (const { m, linha } of voltas) {
    if (!linha || !m.ferramenta) continue
    repositorios.get(m.tabela)?.reverter(linha as never, { ferramenta: m.ferramenta })
    contou = true
  }
  banco.transacao((tx) => {
    for (const { m, linha, tirar } of voltas) {
      if (linha && !(m.ferramenta && repositorios.has(m.tabela))) tx.gravar(m.tabela, linha as never)
      else if (tirar) tx.remover(m.tabela, m.id)
    }
    if (!contou) registrarEvento(tx, ctx, { nome: 'tela.desfazer', ferramenta: 'evento.listar', texto: `${nomeDoAtor(ctx.ator)} desfez: ${oQue}` })
  })
}

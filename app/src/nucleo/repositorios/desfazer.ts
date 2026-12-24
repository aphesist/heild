import { banco } from '../banco'
import { igual, MudouDepois, semAMudanca, type Mudanca } from '../banco/diario'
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

// O carimbo de quando mudou não é conteúdo: não conta como mudança de outra pessoa.
const sem = (r: object) => ({ ...r, atualizado_em: null })

export function desfazerMudancas(mudancas: Mudanca[], oQue: string) {
  // Confere tudo antes de gravar: ou volta inteiro, ou não volta nada.
  const voltas = mudancas.map((m) => {
    const atual = banco.obter(m.tabela, m.id) as Registro | undefined
    if (!m.antes) {
      if (!atual) return { m, linha: undefined, tirar: false }
      if (m.inicial === undefined) {
        // Linha que a ação criou: sai inteira, a não ser que alguém já tenha mexido nela.
        if (!igual(sem(atual), sem(m.depois!))) throw new MudouDepois()
        return { m, linha: undefined, tirar: true }
      }
      const [d, a] = [m.depois as RegistroTela, atual as RegistroTela]
      const valor = semAMudanca(m.inicial, d.valor, a.valor)
      return igual(valor, m.inicial) ? { m, linha: undefined, tirar: true } : { m, linha: { ...a, valor }, tirar: false }
    }
    // A ação tirou a linha: ela volta, a não ser que outra já esteja no lugar.
    if (!m.depois) {
      if (atual && !igual(sem(atual), sem(m.antes))) throw new MudouDepois()
      return { m, linha: m.antes, tirar: false }
    }
    // Excluída depois: desfazer a edição não a traz de volta.
    if (!atual) throw new MudouDepois()
    const volta = semAMudanca(sem({ ...m.antes, ...m.padrao }), sem(m.depois), sem(atual)) as Record<string, unknown>
    // Voltou tudo ao padrão: a linha fica como era, sem o grupo.
    for (const k of Object.keys(m.padrao ?? {})) if (igual(volta[k], m.padrao![k])) volta[k] = (m.antes as unknown as Record<string, unknown>)[k]
    return { m, linha: { ...volta, atualizado_em: agora() } as unknown as typeof m.antes, tirar: false }
  })
  const repositorios = porTabela()
  const ctx = contextoAtual()
  for (const { m, linha } of voltas) {
    if (!m.ferramenta || !linha) continue
    const alvo = repositorios.get(m.tabela)
    if (alvo && !alvo.permite(m.ferramenta, linha as never)) throw new ErroPermissao(m.ferramenta, 'Você não pode mais mudar isto.')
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
    const cliente_id = voltas.map(({ m }) => (m.antes ?? m.depois) as { cliente_id?: string | null }).find((r) => r?.cliente_id)?.cliente_id ?? null
    if (!contou) registrarEvento(tx, ctx, { cliente_id, nome: 'tela.desfazer', ferramenta: 'evento.listar', texto: `${nomeDoAtor(ctx.ator)} desfez: ${oQue}` })
  })
}

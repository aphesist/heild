import { SemQuebra } from '@/lib/siglas'
import { useConfirmar } from '@/components/kit/confirmar'
import { SeloDemonstracao } from '@/components/kit/selo-demonstracao'

/** Multa estimada ao passar do prazo legal (demonstração: o valor real vem da regra da obrigação). */
export const multaEstimada = (setor: string) =>
  setor === 'dp' ? 'R$ 402,54 por evento do eSocial em atraso, mais juros' : setor === 'fiscal' ? 'a partir de R$ 50,00 por declaração em atraso, mais juros sobre o tributo' : setor === 'contabil' ? 'multa por atraso na escrituração, proporcional ao período' : 'multa e juros conforme a obrigação'

const diaMes = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

/**
 * Mudar o prazo interno para depois do legal sempre pergunta antes, com a multa
 * estimada: no calendário, na ficha da tarefa e onde mais o prazo se edite.
 * Devolve `true` quando pode gravar.
 */
export function useConfirmarPrazo() {
  const confirmar = useConfirmar()
  return async (t: { titulo: string; setor: string; legal?: string | null }, novo: string): Promise<boolean> => {
    if (!t.legal || novo <= t.legal) return true
    const ok = await confirmar({
      titulo: 'Passar do prazo legal?',
      descricao: (
        <span className="flex flex-col gap-2">
          <span>
            O prazo legal de <SemQuebra>{t.titulo}</SemQuebra> é {diaMes(t.legal)}; o novo prazo interno ({diaMes(novo)}) fica depois dele.
          </span>
          <span>
            Multa estimada: {multaEstimada(t.setor)}. <SeloDemonstracao fonte="estimativa" />
          </span>
        </span>
      ),
      acao: 'Reprogramar mesmo assim',
      perigo: true,
    })
    return !!ok
  }
}

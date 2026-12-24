import { Children, type ReactNode } from 'react'
import siglas from '@/lib/siglas.json'

/**
 * Código de atividade ("FIS-019") e sigla com hífen ("NF-e", "e-CAC": a lista fechada é `siglas.json`, a mesma da
 * régua) não quebram no hífen, e "R$" não se separa do valor. Só na exibição: o texto continua com o hífen comum, no
 * dado, na busca e na cópia. Título, rótulo, selo, célula e descrição do kit já passam por aqui.
 */
const CODIGO = new RegExp(`(\\p{Lu}{2,4}-\\d{2,4}(?!\\d)|R\\$\\s?[\\d.,]*\\d|(?<![\\p{L}\\d-])(?:${siglas.join('|')})s?(?![\\p{L}\\d]))`, 'u')
export const temCodigo = (texto: string) => CODIGO.test(texto)

/** Um elemento só em volta dos pedaços: dentro de um título ou botão flexível, cada pedaço solto viraria uma coluna. */
const partir = (texto: string): ReactNode =>
  !temCodigo(texto) ? texto : (
    <span className="min-w-0">
      {texto.split(CODIGO).map((p, i) =>
        i % 2 ? (
          <span key={i} className="whitespace-nowrap">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </span>
  )

/** Aceita o texto ou os filhos de um elemento: só os pedaços de texto mudam, e só quando há o que segurar. */
export function semQuebrarCodigo(no: ReactNode): ReactNode {
  if (typeof no === 'string') return partir(no)
  if (!Array.isArray(no) || !no.some((f) => typeof f === 'string' && temCodigo(f))) return no
  // `{n} NFS-e` chega em dois pedaços: juntos, o número fica no texto da frase, e não solto ao lado de um elemento.
  const juntos = no.reduce<ReactNode[]>((xs, f) => {
    const antes = xs.at(-1)
    if ((typeof f === 'string' || typeof f === 'number') && typeof antes === 'string') return [...xs.slice(0, -1), antes + f]
    return [...xs, typeof f === 'number' ? String(f) : f]
  }, [])
  return Children.map(juntos, (f) => (typeof f === 'string' ? partir(f) : f))
}

/**
 * O texto escrito direto numa tela (`<p>…</p>`): a regra das siglas, no build, pede este elemento onde há código. É um
 * elemento só, para o texto não virar várias colunas dentro de um botão ou de uma linha flexível.
 */
export const SemQuebra = ({ children }: { children: ReactNode }) => <span className="min-w-0">{semQuebrarCodigo(children)}</span>

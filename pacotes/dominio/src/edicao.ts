import { canonizar } from './canonico'

/** Id de qualquer registro, com o cliente e o setor do cartão entre eles. */
const ID = /(^|_)ids?$|[a-z]Ids?$/
export const campoDeId = (caminho: string): boolean => ID.test(caminho.slice(caminho.lastIndexOf('.') + 1))

const igual = (a: unknown, b: unknown) => canonizar(a ?? null) === canonizar(b ?? null)
const partes = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null)

/**
 * A edição no cartão de aprovação é fechada por padrão: o passo do procedimento, ou a ferramenta do
 * catálogo, declara em `editaveis` os campos que quem aprova pode mudar (`corpo`, `campos.titulo`; o que
 * está dentro de um campo declarado vai junto). Id nunca muda, nem declarado: quem aprova corrige o que
 * o ato diz, e não sobre qual registro, cliente ou setor ele recai.
 * Devolve o primeiro campo mudado que não se edita, ou null.
 */
export function campoNaoEditavel(de: unknown, para: unknown, editaveis: readonly string[] = []): string | null {
  const conferir = (antes: unknown, depois: unknown, caminho: string, declarado: boolean): string | null => {
    if (igual(antes, depois)) return null
    const aberto = declarado || editaveis.includes(caminho)
    if (campoDeId(caminho)) return caminho
    const [a, b] = [partes(antes), partes(depois)]
    if ((a || b) && (a || antes == null) && (b || depois == null)) {
      const dentro = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])]
      for (const k of dentro) {
        const fora = conferir(a?.[k], b?.[k], caminho ? `${caminho}.${k}` : k, aberto)
        if (fora !== null) return fora
      }
      // Mudou por dentro só no que se edita. Vazio que aparece, some ou troca de forma conta como o próprio campo.
      if (dentro.some((k) => !igual(a?.[k], b?.[k]))) return null
    }
    return aberto ? null : caminho
  }
  return conferir(de, para, '', false)
}

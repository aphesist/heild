import { canonizar } from './canonico'

/** O que diz sobre quem ou sobre o quê o ato recai: id de qualquer registro, CNPJ, CPF e chave. */
const IDENTIFICA = /(^|_)(ids?|cnpj|cpf|chave)$|[a-z](Ids?|IDs?|Cnpj|CNPJ|Cpf|CPF|Chave)$|^(ID|CNPJ|CPF)$/
export const campoDeId = (caminho: string): boolean => IDENTIFICA.test(caminho.slice(caminho.lastIndexOf('.') + 1))

/** Ausente e `null` são coisas diferentes: `null` escrito apaga o que está no registro. */
export const mesmoValor = (a: unknown, b: unknown): boolean => (a === undefined) === (b === undefined) && canonizar(a) === canonizar(b)
/** O campo que o objeto tem de seu: `constructor` e `toString` herdados não contam. */
const campo = (o: Record<string, unknown> | null, k: string) => (o && Object.hasOwn(o, k) ? o[k] : undefined)
const partes = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null)

/**
 * A edição no cartão de aprovação é fechada por padrão: o passo do procedimento, ou a ferramenta do
 * catálogo, declara em `editaveis` os campos que quem aprova pode mudar (`corpo`, `campos.titulo`; o que
 * está dentro de um campo declarado vai junto). Id, CNPJ, CPF e chave nunca mudam, nem declarados: quem aprova corrige o que
 * o ato diz, e não sobre qual registro, cliente ou setor ele recai.
 * Devolve o primeiro campo mudado que não se edita, ou null.
 */
export function campoNaoEditavel(de: unknown, para: unknown, editaveis: readonly string[] = []): string | null {
  const conferir = (antes: unknown, depois: unknown, caminho: string, declarado: boolean): string | null => {
    if (mesmoValor(antes, depois)) return null
    const aberto = declarado || editaveis.includes(caminho)
    if (campoDeId(caminho)) return caminho
    const [a, b] = [partes(antes), partes(depois)]
    // Objeto que vira `null` ou texto, ou o contrário, é mudança do próprio campo, e não só do que está dentro.
    const mesmaForma = (a || antes === undefined) && (b || depois === undefined)
    if ((a || b) && (mesmaForma || aberto)) {
      const dentro = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])]
      for (const k of dentro) {
        const fora = conferir(campo(a, k), campo(b, k), caminho ? `${caminho}.${k}` : k, aberto)
        if (fora !== null) return fora
      }
      // Mudou por dentro só no que se edita. Vazio que aparece ou some conta como o próprio campo.
      if (mesmaForma && dentro.some((k) => !mesmoValor(campo(a, k), campo(b, k)))) return null
    }
    return aberto ? null : caminho
  }
  return conferir(de, para, '', false)
}

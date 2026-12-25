import { adiar, comDecisao, decisaoEmCurso, type DecisaoEmCurso, sessaoDaTela } from '@/nucleo/continuar'

/**
 * Os trabalhos simulados que esta aba começou, e de quem são. No modo `api` o banco é de todos, e na mesma aba podem
 * entrar várias contas: só quem começou um trabalho o conclui, com a credencial dela. Quem entrou depois o vê, como
 * qualquer colega, e não grava nada dele.
 *
 * A lista sobrevive ao recarregar. Quando a dona volta, o trabalho que ninguém decidiu segue de onde estava. O que uma
 * decisão pôs para andar, e o que já estava entregando o resultado, não se retomam (não se sabe mais o que falta):
 * aparecem interrompidos, e ela é avisada.
 */
const CHAVE = 'heild:trabalhos-daqui'
interface Daqui {
  uid: string
  conta: string | null
  /** Quem o pôs para andar foi a decisão de um cartão. */
  decisao?: boolean
  /** Terminou, e está escrevendo o resultado; depois, tudo o que ele fazia foi feito; ou parou no meio, e a dona já leu. */
  fase?: 'entregando' | 'entregue' | 'parou'
}
/** O que só a página de agora sabe: a sessão em que ele anda e a decisão de que ele depende. */
const vivos = new Map<string, { sessao: number; decisao: DecisaoEmCurso | null }>()

const ler = (): Daqui[] => {
  try {
    // Antes a lista era só de ids, sem dizer de quem: esses não se concluem aqui.
    return (JSON.parse(sessionStorage.getItem(CHAVE) ?? '[]') as (Daqui | string)[]).filter((x): x is Daqui => typeof x === 'object')
  } catch {
    return []
  }
}
const guardar = (lista: Daqui[]) => {
  try {
    sessionStorage.setItem(CHAVE, JSON.stringify(lista.slice(-50)))
  } catch {
    /* sem armazenamento, o trabalho só não termina depois de recarregar */
  }
}
const mudarFase = (uid: string, fase: Daqui['fase']) => guardar(ler().map((x) => (x.uid === uid ? { ...x, fase } : x)))
const vivo = (uid: string) => {
  const v = vivos.get(uid)
  return v && v.sessao === sessaoDaTela() ? v : undefined
}

export function anotarTrabalho(uid: string, conta: string | null) {
  const decisao = decisaoEmCurso()
  vivos.set(uid, { sessao: sessaoDaTela(), decisao })
  guardar([...ler(), { uid, conta, ...(decisao ? { decisao: true } : {}) }])
}
/** Quem está na tela é quem começou este trabalho, nesta aba, e ele não parou no meio. */
export const ehDaConta = (uid: string, conta: string | null) => ler().some((x) => x.uid === uid && x.conta === conta && x.fase !== 'parou')
/** Pode terminar agora? Devolve a decisão de que ele depende (ou nula), ou `false`: não é desta conta, foi interrompido, ou a decisão não valeu. */
export function podeConcluir(uid: string, conta: string | null): { decisao: DecisaoEmCurso | null } | false {
  const x = ler().find((x) => x.uid === uid && x.conta === conta)
  if (!x || x.fase) return false
  const v = vivo(uid)
  if (!v) return x.decisao ? false : { decisao: null }
  return v.decisao?.parou ? false : { decisao: v.decisao }
}
/** Termina os que esta conta pode terminar, cada um como efeito da decisão que o pôs para andar. */
export function concluirProntos<T extends { uid: string }>(prontos: T[], conta: string | null, concluir: (t: T) => void) {
  for (const t of prontos) {
    const pode = podeConcluir(t.uid, conta)
    if (pode) comDecisao(pode.decisao, () => concluir(t))
  }
}
/** Ele terminou e vai escrever o resultado, o que leva um tempo: se a sessão acabar antes de `trabalhoEntregue`, a dona fica sabendo. */
export function entregarTrabalho(uid: string) {
  vivos.set(uid, { sessao: sessaoDaTela(), decisao: vivos.get(uid)?.decisao ?? null })
  mudarFase(uid, 'entregando')
}
/** Tudo o que ele fazia terá sido feito daqui a `ms`. */
export const trabalhoEntregue = (uid: string, ms: number) =>
  adiar(() => {
    vivos.delete(uid)
    mudarFase(uid, 'entregue')
  }, ms)
/** Os trabalhos desta conta que pararam no meio: a sessão ou a página em que andavam acabou. */
export const interrompidos = (conta: string | null) => ler().filter((x) => x.conta === conta && (x.fase === 'entregando' || (x.decisao && !x.fase)) && !vivo(x.uid)).map((x) => x.uid)
/** A dona já leu que ele parou. */
export const darPorParado = (uid: string) => mudarFase(uid, 'parou')

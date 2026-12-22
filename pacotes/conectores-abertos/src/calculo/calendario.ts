import { diaDaSemana, diasEntre, somarDias } from '../nucleo/datas.ts'
import { ErroFonte } from '../nucleo/erro.ts'
import type { Fonte, Procedencia } from '../nucleo/fonte.ts'
import { feriados } from '../fontes/feriados.ts'

/**
 * `bancario`: sem expediente bancário (nacionais mais Carnaval e Corpus Christi, que não são
 * feriado em lei). `nacional`: só os feriados de lei. Estadual e municipal entram por quem chama.
 */
export type TipoCalendario = 'bancario' | 'nacional'
const SO_BANCARIO = new Set(['Carnaval', 'Corpus Christi'])

export class Calendario {
  private readonly anos = new Map<number, Promise<Map<string, string>>>()
  readonly procedencias: Procedencia[] = []

  constructor(
    private readonly fonte: Fonte,
    readonly tipo: TipoCalendario = 'bancario',
    private readonly adicionais: string[] = [],
  ) {}

  private ano(ano: number) {
    let p = this.anos.get(ano)
    if (!p) {
      p = feriados(this.fonte, ano).then((r) => {
        this.procedencias.push(r.procedencia)
        return new Map(r.feriados.filter((f) => this.tipo === 'bancario' || !SO_BANCARIO.has(f.nome)).map((f) => [f.data, f.nome]))
      })
      this.anos.set(ano, p)
    }
    return p
  }

  async motivoDeNaoSerUtil(d: string): Promise<string | null> {
    const semana = diaDaSemana(d)
    const feriado = (await this.ano(Number(d.slice(0, 4)))).get(d)
    if (feriado) return feriado
    if (this.adicionais.includes(d)) return 'Feriado informado'
    return semana === 0 ? 'Domingo' : semana === 6 ? 'Sábado' : null
  }

  async util(d: string) {
    return (await this.motivoDeNaoSerUtil(d)) === null
  }

  /** O primeiro dia útil em `d` ou depois (`sentido` −1: em `d` ou antes). */
  async ajustar(d: string, sentido: 1 | -1 = 1) {
    for (let x = d, n = 0; n < 40; n++, x = somarDias(x, sentido)) if (await this.util(x)) return x
    throw new ErroFonte('ENTRADA_INVALIDA', 'Não há dia útil perto dessa data.', 'calendario')
  }

  async somar(d: string, dias: number) {
    let x = d
    for (let falta = Math.abs(dias); falta > 0; ) {
      x = somarDias(x, dias < 0 ? -1 : 1)
      if (await this.util(x)) falta--
    }
    return x
  }

  /** Dias úteis depois de `de` até `ate`, inclusive (a contagem de prazo que começa no dia seguinte). */
  async contar(de: string, ate: string) {
    if (ate < de) throw new ErroFonte('ENTRADA_INVALIDA', 'A data final vem antes da inicial.', 'calendario')
    if (diasEntre(de, ate) > 3_700) throw new ErroFonte('ENTRADA_INVALIDA', 'Período grande demais (até 10 anos).', 'calendario')
    let n = 0
    for (let x = somarDias(de, 1); x <= ate; x = somarDias(x, 1)) if (await this.util(x)) n++
    return n
  }
}

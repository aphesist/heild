import { diaDaSemana, diasEntre, somarDias } from '../nucleo/datas.ts'
import { ErroFonte } from '../nucleo/erro.ts'
import { calculados } from '../fontes/feriados.ts'
import type { Procedencia } from '../nucleo/fonte.ts'

/**
 * Calendário dos cálculos: os feriados nacionais determinados em lei, calculados aqui (nenhum
 * cálculo depende de fonte fora do ar). Conferido contra os 7.777 dias publicados na série 11
 * do SGS de 1996 a 22/12/2026. Três calendários:
 *
 *  - `bancario` (vencimento e pagamento): sem Carnaval, Corpus Christi e o último dia útil do
 *    ano, quando não há atendimento bancário ao público (Resolução CMN 4.880/2020, art. 3º);
 *  - `nacional`: só os feriados de lei;
 *  - `selic`: os dias em que há Selic diária e PTAX (o último dia útil do ano tem).
 *
 * Estadual e municipal entram por quem chama.
 */
export type TipoCalendario = 'bancario' | 'nacional' | 'selic'
const SO_BANCARIO = new Set(['Carnaval', 'Corpus Christi'])
/** Dias sem Selic fora da regra (quintas-feiras santas e a eleição de 1996). */
const SEM_SELIC = new Set(['1996-04-04', '1996-10-03', '1997-03-27', '1998-04-09', '1999-04-01'])

export class Calendario {
  private readonly anos = new Map<number, Map<string, string>>()

  constructor(
    readonly tipo: TipoCalendario = 'bancario',
    private readonly adicionais: string[] = [],
  ) {}

  private ano(ano: number) {
    let m = this.anos.get(ano)
    if (!m) {
      const lista = calculados(ano).filter((f) => this.tipo !== 'nacional' || !SO_BANCARIO.has(f.nome))
      m = new Map(lista.map((f) => [f.data, f.nome]))
      if (this.tipo === 'bancario') {
        let ultimo = `${ano}-12-31`
        while (diaDaSemana(ultimo) % 6 === 0 || m.has(ultimo)) ultimo = somarDias(ultimo, -1)
        m.set(ultimo, 'Sem expediente bancário ao público (último dia útil do ano)')
      }
      this.anos.set(ano, m)
    }
    return m
  }

  motivoDeNaoSerUtil(d: string): string | null {
    const semana = diaDaSemana(d)
    const feriado = this.ano(Number(d.slice(0, 4))).get(d)
    if (feriado) return feriado
    if (this.tipo === 'selic' && SEM_SELIC.has(d)) return 'Sem Selic'
    if (this.adicionais.includes(d)) return 'Feriado informado'
    return semana === 0 ? 'Domingo' : semana === 6 ? 'Sábado' : null
  }

  util(d: string) {
    return this.motivoDeNaoSerUtil(d) === null
  }

  /** O primeiro dia útil em `d` ou depois (`sentido` −1: em `d` ou antes). */
  ajustar(d: string, sentido: 1 | -1 = 1) {
    for (let x = d, n = 0; n < 40; n++, x = somarDias(x, sentido)) if (this.util(x)) return x
    throw new ErroFonte('ENTRADA_INVALIDA', 'Não há dia útil perto dessa data.', 'calendario')
  }

  somar(d: string, dias: number) {
    let x = d
    for (let falta = Math.abs(dias); falta > 0; ) {
      x = somarDias(x, dias < 0 ? -1 : 1)
      if (this.util(x)) falta--
    }
    return x
  }

  /** Dias úteis depois de `de` até `ate`, inclusive (a contagem de prazo que começa no dia seguinte). */
  contar(de: string, ate: string) {
    if (ate < de) throw new ErroFonte('ENTRADA_INVALIDA', 'A data final vem antes da inicial.', 'calendario')
    if (diasEntre(de, ate) > 3_700) throw new ErroFonte('ENTRADA_INVALIDA', 'Período grande demais (até 10 anos).', 'calendario')
    let n = 0
    for (let x = somarDias(de, 1); x <= ate; x = somarDias(x, 1)) if (this.util(x)) n++
    return n
  }
}

export const procedenciaDoCalendario = (agora: Date): Procedencia => ({ fonte: 'calendario_calculado', obtido_em: agora.toISOString(), degradado: null })

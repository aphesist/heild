import { z } from 'zod'
import { somarDias } from '../nucleo/datas.ts'
import { ErroFonte } from '../nucleo/erro.ts'
import { DIA, type Fonte, type Procedencia } from '../nucleo/fonte.ts'

/**
 * Feriados do ano (BrasilAPI). O calendário nacional é determinado em lei e a Páscoa é
 * aritmética: se a fonte cair sem cache, o ano é calculado aqui, e a resposta diz que foi.
 * Feriado estadual e municipal não tem fonte pública nacional: entra por quem chama.
 */
export const Feriado = z.object({ data: z.string(), nome: z.string() })
export type Feriado = z.infer<typeof Feriado>

/** Algoritmo de Meeus para o domingo de Páscoa no calendário gregoriano. */
export function pascoa(ano: number): string {
  const a = ano % 19
  const b = Math.floor(ano / 100)
  const c = ano % 100
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const n = h + l - 7 * m + 114
  return `${ano}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`
}

export function calculados(ano: number): Feriado[] {
  const p = pascoa(ano)
  const fixos: [string, string][] = [
    ['01-01', 'Confraternização mundial'],
    ['04-21', 'Tiradentes'],
    ['05-01', 'Dia do trabalho'],
    ['09-07', 'Independência do Brasil'],
    ['10-12', 'Nossa Senhora Aparecida'],
    ['11-02', 'Finados'],
    ['11-15', 'Proclamação da República'],
    ...(ano >= 2024 ? ([['11-20', 'Dia da consciência negra']] as [string, string][]) : []),
    ['12-25', 'Natal'],
  ]
  return [
    ...fixos.map(([d, nome]) => ({ data: `${ano}-${d}`, nome })),
    { data: somarDias(p, -48), nome: 'Carnaval' },
    { data: somarDias(p, -47), nome: 'Carnaval' },
    { data: somarDias(p, -2), nome: 'Sexta-feira Santa' },
    { data: p, nome: 'Páscoa' },
    { data: somarDias(p, 60), nome: 'Corpus Christi' },
  ].sort((x, y) => x.data.localeCompare(y.data))
}

export async function feriados(fonte: Fonte, ano: number): Promise<{ feriados: Feriado[]; procedencia: Procedencia }> {
  try {
    const r = await fonte.obter({
      chave: `feriados:${ano}`,
      pedido: { url: `https://brasilapi.com.br/api/feriados/v1/${ano}` },
      interpretar: (corpo) =>
        z
          .array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), name: z.string() }))
          .min(8)
          .parse(JSON.parse(corpo))
          .map((f) => ({ data: f.date, nome: f.name })),
      esquema: z.array(Feriado),
      validadeMs: () => 7 * DIA,
    })
    return { feriados: r.valor, procedencia: r.procedencia }
  } catch (e) {
    if (!(e instanceof ErroFonte)) throw e
    return {
      feriados: calculados(ano),
      procedencia: { fonte: 'calendario_calculado', obtido_em: fonte.agora().toISOString(), degradado: { codigo: e.codigo, motivo: `${e.message} Usei o calendário nacional calculado.` } },
    }
  }
}

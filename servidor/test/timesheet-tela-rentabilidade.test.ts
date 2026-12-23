import { describe, expect, it } from 'vitest'
import { rentabilidadeDe, type Ts } from '../../app/src/telas/timesheet/dados'

/**
 * A rentabilidade da tela (BE-E7A): mês fechado usa o custo-hora da fotografia; o mês aberto, o
 * vigente. Sem isto, definir o custo-hora depois mudava a margem de um mês já fechado.
 */

// O "hoje" das telas é 18/11/2026: outubro está fechado, novembro aberto.
const foto = (pacote: 'contabil' | 'bpo', custo_hora: number) => ({ id: `ft-${pacote}`, competencia: '2026-10', cliente_id: 'c3', pacote, horas: 10, horas_estimadas: 2, honorario: 5000, variaveis: 100, custo_hora, marcos: [] })
const sessao = { id: 'ss-1', cliente_id: 'c3', usuario_dono_id: 'u7', setor_id: 'fiscal', ator_tipo: 'pessoa', ator_id: 'u7', origem: 'manual', confianca: 'confirmada', pacote: 'contabil', inicio: '2026-11-10T09:00:00-03:00', fim: '2026-11-10T11:00:00-03:00' }
const ts = (fechamentos: unknown[]) => ({ fechamentos, sessoes: [sessao], nomeCliente: () => 'Cliente', ehExtra: () => false }) as unknown as Ts
const linha = (t: Ts, competencia: string, custoHora: number, soMedidas = false) => rentabilidadeDe(t, competencia, 'todos', soMedidas, custoHora, custoHora)[0]!

describe('rentabilidade da tela contra o custo-hora vigente', () => {
  it('mês fechado não muda quando o custo-hora muda; o aberto muda', () => {
    const t = ts([foto('contabil', 300)])
    for (const vigente of [300, 320]) {
      const fechado = linha(t, '2026-10', vigente)
      expect([fechado.custo, fechado.margem, fechado.custoHora]).toEqual([3100, 1900, 300])
    }
    expect(linha(t, '2026-11', 320).custo - linha(t, '2026-11', 300).custo).toBe(40) // 2 h × 20
    expect(linha(t, '2026-11', 320).custoHora).toBe(320)
  })

  it('só medidas: tira as estimadas e usa o mesmo custo fotografado', () => {
    expect(linha(ts([foto('contabil', 300)]), '2026-10', 320, true).custo).toBe(8 * 300 + 100)
  })

  it('mês aberto: mostra o custo do pacote que entrou na conta, e nenhum quando junta dois diferentes', () => {
    const bpo = { ...sessao, id: 'ss-2', pacote: 'bpo' }
    const aberto = (sessoes: unknown[], custoBpo: number) => rentabilidadeDe({ ...ts([]), sessoes } as Ts, '2026-11', 'todos', false, 300, custoBpo)[0]!.custoHora
    expect(aberto([sessao], 85)).toBe(300)
    expect(aberto([bpo], 85)).toBe(85)
    expect(aberto([sessao, bpo], 85)).toBeUndefined()
    expect(aberto([sessao, bpo], 300)).toBe(300)
  })

  it('cada pacote com o seu custo fotografado, sem um custo-hora único para mostrar', () => {
    const r = linha(ts([foto('contabil', 300), foto('bpo', 85)]), '2026-10', 320)
    expect([r.custo, r.custoHora]).toEqual([10 * 300 + 10 * 85 + 200, undefined])
  })
})

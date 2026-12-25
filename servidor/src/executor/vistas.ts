import { podeLerLinha, type NomeTabela, type Registro } from '@heild/dominio'
import { noEscritorio, type Sql, type Tx } from '../banco/pg.ts'
import type { Sessao } from '../auth/sessao.ts'
import { colunasDe } from './colunas.ts'
import { ErroApi } from './erro.ts'

/**
 * As versões que quem pede viu, por tabela e id. O efeito de uma decisão pode chegar depois dela: se a linha que ele muda
 * já não é a que a decisão viu, ele não passa por cima do que outra pessoa fez (`VERSAO_DESATUALIZADA`), e nada é gravado.
 */
export type Vistas = Record<string, Record<string, number>>

/** Quem mudou a linha por último, e o que fez, se quem pergunta pode ler esse registro. */
async function quemMudou(tx: Tx, s: Sessao, tabela: string, id: string): Promise<Record<string, unknown>> {
  const eventos = await tx`select * from evento where resultado_ref = ${id} and resultado = 'ok' order by seq desc nulls last, criado_em desc limit 1`
  const e = eventos[0] as (Registro & Record<string, unknown>) | undefined
  return { tabela, id, ...(e && podeLerLinha({ ctx: s.ctx }, 'evento', e) ? { quem: e.ator_nome, fez: e.texto, foi_voce: e.ator_tipo === 'pessoa' && e.ator_id === s.claims.sub } : {}) }
}

export async function conferirVista(tx: Tx, s: Sessao, vistas: Vistas | undefined, tabela: string, id: string, agora: unknown): Promise<void> {
  const vista = vistas?.[tabela]?.[id]
  if (vista === undefined || vista === Number(agora)) return
  throw new ErroApi('VERSAO_DESATUALIZADA', { campo: `${tabela}.${id}`, detalhes: await quemMudou(tx, s, tabela, id) })
}

/**
 * Para a ferramenta que grava por fora do executor (as do motor e as do CRM): confere antes de chamá-la. Quem mudar a
 * linha entre a conferência e a gravação é pego pela trava do próprio módulo, se ele tiver uma.
 */
export async function conferirVistasAntes(sql: Sql, s: Sessao, vistas: Vistas | undefined): Promise<void> {
  if (!vistas || !Object.keys(vistas).length) return
  await noEscritorio(sql, { sub: s.claims.sub, escritorio_id: s.claims.escritorio_id }, async (tx) => {
    const colunas = await colunasDe(tx)
    for (const [tabela, ids] of Object.entries(vistas)) {
      if (!colunas.get(tabela)) continue
      for (const l of await tx`select * from ${tx(tabela)} where id = any(${Object.keys(ids)})`)
        if (podeLerLinha({ ctx: s.ctx }, tabela as NomeTabela, l as unknown as Registro & Record<string, unknown>)) await conferirVista(tx, s, vistas, tabela, String(l.id), l.versao_linha)
    }
  })
}

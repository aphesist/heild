import { readFileSync } from 'node:fs'
import { gesEmailTriar } from '@heild/crm'
import { metasB3, metasDoMotor, procedimentosDosIntegrantes } from '@heild/integrantes'
import { metasNotas, procedimentosDeNotas } from '@heild/notas'
import { metadadosDoCatalogo, procedimentosDeReferencia, procedimentosDeReferenciaV2, type Procedimento } from '@heild/processos'
import { expect, it } from 'vitest'

/** O cartão de antes não guarda o módulo: a migração o tira da ferramenta, e tem de acertar em todas as que têm cartão. */
it('a passada única sabe o módulo de toda ferramenta que pede aprovação', () => {
  const sql = readFileSync(new URL('../../app/supabase/migrations/20261224100000_mcp_aprovacao_que_cai.sql', import.meta.url), 'utf8')
  const caso = /coalesce\(c\.extras ->> 'modulo', case (.*) else '(\w+)' end\)/.exec(sql)!
  const regras = [...caso[1]!.matchAll(/when c\.ferramenta (like|=) '([\w.%]+)' then '(\w+)'/g)].map((m) => ({ como: m[1]!, qual: m[2]!, modulo: m[3]! }))
  const naMigracao = (f: string) => regras.find((r) => (r.como === '=' ? f === r.qual : f.startsWith(r.qual.replace('%', ''))))?.modulo ?? caso[2]!
  const metas = [...metasNotas, ...metasB3, ...metasDoMotor]
  const procedimentos = [gesEmailTriar, ...procedimentosDosIntegrantes, ...procedimentosDeNotas, ...procedimentosDeReferencia, ...procedimentosDeReferenciaV2] as Procedimento[]
  const ferramentas = [...new Set(procedimentos.flatMap((p) => p.passos.flatMap((x) => (x.tipo === 'aprovacao' ? x.ferramenta : []))))]
  expect(ferramentas).toContain('notas.manifestar')
  expect(ferramentas.map((f) => [f, naMigracao(f)])).toEqual(ferramentas.map((f) => [f, (metadadosDoCatalogo(f) ?? metas.find((m) => m.nome === f))?.modulo]))
})

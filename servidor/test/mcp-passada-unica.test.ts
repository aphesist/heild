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
  // A passada e os gatilhos perguntam pelo setor da execução (`setor_do_ato`). É o que a regra do motor exige de quem
  // aprova, enquanto a ferramenta não tiver tela, gestão nem papel mínimo próprios.
  const semSetor = /p_ferramenta = '([\w.]+)' then null/.exec(sql)![1]!
  for (const p of procedimentos)
    for (const x of p.passos)
      if (x.tipo === 'aprovacao') {
        const f = (metadadosDoCatalogo(x.ferramenta) ?? metas.find((m) => m.nome === x.ferramenta))!
        expect([f.nome, f.tela, f.tela_antiga, f.gestao, f.papel_minimo, f.nivel]).toEqual([f.nome, undefined, undefined, undefined, undefined, 'executar'])
        expect([f.nome, f.setor === 'alvo' ? p.setor : f.setor]).toEqual([f.nome, f.nome === semSetor ? 'geral' : p.setor])
      }
  const ferramentas = [...new Set(procedimentos.flatMap((p) => p.passos.flatMap((x) => (x.tipo === 'aprovacao' ? x.ferramenta : []))))]
  expect(ferramentas).toContain('notas.manifestar')
  expect(ferramentas.map((f) => [f, naMigracao(f)])).toEqual(ferramentas.map((f) => [f, (metadadosDoCatalogo(f) ?? metas.find((m) => m.nome === f))?.modulo]))
})

/**
 * Volume e planos de consulta do Timesheet (BE-E7A). Recria o banco local `heild_volume`, enche
 * o escritório de exemplo até o volume do piloto (ou um múltiplo), roda os relatórios, as
 * leituras e a derivação como a API roda (papel `api_executor`, RLS) e confere cada consulta
 * com `EXPLAIN (ANALYZE)`.
 *
 *   cd servidor && npx tsx --tsconfig tsconfig.json ../pacotes/timesheet/scripts/volume.ts [fator]
 *
 * Piloto (fator 1): 20 pessoas, 250 clientes, 12 meses, ~60 mil sessões, ~200 mil eventos e
 * 90 dias de sinais. Só no Postgres local: o script recusa outro endereço.
 */

process.env.HEILD_PG_BANCO = 'heild_volume'
process.env.HEILD_DEMONSTRACAO = '1'

const FATOR = Math.max(1, Number(process.argv[2] ?? 1))
if (process.env.HEILD_PG_URL_ADMIN || process.env.HEILD_PG_URL_API) throw new Error('Este script só roda no Postgres local.')

const { default: postgres } = await import('postgres')
const { migrar } = await import('../../../servidor/src/banco/migrar.ts')
const { semearTodos } = await import('../../../servidor/src/banco/semear.ts')
const { conectar, fecharConexoes, noEscritorio, sqlApi } = await import('../../../servidor/src/banco/pg.ts')
const { abrirSessao } = await import('../../../servidor/src/auth/sessao.ts')
const { ler } = await import('../../../servidor/src/executor/leitura.ts')
const { sincronizar } = await import('../../../servidor/src/executor/sincronizar.ts')
const { config } = await import('../../../servidor/src/config.ts')
await import('../../../servidor/src/timesheet.ts')
const { ferramentaTipada } = await import('@heild/dominio')
const T = await import('../src/index.ts')

const porta = process.env.HEILD_PG_PORTA ?? '54329'
const ESC = 'esc-andrade'
const PESSOAS = 20 * FATOR
const CLIENTES = 250 * FATOR
const AGORA = Date.parse('2026-12-18T21:00:00Z')

const raiz = postgres(`postgres://postgres@127.0.0.1:${porta}/postgres`, { onnotice: () => {} })
await raiz.unsafe('drop database if exists heild_volume with (force)')
await raiz.unsafe('create database heild_volume')
await raiz.end()
await migrar(`postgres://postgres@127.0.0.1:${porta}/heild_volume`, { silencioso: true })
const log = console.log
console.log = () => {}
await semearTodos()
console.log = log

const adm = postgres(`postgres://postgres@127.0.0.1:${porta}/heild_volume`, { onnotice: () => {} })
log(`Enchendo: fator ${FATOR} (${PESSOAS} pessoas, ${CLIENTES} clientes)...`)
await adm.begin(async (tx) => {
  // Carga em massa sem os gatilhos de sincronização.
  await tx`set local session_replication_role = replica`
  await tx.unsafe(`
    insert into usuario select (jsonb_populate_record(null::usuario, to_jsonb(u) || jsonb_build_object('id', 'v-' || g, 'nome', 'Pessoa ' || g, 'email_login', 'v' || g || '@exemplo.invalid', 'papel', 'colaborador', 'situacao', 'ativo'))).*
      from usuario u, generate_series(1, ${PESSOAS}) g where u.escritorio_id = '${ESC}' and u.id = 'u7';
    insert into cliente select (jsonb_populate_record(null::cliente, to_jsonb(c) || jsonb_build_object('id', 'cv-' || g, 'nome', 'Cliente ' || lpad(g::text, 5, '0'), 'documento', lpad(g::text, 14, '0')))).*
      from cliente c, generate_series(1, ${CLIENTES}) g where c.escritorio_id = '${ESC}' and c.id = 'c1';
    insert into contrato_honorarios select (jsonb_populate_record(null::contrato_honorarios, to_jsonb(k) || jsonb_build_object('id', 'kv-' || g, 'cliente_id', 'cv-' || g, 'vigente_de', '2025-01', 'vigente_ate', null, 'situacao', 'ativo'))).*
      from (select * from contrato_honorarios where escritorio_id = '${ESC}' and situacao = 'ativo' limit 1) k, generate_series(1, ${CLIENTES}) g;
    insert into item_contrato select (jsonb_populate_record(null::item_contrato, to_jsonb(i) || jsonb_build_object('id', 'iv-' || g, 'contrato_id', 'kv-' || g, 'setor_id', 'contabil', 'valor', 800 + g % 900, 'vigente_de', '2025-01', 'vigente_ate', null))).*
      from (select * from item_contrato where escritorio_id = '${ESC}' limit 1) i, generate_series(1, ${CLIENTES}) g;

    create temporary table dias on commit drop as
      select d::date as dia, row_number() over (order by d) as n from generate_series('2025-12-22'::date, '2026-12-18'::date, '1 day') d where extract(isodow from d) < 6;

    -- 12 sessões de pessoa por dia útil.
    insert into sessao_trabalho (escritorio_id, id, criado_em, atualizado_em, ator_tipo, ator_id, usuario_dono_id, cliente_id, setor_id, atividade_id, rotulo, origem, inicio, fim, confianca, pacote, derivacao)
    select '${ESC}', 'sv-' || u || '-' || d.n || '-' || k, i, i, 'pessoa', 'v-' || u, 'v-' || u, 'cv-' || (1 + (u * 7 + d.n * 13 + k) % ${CLIENTES}),
      (array['contabil','fiscal','dp','societario','notas'])[1 + (u + k) % 5], 'CTB-016', 'Sessão', 'plataforma', i, i + interval '35 minutes',
      (array['automatica','automatica','automatica','estimada','confirmada'])[1 + (u + d.n + k) % 5], 'contabil', 'eventos'
    from generate_series(1, ${PESSOAS}) u cross join dias d cross join generate_series(0, 11) k
    cross join lateral (select (d.dia + time '11:00' + k * interval '40 minutes') at time zone 'UTC' as i) t;

    -- Execuções de integrante.
    insert into sessao_trabalho (escritorio_id, id, criado_em, atualizado_em, ator_tipo, ator_id, usuario_dono_id, cliente_id, setor_id, rotulo, origem, inicio, fim, confianca, pacote, custo, derivacao)
    select '${ESC}', 'si-' || d.n || '-' || k, i, i, 'integrante', 'integrante-' || (k % 6), 'v-' || (1 + k % ${PESSOAS}), 'cv-' || (1 + (d.n * 31 + k) % ${CLIENTES}), 'fiscal', 'Execução', 'plataforma', i, i + interval '3 minutes',
      'automatica', 'contabil', '{"maquina_seg":180,"centavos":12,"passos":5,"poupadas_min":20}'::jsonb, 'execucao:' || d.n || '-' || k
    from dias d cross join generate_series(1, ${20 * FATOR}) k
    cross join lateral (select (d.dia + time '12:00' + (k % 300) * interval '1 minute') at time zone 'UTC' as i) t;

    -- 40 eventos por pessoa e dia útil.
    insert into evento (escritorio_id, id, criado_em, atualizado_em, nome, ator_tipo, ator_id, ferramenta, nivel, resultado, resultado_ref, origem, texto, visivel_na_linha_do_tempo)
    select '${ESC}', 'evv-' || u || '-' || d.n || '-' || k, i, i, 'tarefa.atualizar', 'pessoa', 'v-' || u, case k % 20 when 0 then 'tarefa.iniciar' when 10 then 'tarefa.concluir' else 'tarefa.atualizar' end,
      'executar', 'ok', 't3', 'tela', 'volume', false
    from generate_series(1, ${PESSOAS}) u cross join dias d cross join generate_series(0, 39) k
    cross join lateral (select (d.dia + time '11:00' + k * interval '12 minutes') at time zone 'UTC' as i) t;

    -- Sinais dos últimos 90 dias (a retenção), 200 por pessoa e dia útil.
    insert into atividade_pulso (escritorio_id, usuario_id, dispositivo_id, minuto, em, fonte, tela)
    select '${ESC}', 'v-' || u, 'web', i, i, 'plataforma', 'painel/tarefas'
    from generate_series(1, ${PESSOAS}) u cross join (select * from dias where dia > '2026-09-19') d cross join generate_series(0, 199) k
    cross join lateral (select (d.dia + time '11:00' + k * interval '2 minutes') at time zone 'UTC' as i) t;
  `)
})
await adm.unsafe('analyze')
const [n] = await adm`select (select count(*) from sessao_trabalho)::int as sessoes, (select count(*) from evento)::int as eventos, (select count(*) from atividade_pulso)::int as sinais`
log(`Sessões ${n.sessoes}, eventos ${n.eventos}, sinais ${n.sinais}.\n`)

// O cliente da API com as consultas anotadas, para conferir o plano de cada uma.
const capturadas: { q: string; p: unknown[] }[] = []
const sql = conectar(`postgres://postgres@127.0.0.1:${porta}/heild_volume`, 'heild-volume', 1)
;(sql as unknown as { options: { debug: unknown } }).options.debug = (_c: number, q: string, p: unknown[]) => void capturadas.push({ q, p: [...p] })

const claims = { sub: 'u1', escritorio_id: ESC, tipo: 'equipe' as const, sid: 'volume', aal: 'aal2' as const }
const adminS = await abrirSessao(sqlApi(), claims)
const membroS = await abrirSessao(sqlApi(), { ...claims, sub: 'v-3' })

const resultados: { caso: string; ms: number; consultas: number; pior: string }[] = []

async function medir(caso: string, fazer: () => Promise<unknown>) {
  await fazer() // aquece o cache
  capturadas.length = 0
  const t0 = performance.now()
  await fazer()
  const ms = performance.now() - t0
  const consultas = capturadas.filter((c) => /^\s*(select|insert|update|delete|with)/i.test(c.q) && !/set_config|pg_catalog|information_schema|pg_advisory|heild_interno/.test(c.q))
  let pior = { ms: 0, plano: '' }
  for (const c of consultas) {
    if (!/^\s*(select|with)/i.test(c.q)) continue
    const plano = await adm
      .begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: 'u1', role: 'authenticated', app_metadata: { escritorio_id: ESC } })}, true), set_config('role', 'api_executor', true)`
        const r = await tx.unsafe(`explain (analyze, format json) ${c.q}`, c.p as never[])
        return (r[0]['QUERY PLAN'] as { Plan: Record<string, any>; 'Execution Time': number }[])[0]
      })
      .catch(() => null)
    if (!plano || plano['Execution Time'] < pior.ms) continue
    const varreduras: string[] = []
    const andar = (no: Record<string, any>) => {
      if (/Scan/.test(no['Node Type']) && (no['Relation Name'] || no['Index Name'])) varreduras.push(`${no['Node Type']}${no['Index Name'] ? ` ${no['Index Name']}` : ''}${no['Relation Name'] ? ` (${no['Relation Name']})` : ''}`)
      for (const f of no.Plans ?? []) andar(f)
    }
    andar(plano.Plan)
    pior = { ms: plano['Execution Time'], plano: `${plano['Execution Time'].toFixed(1)} ms: ${[...new Set(varreduras)].join('; ')}` }
  }
  resultados.push({ caso, ms: Math.round(ms), consultas: consultas.length, pior: pior.plano })
}

const noEsc = <R>(fazer: (tx: import('../src/base.ts').Tx) => Promise<R>) => noEscritorio(sql, { sub: 'u1', escritorio_id: ESC }, fazer)
const listar = ferramentaTipada('timesheet.listar_sessoes')!
if (listar.tipo !== 'leitura') throw new Error('listar_sessoes não é leitura')

await medir('cobertura, 1 semana, Administrador', () => noEsc((tx) => T.relatorioCobertura(tx, adminS.ctx, { de: '2026-12-14', ate: '2026-12-18' }, AGORA)))
await medir('cobertura, 31 dias, Administrador', () => noEsc((tx) => T.relatorioCobertura(tx, adminS.ctx, { de: '2026-11-18', ate: '2026-12-18' }, AGORA)))
await medir('rentabilidade por cliente, mês aberto', () => noEsc((tx) => T.relatorioRentabilidade(tx, adminS.ctx, { competencia: '2026-11' }, AGORA)))
await medir('rentabilidade por setor, mês corrente', () => noEsc((tx) => T.relatorioRentabilidade(tx, adminS.ctx, { competencia: '2026-12', agrupar: 'setor' }, AGORA)))
await medir('integrantes, 31 dias', () => noEsc((tx) => T.relatorioIntegrantes(tx, adminS.ctx, { de: '2026-11-18', ate: '2026-12-18' })))
await medir('exportar, 1 mês, página de 500', () => noEsc((tx) => T.exportar(tx, adminS.ctx, { de: '2026-11-01', ate: '2026-11-30', limite: 500 }, false)))
await medir('fechamento do mês (cálculo)', () => noEsc(async (tx) => T.calcularFechamento(tx, '2026-11', await T.escritorioDoTimesheet(tx))))
await medir('listar sessões de 1 semana, Administrador', () => ler(sql, adminS, listar, { de: '2026-12-14T00:00:00-03:00', ate: '2026-12-18T23:59:59-03:00', visao: 'compacta' }))
await medir('listar as próprias sessões de 1 semana', () => ler(sql, membroS, listar, { de: '2026-12-14T00:00:00-03:00', usuario_id: 'v-3', visao: 'compacta' }))
await medir('derivar 1 pessoa, 1 dia (desfeito)', () =>
  noEsc(async (tx) => {
    await T.derivarPessoa(tx, 'v-3', '2026-12-17', '2026-12-17', AGORA)
    throw new Error('desfazer')
  }).catch((e) => {
    if ((e as Error).message !== 'desfazer') throw e
  }),
)
await medir('contexto atual', () => noEsc((tx) => T.contextoAtualDaPessoa(tx, membroS.ctx, 'v-3', AGORA)))
// A sincronização como em produção: fora da demonstração valem a janela e as classes do desenho.
config.demonstracao = false
await medir('sincronização completa, Administrador', () => noEsc((tx) => sincronizar(tx, adminS)))
await medir('sincronização completa, Colaborador', () => noEsc((tx) => sincronizar(tx, membroS)))

for (const r of resultados) log(`${r.caso}: ${r.ms} ms (${r.consultas} consultas)\n    pior: ${r.pior}`)
await sql.end()
await adm.end()
await fecharConexoes()

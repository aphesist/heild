import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio, conectar, criarProcessos, FornecedorDemonstracao, type Processos, type Sql } from '@heild/processos'
import { chaveDeEmissao, definirRelogio, extensaoFinanceiro, hashDeSegredo, portaLocal, provedores, receberWebhook, varrerEscritorio } from '../src/index.ts'
import { AsaasSimulado } from './simuladores.ts'

/** Fila, banco e webhook de verdade: workers do pg-boss, Postgres com RLS e o provedor simulado. */
const URL_BANCO = process.env.DATABASE_URL!
const asaas = new AsaasSimulado()
let sql: Sql
let w1: Processos
let w2: Processos
const ENDERECO = 'ab'.repeat(32)
const NOVAS = ['conexao_cobranca', 'emissao_cobranca', 'evento_provedor', 'lote_item', 'passo_regua', 'numerador', 'orcamento', 'orcamento_linha', 'repasse_custo']

async function escritorio(id: string) {
  await sql`insert into escritorio (escritorio_id, id, razao_social, nome_fantasia, cnpj) values (${id}, ${id}, ${id}, ${id}, ${id})`
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${id}, 'k1', 'pj', '001', '23456789000101', 'Padaria', 'ativo', '2026-01-01', 'simples')`
}
async function cobranca(esc: string, id: string) {
  await sql`insert into cobranca (escritorio_id, id, cliente_id, numero, competencia, origem, valor, vencimento, meio, situacao) values (${esc}, ${id}, 'k1', ${id}, '2026-11', 'avulsa', 100, '2026-12-10', 'boleto', 'emitida')`
  await sql`insert into parcela (escritorio_id, id, cobranca_id, numero, vencimento, valor, situacao) values (${esc}, ${`p-${id}`}, ${id}, 1, '2026-12-10', 100, 'aberta')`
  const chave = chaveDeEmissao(esc, `p-${id}`, 1)
  await sql`insert into emissao_cobranca (escritorio_id, id, cobranca_id, parcela_id, cliente_id, chave, meio, valor_centavos, vencimento) values (${esc}, ${`em-${id}`}, ${id}, ${`p-${id}`}, 'k1', ${chave}, 'boleto', 10000, '2026-12-10')`
  return chave
}
async function esperar(oque: string, ate: () => Promise<boolean>) {
  const fim = Date.now() + 40_000
  while (Date.now() < fim) {
    if (await ate()) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Não aconteceu a tempo: ${oque}`)
}

beforeAll(async () => {
  definirRelogio(() => new Date('2026-11-23T15:00:00Z'))
  sql = conectar(URL_BANCO)
  const conectores = portaLocal({ conectores: Object.values(provedores).map((x) => x.conector), http: (r) => asaas.http(r) })
  const criar = () => criarProcessos({ url: URL_BANCO, modo: 'worker', fornecedor: new FornecedorDemonstracao(), extensoes: [extensaoFinanceiro({ conectores, notas: null })] })
  w1 = await criar()
  w2 = await criar()
  for (const e of ['fa', 'fb']) await escritorio(e)
  await sql`insert into conexao_cobranca (escritorio_id, id, provedor, nome, ambiente, situacao, conexao_ref, webhook_endereco, webhook_segredo_hash) values ('fa', 'cx', 'asaas', 'Asaas', 'teste', 'ativa', 'r', ${ENDERECO}, ${hashDeSegredo('s3gredo')})`
})
afterAll(async () => {
  definirRelogio()
  await w1.parar()
  await w2.parar()
  await sql.end()
})

describe('fila de verdade, com dois workers', () => {
  it('cada cobrança sai uma vez, mesmo pedida várias vezes; o webhook repetido baixa uma vez', async () => {
    const chaves = await Promise.all(Array.from({ length: 12 }, (_, i) => cobranca('fa', `c${i}`)))
    await Promise.all([w1.iniciarWorkers({ intervalo: 0.5 }), w2.iniciarWorkers({ intervalo: 0.5 })])
    for (let i = 0; i < 12; i++) for (const w of [w1, w2, w1]) await w.boss.send('financeiro.emitir', { escritorio_id: 'fa', emissao_id: `em-c${i}` })
    await esperar('emitir as 12', async () => (await sql`select count(*)::int as n from emissao_cobranca where escritorio_id = 'fa' and situacao = 'emitida'`)[0]!.n === 12)
    expect(asaas.vivas()).toHaveLength(12)

    const mandar = (chave: string, id?: string) => receberWebhook({ sql: w1.sql, boss: w1.boss }, { endereco: ENDERECO, cabecalhos: { 'asaas-access-token': 's3gredo' }, corpo: asaas.evento('PAYMENT_RECEIVED', chave, id ? { id } : {}), tipo: 'application/json' })
    const rs = await Promise.all(chaves.flatMap((c, i) => [mandar(c), mandar(c), mandar(c, `evt_outro_${i}`)]))
    expect(rs.every((r) => r.status === 200)).toBe(true)
    await esperar('baixar as 12', async () => (await sql`select count(*)::int as n from evento_provedor where escritorio_id = 'fa' and situacao = 'processado'`)[0]!.n === 24)
    expect((await sql`select count(*)::int as n, sum(valor)::float as v from recebimento where escritorio_id = 'fa'`)[0]).toEqual({ n: 12, v: 1200 })
    expect((await sql`select count(*)::int as n from cobranca where escritorio_id = 'fa' and situacao = 'paga' and valor_pago = 100`)[0]!.n).toBe(12)
  })
  it('o worker que morreu no meio: a varredura recupera, procura no provedor e não duplica', async () => {
    const chave = await cobranca('fa', 'morto')
    asaas.falhas.push('cair_depois')
    const base = { sql: w1.sql, boss: w1.boss, eventos: w1.eventos, conectores: null, notas: null }
    await w1.boss.send('financeiro.emitir', { escritorio_id: 'fa', emissao_id: 'em-morto' })
    await esperar('chegar ao provedor', async () => asaas.vivas(chave).length === 1)
    await esperar('ficar em dúvida', async () => (await sql`select situacao from emissao_cobranca where id = 'em-morto'`)[0]!.situacao !== 'emitindo')
    // Como ficaria se o processo tivesse caído com a chamada no ar, há dez minutos.
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`update emissao_cobranca set situacao = 'emitindo', atualizado_em = now() - interval '10 minutes', reivindicada_em = now() - interval '10 minutes' where id = 'em-morto'`
    })
    await varrerEscritorio(base, { escritorio_id: 'fa' })
    await esperar('recuperar', async () => (await sql`select situacao from emissao_cobranca where id = 'em-morto'`)[0]!.situacao === 'emitida')
    expect(asaas.vivas(chave)).toHaveLength(1)
  })
})

describe('banco', () => {
  it('RLS forçada nas tabelas novas, e um escritório não vê nem escreve no outro', async () => {
    const ts = await sql`select relname, relrowsecurity and relforcerowsecurity as ok from pg_class where relnamespace = 'public'::regnamespace and relname = any(${NOVAS})`
    expect(ts).toHaveLength(NOVAS.length)
    expect(ts.filter((t) => !t.ok)).toEqual([])
    for (const t of NOVAS) expect((await comEscritorio(sql, 'fb', (tx) => tx`select count(*)::int as n from ${tx(t)}`))[0]!.n, t).toBe(0)
    expect((await comEscritorio(sql, 'fb', (tx) => tx`update emissao_cobranca set situacao = 'cancelada' where id = 'em-c1' returning id`))).toHaveLength(0)
    await expect(comEscritorio(sql, 'fb', (tx) => tx`insert into numerador (escritorio_id, id, ultimo) values ('fa', 'x', 9)`)).rejects.toThrow()
  })
  it('quem entra direto no banco (app, anônimo) não grava', async () => {
    for (const papel of ['authenticated', 'anon'])
      for (const t of NOVAS) {
        const [r] = await sql`select has_table_privilege(${papel}, ${`public.${t}`}, 'insert,update,delete,truncate') as grava`
        expect(r!.grava, `${papel} em ${t}`).toBe(false)
      }
    const abertas = await sql`select proname from pg_proc where proname in ('financeiro_resultado','mes_financeiro_fechado','recusar_mes_fechado','conexao_do_webhook','escritorios_do_financeiro') and (has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute'))`
    expect(abertas).toHaveLength(0)
  })
  it('as consultas de verdade usam índice com volume', async () => {
    // 3 escritórios, 24 meses, 60 mil cobranças ao todo. Os gatilhos ficam de fora só na carga.
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      for (const e of ['v1', 'v2', 'v3']) {
        await tx`insert into escritorio (escritorio_id, id, razao_social, nome_fantasia, cnpj) values (${e}, ${e}, ${e}, ${e}, ${e})`
        await tx`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) select ${e}, 'k' || i, 'pj', i::text, lpad(i::text, 14, '0'), 'Cliente ' || i, 'ativo', '2025-01-01', 'simples' from generate_series(1, 800) i`
        await tx`insert into contrato_honorarios (escritorio_id, id, cliente_id, numero, vigente_de, situacao, dia_vencimento, meio_pagamento, indice, politica_13o) select ${e}, 'h' || i, 'k' || i, i::text, '2025-01', 'ativo', 10, 'boleto', 'ipca', 'nenhum' from generate_series(1, 800) i`
        await tx`insert into item_contrato (escritorio_id, id, contrato_id, servico, descricao, setor_id, valor, tipo_cobranca, vigente_de) select ${e}, 'i' || i, 'h' || (1 + i % 800), 'contabil', 'x', 'contabil', 100, 'fixo', '2025-01' from generate_series(1, 2400) i`
        const cols = tx`'k' || (1 + i % 800)`
        const comp = tx`to_char(date '2025-01-01' + make_interval(months => i % 24), 'YYYY-MM')`
        const data = tx`(date '2025-01-10' + make_interval(months => i % 24))::date`
        const quando = tx`timestamptz '2025-01-01' + make_interval(mins => i * 50)`
        await tx`insert into cobranca (escritorio_id, id, cliente_id, numero, competencia, origem, valor, valor_pago, vencimento, meio, situacao, criado_em) select ${e}, 'c' || i, ${cols}, i::text, ${comp}, 'avulsa', 100, case when i % 50 = 0 then 0 else 100 end, ${data}, 'boleto', case when i % 50 = 0 then 'emitida' else 'paga' end, ${quando} from generate_series(1, 20000) i`
        await tx`insert into parcela (escritorio_id, id, cobranca_id, numero, vencimento, valor, situacao) select ${e}, 'p' || i, 'c' || i, 1, ${data}, 100, 'aberta' from generate_series(1, 20000) i`
        await tx`insert into recebimento (escritorio_id, id, cobranca_id, valor, pago_em, meio, pagador, origem, situacao, id_externo, competencia_caixa, criado_em) select ${e}, 'r' || i, 'c' || i, 100, ${data}, 'Pix', 'x', 'webhook', 'confirmado', 'asaas:' || i, ${comp}, ${quando} from generate_series(1, 20000) i`
        await tx`insert into emissao_cobranca (escritorio_id, id, cobranca_id, parcela_id, cliente_id, conexao_id, id_externo, chave, meio, valor_centavos, vencimento, situacao, criado_em) select ${e}, 'e' || i, 'c' || i, 'p' || i, ${cols}, 'cx', 'pay_' || i, lpad(i::text, 32, '0'), 'boleto', 10000, ${data}, 'paga', ${quando} from generate_series(1, 20000) i`
        await tx`insert into evento_provedor (escritorio_id, id, conexao_id, id_externo, tipo, corpo, situacao, marca_de, criado_em) select ${e}, 'v' || i, 'cx', 'evt' || i, 'PAYMENT_RECEIVED', '{}', 'processado', case when i % 20 = 0 then 'asaas:pay_' || i end, ${quando} from generate_series(1, 20000) i`
        await tx`insert into nota_servico_escritorio (escritorio_id, id, cliente_id, cobranca_id, numero, competencia, servico, codigo, iss, valor, situacao, emissao, criado_em) select ${e}, 'n' || i, ${cols}, 'c' || i, i::text, ${comp}, 'x', '17.19', 'fixo', 100, 'emitida', 'emitida', ${quando} from generate_series(1, 20000) i`
        await tx`insert into lancamento (escritorio_id, id, titular_tipo, conta_id, data, valor, descricao_extrato, origem, situacao, id_externo, criado_em) select ${e}, 'l' || i, 'escritorio', 'b1', ${data}, 100, 'x', 'ofx', 'conciliado', 'f' || i, ${quando} from generate_series(1, 20000) i`
        await tx`insert into conta_pagar (escritorio_id, id, titular_tipo, fornecedor, valor, vencimento, competencia, origem, categoria, situacao, criado_em) select ${e}, 'cp' || i, 'escritorio', 'x', 100, ${data}, ${comp}, 'manual', 'Software', case when i % 50 = 0 then 'classificada' else 'paga' end, ${quando} from generate_series(1, 20000) i`
      }
    })
    const GRANDES = ['cobranca', 'parcela', 'recebimento', 'emissao_cobranca', 'nota_servico_escritorio', 'lancamento', 'conta_pagar', 'item_contrato', 'evento_provedor']
    for (const t of [...GRANDES, 'cliente', 'contrato_honorarios', 'escritorio']) await sql`analyze ${sql(t)}`

    const vistas = new Map<string, unknown[]>()
    const opcoes = w1.sql.options as unknown as { debug: unknown }
    opcoes.debug = (_: number, q: string, params: unknown[]) => void (/^\s*(select|with|update)\b/i.test(q) && GRANDES.some((t) => new RegExp(`\\b${t}\\b`).test(q)) && vistas.set(q, params))
    const tempos: Record<string, number> = {}
    try {
      const ctx = { escritorio_id: 'v1', ator: { tipo: 'pessoa', perfil: { usuario_id: 'a', papel: 'administrador' } } } as never
      const chamadas: [string, Record<string, unknown>][] = [
        ['cobranca.listar', { limite: 50 }], ['cobranca.listar', { limite: 50, competencia: '2026-05' }], ['cobranca.listar', { limite: 50, so_vencidas: true }], ['cobranca.listar', { limite: 50, cliente_id: 'k7' }],
        ['cobranca.obter', { cobranca_id: 'c900' }], ['emissao_cobranca.listar_paradas', { limite: 50 }], ['recebimento.listar', { limite: 50 }], ['conta_pagar.listar', { limite: 50 }], ['lancamento.listar', { limite: 50 }],
        ['contrato_honorarios.listar', { limite: 50 }], ['contrato.conferir_cobranca', { competencia: '2026-05' }], ['inadimplencia.apurar', {}], ['caixa.projetar', {}], ['resultado.apurar', { competencia: '2026-05' }], ['rentabilidade.listar', { competencia: '2026-05', limite: 50 }], ['custo_hora.apurar', { competencia: '2026-05' }],
      ]
      for (const [nome, e] of chamadas) {
        const d = w1.registro.definicao(nome)!
        const t = performance.now()
        const r = await d.executar(d.entrada.parse(e) as never, ctx)
        tempos[nome] = Math.max(tempos[nome] ?? 0, Math.round(performance.now() - t))
        expect(r.resultado, nome).toBe('ok')
      }
      await varrerEscritorio({ sql: w1.sql, boss: w1.boss, eventos: w1.eventos, conectores: null, notas: null }, { escritorio_id: 'v1' })
    } finally {
      opcoes.debug = undefined
    }
    // O que mais tem o valor de um crédito (`achar`, na conciliação), com valor comum e com valor que ninguém tem.
    for (const valor of ['100', '77.77']) {
      vistas.set(`with a as materialized (select id from recebimento where situacao = any($2) and pago_em >= $3 and pago_em < $4 and valor = $1 and lancamento_id is null and parte_de is null and arquivado_em is null) select id from a order by id limit 20 -- ${valor}`, [valor, ['confirmado', 'nao_localizado'], '2026-05-01', '2026-05-14'])
      vistas.set(`with a as materialized (select id from cobranca where situacao = any($2) and valor = $1 and sucessora_id is null and arquivado_em is null) select id from a order by id limit 20 -- ${valor}`, [valor, ['emitida', 'paga_parcial', 'em_acordo']])
    }
    // Os avisos da marca em dinheiro do mesmo pagamento.
    vistas.set(`select extras->>'quando' as quando from evento_provedor where marca_de = $1 and conexao_id = $2 and id <> $3 and extras->>'marca' <> $4`, ['asaas:pay_400', 'cx', 'v1', 'feita'])
    expect(vistas.size).toBeGreaterThan(19)
    const varridas: string[] = []
    for (const [q, params] of vistas) {
      const [r] = await comEscritorio(sql, 'v1', (tx) => tx.unsafe(`explain (${/^\s*select/i.test(q) && !/for update/i.test(q) ? 'analyze, ' : ''}format json) ${q}`, params as never[]))
      const andar = (n: Record<string, unknown>) => {
        if (n['Node Type'] === 'Seq Scan' && GRANDES.includes(String(n['Relation Name']))) varridas.push(`${n['Relation Name']}: ${q.replace(/\s+/g, ' ').slice(0, 260)}`)
        // Índice que lê o escritório inteiro para jogar quase tudo fora também não serve.
        const fora = Number(n['Rows Removed by Filter'] ?? 0) * Number(n['Actual Loops'] ?? 1)
        if (fora > 5000) varridas.push(`${n['Relation Name']} descarta ${fora}: ${q.replace(/\s+/g, ' ').slice(0, 260)}`)
        for (const f of (n.Plans as Record<string, unknown>[]) ?? []) andar(f)
      }
      andar((r!['QUERY PLAN'] as { Plan: Record<string, unknown> }[])[0]!.Plan)
    }
    console.log(`Consultas explicadas: ${vistas.size}. Tempos (ms): ${JSON.stringify(tempos)}`)
    expect(varridas).toEqual([])
    for (const [n, ms] of Object.entries(tempos)) expect(ms, n).toBeLessThan(2000)
  })
})

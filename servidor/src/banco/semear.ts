import { escritoriosDeExemplo, nomesTabelas, type Fotografia, type NomeTabela, type Registro } from '@heild/dominio'
import { travarPessoas } from '@heild/timesheet'
import { colunasDe, prepararLinha } from '../executor/colunas.ts'
import { gravarEventos } from '../executor/cadeia.ts'
import { config } from '../config.ts'
import { desfeitaPeloBanco, noEscritorio, repetirNoImpasse, sqlApi, type Sql, type Tx } from './pg.ts'

/**
 * Semente da demonstração: os mesmos escritórios de exemplo do app (Andrade completo,
 * Horizonte pequeno), gerados pelo mesmo código (app/src/nucleo/semente), gravados pela
 * API (papel api_executor, sob a RLS do escritório) e com os eventos na cadeia de hash.
 * `restaurar_demonstracao()` só existe neste ambiente.
 *
 * Uso: npm run semear (os dois escritórios) · npm run semear -- esc-andrade
 */

/**
 * Grava todas as linhas numa ida só ao banco: com a API longe dele (o runner do CI e São Paulo), uma ida por
 * tabela somava mais que o tempo de um pedido. Roda com o papel da transação, sob a mesma RLS, e o
 * `jsonb_populate_recordset` dá a cada coluna o tipo da tabela.
 */
const GRAVAR_LINHAS = `do $$
declare g jsonb; colunas text;
begin
  for g in select * from jsonb_array_elements(current_setting('heild.semente')::jsonb) loop
    select string_agg(format('%I', c), ', ') into colunas from jsonb_array_elements_text(g -> 'colunas') c;
    execute format('insert into public.%1$I (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1)', g ->> 'tabela', colunas) using g -> 'linhas';
  end loop;
end $$`

/** A semente do app não diz quanto já se pagou: a cobrança e a parcela pagas, pelo valor delas; a em acordo, pelo que entrou. É a conta da migração do Financeiro. */
function comValorPago(dados: Fotografia): Fotografia {
  const lista = (t: string) => ((dados as Record<string, Registro[] | undefined>)[t] ?? []) as (Registro & Record<string, any>)[]
  const entrou = (campo: 'cobranca_id' | 'parcela_id', id: string) => lista('recebimento').filter((r) => r[campo] === id && r.situacao === 'confirmado' && !r.arquivado_em).reduce((t, r) => t + Math.round(Number(r.valor) * 100), 0) / 100
  const com = (campo: 'cobranca_id' | 'parcela_id') => (x: Registro & Record<string, any>) => (x.valor_pago === undefined ? { ...x, valor_pago: x.situacao === 'paga' ? x.valor : Math.min(x.valor, entrou(campo, x.id)) } : x)
  return { ...dados, cobranca: lista('cobranca').map(com('cobranca_id')), parcela: lista('parcela').map(com('parcela_id')) } as Fotografia
}

export async function semearEscritorio(tx: Tx, escritorioId: string, foto?: Fotografia): Promise<{ linhas: number; eventos: number }> {
  const exemplo = escritoriosDeExemplo.find((e) => e.id === escritorioId)
  if (!foto && !exemplo) throw new Error(`Não há semente para o escritório ${escritorioId}.`)
  const dados = comValorPago(foto ?? exemplo!.semente())
  // A ordem de quem escreve (pessoa, linhas, cadeia, marca no commit): o relógio do Timesheet de
  // quem está no escritório, ou vai estar, espera a semente terminar. Integrante conta como pessoa.
  const jaHa = await tx`select id from usuario union all select 'integrante:' || id from integrante`
  await travarPessoas(tx, [
    ...jaHa.map((l) => String(l.id)),
    ...((dados.usuario ?? []) as Registro[]).map((u) => u.id),
    ...((dados.integrante ?? []) as Registro[]).map((i) => `integrante:${i.id}`),
  ])
  await tx`select restaurar_demonstracao()`
  const colunas = await colunasDe(tx)
  let linhas = 0
  const tudo: { tabela: string; colunas: string[]; linhas: Record<string, unknown>[] }[] = []
  // Pais antes dos filhos (nomesTabelas já vem nessa ordem); evento por último, na cadeia.
  for (const tabela of nomesTabelas as NomeTabela[]) {
    if (tabela === 'evento') continue
    const lista = (dados[tabela] ?? []) as Registro[]
    if (!lista.length) continue
    const cols = colunas.get(tabela)
    if (!cols) throw new Error(`A semente tem a tabela ${tabela}, que não existe no banco.`)
    // Linhas com o mesmo conjunto de campos vão juntas (campo ausente fica com o padrão da tabela).
    const grupos = new Map<string, (typeof tudo)[number]>()
    for (const l of lista) {
      const linha = { ...l, escritorio_id: escritorioId } as Registro
      const p = prepararLinha(tx, tabela, linha, cols, escritorioId)
      const chave = [...p.colunas].sort().join(',')
      const g = grupos.get(chave) ?? { tabela, colunas: p.colunas, linhas: [] }
      g.linhas.push(linha as unknown as Record<string, unknown>)
      grupos.set(chave, g)
    }
    tudo.push(...grupos.values())
    linhas += lista.length
  }
  await tx`select set_config('heild.semente', ${JSON.stringify(tudo)}, true)`
  await tx.unsafe(GRAVAR_LINHAS)
  await tx`select set_config('heild.semente', '', true)`
  const eventos = ([...((dados.evento ?? []) as Registro[])]).sort((a, b) => a.criado_em.localeCompare(b.criado_em) || a.id.localeCompare(b.id))
  await gravarEventos(tx, escritorioId, eventos, { sessao_auth_id: null, idempotencia_chave: null }, { manterHora: true })
  // O tempo da semente já vem derivado. Cada evento dela marcou o dia da pessoa para o relógio derivar de novo, e a
  // demonstração mudava sozinha logo depois de restaurada. As marcas só nascem no fim: adianta, e tira.
  await tx`set constraints all immediate`
  await tx`delete from derivacao_pendente`
  return { linhas, eventos: eventos.length }
}

/** A semente também repete quando não conseguiu as travas: ela não espera por quem grava, desiste e volta (55P03). */
export const REPETIR_A_SEMENTE = { quando: (e: unknown) => desfeitaPeloBanco(e) || (e as { code?: string } | null)?.code === '55P03' }

export async function semearTodos(sql: Sql = sqlApi(), ids = escritoriosDeExemplo.map((e) => e.id)) {
  for (const id of ids) {
    // Com a API no ar, o relógio do Timesheet pode estar derivando enquanto a semente apaga o escritório.
    const r = await repetirNoImpasse(() => noEscritorio(sql, { sub: 'semente', escritorio_id: id }, (tx) => semearEscritorio(tx, id)), { ...REPETIR_A_SEMENTE, vezes: 5, espera: 200, dizer: console.log })
    console.log(`${id}: ${r.linhas} linhas e ${r.eventos} eventos na cadeia.`)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!config.demonstracao) {
    console.error('A semente só roda com HEILD_DEMONSTRACAO=1.')
    process.exit(1)
  }
  const ids = process.argv.slice(2)
  semearTodos(sqlApi(), ids.length ? ids : undefined)
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e)
      process.exit(1)
    })
}

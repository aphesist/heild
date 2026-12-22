import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import { basename } from 'node:path'
import { statSync } from 'node:fs'
import type { Sql } from 'postgres'
import { conteudoDoZip, registros } from './arquivo.ts'
import { ARQUIVOS_DO_MES, TABELAS, tabelaDoArquivo, type Tabela } from './leiaute.ts'

/**
 * Carga de um mês dos dados abertos do CNPJ. A base é uma foto inteira: os arquivos vão para
 * tabelas de preparo sem índice (COPY em lotes), os índices são criados no fim e a troca com as
 * tabelas em uso é uma transação só. A consulta nunca vê meia carga.
 *
 * Retomável: cada lote grava as linhas e o quanto do arquivo já entrou NA MESMA transação; uma
 * queda recomeça do último lote confirmado. Roda com o dono do esquema (conexão de admin).
 */
export interface OpcoesCarga {
  mes: string
  arquivos: string[]
  lote?: number
  /** Só as primeiras N linhas de cada arquivo (aceita zip cortado). Marca a base como amostra. */
  amostra?: number
  /** Publica mesmo sem os 37 arquivos do mês (ensaio e amostra). */
  publicarParcial?: boolean
  dizer?: (m: string) => void
  /** Só para testar a retomada: chamado depois de cada lote confirmado. */
  aposLote?: (arquivo: string, linhas: number) => void
}

export interface MedidaArquivo {
  arquivo: string
  tabela: string
  linhas: number
  descartadas: number
  ms: number
  bytes: number
}

export interface ResumoCarga {
  arquivos: MedidaArquivo[]
  indices_ms: number
  publicada: boolean
}

const escapar = (v: unknown) => (v === null ? '\\N' : typeof v === 'boolean' ? (v ? 't' : 'f') : String(v).replace(/\0/g, '').replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r'))

export async function carregar(sql: Sql, o: OpcoesCarga): Promise<ResumoCarga> {
  if (!/^\d{4}-\d{2}$/.test(o.mes)) throw new Error('Mês no formato AAAA-MM.')
  const dizer = o.dizer ?? (() => {})
  const lote = o.lote ?? 20_000
  const nomes = o.arquivos.map((a) => basename(a))
  const faltam = ARQUIVOS_DO_MES.filter((n) => !nomes.includes(n))
  const [versao] = await sql`select mes, amostra from fontes.cnpj_versao`
  if (versao && versao.mes === o.mes && !versao.amostra) {
    dizer(`O mês ${o.mes} já está publicado.`)
    return { arquivos: [], indices_ms: 0, publicada: true }
  }
  await preparar(sql, o.mes)

  const ordenados = [...o.arquivos].sort((a, b) => ARQUIVOS_DO_MES.indexOf(basename(a)) - ARQUIVOS_DO_MES.indexOf(basename(b)))
  const medidas: MedidaArquivo[] = []
  for (const caminho of ordenados) {
    const nome = basename(caminho)
    const destino = tabelaDoArquivo(nome)
    if (!destino) throw new Error(`Arquivo que não é da carga do CNPJ: ${nome}`)
    const [p] = await sql`select linhas, concluido_em from fontes.cnpj_carga where mes = ${o.mes} and arquivo = ${nome}`
    if (p?.concluido_em) continue
    const inicio = Date.now()
    const m = await carregarArquivo(sql, o, caminho, destino.tabela, destino.extra, Number(p?.linhas ?? 0), lote)
    medidas.push({ arquivo: nome, tabela: destino.tabela.nome, ...m, ms: Date.now() - inicio, bytes: statSync(caminho).size })
    dizer(`${nome}: ${m.linhas} linhas (${m.descartadas} descartadas) em ${Date.now() - inicio} ms`)
  }

  if (faltam.length && !o.publicarParcial) {
    dizer(`Faltam ${faltam.length} arquivos do mês; nada foi publicado.`)
    return { arquivos: medidas, indices_ms: 0, publicada: false }
  }
  const inicio = Date.now()
  await publicar(sql, o.mes, Boolean(o.amostra) || faltam.length > 0)
  return { arquivos: medidas, indices_ms: Date.now() - inicio, publicada: true }
}

/** Tabelas de preparo do mês. Preparo de outro mês é descartado. */
async function preparar(sql: Sql, mes: string) {
  await sql.begin(async (tx) => {
    const [outro] = await tx`select 1 from fontes.cnpj_carga where mes <> ${mes} and concluido_em is null limit 1`
    const [existe] = await tx`select 1 from pg_tables where schemaname = 'fontes_carga' and tablename = 'cnpj_empresa'`
    const [deste] = await tx`select 1 from fontes.cnpj_carga where mes = ${mes} limit 1`
    if (existe && deste && !outro) return
    await tx`drop schema if exists fontes_carga cascade`
    await tx`create schema fontes_carga`
    for (const t of TABELAS) await tx.unsafe(`create table fontes_carga.${t.nome} (like fontes.${t.nome} including defaults)`)
    await tx`delete from fontes.cnpj_carga`
  })
}

async function carregarArquivo(sql: Sql, o: OpcoesCarga, caminho: string, t: Tabela, extra: string, jaEntraram: number, lote: number) {
  const nome = basename(caminho)
  let lidas = 0
  let linhas = jaEntraram
  let descartadas = 0
  let buffer: string[] = []

  const gravar = async (fim: boolean) => {
    const total = lidas
    await sql.begin(async (tx) => {
      if (buffer.length) {
        const fluxo = await tx.unsafe(`copy fontes_carga.${t.nome} (${t.colunas.join(', ')}) from stdin`).writable()
        for (let i = 0; i < buffer.length; i += 1_000) if (!fluxo.write(buffer.slice(i, i + 1_000).join(''))) await once(fluxo, 'drain')
        fluxo.end()
        await finished(fluxo)
      }
      await tx`insert into fontes.cnpj_carga (mes, arquivo, linhas, concluido_em) values (${o.mes}, ${nome}, ${total}, ${fim ? tx`now()` : null})
        on conflict (mes, arquivo) do update set linhas = excluded.linhas, concluido_em = excluded.concluido_em`
    })
    linhas = total
    buffer = []
    o.aposLote?.(nome, linhas)
  }

  const cortado = Boolean(o.amostra)
  for await (const r of registros(conteudoDoZip(caminho, { cortado }), !cortado)) {
    if (o.amostra && lidas >= o.amostra) break
    lidas++
    if (lidas <= jaEntraram) continue
    if (r.length !== t.campos) descartadas++
    else buffer.push(t.converter(r, extra).map(escapar).join('\t') + '\n')
    if (buffer.length >= lote) await gravar(false)
  }
  await gravar(true)
  // Mais que 0,1% fora do leiaute é leiaute mudado, não sujeira: para antes de publicar.
  if (descartadas > 5 && descartadas > lidas / 1000) throw new Error(`${nome}: ${descartadas} linhas fora do leiaute. Confira se a Receita mudou o arquivo.`)
  return { linhas: lidas, descartadas }
}

/** Índices no preparo e troca numa transação. */
async function publicar(sql: Sql, mes: string, amostra: boolean) {
  for (const t of TABELAS) {
    const alvo = `fontes_carga.${t.nome}`
    const [temIndice] = await sql`select 1 from pg_indexes where schemaname = 'fontes_carga' and tablename = ${t.nome}`
    if (!temIndice) {
      if (t.chave.length) await sql.unsafe(`alter table ${alvo} add constraint ${t.nome}_pkey primary key (${t.chave.join(', ')})`)
      else await sql.unsafe(`create index ${t.nome}_raiz on ${alvo} (cnpj_basico)`)
    }
    await sql.unsafe(`analyze ${alvo}`)
  }
  await sql.begin(async (tx) => {
    await tx`set local lock_timeout = '30s'`
    for (const t of TABELAS) {
      await tx.unsafe(`drop table fontes.${t.nome}`)
      await tx.unsafe(`alter table fontes_carga.${t.nome} set schema fontes`)
      await tx.unsafe(`grant select on fontes.${t.nome} to api_executor`)
    }
    await tx`drop schema fontes_carga cascade`
    await tx`insert into fontes.cnpj_versao (unica, mes, amostra, publicada_em) values (true, ${mes}, ${amostra}, now())
      on conflict (unica) do update set mes = excluded.mes, amostra = excluded.amostra, publicada_em = excluded.publicada_em`
  })
}

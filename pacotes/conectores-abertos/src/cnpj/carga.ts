import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import { basename } from 'node:path'
import { statSync } from 'node:fs'
import type { Sql } from 'postgres'
import { conteudoDoZip, crcDoZip, registros } from './arquivo.ts'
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
  /** Descarta o que já foi preparado do mês e começa de novo. */
  recomecar?: boolean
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
  /** Linhas com chave repetida, removidas antes de criar as chaves. */
  duplicadas: number
}

const escapar = (v: unknown) => (v === null ? '\\N' : typeof v === 'boolean' ? (v ? 't' : 'f') : String(v).replace(/\0/g, '').replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r'))

export async function carregar(sql: Sql, o: OpcoesCarga): Promise<ResumoCarga> {
  if (!/^\d{4}-\d{2}$/.test(o.mes)) throw new Error('Mês no formato AAAA-MM.')
  const dizer = o.dizer ?? (() => {})
  const lote = o.lote ?? 20_000
  const nomes = o.arquivos.map((a) => basename(a))
  const faltam = ARQUIVOS_DO_MES.filter((n) => !nomes.includes(n))
  const [versao] = await sql`select mes, amostra from fontes.cnpj_versao`
  // `recomecar` refaz um mês já publicado; e um refazer interrompido DESTE mês continua. O
  // preparo de outro mês não conta: recarregar o publicado não pode apagá-lo.
  const [emPreparo] = await sql`select 1 from pg_tables p, fontes.cnpj_carga c where p.schemaname = 'fontes_carga' and p.tablename = 'cnpj_empresa' and c.mes = ${o.mes} limit 1`
  if (versao && versao.mes === o.mes && !versao.amostra && !o.recomecar && !emPreparo) {
    dizer(`O mês ${o.mes} já está publicado.`)
    return { arquivos: [], indices_ms: 0, publicada: true, duplicadas: 0 }
  }
  // Arquivo republicado ou trocado não pode emendar no que já entrou: o mês recomeça.
  const identidades = new Map<string, { bytes: number; crc: number | null }>()
  for (const a of o.arquivos) identidades.set(basename(a), { bytes: statSync(a).size, crc: o.amostra ? null : await crcDoZip(a) })
  const anteriores = await sql`select arquivo, bytes, crc, amostra from fontes.cnpj_carga where mes = ${o.mes}`
  // Linha de amostra não vale para a carga completa, nem o contrário (nem amostra de outro tamanho).
  const outroModo = anteriores.some((p) => (p.amostra === null ? null : Number(p.amostra)) !== (o.amostra ?? null))
  if (outroModo) dizer(`O preparo de ${o.mes} era de outro modo (amostra ou completa): recomeça do zero.`)
  const trocado = anteriores.find((p) => {
    const i = identidades.get(p.arquivo as string)
    return i !== undefined && (Number(p.bytes) !== i.bytes || (p.crc !== null && i.crc !== null && Number(p.crc) !== i.crc))
  })
  if (trocado) dizer(`${trocado.arquivo} mudou desde a última rodada: o preparo de ${o.mes} recomeça do zero.`)
  await preparar(sql, o.mes, outroModo || Boolean(trocado) || Boolean(o.recomecar))

  const ordenados = [...o.arquivos].sort((a, b) => ARQUIVOS_DO_MES.indexOf(basename(a)) - ARQUIVOS_DO_MES.indexOf(basename(b)))
  const medidas: MedidaArquivo[] = []
  for (const caminho of ordenados) {
    const nome = basename(caminho)
    const destino = tabelaDoArquivo(nome)
    if (!destino) throw new Error(`Arquivo que não é da carga do CNPJ: ${nome}`)
    const [p] = await sql`select linhas, descartadas, concluido_em from fontes.cnpj_carga where mes = ${o.mes} and arquivo = ${nome}`
    if (p?.concluido_em) continue
    const inicio = Date.now()
    // O CRC do arquivo INTEIRO é conferido antes do primeiro lote: linha de arquivo corrompido
    // nunca chega ao preparo (e não fica lá quando o arquivo é baixado de novo). Custa uma
    // descompressão a mais por arquivo.
    if (!o.amostra) await conferirArquivo(caminho)
    const m = await carregarArquivo(sql, o, caminho, destino.tabela, destino.extra, { linhas: Number(p?.linhas ?? 0), descartadas: Number(p?.descartadas ?? 0), ...identidades.get(nome)! }, lote)
    medidas.push({ arquivo: nome, tabela: destino.tabela.nome, ...m, ms: Date.now() - inicio, bytes: statSync(caminho).size })
    dizer(`${nome}: ${m.linhas} linhas (${m.descartadas} descartadas) em ${Date.now() - inicio} ms`)
  }

  // Amostra também só publica a pedido: com os 37 arquivos na pasta, ela trocaria a base completa.
  if ((faltam.length || o.amostra) && !o.publicarParcial) {
    dizer(faltam.length ? `Faltam ${faltam.length} arquivos do mês; nada foi publicado.` : 'É uma amostra; nada foi publicado (use --publicar-parcial para publicar).')
    return { arquivos: medidas, indices_ms: 0, publicada: false, duplicadas: 0 }
  }
  const inicio = Date.now()
  const duplicadas = await publicar(sql, o.mes, Boolean(o.amostra) || faltam.length > 0, dizer)
  return { arquivos: medidas, indices_ms: Date.now() - inicio, publicada: true, duplicadas }
}

async function conferirArquivo(caminho: string) {
  const fluxo = conteudoDoZip(caminho)
  while (!(await fluxo.next()).done);
}

/** Tabelas de preparo do mês. Preparo de outro mês é descartado. */
async function preparar(sql: Sql, mes: string, doZero: boolean) {
  await sql.begin(async (tx) => {
    const [outro] = await tx`select 1 from fontes.cnpj_carga where mes <> ${mes} and concluido_em is null limit 1`
    const [existe] = await tx`select 1 from pg_tables where schemaname = 'fontes_carga' and tablename = 'cnpj_empresa'`
    const [deste] = await tx`select 1 from fontes.cnpj_carga where mes = ${mes} limit 1`
    if (existe && deste && !outro && !doZero) return
    await tx`drop schema if exists fontes_carga cascade`
    await tx`create schema fontes_carga`
    for (const t of TABELAS) await tx.unsafe(`create table fontes_carga.${t.nome} (like fontes.${t.nome} including defaults)`)
    await tx`delete from fontes.cnpj_carga`
  })
}

async function carregarArquivo(sql: Sql, o: OpcoesCarga, caminho: string, t: Tabela, extra: string, ja: { linhas: number; descartadas: number; bytes: number; crc: number | null }, lote: number) {
  const nome = basename(caminho)
  let lidas = 0
  // Os descartes das rodadas anteriores contam: retomar não zera a conta.
  let descartadas = ja.descartadas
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
      await tx`insert into fontes.cnpj_carga (mes, arquivo, linhas, descartadas, bytes, crc, amostra, concluido_em) values (${o.mes}, ${nome}, ${total}, ${descartadas}, ${ja.bytes}, ${ja.crc}, ${o.amostra ?? null}, ${fim ? tx`now()` : null})
        on conflict (mes, arquivo) do update set linhas = excluded.linhas, descartadas = excluded.descartadas, concluido_em = excluded.concluido_em`
    })
    buffer = []
    o.aposLote?.(nome, total)
  }

  const cortado = Boolean(o.amostra)
  for await (const r of registros(conteudoDoZip(caminho, { cortado }), !cortado)) {
    if (o.amostra && lidas >= o.amostra) break
    lidas++
    if (lidas <= ja.linhas) continue
    if (r.length !== t.campos) descartadas++
    else buffer.push(t.converter(r, extra).map(escapar).join('\t') + '\n')
    if (buffer.length >= lote) await gravar(false)
  }
  // Mais que 0,1% fora do leiaute é leiaute mudado, não sujeira. A conferência vem ANTES de
  // concluir: arquivo reprovado fica em aberto e reprova de novo na próxima rodada.
  if (descartadas > 5 && descartadas > lidas / 1000) {
    await gravar(false)
    throw new Error(`${nome}: ${descartadas} linhas fora do leiaute. Confira se a Receita mudou o arquivo (--recomecar descarta o preparo).`)
  }
  await gravar(true)
  return { linhas: lidas, descartadas }
}

/**
 * Cria a chave; se o arquivo da Receita trouxer linha repetida IDÊNTICA, remove as sobras
 * (poucas) e cria de novo, sem perder as horas de carga. Muitas é arquivo errado, e a mesma
 * chave com dados diferentes não se escolhe no escuro: nos dois casos para.
 */
async function criarChave(sql: Sql, t: Tabela, dizer: (m: string) => void): Promise<number> {
  const alvo = `fontes_carga.${t.nome}`
  const chave = t.chave.join(', ')
  const criar = () => sql.unsafe(`alter table ${alvo} add constraint ${t.nome}_pkey primary key (${chave})`)
  const repetida = (e: unknown) => (e as { code?: string }).code === '23505'
  try {
    await criar()
    return 0
  } catch (e) {
    if (!repetida(e)) throw e
  }
  const chaves = `select ${chave} from ${alvo} group by ${chave} having count(*) > 1`
  const sobras = `select ctid from (select ctid, row_number() over (partition by x::text) as n from ${alvo} x where (${chave}) in (${chaves})) y where n > 1`
  const [c] = await sql.unsafe(`select (select count(*) from (${sobras}) s)::bigint as repetidas, (select count(*) from ${alvo})::bigint as total`)
  const repetidas = Number(c!.repetidas)
  if (repetidas > 5 && repetidas > Number(c!.total) / 1000) throw new Error(`${t.nome}: ${repetidas} linhas com chave repetida. Confira os arquivos do mês (--recomecar descarta o preparo).`)
  await sql.unsafe(`delete from ${alvo} where ctid in (${sobras})`)
  try {
    await criar()
  } catch (e) {
    if (!repetida(e)) throw e
    const quais = (await sql.unsafe(`${chaves} order by ${chave} limit 5`)).map((l) => Object.values(l).join('/'))
    throw new Error(`${t.nome}: chave repetida com dados diferentes (${quais.join(', ')}). Confira os arquivos do mês (--recomecar descarta o preparo).`)
  }
  dizer(`${t.nome}: ${repetidas} linha(s) idêntica(s) repetida(s) removida(s).`)
  return repetidas
}

/** Índices no preparo e troca numa transação. */
async function publicar(sql: Sql, mes: string, amostra: boolean, dizer: (m: string) => void) {
  let duplicadas = 0
  for (const t of TABELAS) {
    const alvo = `fontes_carga.${t.nome}`
    const [temIndice] = await sql`select 1 from pg_indexes where schemaname = 'fontes_carga' and tablename = ${t.nome}`
    if (!temIndice) {
      if (t.chave.length) duplicadas += await criarChave(sql, t, dizer)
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
  return duplicadas
}

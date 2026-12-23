import type { Sql, TransactionSql } from 'postgres'
import { PORTES, SITUACOES, type Cadastro, type CodigoDescricao, type NivelCnpj } from './tipos.ts'

/** Consulta a base local dos dados abertos (CNPJ completo, pela chave raiz + ordem). */
export interface Versao {
  mes: string
  amostra: boolean
}

export async function consultarBase(sql: Sql, cnpj: string, nivel: NivelCnpj): Promise<{ versao: Versao | null; cadastro: Cadastro | null }> {
  return sql.begin(async (tx) => {
    await tx`set local role api_executor`
    const [versao] = await tx<Versao[]>`select mes, amostra from fontes.cnpj_versao`
    if (!versao) return { versao: null, cadastro: null }
    return { versao: { mes: versao.mes, amostra: versao.amostra }, cadastro: await montar(tx, cnpj, nivel) }
  }) as Promise<{ versao: Versao | null; cadastro: Cadastro | null }>
}

/** CNPJs de uma raiz (matriz e filiais), paginados pela ordem. */
export async function estabelecimentosDaRaiz(sql: Sql, raiz: string, depoisDe: string, limite: number) {
  return sql.begin(async (tx) => {
    await tx`set local role api_executor`
    const linhas = await tx`select cnpj_basico || cnpj_ordem || cnpj_dv as cnpj, cnpj_ordem, matriz, nome_fantasia, situacao, uf
      from fontes.cnpj_estabelecimento where cnpj_basico = ${raiz} and cnpj_ordem > ${depoisDe} order by cnpj_ordem limit ${limite + 1}`
    return linhas.map((l) => ({ cnpj: l.cnpj as string, ordem: l.cnpj_ordem as string, matriz: l.matriz as boolean, nome_fantasia: l.nome_fantasia as string | null, situacao: SITUACOES[l.situacao as string] ?? (l.situacao as string), uf: l.uf as string | null }))
  })
}

async function montar(tx: TransactionSql, cnpj: string, nivel: NivelCnpj): Promise<Cadastro | null> {
  const basico = cnpj.slice(0, 8)
  const [e] = await tx`select *, data_situacao::text as ds, data_inicio::text as di from fontes.cnpj_estabelecimento
    where cnpj_basico = ${basico} and cnpj_ordem = ${cnpj.slice(8, 12)} and cnpj_dv = ${cnpj.slice(12)}`
  if (!e) return null
  const [emp] = await tx`select * from fontes.cnpj_empresa where cnpj_basico = ${basico}`
  if (!emp) return null
  const [s] = await tx`select simples, mei from fontes.cnpj_simples where cnpj_basico = ${basico}`
  const socios = nivel === 'basica' ? [] : await tx`select nome, documento, qualificacao, data_entrada::text as de from fontes.cnpj_socio where cnpj_basico = ${basico} order by data_entrada, nome limit 200`
  const secundarios = nivel === 'empresa' ? String(e.cnae_secundarios ?? '').split(',').filter(Boolean).slice(0, 99) : []

  const pedidos: [string, string][] = [
    ['municipio', e.municipio],
    ['natureza', emp.natureza],
    ['cnae', e.cnae_principal],
    ...secundarios.map((c): [string, string] => ['cnae', c]),
    ...socios.map((x): [string, string] => ['qualificacao', x.qualificacao]),
  ].filter((p): p is [string, string] => Boolean(p[1]))
  const nomes = new Map<string, string>()
  if (pedidos.length) {
    const linhas = await tx`select tipo, codigo, descricao from fontes.cnpj_dicionario
      where (tipo, codigo) in (select * from unnest(${pedidos.map((p) => p[0])}::text[], ${pedidos.map((p) => p[1])}::text[]))`
    for (const l of linhas) nomes.set(`${l.tipo}:${l.codigo}`, l.descricao)
  }
  const cd = (tipo: string, codigo: string | null): CodigoDescricao | null => (codigo ? { codigo, descricao: nomes.get(`${tipo}:${codigo}`) ?? null } : null)

  return {
    cnpj,
    matriz: e.matriz,
    razao_social: emp.razao_social ?? '',
    nome_fantasia: e.nome_fantasia,
    situacao: { codigo: e.situacao ?? '', descricao: SITUACOES[e.situacao] ?? null },
    data_situacao: e.ds,
    data_inicio: e.di,
    natureza: cd('natureza', emp.natureza),
    porte: emp.porte ? (PORTES[emp.porte] ?? emp.porte) : null,
    capital_social: emp.capital_social === null ? null : String(emp.capital_social),
    cnae_principal: cd('cnae', e.cnae_principal),
    endereco: {
      logradouro: [e.tipo_logradouro, e.logradouro].filter(Boolean).join(' '),
      numero: e.numero,
      complemento: e.complemento,
      bairro: e.bairro,
      cep: e.cep,
      municipio: nomes.get(`municipio:${e.municipio}`) ?? null,
      uf: e.uf,
    },
    telefone: e.telefone_1,
    email: e.email?.toLowerCase() ?? null,
    simples: s?.simples ?? null,
    mei: s?.mei ?? null,
    ...(nivel === 'basica' ? {} : { socios: socios.map((x) => ({ nome: x.nome ?? '', documento: x.documento, qualificacao: cd('qualificacao', x.qualificacao), data_entrada: x.de })) }),
    ...(nivel === 'empresa' ? { cnaes_secundarios: secundarios.map((c) => cd('cnae', c)!) } : {}),
  }
}

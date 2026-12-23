import { cnpjValido, normalizarCnpj } from '@heild/dominio'
import type { Sql } from 'postgres'
import { cnpjNaReserva } from '../fontes/brasilapi-cnpj.ts'
import { criarFontes } from '../fontes/todas.ts'
import { CacheMemoria, CachePostgres } from '../nucleo/cache.ts'
import { hojeEmBrasilia } from '../nucleo/datas.ts'
import { ErroFonte } from '../nucleo/erro.ts'
import { ambientePadrao, type Ambiente } from '../nucleo/http.ts'
import type { Procedencia } from '../nucleo/fonte.ts'
import { consultarBase } from './consulta.ts'
import type { Cadastro, NivelCnpj } from './tipos.ts'

/**
 * A porta da consulta GRATUITA de CNPJ: a base local dos dados abertos e, atrás dela, a
 * BrasilAPI. A ferramenta `cadastro.consultar_cnpj` é da trilha BE-E4A, que pergunta aqui
 * antes de ir à fonte paga (`extensaoNotas({ fonte_aberta: porta.fonteAberta })`).
 */
export interface ConsultaCnpj {
  origem: 'dados_abertos' | 'brasilapi'
  /** Mês da base local (AAAA-MM) ou dia em que a BrasilAPI respondeu. */
  referencia: string
  cadastro: Cadastro
  /** Campos com texto escrito por terceiros: dado, nunca instrução. */
  origem_externa: string[]
  degradado: Procedencia['degradado']
}

/** O formato `CadastroCnpj` da BE-E4A (pacotes/notas), para o encaixe ser uma linha. */
export interface CadastroAberto {
  encontrado: boolean
  cnpj: string
  razao_social: string | null
  nome_fantasia: string | null
  situacao: string | null
  situacao_desde: string | null
  matriz: boolean | null
  abertura: string | null
  natureza_juridica: { codigo: string; descricao: string | null } | null
  cnae_principal: { codigo: string; descricao: string | null } | null
  cnaes_secundarios: { codigo: string; descricao: string | null }[]
  endereco: { logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cep: string | null; municipio: string | null; municipio_codigo: string | null; uf: string | null } | null
  email: string | null
  porte: string | null
  socios: { nome: string | null; documento: string | null; qualificacao: string | null; desde: string | null }[]
  /** Qual fonte respondeu e a data do dado. */
  fonte: string
}

export interface OpcoesPortaCnpj {
  /** Conexão da API (a base local e o cache). Sem ela, só a reserva. */
  sql: Sql | null
  ambiente?: Ambiente
  /** `false` desliga a BrasilAPI. Padrão: ligada, salvo HEILD_ABERTOS_BRASILAPI=0. */
  reserva?: boolean
}

const EXTERNOS = ['razao_social', 'nome_fantasia', 'endereco', 'email', 'telefone', 'socios']
const SITUACAO: Record<string, string> = { '1': 'nula', '2': 'ativa', '3': 'suspensa', '4': 'inapta', '8': 'baixada' }
const BASE = 'dados_abertos_cnpj'

export function portaCnpjAberto(o: OpcoesPortaCnpj) {
  const amb = o.ambiente ?? ambientePadrao
  const reservaLigada = o.reserva ?? process.env.HEILD_ABERTOS_BRASILAPI !== '0'
  const fontes = criarFontes(o.sql ? new CachePostgres(o.sql) : new CacheMemoria(), amb)

  /** `null`: CNPJ que nenhuma das duas tem. Fonte fora ou base não carregada é `ErroFonte`. */
  async function consultar(texto: string, nivel: NivelCnpj = 'basica'): Promise<ConsultaCnpj | null> {
    const cnpj = normalizarCnpj(texto)
    if (!cnpj || !cnpjValido(cnpj)) throw new ErroFonte('ENTRADA_INVALIDA', 'CNPJ inválido: confira os dígitos.', BASE)
    const local = o.sql ? await consultarBase(o.sql, cnpj, nivel) : { versao: null, cadastro: null }
    if (local.cadastro) return { origem: 'dados_abertos', referencia: local.versao!.mes, cadastro: local.cadastro, origem_externa: EXTERNOS, degradado: null }
    if (!reservaLigada) {
      // Amostra ou base vazia não sabem o que falta.
      if (!local.versao || local.versao.amostra) throw new ErroFonte('INDISPONIVEL', 'A base do CNPJ ainda não foi carregada e a reserva está desligada.', BASE)
      return null
    }
    try {
      const r = await cnpjNaReserva(fontes.brasilapi_cnpj, cnpj, nivel)
      return { origem: 'brasilapi', referencia: hojeEmBrasilia(new Date(r.procedencia.obtido_em)), cadastro: r.valor, origem_externa: EXTERNOS, degradado: r.procedencia.degradado }
    } catch (e) {
      if (e instanceof ErroFonte && e.codigo === 'NAO_ENCONTRADO') return null
      throw e
    }
  }

  async function fonteAberta({ cnpj }: { cnpj: string }): Promise<CadastroAberto | null> {
    const r = await consultar(cnpj, 'empresa')
    if (!r) return null
    const c = r.cadastro
    return {
      encontrado: true,
      cnpj: c.cnpj,
      razao_social: c.razao_social,
      nome_fantasia: c.nome_fantasia,
      situacao: SITUACAO[String(Number(c.situacao.codigo))] ?? `codigo_${c.situacao.codigo}`,
      situacao_desde: c.data_situacao,
      matriz: c.matriz,
      abertura: c.data_inicio,
      natureza_juridica: c.natureza,
      cnae_principal: c.cnae_principal,
      cnaes_secundarios: c.cnaes_secundarios ?? [],
      endereco: { ...c.endereco, municipio_codigo: null },
      email: c.email,
      porte: c.porte,
      // A porta atende o nível básico, que não leva sócios.
      socios: [],
      fonte:
        r.origem === 'dados_abertos'
          ? `Dados abertos do CNPJ da Receita (base de ${r.referencia})`
          : `BrasilAPI, serviço comunitário (${r.degradado ? 'dado guardado, ' : ''}consultado em ${r.referencia.split('-').reverse().join('/')})`,
    }
  }

  return { consultar, fonteAberta }
}

import { z } from 'zod'
import { DIA, type Fonte, type Obtido } from '../nucleo/fonte.ts'

/** Tabelas de referência: municípios e CNAE (IBGE) e NCM (Portal Único Siscomex). */

export const Municipio = z.object({ codigo_ibge: z.string().regex(/^\d{7}$/), nome: z.string(), uf: z.string().length(2) })
export type Municipio = z.infer<typeof Municipio>

const UfBruta = z.object({ sigla: z.string() })
const MunicipioBruto = z.object({
  id: z.number().int(),
  nome: z.string(),
  microrregiao: z.object({ mesorregiao: z.object({ UF: UfBruta }) }).nullish(),
  'regiao-imediata': z.object({ 'regiao-intermediaria': z.object({ UF: UfBruta }) }).nullish(),
})

export function municipios(fonte: Fonte): Promise<Obtido<Municipio[]>> {
  return fonte.obter({
    chave: 'municipios',
    pedido: { url: 'https://servicodados.ibge.gov.br/api/v1/localidades/municipios' },
    interpretar: (corpo) =>
      z
        .array(MunicipioBruto)
        .min(1)
        .parse(JSON.parse(corpo))
        // Município novo vem sem microrregião: a UF sai da região imediata.
        .map((m) => ({ codigo_ibge: String(m.id), nome: m.nome, uf: m.microrregiao?.mesorregiao.UF.sigla ?? m['regiao-imediata']?.['regiao-intermediaria'].UF.sigla ?? '' })),
    esquema: z.array(Municipio),
    validadeMs: () => 30 * DIA,
  })
}

export const Cnae = z.object({ codigo: z.string().regex(/^\d{7}$/), descricao: z.string(), classe: z.string(), secao: z.string() })
export type Cnae = z.infer<typeof Cnae>

const CnaeBruto = z.object({
  id: z.string(),
  descricao: z.string(),
  classe: z.object({ descricao: z.string(), grupo: z.object({ divisao: z.object({ secao: z.object({ descricao: z.string() }) }) }) }),
})

export function cnaes(fonte: Fonte): Promise<Obtido<Cnae[]>> {
  return fonte.obter({
    chave: 'cnae-subclasses',
    pedido: { url: 'https://servicodados.ibge.gov.br/api/v2/cnae/subclasses' },
    interpretar: (corpo) =>
      z
        .array(CnaeBruto)
        .min(1)
        .parse(JSON.parse(corpo))
        .map((c) => ({ codigo: c.id, descricao: c.descricao, classe: c.classe.descricao, secao: c.classe.grupo.divisao.secao.descricao })),
    esquema: z.array(Cnae),
    validadeMs: () => 30 * DIA,
  })
}

export const Ncm = z.object({ codigo: z.string(), descricao: z.string(), inicio: z.string(), fim: z.string() })
export const TabelaNcm = z.object({ ato: z.string(), atualizacao: z.string(), itens: z.array(Ncm) })
export type TabelaNcm = z.infer<typeof TabelaNcm>

const br = z.string().regex(/^\d{2}\/\d{2}\/\d{4}$/)
const NcmBruto = z.object({
  Data_Ultima_Atualizacao_NCM: z.string(),
  Ato: z.string(),
  Nomenclaturas: z.array(z.object({ Codigo: z.string(), Descricao: z.string(), Data_Inicio: br, Data_Fim: br })).min(1),
})
const iso = (d: string) => `${d.slice(6)}-${d.slice(3, 5)}-${d.slice(0, 2)}`

export function ncm(fonte: Fonte): Promise<Obtido<TabelaNcm>> {
  return fonte.obter({
    chave: 'ncm',
    pedido: { url: 'https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/download/json?perfil=PUBLICO' },
    interpretar: (corpo) => {
      const t = NcmBruto.parse(JSON.parse(corpo))
      return {
        ato: t.Ato,
        atualizacao: t.Data_Ultima_Atualizacao_NCM,
        itens: t.Nomenclaturas.map((n) => ({ codigo: n.Codigo.replace(/\D/g, ''), descricao: n.Descricao, inicio: iso(n.Data_Inicio), fim: iso(n.Data_Fim) })),
      }
    },
    esquema: TabelaNcm,
    validadeMs: () => DIA,
  })
}

/** Busca sem acento e sem caixa. */
export const simples = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

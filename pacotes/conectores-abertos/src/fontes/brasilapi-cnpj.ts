import { z } from 'zod'
import { jsonComNumerosEmTexto } from '../nucleo/decimal.ts'
import { DIA, type Fonte, type Obtido } from '../nucleo/fonte.ts'
import type { Cadastro, NivelCnpj } from '../cnpj/tipos.ts'
import { SITUACOES } from '../cnpj/tipos.ts'

/** Reserva da consulta de CNPJ (catálogo): projeto comunitário, sem contrato nem SLA. */
const t = z.string().nullish()
const n = z.string().nullish()
const Bruto = z.object({
  cnpj: z.string(),
  razao_social: z.string(),
  nome_fantasia: t,
  identificador_matriz_filial: n,
  situacao_cadastral: n,
  descricao_situacao_cadastral: t,
  data_situacao_cadastral: t,
  data_inicio_atividade: t,
  codigo_natureza_juridica: n,
  natureza_juridica: t,
  porte: t,
  capital_social: n,
  cnae_fiscal: n,
  cnae_fiscal_descricao: t,
  cnaes_secundarios: z.array(z.object({ codigo: n, descricao: t })).nullish(),
  descricao_tipo_de_logradouro: t,
  logradouro: t,
  numero: t,
  complemento: t,
  bairro: t,
  cep: t,
  municipio: t,
  uf: t,
  ddd_telefone_1: t,
  email: t,
  opcao_pelo_simples: z.boolean().nullish(),
  opcao_pelo_mei: z.boolean().nullish(),
  qsa: z.array(z.object({ nome_socio: z.string(), cnpj_cpf_do_socio: t, codigo_qualificacao_socio: n, qualificacao_socio: t, data_entrada_sociedade: t })).nullish(),
})
export type CadastroReserva = z.infer<typeof Bruto>

export async function cnpjNaReserva(fonte: Fonte, cnpj: string, nivel: NivelCnpj): Promise<Obtido<Cadastro>> {
  const r = await fonte.obter({
    chave: `cnpj:${cnpj}`,
    pedido: { url: `https://brasilapi.com.br/api/cnpj/v1/${cnpj}` },
    interpretar: jsonComNumerosEmTexto,
    esquema: Bruto,
    validadeMs: () => 30 * DIA,
  })
  const b = r.valor
  const vazio = (v: string | null | undefined) => v?.trim() || null
  const cd = (codigo: string | null | undefined, descricao: string | null | undefined, casas = 0) => (codigo && codigo !== '0' ? { codigo: codigo.padStart(casas, '0'), descricao: vazio(descricao) } : null)
  const situacao = (b.situacao_cadastral ?? '').padStart(2, '0')
  return {
    procedencia: r.procedencia,
    valor: {
      cnpj,
      matriz: b.identificador_matriz_filial === '1',
      razao_social: b.razao_social,
      nome_fantasia: vazio(b.nome_fantasia),
      situacao: { codigo: situacao, descricao: vazio(b.descricao_situacao_cadastral) ?? SITUACOES[situacao] ?? null },
      data_situacao: vazio(b.data_situacao_cadastral),
      data_inicio: vazio(b.data_inicio_atividade),
      natureza: cd(b.codigo_natureza_juridica, b.natureza_juridica, 4),
      porte: vazio(b.porte),
      capital_social: b.capital_social ?? null,
      cnae_principal: cd(b.cnae_fiscal, b.cnae_fiscal_descricao, 7),
      endereco: {
        logradouro: [b.descricao_tipo_de_logradouro, b.logradouro].filter(Boolean).join(' '),
        numero: vazio(b.numero),
        complemento: vazio(b.complemento),
        bairro: vazio(b.bairro),
        cep: vazio(b.cep),
        municipio: vazio(b.municipio),
        uf: vazio(b.uf),
      },
      telefone: vazio(b.ddd_telefone_1),
      email: vazio(b.email)?.toLowerCase() ?? null,
      simples: b.opcao_pelo_simples ?? null,
      mei: b.opcao_pelo_mei ?? null,
      ...(nivel === 'basica'
        ? {}
        : { socios: (b.qsa ?? []).map((s) => ({ nome: s.nome_socio, documento: vazio(s.cnpj_cpf_do_socio), qualificacao: cd(s.codigo_qualificacao_socio, s.qualificacao_socio, 2), data_entrada: vazio(s.data_entrada_sociedade) })) }),
      ...(nivel === 'empresa' ? { cnaes_secundarios: (b.cnaes_secundarios ?? []).map((c) => cd(c.codigo, c.descricao, 7)).filter((c) => c !== null) } : {}),
    },
  }
}

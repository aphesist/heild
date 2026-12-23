import { z } from 'zod'
import { consulta, definirConector, ErroConector, type Capacidade } from '@heild/conectores'
import { foraDoFormato } from '../xml.ts'

const HOST = 'gateway.apiserpro.serpro.gov.br'
const BASES = ['consulta-cnpj-df/v2', 'consulta-cnpj-df-trial/v2'] as const
const TABELA = 'serpro:consulta-cnpj:2026'
/** Preço da primeira faixa de consumo, em centavos: o pior caso, que é o que o teto deve reservar. */
const PERFIS = { basica: 65.91, qsa: 86.83, empresa: 117.17 } as const
const SITUACAO: Record<string, string> = { '1': 'nula', '2': 'ativa', '3': 'suspensa', '4': 'inapta', '8': 'baixada' }

const T = z.string().nullish()
const Codigo = z.object({ codigo: z.coerce.string(), descricao: T }).nullish()
const Bruta = z.object({
  ni: z.string(), tipoEstabelecimento: z.coerce.string().nullish(), nomeEmpresarial: z.string(), nomeFantasia: T,
  situacaoCadastral: z.object({ codigo: z.coerce.string(), data: T, motivo: T }),
  naturezaJuridica: Codigo, dataAbertura: T, cnaePrincipal: Codigo, cnaeSecundarias: z.array(z.object({ codigo: z.coerce.string(), descricao: T })).nullish(),
  endereco: z.object({ tipoLogradouro: T, logradouro: T, numero: T, complemento: T, cep: T, bairro: T, municipio: Codigo, uf: T }).nullish(),
  correioEletronico: T, capitalSocial: z.union([z.number(), z.string()]).nullish(), porte: z.coerce.string().nullish(),
  socios: z.array(z.object({ tipoSocio: z.coerce.string().nullish(), nome: T, cpf: T, cnpj: T, qualificacao: z.coerce.string().nullish(), dataInclusao: T })).nullish(),
})

const CodigoDescricao = z.object({ codigo: z.string(), descricao: z.string().nullable() })
export const CadastroCnpj = z.object({
  encontrado: z.boolean(), cnpj: z.string(), razao_social: z.string().nullable(), nome_fantasia: z.string().nullable(),
  situacao: z.string().nullable(), situacao_desde: z.string().nullable(), matriz: z.boolean().nullable(), abertura: z.string().nullable(),
  natureza_juridica: CodigoDescricao.nullable(), cnae_principal: CodigoDescricao.nullable(), cnaes_secundarios: z.array(CodigoDescricao),
  endereco: z.object({ logradouro: z.string().nullable(), numero: z.string().nullable(), complemento: z.string().nullable(), bairro: z.string().nullable(), cep: z.string().nullable(), municipio: z.string().nullable(), municipio_codigo: z.string().nullable(), uf: z.string().nullable() }).nullable(),
  email: z.string().nullable(), porte: z.string().nullable(),
  /** O CPF do sócio sai mascarado: quem precisa dele tem o contrato social. */
  socios: z.array(z.object({ nome: z.string().nullable(), documento: z.string().nullable(), qualificacao: z.string().nullable(), desde: z.string().nullable() })),
  fonte: z.string(),
})
export type CadastroCnpj = z.infer<typeof CadastroCnpj>

const n = (v: string | null | undefined) => v?.trim() || null
const cd = (v: { codigo: string; descricao?: string | null } | null | undefined) => (v ? { codigo: v.codigo, descricao: n(v.descricao) } : null)
const data = (v: string | null | undefined) => (/^\d{4}-\d{2}-\d{2}/.exec(v ?? '')?.[0] ?? null)
const mascarar = (cpf: string) => (cpf.length === 11 ? `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**` : '***')

function normalizar(b: z.output<typeof Bruta>): CadastroCnpj {
  const e = b.endereco
  return {
    encontrado: true, cnpj: b.ni, razao_social: b.nomeEmpresarial, nome_fantasia: n(b.nomeFantasia), situacao: SITUACAO[String(Number(b.situacaoCadastral.codigo))] ?? `codigo_${b.situacaoCadastral.codigo}`, situacao_desde: data(b.situacaoCadastral.data),
    matriz: b.tipoEstabelecimento ? b.tipoEstabelecimento === '1' : null, abertura: data(b.dataAbertura), natureza_juridica: cd(b.naturezaJuridica), cnae_principal: cd(b.cnaePrincipal), cnaes_secundarios: (b.cnaeSecundarias ?? []).map((c) => cd(c)!),
    endereco: e ? { logradouro: n([e.tipoLogradouro, e.logradouro].filter(Boolean).join(' ')), numero: n(e.numero), complemento: n(e.complemento), bairro: n(e.bairro), cep: n(e.cep), municipio: n(e.municipio?.descricao), municipio_codigo: e.municipio?.codigo ?? null, uf: n(e.uf) } : null,
    email: n(b.correioEletronico), porte: n(b.porte), socios: (b.socios ?? []).map((s) => ({ nome: n(s.nome), documento: s.cnpj ? s.cnpj : s.cpf ? mascarar(s.cpf) : null, qualificacao: n(s.qualificacao), desde: data(s.dataInclusao) })), fonte: 'SERPRO Consulta CNPJ',
  }
}

const vazio = (cnpj: string): CadastroCnpj => ({ encontrado: false, cnpj, razao_social: null, nome_fantasia: null, situacao: null, situacao_desde: null, matriz: null, abertura: null, natureza_juridica: null, cnae_principal: null, cnaes_secundarios: [], endereco: null, email: null, porte: null, socios: [], fonte: 'SERPRO Consulta CNPJ' })

const perfil = (nome: keyof typeof PERFIS, descricao: string): [string, Capacidade] => [
  `cnpj.${nome}`,
  consulta({
    nome: `cnpj.${nome}`, nivel: 'A$', descricao, servico: 'consultas', credencial: ['token_api'], custo: { centavos: PERFIS[nome], tabela_ref: `${TABELA}:${nome}` }, cache_segundos: 30 * 86_400, tempo_ms: 30_000,
    // O host é o mesmo nos dois ambientes: é o caminho que os separa.
    mesmo_para_todos: true,
    pedidos: BASES.map((b, i) => ({ ambiente: i === 0 ? ('producao' as const) : ('teste' as const), metodo: 'GET' as const, url: `https://${HOST}/${b}/${nome}/{cnpj}`, autenticacao: [{ forma: 'oauth2_cliente' as const, url_token: `https://${HOST}/token` }] })),
    entrada: z.object({ cnpj: z.string().regex(/^[0-9A-Z]{12}\d{2}$/) }).strict(), saida: CadastroCnpj,
    executar: async (e, x) => {
      const base = BASES[x.ambiente === 'producao' ? 0 : 1]
      const r = await x.http({ metodo: 'GET', url: `https://${HOST}/${base}/${nome}/${e.cnpj}`, cabecalhos: { accept: 'application/json' }, credencial: true })
      const codigo_externo = `HTTP ${r.status}`
      if (r.status === 404) return vazio(e.cnpj)
      if (r.status === 401 || r.status === 403) throw new ErroConector('CREDENCIAL', 'O SERPRO recusou a chave de acesso.', { codigo_externo })
      if (r.status === 429) throw new ErroConector('LIMITE_EXTERNO', 'O SERPRO pediu para esperar.', { codigo_externo, tentar_de_novo_em: new Date(x.agora().getTime() + 60_000) })
      if (r.status >= 500) throw new ErroConector('INDISPONIVEL', 'A Consulta CNPJ do SERPRO está fora do ar.', { codigo_externo })
      if (r.status !== 200 && r.status !== 206) throw new ErroConector('RECUSADO', 'O SERPRO recusou a consulta deste CNPJ.', { codigo_externo })
      let b: z.output<typeof Bruta>
      try {
        b = Bruta.parse(JSON.parse(Buffer.from(r.corpo).toString('utf8')))
      } catch {
        throw foraDoFormato('A resposta da Consulta CNPJ')
      }
      return normalizar(b)
    },
  }),
]

/** Consulta CNPJ do SERPRO: paga por consulta, com cache de 30 dias e teto. */
export const conectorSerproCnpj = definirConector({
  id: 'serpro_cnpj', nome: 'Consulta CNPJ (SERPRO)', familia: 'governo_federal', perfil: 'nacional', versao_adaptador: '1.0.0', versao_api_externa: 'consulta-cnpj-df v2', setor: 'legalizacao',
  a_confirmar: 'o formato da resposta e os preços do contrato SERPRO não foram conferidos', hosts: [HOST], hosts_teste: [HOST], credenciais_aceitas: ['token_api'], modo_teste: 'sandbox', risco_mudanca: 'baixo', teto_padrao_centavos: 10_000,
  capacidades: Object.fromEntries([perfil('basica', 'Cadastro do CNPJ'), perfil('qsa', 'Cadastro com o quadro de sócios'), perfil('empresa', 'Cadastro completo com sócios e vínculos')]),
})

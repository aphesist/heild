/**
 * O leiaute dos arquivos públicos do CNPJ (um CSV por zip, ISO-8859-1, `;`, entre aspas, sem
 * cabeçalho). Cada tabela diz as colunas do banco e como tirá-las da linha do arquivo.
 */
type Valor = string | number | boolean | null
export type Linha = string[]

const texto = (v: string | undefined): string | null => v?.trim() || null
/** `AAAAMMDD`; zeros, vazio e data impossível viram nulo. */
export function data(v: string | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v?.trim() ?? '')
  if (!m) return null
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  const ms = Date.parse(`${iso}T00:00:00Z`)
  return m[1]! >= '1800' && !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === iso ? iso : null
}
const numero = (v: string | undefined) => (/^\d+$/.test(v?.trim() ?? '') ? Number(v) : null)
const dinheiro = (v: string | undefined) => (/^\d{1,17}(,\d+)?$/.test(v?.trim() ?? '') ? v!.trim().replace(',', '.') : null)
const sim = (v: string | undefined) => (v === 'S' ? true : v === 'N' ? false : null)
const fone = (ddd: string | undefined, n: string | undefined) => (n?.trim() ? `${ddd?.trim() ?? ''} ${n.trim()}`.trim() : null)

export interface Tabela {
  nome: 'cnpj_empresa' | 'cnpj_estabelecimento' | 'cnpj_socio' | 'cnpj_simples' | 'cnpj_dicionario'
  colunas: string[]
  /** Chave única (vazia: só índice por raiz). */
  chave: string[]
  campos: number
  converter: (l: Linha, extra: string) => Valor[]
}

export const EMPRESA: Tabela = {
  nome: 'cnpj_empresa',
  colunas: ['cnpj_basico', 'razao_social', 'natureza', 'qualificacao_responsavel', 'capital_social', 'porte', 'ente_federativo'],
  chave: ['cnpj_basico'],
  campos: 7,
  converter: (l) => [l[0]!, texto(l[1]), texto(l[2]), texto(l[3]), dinheiro(l[4]), texto(l[5]), texto(l[6])],
}

export const ESTABELECIMENTO: Tabela = {
  nome: 'cnpj_estabelecimento',
  colunas: ['cnpj_basico', 'cnpj_ordem', 'cnpj_dv', 'matriz', 'nome_fantasia', 'situacao', 'data_situacao', 'motivo', 'cidade_exterior', 'pais', 'data_inicio', 'cnae_principal', 'cnae_secundarios', 'tipo_logradouro', 'logradouro', 'numero', 'complemento', 'bairro', 'cep', 'uf', 'municipio', 'telefone_1', 'telefone_2', 'fax', 'email', 'situacao_especial', 'data_situacao_especial'],
  chave: ['cnpj_basico', 'cnpj_ordem'],
  campos: 30,
  converter: (l) => [
    l[0]!, l[1]!, l[2]!, l[3] === '1', texto(l[4]), texto(l[5]), data(l[6]), texto(l[7]), texto(l[8]), texto(l[9]), data(l[10]), texto(l[11]), texto(l[12]), texto(l[13]),
    texto(l[14]), texto(l[15]), texto(l[16]), texto(l[17]), texto(l[18]), texto(l[19]), texto(l[20]), fone(l[21], l[22]), fone(l[23], l[24]), fone(l[25], l[26]), texto(l[27]), texto(l[28]), data(l[29]),
  ],
}

export const SOCIO: Tabela = {
  nome: 'cnpj_socio',
  colunas: ['cnpj_basico', 'identificador', 'nome', 'documento', 'qualificacao', 'data_entrada', 'pais', 'representante_documento', 'representante_nome', 'representante_qualificacao', 'faixa_etaria'],
  chave: [],
  campos: 11,
  converter: (l) => [l[0]!, numero(l[1]), texto(l[2]), texto(l[3]), texto(l[4]), data(l[5]), texto(l[6]), texto(l[7]), texto(l[8]), texto(l[9]), numero(l[10])],
}

export const SIMPLES: Tabela = {
  nome: 'cnpj_simples',
  colunas: ['cnpj_basico', 'simples', 'data_opcao', 'data_exclusao', 'mei', 'data_opcao_mei', 'data_exclusao_mei'],
  chave: ['cnpj_basico'],
  campos: 7,
  converter: (l) => [l[0]!, sim(l[1]), data(l[2]), data(l[3]), sim(l[4]), data(l[5]), data(l[6])],
}

export const DICIONARIO: Tabela = {
  nome: 'cnpj_dicionario',
  colunas: ['tipo', 'codigo', 'descricao'],
  chave: ['tipo', 'codigo'],
  campos: 2,
  converter: (l, tipo) => [tipo, l[0]!, texto(l[1])],
}

export const TABELAS = [EMPRESA, ESTABELECIMENTO, SOCIO, SIMPLES, DICIONARIO]

const DICIONARIOS: Record<string, string> = { Cnaes: 'cnae', Motivos: 'motivo', Municipios: 'municipio', Naturezas: 'natureza', Paises: 'pais', Qualificacoes: 'qualificacao' }

/** Os arquivos de um mês completo, na ordem de carga. */
export const ARQUIVOS_DO_MES = [
  ...Object.keys(DICIONARIOS).map((n) => `${n}.zip`),
  'Simples.zip',
  ...['Empresas', 'Estabelecimentos', 'Socios'].flatMap((p) => Array.from({ length: 10 }, (_, i) => `${p}${i}.zip`)),
]

export function tabelaDoArquivo(nome: string): { tabela: Tabela; extra: string } | null {
  const base = nome.replace(/\.zip$/i, '')
  if (DICIONARIOS[base]) return { tabela: DICIONARIO, extra: DICIONARIOS[base] }
  if (base === 'Simples') return { tabela: SIMPLES, extra: '' }
  const m = /^(Empresas|Estabelecimentos|Socios)\d$/.exec(base)
  if (!m) return null
  return { tabela: m[1] === 'Empresas' ? EMPRESA : m[1] === 'Estabelecimentos' ? ESTABELECIMENTO : SOCIO, extra: '' }
}

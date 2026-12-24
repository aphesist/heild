import { normalizarCnpj, regraDoDocumento } from '@heild/dominio'
import { createHash } from 'node:crypto'
import { z } from 'zod'

/** Regras puras dos arquivos: árvore, visibilidade, áreas do cliente e tipos aceitos. Sem banco. */

export const TIPOS_DOCUMENTO = ['guia', 'holerite', 'folha', 'balancete', 'contrato', 'procuracao', 'certidao', 'cadastro', 'extrato', 'recibo', 'xml', 'nfse', 'relatorio', 'intimacao', 'parecer', 'outro'] as const
export type TipoDocumento = (typeof TIPOS_DOCUMENTO)[number]
export const TipoDocumentoEsquema = z.enum(TIPOS_DOCUMENTO)

/* ---------- Áreas do app do cliente (06, 2.4; decisão Q8 do 10) ---------- */

export const AREAS = ['documentos', 'guias', 'financeiro', 'folha', 'societario', 'pedidos', 'chat', 'bpo'] as const
export type Area = (typeof AREAS)[number]
export const AreaEsquema = z.enum(AREAS)
export const PAPEIS_CLIENTE = ['socio', 'financeiro', 'rh', 'contador_interno'] as const
export type PapelCliente = (typeof PAPEIS_CLIENTE)[number]
export const SERVICOS = ['contabil', 'bpo_financeiro'] as const
export type Servico = (typeof SERVICOS)[number]

/** O padrão do papel; quem convida pode editar. */
export function areasDoPapel(papel: PapelCliente, servico: Servico = 'contabil'): Area[] {
  if (servico === 'bpo_financeiro') return papel === 'socio' || papel === 'financeiro' ? ['bpo', 'financeiro', 'pedidos', 'chat'] : ['pedidos', 'chat']
  if (papel === 'financeiro') return ['documentos', 'guias', 'financeiro', 'pedidos', 'chat']
  if (papel === 'rh') return ['folha', 'pedidos', 'chat']
  if (papel === 'contador_interno') return ['documentos', 'guias', 'folha', 'societario', 'pedidos', 'chat']
  return ['documentos', 'guias', 'financeiro', 'folha', 'societario', 'pedidos', 'chat']
}

/** Área de quem não tem pasta com área própria: pelo tipo (a mesma tabela da tela do cliente). */
export const AREA_POR_TIPO: Partial<Record<TipoDocumento, Area>> = {
  guia: 'guias', recibo: 'guias', nfse: 'guias', xml: 'guias', holerite: 'folha', folha: 'folha',
  contrato: 'societario', procuracao: 'societario', certidao: 'societario', cadastro: 'societario',
}
export const areaDoTipo = (t: string): Area => AREA_POR_TIPO[t as TipoDocumento] ?? 'documentos'

/* ---------- Árvore e pastas visíveis (Fundações 7.2 e 7.8) ---------- */

const PASTA_DO_TIPO: Partial<Record<TipoDocumento, string>> = {
  guia: 'Entregáveis/Fiscal (guias, recibos)', holerite: 'Entregáveis/Folha (holerites, guias)', folha: 'Entregáveis/Folha (holerites, guias)',
  balancete: 'Entregáveis/Contábil (balancete, DRE)', contrato: 'permanentes/contrato social e alterações',
  procuracao: 'permanentes/procurações e certidões', certidao: 'permanentes/procurações e certidões', cadastro: 'permanentes/procurações e certidões',
}
export const PASTA_INTERNA = 'trabalho interno'
export const PASTA_RECEBIDOS = 'recebidos do cliente'
export const pastaDoTipo = (t: TipoDocumento) => PASTA_DO_TIPO[t] ?? PASTA_INTERNA

/** A árvore-modelo de fábrica: vale enquanto o escritório não mudar (`pasta_visivel` sem cliente). */
const MODELO: Record<string, boolean> = { 'permanentes/contrato social e alterações': true, entregáveis: true }

/** Pasta lógica: relativa ao cliente, sem ano nem competência. */
export function normalizarPasta(p: string): string {
  return p
    .normalize('NFC')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..' && !/^\d{4}$/.test(s) && !/^\d{4}-\d{2}$/.test(s) && !/^\d{2}-\d{4}$/.test(s))
    .join('/')
    .slice(0, 400)
}
export const PastaEsquema = z
  .string()
  .min(1)
  .max(400)
  // eslint-disable-next-line no-control-regex
  .refine((p) => !/[\\\u0000-\u001f\u007f]/.test(p) && p.split('/').every((s) => s.trim() !== '.' && s.trim() !== '..'), 'Pasta relativa ao cliente, com "/", sem ".."')

/** Da mais funda para a raiz: `a/b/c` → [`a/b/c`, `a/b`, `a`]. No máximo 6 níveis. */
export function pastaEAcima(pasta: string): string[] {
  const s = normalizarPasta(pasta).split('/').filter(Boolean).slice(0, 6)
  return s.map((_, i) => s.slice(0, s.length - i).join('/'))
}

/** O id da marca é o hash do que ela marca: gravar de novo atualiza, e ler não precisa de busca. */
export const idDaMarca = (cliente_id: string | null, pasta: string) => `pv${resumo(`${cliente_id ?? ''}\u0000${normalizarPasta(pasta).toLowerCase()}`)}`

export interface Marca {
  visivel: boolean
  area?: string | null
}

/** A marca mais perto do arquivo vence; no mesmo nível, o ajuste do cliente vence o modelo. */
export function marcaDaPasta(pasta: string, cliente_id: string | null, obter: (id: string) => Marca | undefined): Marca {
  if (!cliente_id) return { visivel: false }
  for (const p of pastaEAcima(pasta)) {
    const m = obter(idDaMarca(cliente_id, p)) ?? obter(idDaMarca(null, p))
    if (m) return m
    const fabrica = MODELO[p.toLowerCase()]
    if (fabrica !== undefined) return { visivel: fabrica }
  }
  return { visivel: false }
}

/** Todos os ids que `marcaDaPasta` pode pedir (para carregar de uma vez no trabalhador). */
export const idsDasMarcas = (pasta: string, cliente_id: string | null) => pastaEAcima(pasta).flatMap((p) => [idDaMarca(cliente_id, p), idDaMarca(null, p)])

export function visibilidade(o: { cliente_id: string | null; tipo: string; origem: string; pasta: string; forcada: boolean | null }, obter: (id: string) => Marca | undefined): { visivel: boolean; area: Area } {
  const m = marcaDaPasta(o.pasta, o.cliente_id, obter)
  // Documento de pessoal nunca herda da pasta uma área mais aberta.
  const area = regraDoDocumento({ tipo: o.tipo }) ? 'folha' : AREAS.includes(m.area as Area) ? (m.area as Area) : areaDoTipo(o.tipo)
  if (!o.cliente_id) return { visivel: false, area }
  // O que o cliente enviou ele sempre vê.
  return { visivel: o.origem === 'upload_cliente_app' || (o.forcada ?? m.visivel), area }
}

/** Por que o documento está escondido quando quem o mostraria foi integrante ou automação (`visibilidade_por = 'sistema'`). */
export const ESPERA_PESSOA = 'Registrado ou movido por integrante: o cliente vê quando uma pessoa mostrar ou aprovar o envio.'

export const ESPERA_CAPTURA = 'Capturado pela extensão: o cliente vê quando uma pessoa confirmar, na plataforma, de quem é.'
/** As conferências em que falta uma pessoa dizer de que cliente é o documento. Enquanto falta, ele não aparece. */
export const ESPERA_DONO: readonly unknown[] = ['cliente_desconhecido', 'cliente_mudou', 'captura']

/** O que decide se o documento aparece ao cliente agora, na parte física e no índice. */
export interface EstadoDaPosicao {
  cliente_id?: string | null
  tipo: string
  origem: string
  pasta: string
  forcada?: boolean | null
  estado: string
  conferencia?: string | null
  arquivado_em?: unknown
  dono_confirmado?: boolean
}
/**
 * A regra única de posição: a marca da pasta, e só depois de o arquivo estar conferido, com dono
 * confirmado e fora do arquivo morto. As ferramentas e os trabalhadores usam esta mesma função.
 */
export function posicao(o: EstadoDaPosicao, obter: (id: string) => Marca | undefined): { visivel: boolean; area: Area } {
  const v = visibilidade({ cliente_id: o.cliente_id ?? null, tipo: o.tipo, origem: o.origem, pasta: o.pasta, forcada: o.forcada ?? null }, obter)
  if (o.arquivado_em) return { visivel: false, area: v.area }
  if (o.origem === 'upload_cliente_app') return { visivel: Boolean(o.cliente_id), area: v.area }
  const presa = o.estado !== 'disponivel' || ESPERA_DONO.includes(o.conferencia) || o.dono_confirmado === false
  return { visivel: !presa && v.visivel, area: v.area }
}

/**
 * O arquivo está em `_escritorio`, a pasta do que é do próprio escritório (na raiz ou nas pastas em que a
 * Heild grava)? Sem caminho ainda, vale o cliente: o que não tem nenhum é gravado lá.
 */
export function naPastaDoEscritorio(caminho: string | null | undefined, raiz: Record<string, unknown> | undefined): boolean {
  if (!caminho) return true
  const gravavel = [raiz?.pasta_recebidos, raiz?.pasta_entregas].find((g): g is string => typeof g === 'string' && caminho.startsWith(`${g}/`))
  return (gravavel ? caminho.slice(gravavel.length + 1) : caminho).startsWith('_escritorio/')
}

/** Nome de arquivo ou pasta que serve em Windows, Linux e Drive. */
export function nomeSeguro(n: string, maximo = 150): string {
  // eslint-disable-next-line no-control-regex
  let s = n.normalize('NFC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = `_${s}`
  if (s.length > maximo) {
    const ext = /\.[A-Za-z0-9]{1,8}$/.exec(s)?.[0] ?? ''
    s = s.slice(0, maximo - ext.length).trimEnd() + ext
  }
  return s || 'arquivo'
}

/** `MM/AAAA` ou `AAAA-MM` → `AAAA-MM`. */
export function competenciaIso(c: string | null | undefined): string | null {
  if (!c) return null
  const m = /^(\d{2})\/(\d{4})$/.exec(c)
  return m ? `${m[2]}-${m[1]}` : /^\d{4}-\d{2}$/.test(c) ? c : null
}
/** O app grava `MM/AAAA`. */
export const competenciaDaTela = (iso: string | null) => (iso ? `${iso.slice(5)}/${iso.slice(0, 4)}` : null)

export const pastaDoCliente = (c: { documento: string; nome: string } | null) => (c ? nomeSeguro(`${c.documento.replace(/\//g, '-')} - ${c.nome}`, 120) : '_escritorio')

/** `<cliente>/<ano>/<competência>/<pasta>/<arquivo>`; sem competência, sem os dois do meio (7.2). */
export function caminhoNaArvore(o: { cliente: { documento: string; nome: string } | null; competencia: string | null; pasta: string; nome: string }): string {
  const comp = competenciaIso(o.competencia)
  return [pastaDoCliente(o.cliente), ...(comp ? [comp.slice(0, 4), comp] : []), ...normalizarPasta(o.pasta).split('/').filter(Boolean).map((s) => nomeSeguro(s, 80)), nomeSeguro(o.nome)].join('/')
}

/** CNPJ (com letras, se tiver) ou CPF sem pontuação, para comparar; nulo se não é nenhum dos dois. */
export function chaveDoDocumento(texto: string | null | undefined): string | null {
  const cpf = (texto ?? '').replace(/[.\s-]/g, '')
  return normalizarCnpj(texto) ?? (/^\d{11}$/.test(cpf) ? cpf : null)
}

/** O caminho de uma origem, lido de volta: a pasta do cliente (1º nível), a competência e a pasta lógica. */
export function lerCaminho(caminho: string): { pasta_cliente: string | null; documento: string | null; competencia: string | null; pasta: string; nome: string } {
  const s = caminho.split('/')
  const nome = s.pop()!
  const pasta_cliente = s.length ? s[0]! : null
  const meio = s.slice(1)
  const competencia = meio.map((x) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(x) ? x : /^(0[1-9]|1[0-2])-(\d{4})$/.test(x) ? `${x.slice(3)}-${x.slice(0, 2)}` : null)).find(Boolean) ?? null
  return { pasta_cliente, documento: chaveDoDocumento(pasta_cliente?.split(' - ')[0]), competencia, pasta: normalizarPasta(meio.join('/')), nome }
}

/** O nome sem acento, em minúsculas, e com espaço no lugar do que gruda as palavras (`TRCT_joao.pdf`). A extensão fica. */
const nomeSimples = (nome: string) => nome.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[_\-()[\]+,]+|\.(?=.*\.)/g, ' ').replace(/ +/g, ' ')
const HOLERITE = /holerite|contra ?cheque|recibo (?:de )?(?:pagamento (?:de )?)?salario/
// O papel de uma pessoa, mesmo numa guia ou ao lado do nome de uma: `FGTS joao rescisao.pdf`. O informe do banco não é.
const DE_ALGUEM = /\btrct\b|\bgrrf\b|rescis|\bferias\b|aviso previo|\bctps\b|atestado(?! (?:de )?(?:capacidade|regularidade|conclusao|visita|conformidade|idoneidade))|\baso\b|informe (?:de )?rendimentos?(?!.*(?:financeir|aplicac|banco|bancari|fundo))|seguro desemprego/
// Na dúvida, é de pessoal: o tipo decide quem lê (permissoes/documentos.ts).
const FOLHA = /folha|ponto|admiss|demiss|experiencia|decimo terceiro|\b13o? ?sal|pro ?labore|salari|\bfopag\b|empregad|funcionari|\bplr\b|\bliquidos?\b|adiantamento quinzenal|vale (?:transporte|refeicao|alimentacao)/
/** O sinal de pessoal no nome, mesmo ao lado de outra palavra: no formato que o leitor não lê, é o único que há. */
export const pessoalNoNome = (nome: string): 'holerite' | 'folha' | null => {
  const n = nomeSimples(nome)
  return HOLERITE.test(n) ? 'holerite' : DE_ALGUEM.test(n) || FOLHA.test(n) ? 'folha' : null
}

/** Tipo pelo nome (os mesmos padrões da tela); o conteúdo lido pelo worker pode mudar depois. */
export function tipoPeloNome(nome: string): TipoDocumento {
  const n = nomeSimples(nome)
  const regras: [RegExp, TipoDocumento][] = [
    [HOLERITE, 'holerite'], [DE_ALGUEM, 'folha'], [/nfs ?e/, 'nfse'], [/\b(das|darf|fgts|pis|cofins|iss|inss|icms|gps|dae)\b/, 'guia'],
    [FOLHA, 'folha'],
    [/balancete|\bdre\b|balanco|sped|\becd\b/, 'balancete'], [/contrato/, 'contrato'], [/procura/, 'procuracao'], [/certid|\bcnd\b|\bcrf\b|cndt/, 'certidao'],
    [/cartao cnpj|cadastro/, 'cadastro'], [/extrato|\.ofx$/, 'extrato'], [/recibo/, 'recibo'], [/\.xml$/, 'xml'], [/intima/, 'intimacao'], [/parecer/, 'parecer'], [/relat/, 'relatorio'],
  ]
  return regras.find(([r]) => r.test(n))?.[1] ?? 'outro'
}

/* ---------- O que a Heild recebe ---------- */

export const TAMANHO_MAXIMO = 50 * 1024 * 1024

/** Extensão → tipos de conteúdo aceitos (o primeiro é o que fica gravado). HTML, SVG e executável não entram. */
const ACEITOS: Record<string, string[]> = {
  pdf: ['application/pdf'], xml: ['application/xml', 'text/xml'], ofx: ['application/x-ofx', 'application/vnd.intu.qfx', 'text/plain', 'application/octet-stream'],
  csv: ['text/csv', 'application/vnd.ms-excel', 'text/plain'], txt: ['text/plain'],
  png: ['image/png'], jpg: ['image/jpeg'], jpeg: ['image/jpeg'], webp: ['image/webp'], heic: ['image/heic', 'image/heif'], tif: ['image/tiff'], tiff: ['image/tiff'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], xls: ['application/vnd.ms-excel'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], doc: ['application/msword'], zip: ['application/zip', 'application/x-zip-compressed'],
}
export const extensaoDe = (nome: string) => /\.([A-Za-z0-9]{1,8})$/.exec(nome)?.[1]?.toLowerCase() ?? ''
export const tipoPelaExtensao = (nome: string) => ACEITOS[extensaoDe(nome)]?.[0] ?? null
/** O tipo gravado, ou nulo se a extensão e o tipo dito não combinam. */
export function tipoAceito(nome: string, dito: string): string | null {
  const l = ACEITOS[extensaoDe(nome)]
  return l?.includes(dito.toLowerCase().split(';')[0]!.trim()) ? l[0]! : null
}

/** Confere os primeiros bytes com o tipo: o nome e o tipo dito são de quem enviou. */
export function conteudoConfere(tipo: string, b: Uint8Array): boolean {
  const h = Buffer.from(b.buffer, b.byteOffset, Math.min(b.byteLength, 1024))
  const comeca = (...x: number[]) => x.every((v, i) => h[i] === v)
  const zip = comeca(0x50, 0x4b, 0x03, 0x04) || comeca(0x50, 0x4b, 0x05, 0x06)
  const ole = comeca(0xd0, 0xcf, 0x11, 0xe0)
  switch (tipo) {
    case 'application/pdf': return h.includes('%PDF-')
    case 'image/png': return comeca(0x89, 0x50, 0x4e, 0x47)
    case 'image/jpeg': return comeca(0xff, 0xd8, 0xff)
    case 'image/webp': return h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP'
    case 'image/heic': return h.toString('latin1', 4, 8) === 'ftyp'
    case 'image/tiff': return comeca(0x49, 0x49, 0x2a, 0) || comeca(0x4d, 0x4d, 0, 0x2a)
    case 'application/zip':
    case ACEITOS.xlsx![0]:
    case ACEITOS.docx![0]: return zip
    case 'application/vnd.ms-excel':
    case 'application/msword': return ole
    case 'application/xml': return /^(\ufeff|ï»¿|\s)*</.test(h.toString('utf8')) && !h.includes(0)
    default: return !h.includes(0) && !(comeca(0x4d, 0x5a) || comeca(0x7f, 0x45, 0x4c, 0x46))
  }
}
/** O navegador só mostra na aba o que não executa nada. */
export const abreNaAba = (tipo: string) => tipo === 'application/pdf' || ['image/png', 'image/jpeg', 'image/webp'].includes(tipo)

/* ---------- Ids e protocolo ---------- */

export const resumo = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24)
/** Protocolo do recibo: dia e 8 letras do hash do que foi recebido. */
export const protocolo = (quando: string, partes: string[]) => `${quando.slice(0, 10).replaceAll('-', '')}-${createHash('sha256').update(partes.join('\u0000')).digest('hex').slice(0, 8).toUpperCase()}`

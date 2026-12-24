import { z } from 'zod'
import { semVariaveis, temTexto } from '@heild/integrantes'
import { normal, problemaDoTexto } from '../texto.ts'

/**
 * Fluxo de atendimento sem IA (subplano 04, A.2): a árvore de blocos que o construtor da tela grava.
 * O esquema confere a forma; `validarFluxo` confere o que faz um fluxo ser seguro de publicar: sem
 * laço, sem beco sem saída, com saída para uma pessoa em todo menu e no máximo três mensagens
 * automáticas seguidas.
 */
export const MAX_AUTOMATICAS = 3
export const MAX_NIVEIS = 3
const Id = z.string().regex(/^[a-z0-9_-]{1,40}$/, 'O id do bloco usa letras minúsculas, números, - e _.')
const Texto = z.string().trim().min(1).max(1000).refine(temTexto, 'O texto não pode ficar em branco.')
const Setor = z.string().min(1).max(40)

export const Bloco = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('mensagem'), texto: Texto, atraso_s: z.number().int().min(0).max(30).optional(), proximo: Id }).strict(),
  z
    .object({
      tipo: z.literal('menu'),
      texto: Texto,
      opcoes: z.array(z.object({ numero: z.number().int().min(1).max(10), rotulo: z.string().trim().min(1).max(80).refine(temTexto, 'O nome da opção não pode ficar em branco.'), palavras: z.array(z.string().trim().min(1).max(40)).max(20).default([]), proximo: Id }).strict()).min(2).max(10),
    })
    .strict(),
  z.object({ tipo: z.literal('coletar'), texto: Texto, dado: z.enum(['cnpj', 'nome_empresa', 'nome_pessoa', 'nome_funcionario', 'texto']), proximo: Id }).strict(),
  z.object({ tipo: z.literal('horario'), setor: Setor, dentro: Id, fora: Id }).strict(),
  z.object({ tipo: z.literal('rotear'), setor: Setor, etiqueta: z.string().trim().min(1).max(40).optional(), responsavel: z.enum(['carteira', 'fila']).default('carteira'), texto: Texto.optional() }).strict(),
  z.object({ tipo: z.literal('pessoa'), texto: Texto }).strict(),
  z.object({ tipo: z.literal('fim'), texto: Texto }).strict(),
])
export type Bloco = z.infer<typeof Bloco>

export const DefinicaoFluxo = z
  .object({
    inicio: Id,
    blocos: z.record(Id, Bloco).refine((b) => Object.keys(b).length >= 1 && Object.keys(b).length <= 60, 'De 1 a 60 blocos.'),
    tempos: z.object({ lembrete_min: z.number().int().min(1).max(720), expiracao_min: z.number().int().min(2).max(1440) }).strict().refine((t) => t.lembrete_min < t.expiracao_min, 'O lembrete vem antes de o fluxo expirar.').default({ lembrete_min: 10, expiracao_min: 30 }),
  })
  .strict()
export type DefinicaoFluxo = z.infer<typeof DefinicaoFluxo>

export interface ProblemaFluxo {
  codigo: 'BLOCO_INEXISTENTE' | 'BLOCO_SOLTO' | 'LACO' | 'SEM_PESSOA' | 'OPCAO_REPETIDA' | 'PALAVRA_REPETIDA' | 'PALAVRA_RESERVADA' | 'NIVEIS' | 'AUTOMATICAS' | 'VARIAVEL' | 'TEXTO' | 'LINK' | 'SETOR_NAO_ATENDIDO'
  bloco: string
  mensagem: string
}

/** Palavras que levam a uma pessoa ou voltam ao menu de qualquer ponto: nenhuma opção pode usá-las. */
export const PALAVRAS_PESSOA = ['atendente', 'pessoa', 'humano']
export const PALAVRAS_VOLTAR = ['0', 'menu']
const VARIAVEIS = new Set(['nome', 'escritorio', 'escritório', 'horario', 'horário'])

export const saidas = (b: Bloco): string[] => (b.tipo === 'menu' ? b.opcoes.map((o) => o.proximo) : b.tipo === 'horario' ? [b.dentro, b.fora] : 'proximo' in b ? [b.proximo] : [])
/** Quantas mensagens o bloco manda ao cliente (o `horario` manda a de fora de horário só por esse lado). */
const manda = (b: Bloco) => (b.tipo === 'horario' ? 0 : b.tipo === 'rotear' ? (b.texto ? 1 : 0) : 1)
const espera = (b: Bloco) => b.tipo === 'menu' || b.tipo === 'coletar'

export function validarFluxo(f: DefinicaoFluxo, setoresAtendidos?: string[]): ProblemaFluxo[] {
  const p: ProblemaFluxo[] = []
  const ha = (id: string) => Object.hasOwn(f.blocos, id)
  if (!ha(f.inicio)) return [{ codigo: 'BLOCO_INEXISTENTE', bloco: f.inicio, mensagem: 'O fluxo começa num bloco que não existe.' }]
  for (const [id, b] of Object.entries(f.blocos)) {
    for (const s of saidas(b)) if (!ha(s)) p.push({ codigo: 'BLOCO_INEXISTENTE', bloco: id, mensagem: `O caminho vai para "${s}", que não existe: beco sem saída.` })
    if (b.tipo === 'menu') {
      b.opcoes.forEach((o, i) => {
        if (o.numero !== i + 1) p.push({ codigo: 'OPCAO_REPETIDA', bloco: id, mensagem: 'As opções são numeradas de 1 em diante, sem pular nem repetir.' })
      })
      const ultima = b.opcoes.at(-1)!
      if (f.blocos[ultima.proximo]?.tipo !== 'pessoa') p.push({ codigo: 'SEM_PESSOA', bloco: id, mensagem: 'A última opção de todo menu é "Falar com uma pessoa".' })
      const vistas = new Map<string, number>()
      for (const o of b.opcoes)
        for (const bruta of o.palavras) {
          const w = normal(bruta)
          if (!w || PALAVRAS_VOLTAR.includes(w) || /^\d+$/.test(w) || (PALAVRAS_PESSOA.includes(w) && o !== ultima)) p.push({ codigo: 'PALAVRA_RESERVADA', bloco: id, mensagem: `"${bruta}" é reservada (volta ao menu, chama uma pessoa ou é número de opção).` })
          else if (vistas.has(w) && vistas.get(w) !== o.numero) p.push({ codigo: 'PALAVRA_REPETIDA', bloco: id, mensagem: `"${bruta}" está em duas opções: o cliente cairia em qualquer uma.` })
          vistas.set(w, o.numero)
        }
    }
    const texto = 'texto' in b ? (b.texto ?? '') : ''
    for (const [, v] of texto.matchAll(/\{([^{}]*)\}/g)) if (!VARIAVEIS.has(v!.trim().toLowerCase())) p.push({ codigo: 'VARIAVEL', bloco: id, mensagem: `A variável {${v}} não existe. Use {nome}, {escritório} ou {horário}.` })
    // O texto é conferido como chega a quem não tem nome no cadastro, e o nome de cada opção como vai no menu.
    for (const t of [...(texto ? [semVariaveis(texto)] : []), ...(b.tipo === 'menu' ? b.opcoes.map((o) => o.rotulo) : [])]) {
      const ruim = temTexto(t) ? problemaDoTexto(t) : { codigo: 'TEXTO_VAZIO', mensagem: 'Escreva algo além das variáveis: quem não tem nome no cadastro receberia uma mensagem vazia.' }
      if (ruim) p.push({ codigo: ruim.codigo === 'LINK_RECUSADO' ? 'LINK' : 'TEXTO', bloco: id, mensagem: ruim.mensagem })
    }
    if ((b.tipo === 'rotear' || b.tipo === 'horario') && setoresAtendidos && !setoresAtendidos.includes(b.setor)) p.push({ codigo: 'SETOR_NAO_ATENDIDO', bloco: id, mensagem: `O número não atende o setor ${b.setor}.` })
  }
  if (p.some((x) => x.codigo === 'BLOCO_INEXISTENTE')) return p

  // Laço: nenhum caminho volta a um bloco por onde já passou ("0" e "menu" voltam pela pilha, não pelo desenho).
  const cor = new Map<string, 1 | 2>()
  const lacos = new Set<string>()
  const visitar = (id: string) => {
    cor.set(id, 1)
    for (const s of saidas(f.blocos[id]!)) {
      if (cor.get(s) === 1) lacos.add(s)
      else if (!cor.has(s)) visitar(s)
    }
    cor.set(id, 2)
  }
  visitar(f.inicio)
  for (const id of lacos) p.push({ codigo: 'LACO', bloco: id, mensagem: 'O caminho volta a este bloco: laço sem fim. Para voltar, o cliente responde "0" ou "menu".' })
  for (const id of Object.keys(f.blocos)) if (!cor.has(id)) p.push({ codigo: 'BLOCO_SOLTO', bloco: id, mensagem: 'Nenhum caminho chega a este bloco.' })
  if (lacos.size) return p

  // Sem laço, o maior número de automáticas seguidas e o nível de menu saem de uma passada com memória.
  const seguidas = new Map<string, number>()
  const ateEsperar = (id: string): number => {
    const ja = seguidas.get(id)
    if (ja !== undefined) return ja
    const b = f.blocos[id]!
    const n = espera(b) ? 1 : b.tipo === 'horario' ? Math.max(ateEsperar(b.dentro), 1 + ateEsperar(b.fora)) : manda(b) + Math.max(0, ...saidas(b).map(ateEsperar))
    seguidas.set(id, n)
    return n
  }
  const comecos = new Set([f.inicio, ...Object.values(f.blocos).filter(espera).flatMap(saidas)])
  for (const id of comecos) if (ateEsperar(id) > MAX_AUTOMATICAS) p.push({ codigo: 'AUTOMATICAS', bloco: id, mensagem: `A partir daqui saem ${ateEsperar(id)} mensagens seguidas sem o cliente responder; o limite é ${MAX_AUTOMATICAS}.` })
  const niveis = new Map<string, number>()
  const nivel = (id: string): number => {
    const ja = niveis.get(id)
    if (ja !== undefined) return ja
    const b = f.blocos[id]!
    const n = (b.tipo === 'menu' ? 1 : 0) + Math.max(0, ...saidas(b).map(nivel))
    niveis.set(id, n)
    return n
  }
  if (nivel(f.inicio) > MAX_NIVEIS) p.push({ codigo: 'NIVEIS', bloco: f.inicio, mensagem: `Menu dentro de menu até ${MAX_NIVEIS} níveis, para o cliente não se perder.` })
  return p
}

/** O fluxo de partida (A.2), que o escritório edita. Só entram os setores que o número atende. */
export function fluxoDePartida(setores: string[]): DefinicaoFluxo {
  const opcoes: { setor: string; rotulo: string; palavras: string[] }[] = [
    { setor: 'fiscal', rotulo: 'Impostos, guias e notas (Fiscal)', palavras: ['fiscal', 'imposto', 'impostos', 'guia', 'guias', 'nota', 'notas', 'das', 'darf'] },
    { setor: 'dp', rotulo: 'Funcionários, folha e férias (DP)', palavras: ['dp', 'funcionario', 'funcionarios', 'folha', 'ferias', 'holerite', 'admissao', 'rescisao'] },
    { setor: 'contabil', rotulo: 'Contabilidade, balanço e documentos do mês (Contábil)', palavras: ['contabil', 'contabilidade', 'balanco', 'balancete', 'extrato', 'extratos', 'documentos'] },
    { setor: 'societario', rotulo: 'Abertura, alteração ou encerramento da empresa (Societário)', palavras: ['societario', 'abertura', 'abrir', 'alteracao', 'encerramento', 'socio', 'contrato'] },
    { setor: 'gestao_atendimento', rotulo: 'Financeiro, boletos e outros assuntos (Gestão e Atendimento)', palavras: ['financeiro', 'boleto', 'boletos', 'honorarios', 'outros'] },
  ].filter((o) => setores.includes(o.setor))
  return DefinicaoFluxo.parse({
    inicio: 'menu',
    blocos: {
      menu: {
        tipo: 'menu',
        texto: 'Olá, {nome}! Aqui é o atendimento do {escritório}. Sobre o que você quer falar?',
        opcoes: [
          ...opcoes.map((o, i) => ({ numero: i + 1, rotulo: o.rotulo, palavras: o.palavras, proximo: `setor-${o.setor.replace('_', '-')}` })),
          { numero: opcoes.length + 1, rotulo: 'Falar com uma pessoa', palavras: ['atendente', 'pessoa', 'humano'], proximo: 'pessoa' },
        ],
      },
      ...Object.fromEntries(opcoes.map((o) => [`setor-${o.setor.replace('_', '-')}`, { tipo: 'rotear', setor: o.setor }])),
      pessoa: { tipo: 'pessoa', texto: 'Certo! Vou chamar alguém da equipe para falar com você por aqui.' },
    },
  })
}

import { z } from 'zod'
import { saidas, type Bloco, type DefinicaoFluxo } from './definicao.ts'

/**
 * O fluxo como o construtor da tela o grava (`app/src/telas/crm/numero-unico/fluxo.ts`): lista de
 * blocos que apontam uns para os outros, com "Falar com uma pessoa" implícita no fim de todo menu.
 * Aqui ele vira a definição que o motor e o validador usam, e volta: um motor só, uma conferência só.
 */
const PESSOA = 'pessoa'
const SEM_DESTINO = 'sem-destino'
const Id = z.string().regex(/^[a-z0-9_-]{1,40}$/)
/** Na tela, um destino ainda por escolher é nulo: guarda-se o rascunho, e a conferência acusa o beco. */
const Destino = Id.nullable()
const Setor = z.string().min(1).max(40)
const Texto = z.string().trim().min(1, 'O texto está vazio: o cliente receberia uma mensagem em branco.').max(1000)

const BlocoTela = z.discriminatedUnion('tipo', [
  z.object({ id: Id, tipo: z.literal('mensagem'), texto: Texto, seguinte: Destino }).strict(),
  z.object({ id: Id, tipo: z.literal('menu'), texto: Texto, opcoes: z.array(z.object({ id: Id, rotulo: z.string().trim().min(1).max(80), palavras: z.array(z.string().trim().min(1).max(40)).max(20), destino: Destino }).strict()).min(1).max(9) }).strict(),
  z.object({ id: Id, tipo: z.literal('coletar'), texto: Texto, dado: z.enum(['cnpj', 'empresa', 'funcionario']), seguinte: Destino }).strict(),
  z.object({ id: Id, tipo: z.literal('horario'), setor: Setor, seguinte: Destino }).strict(),
  z.object({ id: Id, tipo: z.literal('rotear'), setor: Setor, etiqueta: z.string().trim().min(1).max(40).optional(), responsavel: z.enum(['carteira', 'fila']) }).strict(),
  z.object({ id: Id, tipo: z.literal('fim'), texto: Texto }).strict(),
])

export const FluxoTela = z
  .object({
    inicio: Id,
    blocos: z.array(BlocoTela).min(1).max(59),
    tempos: z.object({ lembrete: z.number().int().min(1).max(720), expiracao: z.number().int().min(2).max(1440) }).strict().refine((t) => t.lembrete < t.expiracao, 'O lembrete vem antes de o fluxo expirar.'),
    texto_pessoa: Texto,
  })
  .strict()
  .refine((f) => new Set(f.blocos.map((b) => b.id)).size === f.blocos.length, { message: 'Dois blocos com o mesmo id.', path: ['blocos'] })
  .refine((f) => !f.blocos.some((b) => b.id === PESSOA || b.id === SEM_DESTINO), { message: '"pessoa" e "sem-destino" são ids reservados.', path: ['blocos'] })
export type FluxoTela = z.infer<typeof FluxoTela>

const FALAR = { rotulo: 'Falar com uma pessoa', palavras: ['atendente', 'pessoa', 'humano'] }
const DADO = { cnpj: 'cnpj', empresa: 'nome_empresa', funcionario: 'nome_funcionario' } as const

/** Bloco que ninguém alcança sobra na tela quando um destino muda: ela não o mostra, e ele não entra. */
export function daTela(t: FluxoTela): DefinicaoFluxo {
  const para = (d: string | null) => d ?? SEM_DESTINO
  const traduzir = (b: FluxoTela['blocos'][number]): Bloco => {
    switch (b.tipo) {
      case 'mensagem':
        return { tipo: 'mensagem', texto: b.texto, proximo: para(b.seguinte) }
      case 'menu':
        return {
          tipo: 'menu',
          texto: b.texto,
          opcoes: [...b.opcoes.map((o, i) => ({ numero: i + 1, rotulo: o.rotulo, palavras: o.palavras, proximo: para(o.destino) })), { numero: b.opcoes.length + 1, ...FALAR, proximo: PESSOA }],
        }
      case 'coletar':
        return { tipo: 'coletar', texto: b.texto, dado: DADO[b.dado], proximo: para(b.seguinte) }
      case 'horario':
        // A tela avisa e segue pelo mesmo caminho; o desvio por horário fica para quando ela o desenhar.
        return { tipo: 'horario', setor: b.setor, dentro: para(b.seguinte), fora: para(b.seguinte) }
      case 'rotear':
        return { tipo: 'rotear', setor: b.setor, responsavel: b.responsavel, ...(b.etiqueta ? { etiqueta: b.etiqueta } : {}) }
      case 'fim':
        return { tipo: 'fim', texto: b.texto }
    }
  }
  const todos = new Map<string, Bloco>([...t.blocos.map((b) => [b.id, traduzir(b)] as const), [PESSOA, { tipo: 'pessoa', texto: t.texto_pessoa }]])
  const vivos = new Map<string, Bloco>()
  const fila = [t.inicio, PESSOA]
  for (let id = fila.pop(); id !== undefined; id = fila.pop()) {
    const b = todos.get(id)
    if (!b || vivos.has(id)) continue
    vivos.set(id, b)
    fila.push(...saidas(b))
  }
  return { inicio: t.inicio, blocos: Object.fromEntries([...todos].filter(([id]) => vivos.has(id))), tempos: { lembrete_min: t.tempos.lembrete, expiracao_min: t.tempos.expiracao } }
}

/** De volta para a tela. Nulo quando o fluxo usa algo que ela não desenha (foi feito direto pela API). */
export function paraTela(f: DefinicaoFluxo): FluxoTela | null {
  const pessoas = Object.entries(f.blocos).filter(([, b]) => b.tipo === 'pessoa')
  if (pessoas.length > 1) return null
  const [pessoa] = pessoas
  const para = (id: string) => (id === pessoa?.[0] ? PESSOA : id === SEM_DESTINO ? null : id)
  const blocos: FluxoTela['blocos'] = []
  // O banco (jsonb) não guarda a ordem dos blocos: ela é refeita pelo caminho, do começo ao fim.
  for (const id of peloCaminho(f)) {
    const b = f.blocos[id]!
    if (b.tipo === 'pessoa') continue
    if (b.tipo === 'mensagem' && !b.atraso_s) blocos.push({ id, tipo: 'mensagem', texto: b.texto, seguinte: para(b.proximo) })
    else if (b.tipo === 'menu' && b.opcoes.at(-1)!.proximo === pessoa?.[0]) blocos.push({ id, tipo: 'menu', texto: b.texto, opcoes: b.opcoes.slice(0, -1).map((o) => ({ id: `o${o.numero}`, rotulo: o.rotulo, palavras: o.palavras, destino: para(o.proximo) })) })
    else if (b.tipo === 'coletar' && b.dado in DE_VOLTA) blocos.push({ id, tipo: 'coletar', texto: b.texto, dado: DE_VOLTA[b.dado]!, seguinte: para(b.proximo) })
    else if (b.tipo === 'horario' && b.dentro === b.fora) blocos.push({ id, tipo: 'horario', setor: b.setor, seguinte: para(b.dentro) })
    else if (b.tipo === 'rotear' && !b.texto) blocos.push({ id, tipo: 'rotear', setor: b.setor, responsavel: b.responsavel, ...(b.etiqueta ? { etiqueta: b.etiqueta } : {}) })
    else if (b.tipo === 'fim') blocos.push({ id, tipo: 'fim', texto: b.texto })
    else return null
  }
  const t = FluxoTela.safeParse({ inicio: f.inicio, blocos, tempos: { lembrete: f.tempos.lembrete_min, expiracao: f.tempos.expiracao_min }, texto_pessoa: pessoa ? (pessoa[1] as Extract<Bloco, { tipo: 'pessoa' }>).texto : 'Certo! Uma pessoa da equipe já vai falar com você por aqui.' })
  return t.success ? t.data : null
}
function peloCaminho(f: DefinicaoFluxo): string[] {
  const ordem = new Set<string>()
  const visitar = (id: string) => {
    const b = f.blocos[id]
    if (!b || ordem.has(id)) return
    ordem.add(id)
    for (const s of saidas(b)) visitar(s)
  }
  for (const id of [f.inicio, ...Object.keys(f.blocos)]) visitar(id)
  return [...ordem]
}
const DE_VOLTA: Partial<Record<string, 'cnpj' | 'empresa' | 'funcionario'>> = { cnpj: 'cnpj', nome_empresa: 'empresa', nome_funcionario: 'funcionario' }

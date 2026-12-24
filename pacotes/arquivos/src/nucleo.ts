import {
  bancoAtual,
  contextoAtual,
  ErroPermissao,
  ErroRegra,
  nomeDoAtor,
  naoLido,
  tipoIncerto,
  podeLerDocumento,
  registrarEvento,
  regraDoDocumento,
  Repositorio,
  setorDoDocumento,
  type CodigoErro,
  type Contexto,
  type Ferramenta,
  type FerramentaEscrita,
  type NomeTabela,
  type Registro,
  type Transacao,
} from '@heild/dominio'
import { autorizarFerramenta, metadadosDoCatalogo, type Alvo } from '@heild/processos'
import type { z } from 'zod'
import { areaDoTipo, type Area } from './regras.ts'

/**
 * A base das escritas da E2. Cada ferramenta é uma operação síncrona que roda DENTRO do executor
 * da B1 (idempotência, transação, evento na cadeia e job na mesma transação), como as da B5.
 *
 * A operação também tem nome em /v1/operacoes; por isso valida a entrada e autoriza por dentro,
 * sem contar com a rota.
 */

export type Linha = Registro & Record<string, any>

/** A pessoa do cliente com a conta dela: quem é o login e o que as contas somadas deixam ver. */
export interface AtorCliente {
  tipo: 'pessoa_cliente'
  nome: string
  cliente_id?: string
  pessoa_id?: string
  login_id?: string
  /** Só na demonstração: o cartão e a alçada também a acham pelo nome. */
  decide_por_nome?: boolean
  /** Sem a lista (login de demonstração por empresa), vale como sócio. */
  areas?: Area[]
  papeis?: string[]
}

export const atorCliente = (ctx: { ator: { tipo: string } }): AtorCliente | null => (ctx.ator.tipo === 'pessoa_cliente' ? (ctx.ator as AtorCliente) : null)
export const temArea = (a: AtorCliente, ...areas: Area[]) => !a.areas || areas.some((x) => a.areas!.includes(x))
/** Quem fez, para as tabelas da E2: o login do app ou a conta da equipe. */
export const quemFez = (ctx: Contexto): string => {
  const c = atorCliente(ctx)
  if (c) return c.login_id ?? `cliente:${c.cliente_id}`
  return ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : ctx.ator.tipo === 'integrante' ? ctx.ator.id : 'sistema'
}

/** O dispositivo da extensão de navegador que fez a chamada, em nome da pessoa dona dele. */
export const dispositivoDe = (ctx: object): string | null => (ctx as { dispositivo_id?: string }).dispositivo_id ?? null

/**
 * O recorte do cliente sobre um documento: só o visível, na área dele, ou o que ele mesmo enviou. Folha
 * e holerite pedem a área de folha, diga a pasta o que disser, e a suspeita conta como certeza até
 * alguém classificar. O documento de tipo que ninguém confirmou também (`tipoIncerto`): o acesso parcial, só de
 * guias ou só do financeiro, não o vê. O que o leitor ainda não leu só aparece a quem o enviou.
 *
 * O documento ligado a uma tarefa herda o recorte dela: quem não vê a tarefa não vê o anexo. `tarefa` é a linha da
 * tarefa de `d.tarefa_id`; sem ela, o documento ligado fica fechado, para quem esquecer de buscá-la não o abrir.
 */
export function clienteVeDocumento(a: AtorCliente, d: Record<string, any>, tarefa: Record<string, any> | null | undefined): boolean {
  if (!a.cliente_id || d.cliente_id !== a.cliente_id || d.arquivado_em) return false
  if (a.login_id && d.extras?.enviado_por_login === a.login_id) return true
  // A tarefa que ficou no cliente anterior de um documento que trocou de cliente não diz nada sobre este.
  if (d.tarefa_id && (!tarefa || (tarefa.cliente_id === a.cliente_id && !clienteVePedido(a, tarefa)))) return false
  if (naoLido(d)) return false
  if (!d.visivel_ao_cliente && d.origem !== 'upload_cliente_app') return false
  if (regraDoDocumento(d) || tipoIncerto(d)) return temArea(a, 'folha')
  return temArea(a, (d.extras?.area as Area | undefined) ?? areaDoTipo(d.tipo))
}

/**
 * A versão nova já tomou o lugar da anterior? A anterior continua à vista enquanto a nova espera o leitor, ou
 * quem diga que ela não é de pessoal. Se a nova não apareceria ao cliente (pasta interna, escondida por uma
 * pessoa) ou uma pessoa disse que ela é de pessoal, a anterior sai na hora: é decisão, não fila.
 * A nova que espera alguém dizer de quem é (`esperaDono`), ou que é de outro cliente, não tira nada de ninguém.
 */
export function versaoAssume(nova: Record<string, any>, anterior: Record<string, any>, esperaDono: boolean): boolean {
  if (esperaDono || deOutroCliente(nova, anterior)) return false
  if (nova.hash_sha256 === 'em_conferencia') return false
  if (!nova.visivel_ao_cliente || (regraDoDocumento({ tipo: nova.tipo }) && !regraDoDocumento(anterior))) return true
  return !naoLido(nova) && (!regraDoDocumento(nova) || Boolean(regraDoDocumento(anterior)))
}
/** A anterior sem cliente é o mesmo arquivo, que ganhou dono na versão nova. */
export const deOutroCliente = (nova: Record<string, any>, anterior: Record<string, any>) => Boolean(anterior.cliente_id) && (nova.cliente_id ?? null) !== anterior.cliente_id
/** A anterior de uma versão que assumiu: sai da lista e diz quem ficou no lugar. */
export const substituida = (extras: Record<string, any> | null | undefined, por: string) => {
  const { versao_nova: _v, ...resto } = extras ?? {}
  void _v
  return { ...resto, substituido_por: por }
}

/** Que setores do escritório falam com cada área (a mesma tabela da tela do cliente). */
const AREAS_DO_SETOR: Record<string, Area[]> = {
  fiscal: ['guias'], notas: ['guias'], contabil: ['guias', 'documentos'], dp: ['folha'], societario: ['societario'], consultor: ['societario'],
  bpo_financeiro: ['bpo'], bpo: ['bpo'], financeiro_escritorio: ['financeiro'],
}
/** Os setores com que a pessoa do cliente pode abrir conversa. */
export const SETORES_DO_CLIENTE = ['gestao_atendimento', 'fiscal', 'notas', 'contabil', 'dp', 'societario', 'consultor', 'bpo_financeiro', 'financeiro_escritorio'] as const
export const clienteVeSetor = (a: AtorCliente, setor: string | null | undefined) => {
  const l = AREAS_DO_SETOR[setor ?? '']
  return !l || temArea(a, ...l)
}

/** Pedido sobre o acesso de outra pessoa: só o sócio o faz e só ele o vê, porque o colega pode ser o assunto. */
export const PEDIDOS_DO_SOCIO = ['acesso_novo', 'acesso_retirar'] as const
export const pedidoDoSocio = (tipo: unknown) => (PEDIDOS_DO_SOCIO as readonly unknown[]).includes(tipo)
export const ehSocio = (a: AtorCliente) => !a.papeis || a.papeis.includes('socio')
export const tipoDoPedido = (t: Record<string, any>): unknown => t.extras?.pedido?.tipo
/** O setor da tarefa é dos que ele alcança e, no pedido de acesso, ele é o sócio. */
export const clienteVePedido = (a: AtorCliente, t: Record<string, any>) => clienteVeSetor(a, t.setor_id) && (!pedidoDoSocio(tipoDoPedido(t)) || ehSocio(a))
/** O id da tarefa só sai a quem a vê: quem enviou o arquivo continua com ele, sem saber a que foi ligado. */
export const tarefaAVista = (a: AtorCliente, tarefa: Record<string, any> | null | undefined): boolean => !!tarefa && tarefa.cliente_id === a.cliente_id && clienteVePedido(a, tarefa)
/** Os setores que ele não alcança, para o recorte em SQL. */
export const setoresForaDoCliente = (a: AtorCliente) => Object.keys(AREAS_DO_SETOR).filter((s) => !clienteVeSetor(a, s))

/** A conversa que continua uma transferida. No servidor, por índice; o banco que só existe na memória procura na tabela. */
export function conversaSeguinte(id: string): Linha | undefined {
  const b = bancoAtual() as unknown as { conversaSeguinte?: (id: string) => string | null }
  if (b.conversaSeguinte) {
    const proxima = b.conversaSeguinte(id)
    return proxima ? obter('conversa', proxima) : undefined
  }
  return (bancoAtual().ler('conversa' as never) as unknown as Linha[]).filter((x) => x.transferida_de === id).sort((x, y) => String(y.criado_em).localeCompare(String(x.criado_em)) || String(y.id).localeCompare(String(x.id)))[0]
}
export const obter = (tabela: string, id: string): Linha | undefined => bancoAtual().obter(tabela as NomeTabela, id) as Linha | undefined
/** A tarefa a que o documento está ligado. */
export const tarefaDe = (d: Record<string, any>) => (d.tarefa_id ? obter('tarefa', d.tarefa_id) : null)
export const gravar = (tx: Transacao, tabela: string, linha: Record<string, unknown>) => tx.gravar(tabela as NomeTabela, linha as never)
export const agora = () => new Date().toISOString()
export const erro = (codigo: CodigoErro, mensagem: string) => new ErroRegra(mensagem, codigo)
export const naoEncontrei = (o: string) => erro('NAO_ENCONTRADO', `Não encontrei ${o}.`)

const meta = (nome: string, m: Partial<Ferramenta>): Ferramenta => metadadosDoCatalogo(nome) ?? { nome, modulo: 'arquivos', nivel: 'executar', setor: 'geral', ...m }

/** A aprovação (cartão para o integrante) é a do repositório: aprovar o cartão executa a mesma chamada. */
class Porta extends Repositorio<'documento'> {
  conferir(ferramenta: string, alvo: Alvo & { id?: string }) {
    this.autorizar(ferramenta, alvo as never, {})
  }
}
const porta = new Porta(bancoAtual, { tabela: 'documento', prefixo: 'doc', artigo: 'o documento', ferramentas: { criar: 'documento.registrar', atualizar: 'documento.atualizar' }, exclusao: 'proibida', rotulo: () => '', alvo: (r) => ({ cliente_id: r.cliente_id ?? null, setor_id: (r as Alvo).setor_id ?? null }) })

export interface ChamadaEscrita {
  ctx: Contexto
  cliente: AtorCliente | null
  quem: string
  nome: string
  /** Confere a permissão sobre o alvo (setor, carteira e, para o cliente, a empresa dele). */
  autorizar(alvo?: Alvo & { id?: string }): void
  /** O documento, se quem chama pode vê-lo; senão, "não encontrei" (sem dizer que existe). */
  documento(id: string): Linha
  evento(tx: Transacao, e: { texto: string; /** O documento de que o evento fala: o de folha leva o setor dono. */ doc?: string; ref?: string; cliente_id?: string | null; setor_id?: string | null; resumo?: Record<string, unknown>; nome?: string; interno?: boolean }): void
}

export const ferramentas: FerramentaEscrita[] = []
export const operacoes: { nome: string; metodo: string; repositorio: { regras: { ferramentas: Record<string, string> }; executar: (e: unknown) => unknown } }[] = []
const metas = new Map<string, Ferramenta>()

export function definirEscrita<E extends z.ZodObject>(d: {
  nome: string
  descricao: string
  entrada: E
  /** Só para nome fora do catálogo do app. */
  meta?: Partial<Ferramenta>
  erros?: CodigoErro[]
  /** `cliente`: só o app do cliente chama. `equipe`: só gente da equipe (nunca integrante). */
  so?: 'cliente' | 'equipe'
  /** Pelo app do cliente, o login precisa ter uma destas áreas. Sem isto, a área é a do que se mexe. */
  areas?: Area[]
  exposta_mcp?: boolean
  executar: (e: z.output<E>, c: ChamadaEscrita) => Record<string, unknown>
}) {
  const m = meta(d.nome, { ...d.meta, ...(d.so === 'cliente' ? { exposta_ao_cliente: true } : {}) })
  metas.set(d.nome, m)
  // Uma palavra só depois do prefixo: não se confunde com método de repositório (`x.autorizar`).
  const operacao = `arquivos.${d.nome.replace(/[._]([a-z])/g, (_x, l: string) => l.toUpperCase())}`
  ferramentas.push({
    tipo: 'escrita', nome: d.nome, versao: 1, descricao_modelo: d.descricao, entrada: d.entrada.strict(), erros: [...(d.erros ?? []), ...(d.areas && !d.erros?.includes('FORA_DO_APP_CLIENTE') ? (['FORA_DO_APP_CLIENTE'] as CodigoErro[]) : [])],
    exposta_mcp: d.exposta_mcp ?? !d.so,
    chamada: (e) => ({ operacao, argumentos: [e] }),
  } as FerramentaEscrita)
  operacoes.push({
    nome: operacao,
    metodo: 'executar',
    repositorio: {
      regras: { ferramentas: {} },
      executar: (bruta) => {
        const lida = d.entrada.strict().safeParse(bruta)
        if (!lida.success) throw erro('ENTRADA_INVALIDA', lida.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
        const ctx = contextoAtual()
        const cliente = atorCliente(ctx)
        if (d.so === 'cliente' && !cliente) throw new ErroPermissao(d.nome, 'Isso é do app do cliente.')
        if (d.so === 'equipe' && ctx.ator.tipo !== 'pessoa') throw new ErroPermissao(d.nome, 'Só uma pessoa da equipe faz isso.')
        const c: ChamadaEscrita = {
          ctx, cliente, quem: quemFez(ctx), nome: d.nome,
          autorizar(alvo = {}) {
            if (cliente && alvo.cliente_id !== undefined && alvo.cliente_id !== cliente.cliente_id) throw new ErroPermissao(d.nome, 'Isso não está disponível no app do cliente.')
            if (metadadosDoCatalogo(d.nome)) return porta.conferir(d.nome, alvo)
            const r = autorizarFerramenta(ctx, m, alvo)
            if (!r.permitido) throw new ErroPermissao(d.nome, r.motivo)
          },
          documento(id) {
            const doc = obter('documento', id)
            if (!doc || (cliente && !clienteVeDocumento(cliente, doc, tarefaDe(doc))) || !podeLerDocumento(ctx, doc)) throw naoEncontrei('esse documento')
            c.autorizar({ cliente_id: doc.cliente_id ?? null, id })
            return doc
          },
          evento(tx, e) {
            // O texto do evento leva o nome do arquivo: o de folha só aparece para quem lê folha.
            const doc = e.doc ? tx.obter('documento', e.doc) : undefined
            registrarEvento(tx, ctx, {
              nome: e.nome ?? d.nome, ferramenta: d.nome, nivel: m.nivel, texto: `${nomeDoAtor(ctx.ator)} ${e.texto}`, resultado_ref: e.ref ?? e.doc,
              cliente_id: e.cliente_id ?? null, setor_id: (doc && setorDoDocumento(doc)) ?? e.setor_id ?? null, visivel_na_linha_do_tempo: !e.interno,
              argumentos_resumo: { ...e.resumo, ...(cliente?.login_id ? { login_id: cliente.login_id } : {}), ...(dispositivoDe(ctx) ? { origem: 'extensao', dispositivo_id: dispositivoDe(ctx) } : {}) },
            })
          },
        }
        // Quem não pode a ferramenta para aqui, antes de qualquer leitura.
        if (cliente && !m.exposta_ao_cliente) throw new ErroPermissao(d.nome, 'Isso não está disponível no app do cliente.')
        if (cliente && d.areas && !temArea(cliente, ...d.areas)) throw erro('FORA_DO_APP_CLIENTE', 'Seu acesso ao app não inclui isso.')
        return d.executar(lida.data as z.output<E>, c)
      },
    },
  })
}

export const metaDaFerramenta = (nome: string) => metas.get(nome)

import type { AoCliente } from '@/dados/tipos'
import type { ContatoCliente, FichaCliente } from '@/ambiente/clientes'
import { fichas } from '@/ambiente/clientes'
import { banco } from '@/nucleo/banco'
import type { Cliente } from '@/nucleo/modelo/entidades'
import { rotuloSetorCurto } from '@/nucleo/permissoes'
import { semConfirmacao } from '@/telas/crm/remetente'
import { aoClienteDoCartao as aoClienteDoCrm, lerConversa } from '@/telas/crm/numero-unico/motor'
import type { SetorIntegrante } from '@/theme/tipos'
import { leitorDe, montadorDe, type DadosAcao, type Envio } from './envios-registro'
import type { useLoja } from './loja'

/**
 * O que chega ao cliente quando um cartão é aprovado, de qualquer módulo:
 * `enviosDoCartao` monta as mensagens com os valores que estão no cartão agora
 * (é o que `CartaoAprovacao` mostra) e `enviarDoCartao` manda essas mesmas
 * mensagens. Quem não tem endereço no cadastro não recebe, e o cartão diz.
 */

type Loja = ReturnType<typeof useLoja>
export type Canal = AoCliente['canal']

const fichaDe = (c?: Cliente): FichaCliente | undefined => (c ? ((c.extras?.ficha as FichaCliente | undefined) ?? (banco.escritorioId === 'esc-andrade' ? fichas[c.id] : undefined)) : undefined)
const assuntoDoSetor = (s: SetorIntegrante) => (s === 'dp' ? 'folha' : s === 'societario' ? 'societario' : s === 'fiscal' || s === 'notas' ? 'guias' : s === 'financeiro_escritorio' ? 'honorarios' : s === 'consultor' ? 'comunicados' : 'documentos_pendentes')
const escolher = (contatos: ContatoCliente[], assunto: string) => contatos.find((x) => x.assuntos.includes(assunto)) ?? contatos.find((x) => x.principal) ?? contatos.find((x) => x.papel.startsWith('sóci') || x.papel === 'titular') ?? contatos[0]

/** "João", de "João Batista"; "Dra. Lívia", de "Dra. Lívia Prado". */
export const primeiroNome = (nome: string) => (/^Dra?\. /.test(nome) ? nome.split(' ').slice(0, 2).join(' ') : nome.split(' ')[0])

export interface PedidoDestino {
  clienteId?: string | null
  /** Nome do cliente, quando não há id. */
  cliente?: string
  setor: SetorIntegrante
  /** Assunto da ficha que decide o contato (padrão: o do setor). */
  assunto?: string
  /** Pede um canal; quem não usa o app recebe pelo WhatsApp ou por e-mail. */
  canal?: Canal
  /** Só por esse canal: sem o endereço dele, não vai. */
  exato?: boolean
  /** Uma pessoa certa do cliente. */
  contato?: string
  /** WhatsApp informado na hora, para quem ainda não está na ficha. */
  whatsapp?: string
  conversa?: string
}
export type DestinoEnvio = Pick<Envio, 'para' | 'canal' | 'endereco' | 'falta' | 'ficha' | 'conversa' | 'clienteId' | 'cliente' | 'setor' | 'pessoa'> & { /** Como chamar a pessoa na mensagem. */ nome: string }

/** Para quem e por onde vai: a conversa do setor, se existe; senão, o contato do assunto na ficha. */
export function destinoDo(p: PedidoDestino): DestinoEnvio {
  const clientes = banco.ler('cliente')
  const cli = clientes.find((c) => c.id === p.clienteId) ?? clientes.find((c) => p.cliente && c.nome === p.cliente)
  const nomeCliente = cli?.nome ?? p.cliente ?? 'cliente'
  const ficha = fichaDe(cli)
  const contatos = ficha?.contatos ?? []
  const dela = (id?: string) => {
    const c = id ? lerConversa(id) : undefined
    return c && (!p.contato || c.pessoa.nome === p.contato) ? c : undefined
  }
  const doSetor = (s: SetorIntegrante) => dela(ficha?.conversas[s]) ?? dela(banco.ler('conversa').find((c) => !!cli && c.cliente_id === cli.id && c.setor_id === s && (!p.contato || lerConversa(c.id)?.pessoa.nome === p.contato))?.id)
  // Notas fala pela conversa do Fiscal quando não tem a dela.
  const conversa = dela(p.conversa) ?? doSetor(p.setor) ?? (p.setor === 'notas' ? doSetor('fiscal') : undefined)
  const nome = conversa?.pessoa.nome ?? p.contato ?? escolher(contatos, p.assunto ?? assuntoDoSetor(p.setor))?.nome
  const base = { setor: p.setor, clienteId: cli?.id, cliente: nomeCliente, conversa: conversa?.id }
  if (!nome) return { ...base, para: nomeCliente, nome: '…', canal: p.canal ?? 'whatsapp', falta: `cadastrar um contato na ficha de ${nomeCliente}`, ficha: cli?.id }
  const contato = contatos.find((x) => x.nome === nome)
  const daConversa = conversa?.pessoa.contato && conversa.pessoa.contato !== 'app' ? conversa.pessoa.contato : undefined
  const enderecos: Partial<Record<Canal, string>> = {
    whatsapp: contato?.whatsapp ?? p.whatsapp ?? (daConversa && !daConversa.includes('@') ? daConversa : undefined),
    email: contato?.email ?? (daConversa?.includes('@') ? daConversa : undefined),
    app: contato?.app || conversa?.canal === 'app' ? 'app' : undefined,
  }
  const preferido = p.canal ?? conversa?.canal ?? 'whatsapp'
  const canal = (p.exato ? [preferido] : ([preferido, 'whatsapp', 'app', 'email'] as Canal[])).find((c) => enderecos[c]) ?? preferido
  return {
    ...base,
    para: nome === nomeCliente ? nome : `${nome}, ${nomeCliente}`,
    nome: primeiroNome(nome),
    pessoa: { nome, papel: contato?.papel ?? conversa?.pessoa.papel ?? 'contato' },
    canal,
    endereco: canal === 'app' ? undefined : enderecos[canal],
    falta: conversa && semConfirmacao(conversa) ? 'confirmar o remetente' : enderecos[canal] ? undefined : `completar ${{ whatsapp: 'o WhatsApp', email: 'o e-mail', app: 'o acesso ao app' }[canal]} de ${nome} na ficha do cliente`,
    ficha: enderecos[canal] ? undefined : cli?.id,
  }
}

/** A mensagem de um modelo com campos (`{{nome}}`), para o cartão em lote mostrar o modelo uma vez e os valores de cada um. */
export function comModelo(modelo: string, campos: Record<string, string>): Pick<AoCliente, 'texto' | 'modelo'> {
  return { texto: modelo.replace(/\{\{([^}]+)\}\}/g, (_m, k: string) => campos[k] ?? ''), modelo: { texto: modelo, campos } }
}

/* ---------- Do cartão às mensagens ---------- */

const memoria = <T,>(chave: string) => banco.obter('registro_tela', chave)?.valor as T | undefined
export { memoria as valorDaTela }

/** A ação de um cartão e os dados com que ela executa. */
function acaoDo(id: string): { acao: string; dados: DadosAcao } | undefined {
  const leitor = leitorDe(id)
  if (leitor) return leitor(id)
  const c = banco.obter('cartao_aprovacao', id)
  if (!c) return undefined
  const args = (c.argumentos ?? {}) as DadosAcao
  // S04: a chave fica nos extras; S02 e S07: a ação inteira é o argumento.
  if (typeof c.extras?.acao === 'string') return { acao: c.extras.acao, dados: { cliente_id: c.extras.cliente_id, ...(c.extras.dados as DadosAcao | undefined) } }
  return typeof args.tipo === 'string' ? { acao: args.tipo, dados: { setor: c.extras?.setor, ...args } } : undefined
}

/** As mensagens que saem se este cartão for aprovado agora. Vazio: a ação não manda nada a cliente. */
export function enviosDoCartao(id: string): Envio[] {
  const a = acaoDo(id)
  const monta = a && montadorDe(a.acao)
  return monta ? [monta(a.dados)].flat() : []
}

/** O que o cartão mostra: o que veio nele (ficha do lab), o do CRM ou o da ação. */
export function aoClienteDo(cartao: { id: string; aoCliente?: AoCliente | AoCliente[] }): AoCliente[] {
  if (cartao.aoCliente) return [cartao.aoCliente].flat()
  const linha = banco.obter('cartao_aprovacao', cartao.id)
  const doCrm = linha && aoClienteDoCrm(linha)
  return doCrm ? [doCrm] : enviosDoCartao(cartao.id)
}

/** O que impede aprovar: ninguém do cartão pode receber. Num lote, quem falta fica de fora e os outros recebem. */
export const oQueFalta = (envios: AoCliente[]) => (envios.length && envios.every((e) => e.falta) ? envios[0].falta : undefined)

/** Aprovar o que não tem para onde ir não passa, de onde quer que se aprove. Devolve se travou. */
export function semDestino(loja: Loja, cartao: string, decisao: string): boolean {
  if (decisao === 'recusar') return false
  const falta = oQueFalta(enviosDoCartao(cartao))
  if (falta) loja.toastErro(`Não saiu: falta ${falta}.`)
  return !!falta
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\W+/g, '-')

/** Manda uma mensagem na conversa dela (aberta agora, se preciso). Devolve a conversa. */
export function enviar(loja: Loja, e: Envio): string {
  const id = e.conversa ?? `cve-${e.clienteId ?? semAcento(e.cliente ?? 'x')}-${e.setor}-${semAcento(e.pessoa?.nome ?? '')}`
  if (!banco.obter('conversa', id))
    loja.novaConversa({
      id,
      clienteId: e.clienteId,
      cliente: e.cliente ?? '',
      pessoa: { nome: e.pessoa?.nome ?? e.para, papel: e.pessoa?.papel ?? 'contato', contato: e.endereco ?? 'app' },
      setor: e.setor,
      status: 'aguardando_cliente',
      canal: e.canal,
      prazoMin: null,
      prazoTexto: 'aguardando cliente',
      etiquetas: [],
      previa: '',
      janelaAberta: false,
      itens: [{ tipo: 'dia', texto: 'Hoje' }],
    })
  const quem = e.por ? ({ de: 'atendente', autor: e.por } as const) : ({ de: 'integrante', autor: rotuloSetorCurto[e.setor] ?? 'Atendimento', setor: e.setor } as const)
  loja.mensagemCrm(id, { tipo: 'mensagem', ...quem, canal: e.canal, assunto: e.assunto, texto: e.texto, entrega: 'enviada', anexos: e.anexos?.map(({ nome, tipo }) => ({ nome, tipo })), ...(e.botoes ? { botoes: e.botoes.map((rotulo) => ({ rotulo })) } : {}), ...(e.cobranca ? { cobranca: e.cobranca } : {}) })
  return id
}

/** Manda o que o cartão mostrou. Quem chama já decidiu o cartão e ainda não mudou os dados da ação. Devolve as conversas. */
export function enviarDoCartao(loja: Loja, cartao: string): string[] {
  return enviosDoCartao(cartao)
    .filter((e) => !e.falta)
    .map((e) => enviar(loja, e))
}

import { useSyncExternalStore } from 'react'
import { textoDoValor, type ConfigValor, type QualquerValor } from '@/components/kit/valor-editavel/tipos'
import type { ArgumentoCartao } from '@/dados/tipos'
import { banco } from '@/nucleo/banco'
import type { AdaptadorApi } from '@/nucleo/banco/api'
import type { CartaoAprovacao } from '@/nucleo/modelo/entidades'
import { rotuloSetorCurto } from '@/nucleo/permissoes'
import type { EdicaoDoCartao } from '@/nucleo/permissoes/ferramentas'
import type { SetorIntegrante } from '@/theme/tipos'
import { adiar, aoEncerrarContinuacoes, daSessao } from '@/nucleo/continuar'

/**
 * Cartões que o SERVIDOR criou (modo `api`): os do executor (um integrante pediu algo que exige
 * aprovação), os do motor (passo de um procedimento, "não consegui", orçamento, escolha de
 * responsável, memória do setor) e os do CRM (mensagem a um contato, contrato de um lead). Decidir um deles é `aprovacao.decidir`: quem executa é o
 * servidor, então nada aqui é otimista. A correção não muda o cartão (ele guarda a ação exata, com
 * hash): fica na tela até a decisão e segue em `argumentos_editados`.
 *
 * No modo local esses cartões não existem, e tudo aqui responde "não é do servidor".
 */

/** A linha com as colunas que só o servidor preenche. */
export type CartaoDoServidor = CartaoAprovacao & {
  argumentos_hash?: string | null
  execucao_id?: string | null
  tipo?: 'aprovacao' | 'escolha_responsavel' | 'nao_consegui' | 'orcamento' | 'memoria' | null
  opcoes?: { usuario_id: string; nome: string }[] | null
}

type Obj = Record<string, unknown>
const objeto = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)

/** O adaptador da API, ou `null` nos outros modos (local, laboratório, memória). */
export const adaptadorDaApi = (): AdaptadorApi | null => (banco.adaptador.nome === 'api' ? (banco.adaptador as AdaptadorApi) : null)

/**
 * O trabalho simulado dos integrantes pode rodar? No navegador, sempre. No modo `api`, só quando o servidor diz
 * (a demonstração): fora dela quem trabalha é o motor do servidor, e a tela não escreve no lugar dele.
 */
export const simulacaoLigada = () => adaptadorDaApi()?.simulacao() ?? true

/** De quem é o cartão: do executor, do motor, do CRM, ou da própria tela (`null`). */
export function donoDoCartao(c: CartaoAprovacao | undefined): 'executor' | 'motor' | 'crm' | null {
  if (!c || !adaptadorDaApi()) return null
  const s = c as CartaoDoServidor
  if (s.execucao_id || s.tipo === 'memoria') return 'motor'
  const a = objeto(c.argumentos)
  if (typeof a?.crm === 'string') return 'crm'
  return s.argumentos_hash && objeto(a?.comando) && typeof a?.rotulo === 'string' ? 'executor' : null
}

/* ---------- O que o cartão mostra e o que se corrige ---------- */

/** Campos de texto livre: os que uma pessoa corrige com as próprias palavras. O resto do texto (código, canal, tipo) só se lê. */
const TEXTO_LIVRE = new Set(['corpo', 'texto', 'titulo', 'descricao', 'motivo', 'observacao', 'observacoes', 'assunto', 'nome', 'quantidade', 'mensagem'])
/** Detalhe técnico do pedido, que não ajuda a decidir. */
const TECNICO = new Set(['direcao', 'autor_tipo', 'autor_id', 'origem_externa', 'extras', 'hash', 'tipo_ator', 'confianca', 'versoes', 'chave_idempotencia', 'execucao_id', 'passo', 'id', 'ordem'])
const ehId = (k: string) => /(_id|_ids)$/.test(k)

const ROTULOS: Record<string, string> = {
  corpo: 'Mensagem',
  texto: 'Texto',
  titulo: 'Título',
  descricao: 'Descrição',
  motivo: 'Motivo',
  observacao: 'Observação',
  observacoes: 'Observações',
  canal: 'Canal',
  valor: 'Valor',
  competencia: 'Competência',
  vencimento: 'Vencimento',
  quantidade: 'Quantidade',
  tipo_evento: 'Tipo de evento',
  setor: 'Setor',
  resumo: 'Resumo',
  setor_id: 'Setor',
}
const rotuloDe = (k: string) => {
  if (ROTULOS[k]) return ROTULOS[k]
  const t = k.replace(/_/g, ' ')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

const MES_ISO = /^\d{4}-(0[1-9]|1[0-2])$/
const DIA_ISO = /^\d{4}-\d{2}-\d{2}$/
/** Competência: a API fala `2026-10`; a tela, `10/2026`. */
export const competenciaParaTela = (v: string) => (MES_ISO.test(v) ? `${v.slice(5)}/${v.slice(0, 4)}` : v)
export const competenciaParaApi = (v: string) => (/^(0[1-9]|1[0-2])\/\d{4}$/.test(v) ? `${v.slice(3)}-${v.slice(0, 2)}` : v)

/** O seletor do campo que o servidor declarou editável (`extras.edicao`), pela forma do valor ou, em branco, pelo nome. */
function configDeclarada(campo: string, v: unknown, opcoes?: string[]): ConfigValor | null {
  if (opcoes) return { tipo: 'escolha', opcoes: opcoes.map((o) => ({ valor: o, rotulo: textoDe(campo, o) ?? o })), outra: false }
  if (typeof v === 'number') return /valor|total|honorario/.test(campo) ? { tipo: 'dinheiro' } : { tipo: 'numero' }
  if (v !== null && typeof v !== 'string') return null
  if (v ? MES_ISO.test(v) : /^competencia/.test(campo)) return { tipo: 'competencia' }
  if (v ? DIA_ISO.test(v) : /^(prazo|data|vencimento)/.test(campo)) return { tipo: 'data' }
  return { tipo: 'texto', multilinha: ['corpo', 'texto', 'descricao', 'resumo'].includes(campo) }
}

/** O seletor para a proposta do "não consegui" (o contrato do passo confere a resposta inteira); `null` quando só se lê. */
function configDe(campo: string, v: unknown): ConfigValor | null {
  if (typeof v === 'number') return /valor|total|honorario/.test(campo) ? { tipo: 'dinheiro' } : { tipo: 'numero' }
  if (v === null) return TEXTO_LIVRE.has(campo) ? { tipo: 'texto' } : null
  if (typeof v !== 'string') return null
  if (MES_ISO.test(v)) return { tipo: 'competencia' }
  if (DIA_ISO.test(v)) return { tipo: 'data' }
  if (!TEXTO_LIVRE.has(campo)) return null
  return { tipo: 'texto', multilinha: campo === 'corpo' || campo === 'texto' || campo === 'descricao' }
}

/** O objeto do pedido em que a correção entra, onde ele fica no pedido (`campos.`) e como ela volta para a API. */
function pedidoDoCartao(c: CartaoDoServidor): { dados: Obj; em?: string; montar: (correcoes: Obj) => Obj } | null {
  const a = objeto(c.argumentos) ?? {}
  if (donoDoCartao(c) === 'executor') {
    const comando = objeto(a.comando)
    const entrada = objeto(a.entrada) ?? objeto((comando?.argumentos as unknown[] | undefined)?.[0])
    if (!entrada) return null
    // `x.atualizar { x_id, campos }`: o que se corrige está dentro de `campos`, e volta inteiro.
    const campos = objeto(entrada.campos)
    return campos ? { dados: campos, em: 'campos.', montar: (x) => ({ campos: { ...campos, ...x } }) } : { dados: entrada, montar: (x) => x }
  }
  if (donoDoCartao(c) === 'crm') {
    const entrada = objeto(a.entrada)
    return entrada ? { dados: entrada, montar: (x) => x } : null
  }
  if (c.tipo === 'nao_consegui') {
    const proposta = objeto(a.proposta)
    // O motor confere a proposta inteira pelo contrato do passo.
    return proposta ? { dados: proposta, montar: (x) => ({ ...proposta, ...x }) } : null
  }
  if (c.tipo === 'memoria' || c.tipo === 'orcamento' || c.tipo === 'escolha_responsavel') return null
  return { dados: a, montar: (x) => ({ ...a, ...x }) }
}

const RESPONSAVEL = 'responsavel_id'

const deJson = (v: unknown): unknown => {
  try {
    return typeof v === 'string' ? JSON.parse(v) : null
  } catch {
    return null
  }
}

/** A quem a mensagem chega, com o aviso do que ninguém confirmou. Sem destinatário, é o chat do app. */
function linhasDoDestino(d: Obj | null): ArgumentoCartao[] {
  if (!d) return [{ rotulo: 'Vai para', valor: 'quem fala pelo app' }]
  const saida: ArgumentoCartao[] = [{ rotulo: 'Vai para', valor: `${d.nome} (${d.canal === 'email' ? 'e-mail' : 'WhatsApp'} ${d.endereco})` }]
  // Só o nulo quer dizer confirmado: em branco, ou sem o campo, o aviso aparece.
  if (d.a_confirmar !== null) saida.push({ rotulo: 'Endereço novo', valor: `cadastrado por ${d.a_confirmar || 'um integrante'} e ainda não confirmado` })
  if (d.nome_a_confirmar !== null) saida.push({ rotulo: 'Nome novo', valor: `escrito por ${d.nome_a_confirmar || 'um integrante'} e ainda não confirmado` })
  return saida
}

/**
 * A mensagem que vai a um contato: para quem, com que assunto, o texto inteiro e os anexos. Tudo sai do que
 * o servidor assinou (`argumentos.para.texto` e `argumentos.entrada`), nunca de `extras`. O texto não se
 * corta nem se arruma (código, data): a pessoa aprova exatamente o que lê.
 */
function linhasDaMensagem(c: CartaoDoServidor, correcoes: Obj, editavel: boolean): ArgumentoCartao[] | null {
  const a = objeto(c.argumentos)
  const guardado = objeto(objeto(a?.para)?.texto)
  if (!guardado || guardado.destino === undefined) return null
  const saida = linhasDoDestino(objeto(deJson(guardado.destino)))
  if (guardado.assunto) saida.push({ rotulo: 'Assunto', valor: String(guardado.assunto) })
  // O do modelo já vem preenchido pelo servidor; o que se escreveu à mão está na própria entrada.
  const escrito = objeto(a?.entrada)?.texto
  const texto = String(correcoes.texto ?? escrito ?? guardado.texto ?? '')
  saida.push({ rotulo: 'Mensagem', valor: texto, ...(editavel && escrito !== undefined ? { campo: 'texto', editavel: { tipo: 'texto', multilinha: true }, bruto: texto } : {}) })
  const anexos = deJson(guardado.anexos)
  if (Array.isArray(anexos) && anexos.length) saida.push({ rotulo: anexos.length > 1 ? 'Anexos' : 'Anexo', valor: anexos.map((x) => `${x.nome} (${x.sobre})`).join('\n') })
  return saida
}

function textoDe(k: string, v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null
  if ((k === 'setor' || k === 'setor_id') && typeof v === 'string') return rotuloSetorCurto[v as SetorIntegrante] ?? v
  if (typeof v === 'string') return DIA_ISO.test(v) ? textoDoValor({ tipo: 'data' }, v) : /^[a-z]+(_[a-z]+)+$/.test(v) ? v.replace(/_/g, ' ') : competenciaParaTela(v)
  if (typeof v === 'number') return v.toLocaleString('pt-BR')
  if (typeof v === 'boolean') return v ? 'sim' : 'não'
  return null
}

/** As linhas do cartão do servidor (com as correções da pessoa já aplicadas). */
export function argumentosDoServidor(linha: CartaoAprovacao, nomes: { cliente: (id: string) => string | undefined; documento?: (id: string) => string | undefined }): ArgumentoCartao[] {
  const c = linha as CartaoDoServidor
  const correcoes = correcoesDe(c.id)
  const saida: ArgumentoCartao[] = []
  const a = objeto(c.argumentos) ?? {}
  if (c.tipo === 'escolha_responsavel') {
    const opcoes = (c.opcoes ?? []).map((o) => ({ valor: o.usuario_id, rotulo: o.nome }))
    const config: ConfigValor = { tipo: 'escolha', opcoes, outra: false }
    const v = correcoes[RESPONSAVEL] as string | undefined
    return [{ rotulo: 'Responsável', valor: v ? textoDoValor(config, v) : 'você', campo: RESPONSAVEL, editavel: config, bruto: v }]
  }
  if (c.tipo === 'memoria') {
    const valor = objeto(a.valor)
    const setor = textoDe('setor', a.setor)
    if (setor) saida.push({ rotulo: 'Setor', valor: setor })
    const licao = typeof a.valor === 'string' ? a.valor : typeof valor?.comentario === 'string' ? valor.comentario : null
    if (licao) saida.push({ rotulo: 'Guardar', valor: licao })
    return saida
  }
  const pedido = pedidoDoCartao(c)
  const dados = pedido?.dados ?? {}
  const alvo = objeto(a.alvo)
  const clienteId = [dados.cliente_id, a.cliente_id, alvo?.cliente_id].find((x): x is string => typeof x === 'string')
  const cliente = clienteId ? nomes.cliente(clienteId) : undefined
  if (cliente) saida.push({ rotulo: 'Cliente', valor: cliente })
  const documento = typeof dados.documento_id === 'string' ? nomes.documento?.(dados.documento_id) : undefined
  if (documento) saida.push({ rotulo: 'Documento', valor: documento })
  // A edição é fechada por padrão: só o que o servidor declarou no cartão vira campo. O resto se lê.
  const edicao = objeto(c.extras?.edicao) as unknown as EdicaoDoCartao | null
  const campoDeclarado = (k: string) => edicao?.editaveis.includes((pedido?.em ?? '') + k) ?? false
  const mensagem = donoDoCartao(c) === 'crm' ? linhasDaMensagem(c, correcoes, campoDeclarado('texto')) : null
  if (mensagem) return [...saida, ...mensagem]
  // A mensagem que nasce de um procedimento (a guia, a resposta pronta) diz a quem vai em `para`; o texto que não se corrige vai ali também ou, no chat do app, ao lado.
  const deMensagem = donoDoCartao(c) === 'motor' && a.para !== undefined
  if (deMensagem) {
    const para = objeto(a.para)
    saida.push(...linhasDoDestino(para))
    if (para?.assunto) saida.push({ rotulo: 'Assunto', valor: String(para.assunto) })
    const vai = para?.mensagem ?? a.mensagem
    if (vai) saida.push({ rotulo: 'Mensagem', valor: String(vai) })
  }
  for (const [k, original] of Object.entries(dados)) {
    if (TECNICO.has(k) || (ehId(k) && k !== 'setor_id') || (deMensagem && k === 'mensagem')) continue
    // Na proposta do "não consegui", o motivo é a explicação do integrante, não um campo do pedido.
    const config = c.tipo === 'nao_consegui' ? (k === 'motivo' ? null : configDe(k, original)) : campoDeclarado(k) ? configDeclarada(k, original, edicao?.opcoes?.[k]) : null
    const v = k in correcoes ? correcoes[k] : original
    const texto = textoDe(k, v)
    if (config) saida.push({ rotulo: rotuloDe(k), valor: config.tipo === 'dinheiro' ? textoDoValor(config, v as number) : (texto ?? 'em branco'), campo: k, editavel: config, bruto: (typeof v === 'string' ? competenciaParaTela(v) : (v ?? '')) as QualquerValor })
    else if (texto) saida.push({ rotulo: rotuloDe(k), valor: texto })
  }
  // Operação com argumentos soltos (`cobrancas.cancelar(id, motivo)`): o que é frase aparece, só para ler.
  if (donoDoCartao(c) === 'executor' && !pedido)
    for (const x of (objeto(a.comando)?.argumentos as unknown[] | undefined) ?? []) if (typeof x === 'string' && /\s/.test(x)) saida.push({ rotulo: 'Motivo', valor: x })
  return saida
}

/** Aprovar um "não consegui" é responder no lugar do integrante: sem proposta, não há o que usar. */
export const semProposta = (c: CartaoAprovacao | undefined) => (c as CartaoDoServidor | undefined)?.tipo === 'nao_consegui' && !objeto(objeto(c?.argumentos)?.proposta)

/* ---------- Correções e decisões em andamento (só na tela) ---------- */

interface Andamento {
  correcoes: Obj
  /** A decisão foi mandada e o servidor ainda não respondeu. */
  enviando: boolean
  /** Por que este cartão está de volta (o registro mudou desde o pedido). */
  aviso?: string
}
const VAZIO: Andamento = { correcoes: {}, enviando: false }
let andamentos: Record<string, Andamento> = {}
const ouvintes = new Set<() => void>()
const mudar = (id: string, f: (a: Andamento) => Andamento | null) => {
  const novo = f(andamentos[id] ?? VAZIO)
  const { [id]: _antes, ...resto } = andamentos
  andamentos = novo ? { ...resto, [id]: novo } : resto
  ouvintes.forEach((o) => o())
}
const assinar = (f: () => void) => (ouvintes.add(f), () => void ouvintes.delete(f))
// As correções são de quem corrigiu.
banco.aoTrocarSessao(() => (andamentos = {}))

export const correcoesDe = (id: string): Obj => (andamentos[id] ?? VAZIO).correcoes
/** Correções, espera e aviso do cartão (o mesmo no chat, no sino e na central). */
export const useAndamentoCartao = (id: string): Andamento => useSyncExternalStore(assinar, () => andamentos[id] ?? VAZIO)
/** Muda quando qualquer cartão do servidor muda na tela (a central relê a lista). */
export const useAndamentos = () => useSyncExternalStore(assinar, () => andamentos)

/** A pessoa corrigiu um argumento: guarda para a decisão (voltar ao valor original desfaz a correção). */
export function corrigirCartaoDoServidor(linha: CartaoAprovacao, campo: string, valor: QualquerValor) {
  const v = typeof valor === 'string' && donoDoCartao(linha) !== 'crm' ? competenciaParaApi(valor) : valor
  const original = pedidoDoCartao(linha as CartaoDoServidor)?.dados[campo]
  mudar(linha.id, (a) => {
    const { [campo]: _antes, ...resto } = a.correcoes
    return { ...a, correcoes: v === original ? resto : { ...resto, [campo]: v } }
  })
}

/* ---------- Decidir ---------- */

export type ResultadoDecisaoServidor =
  | { resultado: 'decidido'; status: 'aprovado' | 'recusado' | 'editado_e_aprovado' }
  /** O registro mudou desde o pedido: este cartão foi cancelado e há um novo, com o estado de agora. */
  | { resultado: 'mudou'; cartaoNovo: string; mensagem: string }
  | { resultado: 'recusado_pelo_servidor'; mensagem: string }

/** A decisão de um cartão da tela: `nao_valeu` quando ela mesma a recusou (já decidido, sem permissão, à espera do servidor). */
export type ResultadoDaDecisao = ResultadoDecisaoServidor | { resultado: 'nao_valeu' }

/** Espera a linha do cartão chegar ao cache (delta), até `ms`. */
function esperarCartao(id: string, ms = 6000): Promise<boolean> {
  if (banco.obter('cartao_aprovacao', id)) return Promise.resolve(true)
  return daSessao(
    new Promise((ok) => {
      const largar = [banco.assinar(() => banco.obter('cartao_aprovacao', id) && fim(true)), aoEncerrarContinuacoes(() => fim(false))]
      const t = adiar(() => fim(false), ms)
      const fim = (r: boolean) => (clearTimeout(t), largar.forEach((f) => f()), ok(r))
    }),
  )
}

/** Manda a decisão ao servidor e devolve o que aconteceu. Nunca lança: a falta de resposta também é um resultado. */
export async function decidirCartaoDoServidor(linha: CartaoAprovacao, decisao: string, comentario?: string): Promise<ResultadoDecisaoServidor> {
  const api = adaptadorDaApi()
  const c = linha as CartaoDoServidor
  const falhou = (mensagem: string): ResultadoDecisaoServidor => ({ resultado: 'recusado_pelo_servidor', mensagem })
  if (!api) return falhou('Este cartão só se decide com o servidor ligado.')
  if ((andamentos[c.id] ?? VAZIO).enviando) return falhou('A decisão já foi enviada: espere o servidor responder.')
  const espera = banco.antesDeDecidir?.(c.id)
  if (espera) return falhou(espera)
  const recusar = decisao === 'recusar'
  const correcoes = correcoesDe(c.id)
  const corrigiu = Object.keys(correcoes).length > 0
  const entrada: Obj = { cartao_id: c.id, decisao: recusar ? 'recusado' : 'aprovado', ...(comentario ? { comentario } : {}) }
  if (!recusar) {
    if (semProposta(c)) return falhou('O integrante não chegou a uma proposta para usar. Recuse para encerrar e faça por fora, ou preencha o que falta no chat.')
    if (c.tipo === 'escolha_responsavel') {
      if (correcoes[RESPONSAVEL]) entrada.escolha = correcoes[RESPONSAVEL]
    } else if (corrigiu || c.tipo === 'nao_consegui') {
      entrada.decisao = 'editado_e_aprovado'
      entrada.argumentos_editados = pedidoDoCartao(c)?.montar(correcoes) ?? correcoes
    }
  }
  mudar(c.id, (a) => ({ ...a, enviando: true }))
  try {
    const r = await api.chamarFerramenta<{ status?: string }>('aprovacao.decidir', entrada, { escreve: true, oque: `a decisão do cartão “${c.resumo_humano}”` })
    if (r.dados) {
      // O motor responde só o estado da execução: a linha decidida chega pelo delta. O resultado já se sabe.
      const status = recusar ? 'recusado' : r.dados.status === 'editado_e_aprovado' || (entrada.argumentos_editados && c.execucao_id) ? 'editado_e_aprovado' : 'aprovado'
      if (banco.obter('cartao_aprovacao', c.id)?.status === 'pendente') banco.aplicarDoServidor([{ tabela: 'cartao_aprovacao', linha: { ...linha, status, comentario, decidido_em: new Date().toISOString() } as CartaoAprovacao }])
      mudar(c.id, () => null)
      return { resultado: 'decidido', status }
    }
    const novo = r.codigo === 'VERSAO_DESATUALIZADA' ? r.detalhes?.cartao_novo : undefined
    if (typeof novo === 'string') {
      const mensagem = 'O registro mudou depois que o integrante pediu. Nada foi executado: confira o cartão novo, com os dados de agora, e decida de novo.'
      mudar(novo, (a) => ({ ...a, aviso: mensagem }))
      await esperarCartao(novo)
      mudar(c.id, () => null)
      return { resultado: 'mudou', cartaoNovo: novo, mensagem }
    }
    return falhou(r.mensagem ?? 'O servidor não aceitou a decisão. O cartão continua esperando você.')
  } catch {
    return falhou('Não consegui falar com o servidor. O cartão continua esperando você: tente de novo.')
  } finally {
    if (andamentos[c.id]) mudar(c.id, (a) => ({ ...a, enviando: false }))
  }
}

import type { useLoja } from '@/ambiente/loja'
import { rotuloSetor, type ConversaCrm, type ItemConversa } from '@/dados/crm'
import { argumentosParaGuardar } from '@/ambiente/cartoes-aprovacao'
import { banco } from '@/nucleo/banco'
import { mesmoCnpj } from '@/nucleo/cnpj'
import { semConfirmacao } from '../remetente'
import { conversaParaTela } from '@/nucleo/mapeadores'
import { contextoSistema } from '@/nucleo/permissoes'
import { comoAtor, registrar, repos } from '@/nucleo/repositorios'
import { escritorioDeExemplo } from '@/nucleo/semente'
import type { AoCliente } from '@/dados/tipos'
import type { CartaoAprovacao } from '@/nucleo/modelo/entidades'
import type { SetorIntegrante } from '@/theme/tipos'
import { cfgInicial, type CfgAtendimento } from '../s05/config'
import { chamar } from '../s05/sugestao'
import { CHAVE_NUMEROS, numeroDaConversa, numeroNoAr, numeroProprioDe, numerosIniciais, triagemEfetiva, type CanalNumero } from './canais'
import { argumentosDoEnvio, anexoDoEnvio, categoriasEnvio, CHAVE_ENVIO, envioInicial, modoDe, textoDoEnvio, type ArgumentosEnvio, type ConfigEnvio } from './envio'
import { fluxoGuardadoInicial, iniciarFluxo, passarTempo, publicada, responderFluxo, type CtxFluxo, type ExecucaoFluxo, type FluxoGuardado, type PassoFluxo } from './fluxo'
import { estaAberto, feriadosIniciais, horarioInicial, horariosIniciais, janelaDoSetor, quandoAbre, saidaDoAviso, textoForaDoHorario, type HorarioEscritorio } from './horario'
import { identificar, NOME_TRIAGEM, nomeDeQuemFala, pareceDeOutroSetor, proximoPasso, reconhecer, type CtxTriagem, type QuemFala } from './triagem'
import { acharPergunta, lerPerguntas } from './perguntas'
import { agoraCrm, hojeCrm, horaDoCrm, lerMomento } from './relogio'

/**
 * O número único em ação (04, adendo): a mensagem que chega, a triagem, o
 * chatbot sem IA, o horário, o roteamento, a transferência e o envio por
 * categoria. Escreve pela loja (o mesmo caminho das telas), então vale nos dois
 * adaptadores. O WhatsApp e a IA são simulados: o que aqui é regra, no backend
 * é o integrante de Atendimento com as mesmas ferramentas.
 */
type Loja = ReturnType<typeof useLoja>
type Mensagem = Extract<ItemConversa, { tipo: 'mensagem' }>

export { NOME_TRIAGEM }
export const CHAVE_FLUXOS = 'crm.fluxos'
/** O fluxo de cada número, só dos que já foram mexidos. */
export const lerFluxos = () => guardado<Record<string, FluxoGuardado>>(CHAVE_FLUXOS, {})
/** Tempo de "digitando" do integrante e do chatbot (demonstração). */
const PENSA = 1300

const horaAgora = horaDoCrm
let seq = 0
const novo = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`
const marco = (texto: string): ItemConversa => ({ tipo: 'marco', id: novo('x'), hora: horaAgora(), texto })
const guardado = <T,>(chave: string, padrao: T): T => (banco.obter('registro_tela', chave)?.valor as T | undefined) ?? padrao
const nomeSetor = (s: SetorIntegrante) => rotuloSetor[s] ?? s
const idDaPessoa = (nome?: string) => (nome ? banco.ler('usuario').find((u) => u.nome === nome)?.id : undefined)

/* ---------- Leitura do estado mais novo (as respostas chegam depois, com a tela em outro lugar) ---------- */

export function lerConversa(id: string): ConversaCrm | undefined {
  const c = banco.obter('conversa', id)
  if (!c) return undefined
  return conversaParaTela(
    c,
    banco
      .ler('mensagem')
      .filter((m) => m.conversa_id === id)
      .sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0)),
  )
}
const todas = () => banco.ler('conversa').map((c) => lerConversa(c.id)!)
export const lerNumeros = () => guardado<CanalNumero[]>(CHAVE_NUMEROS, banco.escritorioId && escritorioDeExemplo(banco.escritorioId).completo ? numerosIniciais : [])
const lerHorario = () => guardado<HorarioEscritorio>('crm.horario', horarioInicial)
const lerPorSetor = () => guardado('crm.cfg.atend.horarios', horariosIniciais)
const lerFeriados = () => guardado('crm.cfg.atend.feriados', feriadosIniciais)
const lerCfg = () => guardado<CfgAtendimento>('s05:crm:atendimento', cfgInicial)
/** O nome que o cliente já vê no WhatsApp: o do número da conversa; sem número, o do escritório. */
const nomeDoEscritorio = (c?: Pick<ConversaCrm, 'canal' | 'canal_id' | 'setor'>) => (c && numeroDaConversa(c, lerNumeros())?.nome) || (banco.ler('escritorio')[0]?.nome_fantasia ?? 'escritório')

/** O escritório contratou integrantes e o de Atendimento está ativo? (sem ele, o compartilhado usa o chatbot) */
export function integranteDeAtendimento(assinatura = banco.ler('assinatura'), integrantes = banco.ler('integrante')) {
  const contratado = assinatura.some((a) => a.dono_tipo === 'escritorio' && a.modulos.includes('agentes'))
  return contratado && integrantes.some((i) => i.setor === 'gestao_atendimento' && i.tipo === 'padrao_setor' && i.situacao === 'ativo')
}

const falasDe = (c: ConversaCrm) => c.itens.filter((i): i is Mensagem => i.tipo === 'mensagem' && i.de === 'cliente').map((i) => i.texto ?? i.audio?.transcricao ?? '')

/** Quem mandou a última mensagem do escritório ao cliente, com o nome que vai no texto. */
export function ultimoQueFalou(c: ConversaCrm): string | undefined {
  const m = [...c.itens].reverse().find((i): i is Mensagem => i.tipo === 'mensagem' && i.de !== 'cliente')
  if (!m) return undefined
  if (m.de === 'atendente') return nomeDeQuemFala({ tipo: 'pessoa', nome: m.autor ?? '', setor: m.setor ?? c.setor })
  if (m.de === 'integrante') return nomeDeQuemFala({ tipo: 'integrante', nome: m.autor ?? NOME_TRIAGEM })
  return nomeDoEscritorio(c)
}

/**
 * O texto que sai para o cliente precisa dizer quem fala? No compartilhado,
 * sempre; também quando a conversa segue num número que não é o do setor (A.6).
 */
export function precisaIdentificar(c: ConversaCrm, numeros = lerNumeros()): boolean {
  const n = numeroDaConversa(c, numeros)
  return !!n && (n.modo === 'compartilhado' || !n.setores_atendidos.includes(c.setor))
}
export const comIdentificacao = (c: ConversaCrm, texto: string, q: QuemFala, cfg = lerCfg()) => (precisaIdentificar(c) ? identificar(texto, q, ultimoQueFalou(c), cfg.assinatura.modo === 'rodape' ? 'rodape' : 'prefixo') : texto)

/* ---------- Mensagem que chega ---------- */

export interface Chegada {
  texto: string
  /** Número por onde chegou; sem ele, o compartilhado (ou o principal). */
  numero_id?: string
  contato: string
  nome?: string
  papel?: string
  clienteId?: string
  /** Já se sabe a conversa (resposta numa que está aberta). */
  conversaId?: string
}

/** Recebe uma mensagem do cliente e conduz: devolve o id da conversa. */
export function receber(loja: Loja, m: Chegada): string {
  const numeros = lerNumeros()
  const canal = numeros.find((n) => n.id === m.numero_id) ?? numeros.find((n) => n.modo === 'compartilhado') ?? numeros.find((n) => n.principal) ?? numeros[0]
  if (!canal) throw new Error('Nenhum número de WhatsApp ligado. Conecte um em CRM › Números.')
  if (!numeroNoAr(canal)) throw new Error(`O número ${canal.numero} está desconectado: a mensagem do cliente chega quando a conexão voltar.`)

  const item: Mensagem = { tipo: 'mensagem', id: novo('mc'), de: 'cliente', autor: m.nome?.split(' ')[0], hora: horaAgora(), canal: 'whatsapp', texto: m.texto }

  // 1. Já tem conversa aberta neste número? Vai para ela (A.2, "quem passa pelo menu", e A.3).
  const abertas = todas().filter((c) => (m.conversaId ? c.id === m.conversaId : c.pessoa.contato === m.contato && c.status !== 'resolvida' && !c.transferidaPara && numeroDaConversa(c, numeros)?.id === canal.id))
  if (abertas.length) {
    const tema = abertas.length > 1 ? reconhecer([m.texto]) : null
    const alvo = abertas.find((c) => tema && c.setor === tema.setor) ?? abertas[0]
    const outra = abertas.find((c) => c.id !== alvo.id)
    const c: ConversaCrm = {
      ...alvo,
      status: alvo.status === 'aguardando_cliente' || alvo.status === 'resolvida' ? (alvo.responsavel ? 'em_atendimento' : 'nova') : alvo.status,
      prazoMin: alvo.prazoMin ?? 60,
      janelaAberta: true,
      naoLidas: (alvo.naoLidas ?? 0) + 1,
      previa: m.texto,
      itens: [...alvo.itens, item, ...(outra ? [marco(`há outra conversa aberta com ${nomeSetor(outra.setor)}: se a mensagem for de lá, use Mover mensagem`)] : [])],
    }
    // Nome dito na triagem por quem ainda não estava identificado.
    if (c.lead && c.no_fluxo && c.pessoa.nome === SEM_NOME) Object.assign(c, { pessoa: { ...c.pessoa, ...quemSou(m.texto, c.pessoa) } })
    loja.salvarConversa(c)
    conduzir(loja, c.id)
    return c.id
  }

  // 2. Conversa nova: nasce no setor de entrada, antes de chegar a um setor.
  const cliente = m.clienteId ? banco.obter('cliente', m.clienteId) : undefined
  const id = novo('cvu')
  const nova: ConversaCrm = {
    id,
    clienteId: m.clienteId,
    cliente: cliente?.nome,
    lead: !m.clienteId,
    pessoa: { nome: m.nome ?? SEM_NOME, papel: m.papel ?? 'número desconhecido', contato: m.contato },
    setor: canal.setor_entrada_id,
    status: 'nova',
    canal: 'whatsapp',
    canal_id: canal.id,
    prazoMin: 60,
    etiquetas: m.clienteId ? [] : ['lead'],
    previa: m.texto,
    naoLidas: 1,
    janelaAberta: true,
    no_fluxo: canal.modo === 'compartilhado' ? (triagemEfetiva(canal, integranteDeAtendimento()) === 'menu' ? 'menu' : 'triagem') : null,
    itens: [{ tipo: 'dia', texto: 'hoje · WhatsApp' }, item],
  }
  loja.novaConversa(nova)
  registrar(`Mensagem de ${m.nome ?? m.contato} pelo ${canal.numero}`, 'conversa.criar', { cliente_id: m.clienteId, setor_id: canal.setor_entrada_id })
  conduzir(loja, id)
  return id
}

export const SEM_NOME = 'Número desconhecido'
/** "Marcos, da Oficina Rocha": o nome e a empresa ditos na conversa. */
function quemSou(texto: string, antes: ConversaCrm['pessoa']): Partial<ConversaCrm['pessoa']> {
  const m = texto.match(/(?:aqui [eé]|sou|me chamo|[eé])?\s*(?:o |a )?([A-ZÀ-Ý][a-zà-ÿ]+(?: [A-ZÀ-Ý][a-zà-ÿ]+)?)\s*,?\s*(?:da|do|de)\s+(?:empresa\s+)?([A-ZÀ-Ý][^.,!?]+)/)
  return m ? { nome: m[1], papel: m[2].trim() } : { nome: antes.nome }
}

/** O próximo passo da conversa que ainda não chegou a um setor (ou a leitura da que já chegou). */
function conduzir(loja: Loja, id: string) {
  const c = lerConversa(id)
  if (!c) return
  const canal = numeroDaConversa(c, lerNumeros())
  if (!canal) return
  const horario = lerHorario()
  const agora = lerMomento()

  if (!c.no_fluxo) {
    lerDepois(loja, c, canal)
    if (c.itens.filter((i) => i.tipo === 'mensagem').length === 1) responderForaDoHorario(loja, c, horario, agora)
    return
  }
  // Fora do horário: resposta fixa, sem IA, e nada de triagem até abrir (A.12).
  if (!estaAberto(horario, agora, c.setor, lerPorSetor(), lerFeriados())) {
    if (c.no_fluxo !== 'aguardando_abertura') responderForaDoHorario(loja, { ...c, no_fluxo: 'aguardando_abertura' }, horario, agora)
    return
  }
  if (c.no_fluxo === 'aguardando_abertura') return retomarTriagem(loja, c.id)

  // Por contexto: cliente com um setor só vai direto, sem triagem (A.2, "por_contexto").
  if (c.clienteId && falasDe(c).length === 1) {
    const dele = [...new Set(Object.keys(loja.fichaDe(c.clienteId)?.responsaveis ?? {}))].filter((s) => canal.setores_atendidos.includes(s as SetorIntegrante)) as SetorIntegrante[]
    if (dele.length === 1 && canal.quem_passa_pelo_menu !== 'todos') return rotear(loja, c, dele[0], { origem: 'regra', motivo: `o cliente só tem o ${nomeSetor(dele[0])} contratado` })
  }
  if (c.no_fluxo === 'menu') return conduzirFluxo(loja, c, canal)
  if (triagemEfetiva(canal, integranteDeAtendimento()) === 'manual') return // Uma pessoa repassa.
  triar(loja, c, canal)
}

function responderForaDoHorario(loja: Loja, c: ConversaCrm, h: HorarioEscritorio, agora: Date) {
  const porSetor = lerPorSetor()
  if (estaAberto(h, agora, c.setor, porSetor, lerFeriados())) return
  const texto = textoForaDoHorario(h, c.lead ? '' : chamar(c.pessoa.nome), janelaDoSetor(h, c.setor, porSetor))
  loja.salvarConversa({ ...c, status: 'nova', previa: texto, itens: [...c.itens, { tipo: 'mensagem', id: novo('fh'), de: 'auto', hora: horaAgora(), canal: 'whatsapp', texto: comIdentificacao(c, texto, { tipo: 'automatica', escritorio: nomeDoEscritorio(c) }), modelo: 'fora_de_horario', entrega: 'entregue' }] })
}

/** Quando o setor abre, contado do momento da demonstração. */
export const proximoExpediente = (setor: SetorIntegrante) => quandoAbre(lerHorario(), lerMomento(), setor, lerPorSetor(), lerFeriados())

/** Abriu o expediente: a triagem lê o que o cliente já escreveu e segue. */
export function retomarTriagem(loja: Loja, id: string) {
  const c = lerConversa(id)
  const canal = c && numeroDaConversa(c, lerNumeros())
  if (!c || !canal) return
  const triagem = triagemEfetiva(canal, integranteDeAtendimento())
  const seguinte: ConversaCrm = { ...c, no_fluxo: triagem === 'menu' ? 'menu' : 'triagem', itens: [...c.itens, marco('atendimento aberto: a triagem segue daqui')] }
  loja.salvarConversa(seguinte)
  if (triagem === 'menu') conduzirFluxo(loja, seguinte, canal)
  else if (triagem === 'integrante') triar(loja, seguinte, canal)
}

/* ---------- Triagem conversando (A.10) ---------- */

function contextoTriagem(loja: Loja, c: ConversaCrm, canal: CanalNumero): CtxTriagem {
  const resp = loja.fichaDe(c.clienteId)?.responsaveis ?? {}
  return {
    nome: c.pessoa.nome === SEM_NOME ? undefined : chamar(c.pessoa.nome),
    empresa: c.cliente ?? (c.lead && c.pessoa.nome !== SEM_NOME ? c.pessoa.papel : undefined),
    setores_atendidos: canal.setores_atendidos,
    setor_entrada: canal.setor_entrada_id,
    responsavel: (s) => resp[s],
  }
}

function triar(loja: Loja, c: ConversaCrm, canal: CanalNumero) {
  loja.digitar(c.id, NOME_TRIAGEM)
  window.setTimeout(() => {
    loja.digitar(c.id, null)
    const atual = lerConversa(c.id)
    // Alguém assumiu ou já repassou enquanto ele escrevia: a pessoa conduz.
    if (!atual || atual.no_fluxo !== 'triagem') return
    const perguntas = atual.itens.filter((i) => i.tipo === 'mensagem' && i.de === 'integrante').length
    const passo = proximoPasso(falasDe(atual), perguntas, contextoTriagem(loja, atual, canal))
    const fala: Mensagem = { tipo: 'mensagem', id: novo('mi'), de: 'integrante', autor: NOME_TRIAGEM, setor: 'gestao_atendimento', hora: horaAgora(), canal: 'whatsapp', texto: comIdentificacao(atual, passo.texto, { tipo: 'integrante', nome: NOME_TRIAGEM }), entrega: 'entregue' }
    const comFala = { ...atual, previa: passo.texto, itens: [...atual.itens, fala] }
    if (passo.acao === 'perguntar') return loja.salvarConversa(comFala)
    rotear(loja, comFala, passo.setor, {
      origem: 'integrante',
      motivo: passo.motivo,
      responsavel: passo.responsavel,
      resumo: passo.resumo,
      confianca: passo.acao === 'rotear' ? passo.confianca : undefined,
      urgente: passo.acao === 'pessoa' && passo.motivo.startsWith('assunto delicado'),
    })
  }, PENSA)
}

/* ---------- Chatbot sem IA (A.2) ---------- */

function contextoFluxo(c: ConversaCrm, canal: CanalNumero, versao: number): CtxFluxo {
  const h = lerHorario()
  const porSetor = lerPorSetor()
  return {
    nome: c.pessoa.nome === SEM_NOME ? undefined : chamar(c.pessoa.nome),
    escritorio: nomeDoEscritorio(c),
    setor_entrada: canal.setor_entrada_id,
    versao,
    foraDoHorario: (s) => (estaAberto(h, lerMomento(), s, porSetor, lerFeriados()) ? null : textoForaDoHorario(h, c.lead ? '' : chamar(c.pessoa.nome), janelaDoSetor(h, s, porSetor))),
    cnpjConhecido: (v) => banco.ler('cliente').some((x) => mesmoCnpj(x.documento, v)),
  }
}

function conduzirFluxo(loja: Loja, c: ConversaCrm, canal: CanalNumero) {
  const doNumero = lerFluxos()[canal.id] ?? fluxoGuardadoInicial
  const antes = c.execucao_fluxo as unknown as ExecucaoFluxo | undefined
  // Conversa em andamento segue na versão em que entrou; as novas pegam a publicada.
  const v = (antes && doNumero.versoes.find((x) => x.versao === antes.versao)) ?? publicada(doNumero)
  if (!v) return
  const ctx = contextoFluxo(c, canal, v.versao)
  const passo = antes ? responderFluxo(v.fluxo, antes, falasDe(c).at(-1) ?? '', ctx) : iniciarFluxo(v.fluxo, ctx)
  if (!antes) registrar(`Conversa com ${c.pessoa.nome} entrou no fluxo de atendimento (versão ${v.versao})`, 'fluxo.iniciar', { cliente_id: c.clienteId, setor_id: canal.setor_entrada_id })
  aplicarPasso(loja, c, passo)
}

function aplicarPasso(loja: Loja, c: ConversaCrm, passo: PassoFluxo) {
  const e = passo.execucao
  let atual: ConversaCrm = { ...c, execucao_fluxo: e as unknown as Record<string, unknown>, escolha_cliente: e.escolha ?? c.escolha_cliente }
  for (const t of passo.mensagens) {
    const texto = comIdentificacao(atual, t, { tipo: 'automatica', escritorio: nomeDoEscritorio(atual) })
    atual = { ...atual, previa: t.split('\n')[0], itens: [...atual.itens, { tipo: 'mensagem', id: novo('mf'), de: 'auto', hora: horaAgora(), canal: 'whatsapp', texto, modelo: 'fluxo', fluxo: true, entrega: 'entregue' }] }
  }
  if (!e.resultado) return loja.salvarConversa(atual)
  const nomes: Record<string, string> = { roteado: 'fluxo.opcao_escolher', pediu_pessoa: 'fluxo.pedir_pessoa', expirou: 'fluxo.expirar', fora_do_menu: 'conversa.rotear', fim: 'conversa.rotear' }
  registrar(`Fluxo de atendimento com ${c.pessoa.nome}: ${e.escolha ?? e.etiqueta ?? e.resultado}`, nomes[e.resultado], { cliente_id: c.clienteId, setor_id: e.setor })
  if (e.resultado === 'fim' || !e.setor) return loja.salvarConversa({ ...atual, no_fluxo: null, status: 'resolvida', prazoMin: null, prazoTexto: 'agora', itens: [...atual.itens, marco('o chatbot encerrou a conversa')] })
  rotear(loja, atual, e.setor, {
    origem: 'menu',
    motivo: e.resultado === 'roteado' ? `o cliente escolheu “${e.escolha ?? 'uma opção'}”` : e.resultado === 'pediu_pessoa' ? 'o cliente pediu uma pessoa' : e.resultado === 'expirou' ? 'o cliente não escolheu uma opção a tempo' : 'duas respostas fora do menu',
    etiqueta: e.etiqueta,
    semResponsavel: e.responsavel === 'fila',
    resumo: Object.keys(e.dados).length ? Object.entries(e.dados).map(([k, x]) => `${k === 'cnpj' ? 'CNPJ' : k === 'empresa' ? 'Empresa' : 'Funcionário'}: ${x}`).join('\n') : undefined,
  })
}

/** Passou o tempo sem resposta do cliente no chatbot: lembrete ou expiração (demonstração do relógio). */
export function passarTempoNoFluxo(loja: Loja, id: string, minutos: number) {
  const c = lerConversa(id)
  const canal = c && numeroDaConversa(c, lerNumeros())
  const antes = c?.execucao_fluxo as unknown as ExecucaoFluxo | undefined
  if (!c || !canal || !antes || c.no_fluxo !== 'menu') return
  const v = publicada(lerFluxos()[canal.id] ?? fluxoGuardadoInicial)
  if (v) aplicarPasso(loja, c, passarTempo(antes, minutos, v.fluxo, contextoFluxo(c, canal, v.versao)))
}

/* ---------- Rotear: a conversa chega ao setor (A.3) ---------- */

export interface OpcoesRotear {
  origem: NonNullable<ConversaCrm['origem_roteamento']>
  motivo: string
  responsavel?: string
  semResponsavel?: boolean
  etiqueta?: string
  resumo?: string
  confianca?: number
  urgente?: boolean
  quem?: string
}

const agente: Record<NonNullable<ConversaCrm['origem_roteamento']>, string> = { integrante: NOME_TRIAGEM, menu: 'Chatbot', regra: 'Regra do número', pessoa: '' }

/** `conversa.rotear`: a conversa que estava em triagem passa a ser do setor, com quem cuida do cliente lá. */
export function rotear(loja: Loja, c: ConversaCrm, setor: SetorIntegrante, op: OpcoesRotear) {
  const responsavel = op.semResponsavel ? undefined : (op.responsavel ?? loja.fichaDe(c.clienteId)?.responsaveis[setor])
  const quem = op.origem === 'pessoa' ? (op.quem ?? 'Uma pessoa') : agente[op.origem]
  const etiquetas = [...new Set([...c.etiquetas, ...(op.etiqueta ? [op.etiqueta] : []), ...(op.urgente ? ['urgente'] : [])])]
  const destino = `${nomeSetor(setor)}${responsavel ? `, com ${responsavel}` : ', sem responsável ainda'}`
  loja.salvarConversa({
    ...c,
    setor,
    responsavel,
    status: 'nova',
    prazoMin: op.urgente ? 30 : 60,
    etiquetas,
    no_fluxo: null,
    origem_roteamento: op.origem,
    motivo_roteamento: op.motivo,
    roteada_em: agoraCrm(),
    resumo: op.resumo ? op.resumo.split('\n').slice(1).join(' ') || c.resumo : c.resumo,
    itens: [...c.itens, marco(`${quem} repassou para ${destino} · ${op.motivo}`), ...(op.resumo ? [{ tipo: 'nota' as const, id: novo('rs'), autor: quem, hora: horaAgora(), texto: op.resumo }] : [])],
  })
  registrar(`${quem} repassou a conversa com ${c.pessoa.nome} para ${destino}: ${op.motivo}`, 'conversa.rotear', { cliente_id: c.clienteId, setor_id: setor })
  const para = [idDaPessoa(responsavel)].filter((x): x is string => !!x)
  loja.avisar({ para: para.length ? para : quemAtende(setor), titulo: `${c.cliente ?? c.pessoa.nome} fala com ${nomeSetor(setor)}`, detalhe: op.motivo, tipo: 'conversa', destino: { modulo: 'crm', aba: 'conversas', conversa: c.id }, setor })
}

/** Quem atende o setor (para o aviso de conversa sem responsável). */
function quemAtende(setor: SetorIntegrante) {
  const v = banco.ler('vinculo_setor').filter((x) => x.setor_id === setor)
  return banco
    .ler('usuario')
    .filter((u) => u.situacao === 'ativo' && v.some((x) => x.usuario_id === u.id))
    .map((u) => u.id)
}

/** Já no setor: percebe assunto de outro setor (cartão) e pergunta que tem resposta pronta (envio por categoria). */
function lerDepois(loja: Loja, c: ConversaCrm, canal: CanalNumero) {
  if (!integranteDeAtendimento() || c.status === 'resolvida') return
  const falas = falasDe(c)
  const outro = canal.modo === 'compartilhado' ? pareceDeOutroSetor(falas.slice(-1), c.setor, canal.setores_atendidos) : null
  if (outro && c.sugestao_integrante?.setor !== outro.setor) {
    const cuida = loja.fichaDe(c.clienteId)?.responsaveis[outro.setor]
    window.setTimeout(() => {
      const atual = lerConversa(c.id)
      if (!atual || atual.setor === outro.setor || atual.transferidaPara) return
      loja.salvarConversa({
        ...atual,
        sugestao_integrante: outro,
        itens: [
          ...atual.itens,
          { tipo: 'cartao', id: novo('trf-'), hora: horaAgora(), setor: 'gestao_atendimento', titulo: `Parece ser do ${nomeSetor(outro.setor)}. Transferir?`, detalhe: `O cliente falou de ${outro.assunto}. ${cuida ? `${cuida} cuida dele no ${nomeSetor(outro.setor)}.` : `Ainda não há quem cuide dele no ${nomeSetor(outro.setor)}.`} O cliente recebe: “${avisoDeTransferencia(outro.setor, { manter_numero: true })}”`, acoes: [`Transferir para ${nomeSetor(outro.setor)}`, 'Continua aqui'], transferir_para: outro.setor },
        ],
      })
    }, PENSA)
    return
  }
  const pergunta = falas.at(-1) ?? ''
  if (!c.clienteId) return
  const pedido = pedidoPronto(pergunta)
  if (pedido) window.setTimeout(() => prepararEnvio(loja, { ...pedido, clienteId: c.clienteId!, conversaId: c.id }), PENSA)
}

/**
 * A pergunta que já tem resposta no sistema. O que depende de dado do cliente vem
 * antes: "quando vence o DAS?" é data de vencimento, nunca pergunta frequente.
 */
export function pedidoPronto(pergunta: string): Pick<PedidoEnvio, 'categoria' | 'dados'> | null {
  if (/(manda|envia|reenvia|segunda via|2[ªa] via).{0,40}(guia|\bdas\b|\biss\b|fgts|darf)|(guia|\bdas\b).{0,20}de novo/i.test(pergunta)) return { categoria: 'resposta_guia' }
  const documento = /(manda|envia|reenvia|segunda via|2[ªa] via).{0,40}(contrato social|cart[ãa]o (do )?cnpj|balan[çc]o|alvar[áa])/i.exec(pergunta)?.[2]
  if (documento) return { categoria: 'resposta_guia', dados: { guia: undefined, competencia: undefined, vencimento: undefined, documento: documento.charAt(0).toUpperCase() + documento.slice(1).toLowerCase().replace('cnpj', 'CNPJ') } }
  if (/(até )?quando (vence|pago)|vence (que|em que) dia/i.test(pergunta)) return { categoria: 'resposta_prazo' }
  if (/(chegou|recebe(ram|u)).{0,40}(extrato|documento|nota|mandei)/i.test(pergunta)) return { categoria: 'resposta_documento' }
  const frequente = acharPergunta(pergunta, lerPerguntas())
  return frequente ? { categoria: 'resposta_factual', dados: { pergunta: frequente.id } } : null
}

/* ---------- Transferir de setor sem trocar de número (A.6) ---------- */

export interface OpcoesTransferir {
  quem: string
  /** `conversa.transferir.manter_numero`: verdadeiro é o padrão. */
  manter_numero?: boolean
  avisar?: boolean
  motivo?: string
}

/** O que o cliente recebe ao transferir. */
export function avisoDeTransferencia(setor: SetorIntegrante, op: { manter_numero: boolean; numeroDoSetor?: string }) {
  return op.manter_numero || !op.numeroDoSetor ? `Seu assunto passou ao ${nomeSetor(setor)}; continue por aqui.` : `Seu assunto passou ao ${nomeSetor(setor)}: fale por ${op.numeroDoSetor}.`
}

/**
 * `conversa.transferir`: a origem fica resolvida, só para leitura, e o destino
 * abre uma conversa ligada a ela, com o histórico à vista. Nenhuma mensagem se
 * apaga nem se repete. Antes de chegar a um setor, repassar é só rotear.
 */
export function transferir(loja: Loja, c: ConversaCrm, setor: SetorIntegrante, op: OpcoesTransferir): string {
  if (c.no_fluxo) {
    const t = op.avisar ? avisoDeTransferencia(setor, { manter_numero: true }) : null
    const comAviso: ConversaCrm = t ? { ...c, itens: [...c.itens, { tipo: 'mensagem', id: novo('tr'), de: 'auto', hora: horaAgora(), canal: c.canal, texto: comIdentificacao(c, t, { tipo: 'automatica', escritorio: nomeDoEscritorio(c) }), modelo: 'transferencia', entrega: 'entregue' }] } : c
    rotear(loja, comAviso, setor, { origem: 'pessoa', motivo: op.motivo?.trim() || 'decisão de quem estava na triagem', quem: op.quem })
    return c.id
  }
  const numeros = lerNumeros()
  const atual = numeroDaConversa(c, numeros)
  const proprio = numeroProprioDe(setor, numeros)
  const manter = op.manter_numero ?? true
  const responsavel = loja.fichaDe(c.clienteId)?.responsaveis[setor]
  const id = novo('cvt')
  const destino = `${nomeSetor(setor)}${responsavel ? `, com ${responsavel}` : ''}`
  const motivo = op.motivo?.trim()
  const aviso = op.avisar ? avisoDeTransferencia(setor, { manter_numero: manter, numeroDoSetor: proprio?.numero }) : null
  const ultima = [...c.itens].reverse().find((i): i is Mensagem => i.tipo === 'mensagem' && i.de === 'cliente')
  loja.novaConversa({
    id,
    clienteId: c.clienteId,
    cliente: c.cliente,
    lead: c.lead,
    pessoa: c.pessoa,
    setor,
    responsavel,
    status: 'nova',
    canal: c.canal,
    canal_id: c.canal === 'whatsapp' ? (manter ? atual?.id : proprio?.id) : undefined,
    prazoMin: 60,
    etiquetas: c.etiquetas,
    previa: ultima?.texto ?? c.previa,
    naoLidas: 1,
    resumo: c.resumo,
    janelaAberta: manter ? c.janelaAberta : false,
    origem_roteamento: 'pessoa',
    motivo_roteamento: motivo || undefined,
    roteada_em: agoraCrm(),
    conversa_anterior_id: c.id,
    itens: [marco(`${op.quem} transferiu do ${nomeSetor(c.setor)}${motivo ? ` · ${motivo}` : ''}`)],
  })
  loja.salvarConversa({
    ...c,
    status: 'resolvida',
    prazoMin: null,
    naoLidas: 0,
    transferidaPara: destino,
    transferida_conversa_id: id,
    itens: [
      ...c.itens,
      ...(aviso ? [{ tipo: 'mensagem' as const, id: novo('tr'), de: 'auto' as const, hora: horaAgora(), canal: c.canal, texto: comIdentificacao(c, aviso, { tipo: 'automatica', escritorio: nomeDoEscritorio(c) }), modelo: 'transferencia', entrega: 'entregue' as const }] : []),
      marco(`transferida para ${destino}, por ${op.quem}${aviso ? '' : ' · o cliente não foi avisado'}`),
    ],
  })
  registrar(`${op.quem} transferiu a conversa com ${c.pessoa.nome} do ${nomeSetor(c.setor)} para ${destino}`, 'conversa.transferir', { cliente_id: c.clienteId, setor_id: setor })
  const para = idDaPessoa(responsavel)
  loja.avisar({ para: para ? [para] : quemAtende(setor), titulo: `${c.cliente ?? c.pessoa.nome} passou para ${nomeSetor(setor)}`, detalhe: motivo || `Transferida por ${op.quem}, com o histórico.`, tipo: 'conversa', destino: { modulo: 'crm', aba: 'conversas', conversa: id }, setor })
  return id
}

/* ---------- Envio ao cliente por categoria (A.11) ---------- */

const ddmmaaaa = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Quem decide o cartão: quem atende a conversa; sem atendente, quem aprova no setor; e o Administrador. */
function quemAprova(setor: SetorIntegrante, responsavel?: string) {
  const dono = idDaPessoa(responsavel)
  return [...(dono ? [dono] : []), `gestor:${setor}`, 'administrador']
}

export interface PedidoEnvio {
  categoria: string
  clienteId: string
  conversaId?: string
  dados?: Partial<ArgumentosEnvio>
  /** Quando o evento acontece; sem isto, agora (o momento da demonstração). */
  quando?: Date
}

/** Um evento pede para falar com o cliente: cartão, envio direto ou nada, conforme a categoria. Devolve o que fez. */
export function prepararEnvio(loja: Loja, p: PedidoEnvio): { modo: 'cartao' | 'automatico' | 'desligado'; conversa?: string; cartao?: string; sair_em?: string } {
  const cat = categoriasEnvio.find((c) => c.id === p.categoria)
  if (!cat) throw new Error(`Categoria de envio desconhecida: ${p.categoria}`)
  const cfg = guardado<ConfigEnvio>(CHAVE_ENVIO, envioInicial)
  let modo = modoDe(cfg, cat.id)
  const cliente = banco.obter('cliente', p.clienteId)
  if (modo === 'desligado') {
    registrar(`${cat.nome}: envio desligado, nada foi ao cliente ${cliente?.nome ?? ''}`.trim(), 'mensagem.enviar_modelo', { cliente_id: p.clienteId, setor_id: cat.setor })
    return { modo }
  }
  // O automático vale só para os clientes-piloto; os outros seguem no cartão (D-31).
  if (modo === 'automatico' && !lerCfg().pilotos.includes(p.clienteId)) modo = 'cartao'

  const conversa = (p.conversaId && lerConversa(p.conversaId)) || conversaDoSetor(loja, p.clienteId, cat.setor)
  // Remetente que ninguém confirmou: nada sai sozinho; fica o cartão, travado até a confirmação.
  if (semConfirmacao(conversa)) modo = 'cartao'
  const venc = hojeCrm()
  venc.setDate(venc.getDate() + 5)
  const mes = new Date(venc.getFullYear(), venc.getMonth() - 1, 1)
  const args: ArgumentosEnvio = {
    tipo: 'enviar_modelo',
    categoria: cat.id,
    conversa_id: conversa.id,
    cliente_id: p.clienteId,
    nome: chamar(conversa.pessoa.nome),
    guia: 'DAS',
    competencia: `${String(mes.getMonth() + 1).padStart(2, '0')}/${mes.getFullYear()}`,
    ...(cat.id === 'guia_emitida' ? { valor: 1284.1 } : {}),
    ...(/\{vencimento\}/.test(cat.modelo) ? { vencimento: ddmmaaaa(venc) } : {}),
    ...(/\{documento\}/.test(cat.modelo) ? { documento: 'o extrato do banco' } : {}),
    ...(/\{servico\}/.test(cat.modelo) ? { servico: 'Alteração contratual' } : {}),
    ...(/\{funcionario\}/.test(cat.modelo) ? { funcionario: 'Carla Dias' } : {}),
    canal: conversa.canal,
    ...p.dados,
  }
  const setor = conversa.setor
  if (modo === 'automatico') {
    // O que ninguém escreveu nem aprovou não acorda o cliente. Resposta sai a qualquer hora: ele acabou de escrever.
    const quando = p.quando ?? lerMomento()
    const sair_em = (cat.grupo === 'aviso' && saidaDoAviso(quando)?.toISOString()) || undefined
    if (sair_em) porNaFila(loja, args, setor, quando, sair_em)
    else enviarAoCliente(loja, args, setor)
    return { modo, conversa: conversa.id, sair_em }
  }

  const id = novo(`s05b-${cat.id.replace(/_/g, '-')}-`)
  const exibidos = argumentosDoEnvio(args)
  const resumo = `Enviar a ${conversa.pessoa.nome}: ${cat.nome.toLowerCase()}`
  comoAtor({ ...contextoSistema, ator: { tipo: 'sistema', nome: `integrante ${nomeSetor(setor)}` } }, () =>
    repos.cartoes.criar(
      { id, ferramenta: 'mensagem.enviar_modelo', argumentos: args as unknown as Record<string, unknown>, resumo_humano: resumo, pedido_por_tipo: 'integrante', pedido_por_id: nomeSetor(setor), pode_aprovar: quemAprova(setor, conversa.responsavel), status: 'pendente', expira_em: null, extras: { acao: 'enviar_modelo', setor, integrante: nomeSetor(setor), cliente_id: p.clienteId, conversa_id: conversa.id, expira: 'expira em 2 dias', argumentos_exibidos: argumentosParaGuardar(exibidos) } },
      { texto: `integrante ${nomeSetor(setor)} deixou um cartão: ${resumo}` },
    ),
  )
  const atual = lerConversa(conversa.id) ?? conversa
  loja.salvarConversa({ ...atual, itens: [...atual.itens, { tipo: 'cartao', id: novo('env'), hora: horaAgora(), setor, titulo: resumo, detalhe: textoDoEnvio(args), acoes: ['Aprovar', 'Recusar'], aprovacao: id }] })
  return { modo, conversa: conversa.id, cartao: id }
}

/** A conversa do cliente no setor: a que está aberta; senão, abre uma pelo contato que recebe o assunto. */
function conversaDoSetor(loja: Loja, clienteId: string, setor: SetorIntegrante): ConversaCrm {
  const abertas = todas().filter((c) => c.clienteId === clienteId && c.setor === setor && !c.transferidaPara)
  const aberta = abertas.find((c) => c.status !== 'resolvida') ?? abertas[0]
  if (aberta) return aberta
  const ficha = loja.fichaDe(clienteId)
  const contato = ficha?.contatos.find((x) => x.assuntos.includes(setor === 'dp' ? 'folha' : setor === 'societario' ? 'societario' : 'guias')) ?? ficha?.contatos[0]
  const c: ConversaCrm = {
    id: novo('cve'),
    clienteId,
    cliente: banco.obter('cliente', clienteId)?.nome,
    pessoa: { nome: contato?.nome ?? 'Contato', papel: contato?.papel ?? 'contato', contato: contato?.whatsapp ?? contato?.email ?? 'app' },
    setor,
    responsavel: ficha?.responsaveis[setor],
    status: 'aguardando_cliente',
    canal: contato?.whatsapp ? 'whatsapp' : contato?.email ? 'email' : 'app',
    prazoMin: null,
    prazoTexto: 'aguardando cliente',
    etiquetas: [],
    previa: '',
    janelaAberta: true,
    itens: [{ tipo: 'dia', texto: 'hoje' }],
  }
  loja.novaConversa(c)
  return c
}

/** O texto como sai na conversa: a mensagem da categoria, com o nome de quem fala quando o número pede. */
const textoQueSai = (c: ConversaCrm, a: ArgumentosEnvio, setor: SetorIntegrante) => comIdentificacao(c, textoDoEnvio(a), { tipo: 'integrante', nome: nomeSetor(setor) })

/**
 * O que o cliente recebe se este cartão for aprovado, com os valores que estão
 * nele agora. Vale na conversa e na central; `falta` é o que impede aprovar.
 */
export function aoClienteDoCartao(linha: Pick<CartaoAprovacao, 'ferramenta' | 'argumentos' | 'extras'>): AoCliente | undefined {
  if (linha.ferramenta !== 'mensagem.enviar_modelo') return undefined
  const a = linha.argumentos as unknown as ArgumentosEnvio
  const c = lerConversa(a.conversa_id)
  if (!c) return undefined
  const setor = String(linha.extras?.setor ?? 'gestao_atendimento') as SetorIntegrante
  const anexo = anexoDoEnvio(a)
  const semTexto = !textoDoEnvio(a)
  return {
    para: [c.pessoa.nome, c.cliente].filter(Boolean).join(', '),
    canal: a.canal,
    endereco: c.pessoa.contato === 'app' ? undefined : c.pessoa.contato,
    texto: semTexto ? '' : textoQueSai(c, a, setor),
    anexos: anexo ? [{ nome: anexo, tipo: a.guia ? 'guia' : 'documento', competencia: a.guia ? a.competencia : undefined }] : undefined,
    falta: semConfirmacao(c) ? 'confirmar o remetente' : semTexto ? 'aprovar a resposta na base de perguntas' : undefined,
  }
}

/** `mensagem.enviar_modelo`: a mensagem sai na conversa, com o nome do integrante e o anexo. */
export function enviarAoCliente(loja: Loja, a: ArgumentosEnvio, setor: SetorIntegrante, aprovadoPor?: string): boolean {
  const c = lerConversa(a.conversa_id)
  if (!c) throw new Error('A conversa deste envio não existe mais.')
  const nome = nomeSetor(setor)
  const anexo = anexoDoEnvio(a)
  const texto = textoDoEnvio(a)
  const cat = categoriasEnvio.find((x) => x.id === a.categoria)
  const numero = numeroDaConversa({ ...c, canal: a.canal }, lerNumeros())
  // Número caído: não finge que saiu. Fica na conversa como falha, com o porquê, e a pessoa reenvia.
  if (numero && !numeroNoAr(numero)) {
    loja.salvarConversa({ ...c, itens: [...c.itens, { tipo: 'mensagem', id: novo('en'), de: 'integrante', autor: nome, setor, hora: horaAgora(), canal: a.canal, texto, entrega: 'falhou', modelo: a.categoria, ...(anexo ? { anexos: [{ nome: anexo, tipo: 'guia' }] } : {}) }, marco(`não saiu: o ${numero.numero} está fora do ar`)] })
    registrar(`O envio a ${c.pessoa.nome} não saiu: o ${numero.numero} está fora do ar`, 'mensagem.enviar_modelo', { cliente_id: a.cliente_id, setor_id: setor })
    return false
  }
  loja.salvarConversa({
    ...c,
    previa: texto,
    itens: [...c.itens, { tipo: 'mensagem', id: novo('en'), de: 'integrante', autor: nome, setor, hora: horaAgora(), canal: a.canal, texto: textoQueSai(c, a, setor), entrega: 'enviada', modelo: a.categoria, ...(anexo ? { anexos: [{ nome: anexo, tipo: 'guia' }] } : {}) }],
  })
  registrar(aprovadoPor ? `${aprovadoPor} aprovou e o integrante ${nome} enviou a ${c.pessoa.nome}: ${cat?.nome.toLowerCase()}` : `Integrante ${nome} enviou a ${c.pessoa.nome}, no automático: ${cat?.nome.toLowerCase()}`, 'mensagem.enviar_modelo', { cliente_id: a.cliente_id, setor_id: setor })
  return true
}

const hhmm = (d: Date) => d.toTimeString().slice(0, 5)

/** Aviso automático fora das 8h às 20h: aparece na conversa já, com a hora em que sai. */
function porNaFila(loja: Loja, a: ArgumentosEnvio, setor: SetorIntegrante, quando: Date, sair_em: string) {
  const c = lerConversa(a.conversa_id)
  if (!c) throw new Error('A conversa deste envio não existe mais.')
  const nome = nomeSetor(setor)
  const texto = textoDoEnvio(a)
  const anexo = anexoDoEnvio(a)
  loja.salvarConversa({ ...c, previa: texto, itens: [...c.itens, { tipo: 'mensagem', id: novo('en'), de: 'integrante', autor: nome, setor, hora: hhmm(quando), canal: a.canal, texto: comIdentificacao(c, texto, { tipo: 'integrante', nome }), na_fila: { sair_em }, modelo: a.categoria, ...(anexo ? { anexos: [{ nome: anexo, tipo: 'guia' }] } : {}) }] })
  registrar(`Integrante ${nome} deixou na fila um aviso a ${c.pessoa.nome}: fora das 8h às 20h`, 'mensagem.enviar_modelo', { cliente_id: a.cliente_id, setor_id: setor })
}

/** O próximo aviso da fila, para o relógio da demonstração saber até onde ir. */
export const proximaSaida = () =>
  todas()
    .flatMap((c) => c.itens.flatMap((i) => (i.tipo === 'mensagem' && i.na_fila ? [i.na_fila.sair_em] : [])))
    .sort()[0]

/** O relógio andou: sai o que já podia sair. Devolve as conversas em que algo saiu. */
export function soltarFila(loja: Loja, agora: Date): string[] {
  const numeros = lerNumeros()
  const pronto = (i: ItemConversa): i is Mensagem => i.tipo === 'mensagem' && !!i.na_fila && new Date(i.na_fila.sair_em) <= agora
  return todas().flatMap((c) => {
    if (!c.itens.some(pronto)) return []
    const saiu = (m: Mensagem): Mensagem => {
      const numero = numeroDaConversa({ ...c, canal: m.canal }, numeros)
      return { ...m, hora: hhmm(new Date(m.na_fila!.sair_em)), na_fila: undefined, entrega: numero && !numeroNoAr(numero) ? 'falhou' : 'enviada' }
    }
    loja.salvarConversa({ ...c, itens: c.itens.map((i) => (pronto(i) ? saiu(i) : i)) })
    registrar(`Saiu da fila o aviso a ${c.pessoa.nome}`, 'mensagem.enviar_modelo', { cliente_id: c.clienteId, setor_id: c.setor })
    return [c.id]
  })
}

/** Aprovar um envio a quem ainda não foi confirmado, ou com resposta que voltou a rascunho, não passa, de onde quer que se aprove. Devolve se travou. */
export function envioTravado(loja: Loja, cartao: string, decisao: string): boolean {
  if (!cartao.startsWith('s05b-') || decisao === 'recusar') return false
  const a = repos.cartoes.obter(cartao)?.argumentos as unknown as ArgumentosEnvio | undefined
  if (a?.categoria === 'resposta_factual' && !textoDoEnvio(a)) {
    loja.toastErro('Não saiu: a resposta voltou a rascunho. Aprove na base de perguntas ou recuse o envio.')
    return true
  }
  const c = a && lerConversa(a.conversa_id)
  if (!c || !semConfirmacao(c)) return false
  loja.toastErro('Não saiu: confirme o remetente na conversa antes de aprovar.')
  return true
}

/** Efeito dos cartões do CRM (`s05b-…`), decididos na conversa, na central, no sino ou na Visão geral. */
export function efeitoCartaoCrm(loja: Loja, cartao: string, decisao: string, quem: string) {
  const linha = repos.cartoes.obter(cartao)
  if (!linha) return
  const a = linha.argumentos as unknown as ArgumentosEnvio
  const setor = String(linha.extras?.setor ?? 'gestao_atendimento') as SetorIntegrante
  const c = lerConversa(a.conversa_id)
  if (c) loja.salvarConversa({ ...c, itens: c.itens.map((i) => (i.tipo === 'cartao' && i.aprovacao === cartao ? { ...i, decidido: decisao === 'recusar' ? 'Recusado' : 'Aprovado' } : i)) })
  if (decisao === 'recusar') {
    registrar(`${quem} recusou o envio: ${linha.resumo_humano}`, 'mensagem.enviar_modelo', { cliente_id: a.cliente_id, setor_id: setor })
    return
  }
  if (!enviarAoCliente(loja, a, setor, quem)) return loja.toastErro('Aprovado, mas não saiu: o número está fora do ar. Reconecte em CRM › Números e reenvie pela conversa.')
  loja.toast(`Enviado a ${a.nome}.`, { modulo: 'crm', aba: 'conversas', conversa: a.conversa_id }, 'Ver a conversa')
}

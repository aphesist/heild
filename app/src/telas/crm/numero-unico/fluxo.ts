import { formatarCnpj, localizarCnpjs } from '@/nucleo/cnpj'
import { rotuloSetor } from '@/dados/crm'
import type { SetorIntegrante } from '@/theme/tipos'
import { preencher } from './horario'
import { plural } from '@/lib/plural'

/**
 * Fluxo de atendimento do número compartilhado (04, A.2): o chatbot do mercado,
 * SEM IA, reserva do escritório que não tem integrantes. Tudo aqui é código
 * puro: os blocos, a conferência antes de publicar e o motor que percorre o
 * fluxo (o mesmo no teste da tela e na conversa de verdade).
 *
 * Os blocos ficam numa lista e apontam uns para os outros pelo id: assim um
 * laço ou um beco sem saída aparecem na conferência, em vez de travar o cliente.
 */
export type DadoColetado = 'cnpj' | 'empresa' | 'funcionario'

export interface OpcaoFluxo {
  id: string
  rotulo: string
  /** Palavras que valem como a opção ("fiscal", "imposto", "guia"). */
  palavras: string[]
  destino: string | null
}

export type BlocoFluxo =
  | { id: string; tipo: 'mensagem'; texto: string; seguinte: string | null }
  | { id: string; tipo: 'menu'; texto: string; opcoes: OpcaoFluxo[] }
  | { id: string; tipo: 'coletar'; texto: string; dado: DadoColetado; seguinte: string | null }
  | { id: string; tipo: 'horario'; setor: SetorIntegrante; seguinte: string | null }
  | { id: string; tipo: 'rotear'; setor: SetorIntegrante; etiqueta?: string; responsavel: 'carteira' | 'fila' }
  | { id: string; tipo: 'fim'; texto: string }

export type TipoBloco = BlocoFluxo['tipo']

export interface FluxoAtendimento {
  inicio: string | null
  blocos: BlocoFluxo[]
  /** Minutos sem resposta até o lembrete e até fechar. */
  tempos: { lembrete: number; expiracao: number }
  /** Texto de "Falar com uma pessoa". */
  texto_pessoa: string
}

export interface VersaoFluxo {
  versao: number
  fluxo: FluxoAtendimento
  publicado_por: string
  publicado_em: string
}

/** Fluxo guardado de um número: a versão publicada, as anteriores e o rascunho em edição. */
export interface FluxoGuardado {
  versoes: VersaoFluxo[]
  rascunho: FluxoAtendimento | null
}

/** Destino fixo: o setor de entrada, com a etiqueta `pediu_pessoa`. */
export const DESTINO_PESSOA = 'pessoa'
export const MAX_OPCOES = 10
export const MAX_NIVEIS = 3
export const MAX_AUTOMATICAS = 3
export const PALAVRAS_PESSOA = ['atendente', 'pessoa', 'humano']
export const PALAVRAS_VOLTAR = ['0', 'menu']
export const TEXTO_NAO_ENTENDI = 'Não entendi; responda com o número da opção.'
export const TEXTO_LEMBRETE = 'Ainda está aí? Responda com o número da opção.'

export const rotuloBloco: Record<TipoBloco, string> = { mensagem: 'Mensagem', menu: 'Menu', coletar: 'Pergunta', horario: 'Horário', rotear: 'Setor', fim: 'Encerrar' }
export const rotuloDado: Record<DadoColetado, string> = { cnpj: 'CNPJ', empresa: 'nome da empresa', funcionario: 'nome do funcionário' }

/* ---------- O fluxo que vem pronto ---------- */

const rota = (setor: SetorIntegrante): BlocoFluxo => ({ id: `r-${setor}`, tipo: 'rotear', setor, responsavel: 'carteira' })

export const fluxoDePartida: FluxoAtendimento = {
  inicio: 'menu-1',
  tempos: { lembrete: 10, expiracao: 30 },
  texto_pessoa: 'Certo! Uma pessoa da equipe já vai falar com você por aqui.',
  blocos: [
    {
      id: 'menu-1',
      tipo: 'menu',
      texto: 'Olá, {nome}! Aqui é o atendimento do {escritório}. Sobre o que você quer falar?',
      opcoes: [
        { id: 'o1', rotulo: 'Impostos, guias e notas', palavras: ['fiscal', 'imposto', 'guia', 'nota'], destino: 'r-fiscal' },
        { id: 'o2', rotulo: 'Funcionários, folha e férias', palavras: ['dp', 'folha', 'férias', 'funcionário'], destino: 'r-dp' },
        { id: 'o3', rotulo: 'Contabilidade, balanço e documentos do mês', palavras: ['contábil', 'balanço', 'extrato'], destino: 'r-contabil' },
        { id: 'o4', rotulo: 'Abertura, alteração ou encerramento da empresa', palavras: ['societário', 'contrato social', 'abrir empresa'], destino: 'r-societario' },
        { id: 'o5', rotulo: 'Financeiro, boletos e outros assuntos', palavras: ['financeiro', 'boleto', 'honorário', 'outro'], destino: 'r-gestao_atendimento' },
      ],
    },
    rota('fiscal'),
    rota('dp'),
    rota('contabil'),
    rota('societario'),
    rota('gestao_atendimento'),
  ],
}

export const fluxoGuardadoInicial: FluxoGuardado = {
  versoes: [{ versao: 1, fluxo: fluxoDePartida, publicado_por: 'Heild (fluxo de partida)', publicado_em: '2026-11-02T09:15:00-03:00' }],
  rascunho: null,
}

export const publicada = (g: FluxoGuardado) => g.versoes.at(-1)
export const emEdicao = (g: FluxoGuardado) => g.rascunho ?? publicada(g)?.fluxo ?? fluxoDePartida
export const blocoDe = (f: FluxoAtendimento, id: string | null | undefined) => (id ? f.blocos.find((b) => b.id === id) : undefined)

/* ---------- Edição (tudo devolve um fluxo novo) ---------- */

let contador = 0
export const idNovo = (p: string) => `${p}-${Date.now().toString(36)}${(contador++).toString(36)}`

export function trocarBloco(f: FluxoAtendimento, id: string, patch: Partial<BlocoFluxo>): FluxoAtendimento {
  return { ...f, blocos: f.blocos.map((b) => (b.id === id ? ({ ...b, ...patch } as BlocoFluxo) : b)) }
}

/** Tira do fluxo os blocos que ninguém alcança (sobram quando um destino muda). */
export function semSoltos(f: FluxoAtendimento): FluxoAtendimento {
  const vivos = alcancados(f)
  return { ...f, blocos: f.blocos.filter((b) => vivos.has(b.id)) }
}

const saidasDe = (b: BlocoFluxo): (string | null)[] => (b.tipo === 'menu' ? b.opcoes.map((o) => o.destino) : 'seguinte' in b ? [b.seguinte] : [])

function alcancados(f: FluxoAtendimento) {
  const vistos = new Set<string>()
  const fila = [f.inicio]
  while (fila.length) {
    const b = blocoDe(f, fila.pop())
    if (!b || vistos.has(b.id)) continue
    vistos.add(b.id)
    fila.push(...saidasDe(b))
  }
  return vistos
}

/** O que a pessoa pode escolher como destino: um setor, a pessoa, um bloco que já existe ou um novo. */
export type EscolhaDestino = `setor:${string}` | `bloco:${string}` | `novo:${TipoBloco}` | typeof DESTINO_PESSOA

/** Liga uma saída (opção de menu ou "seguinte") ao destino escolhido, criando o bloco quando é novo. */
export function ligar(f: FluxoAtendimento, de: { bloco: string; opcao?: string } | 'inicio', escolha: EscolhaDestino): FluxoAtendimento {
  let destino: string
  let blocos = f.blocos
  if (escolha === DESTINO_PESSOA) destino = DESTINO_PESSOA
  else if (escolha.startsWith('bloco:')) destino = escolha.slice(6)
  else if (escolha.startsWith('setor:')) {
    const setor = escolha.slice(6) as SetorIntegrante
    const b: BlocoFluxo = { id: idNovo('r'), tipo: 'rotear', setor, responsavel: 'carteira' }
    blocos = [...blocos, b]
    destino = b.id
  } else {
    const b = blocoNovo(escolha.slice(5) as TipoBloco)
    blocos = [...blocos, b]
    destino = b.id
  }
  const base = { ...f, blocos }
  if (de === 'inicio') return semSoltos({ ...base, inicio: destino })
  const origem = blocoDe(f, de.bloco)
  if (!origem) return f
  const patch = origem.tipo === 'menu' ? { opcoes: origem.opcoes.map((o) => (o.id === de.opcao ? { ...o, destino } : o)) } : { seguinte: destino }
  return semSoltos(trocarBloco(base, origem.id, patch as Partial<BlocoFluxo>))
}

export function blocoNovo(tipo: TipoBloco): BlocoFluxo {
  const id = idNovo(tipo)
  switch (tipo) {
    case 'menu':
      return { id, tipo, texto: 'Sobre qual destes assuntos?', opcoes: [{ id: idNovo('o'), rotulo: 'Primeira opção', palavras: [], destino: null }] }
    case 'mensagem':
      return { id, tipo, texto: 'Escreva a mensagem', seguinte: null }
    case 'coletar':
      return { id, tipo, texto: 'Qual é o CNPJ da empresa?', dado: 'cnpj', seguinte: null }
    case 'horario':
      return { id, tipo, setor: 'gestao_atendimento', seguinte: null }
    case 'rotear':
      return { id, tipo, setor: 'gestao_atendimento', responsavel: 'carteira' }
    case 'fim':
      return { id, tipo, texto: 'Obrigado pelo contato! Se precisar, é só escrever.' }
  }
}

/* ---------- Conferência antes de publicar ---------- */

export interface ProblemaFluxo {
  /** `erro` não deixa publicar; `aviso` deixa. */
  gravidade: 'erro' | 'aviso'
  tipo: 'sem_inicio' | 'sem_texto' | 'sem_opcao' | 'opcoes_demais' | 'sem_rotulo' | 'sem_destino' | 'laco' | 'beco' | 'niveis' | 'automaticas' | 'palavra_repetida' | 'palavra_reservada' | 'setor_fora' | 'horario_desligado'
  bloco?: string
  opcao?: string
  texto: string
}

const semAcento = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
const curto = (t: string, n = 36) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t)

/** Como a pessoa reconhece o bloco nas mensagens de erro. */
export function nomeDoBloco(b: BlocoFluxo): string {
  if (b.tipo === 'rotear') return rotuloSetor[b.setor] ?? b.setor
  if (b.tipo === 'horario') return `Horário (${rotuloSetor[b.setor] ?? b.setor})`
  return `${rotuloBloco[b.tipo]} “${curto(b.texto || 'sem texto')}”`
}

/** Confere o fluxo inteiro: cada caminho precisa terminar num setor, numa pessoa ou num encerramento. */
export function conferirFluxo(f: FluxoAtendimento, op: { setores?: SetorIntegrante[]; horarioLigado?: boolean } = {}): ProblemaFluxo[] {
  const p: ProblemaFluxo[] = []
  const inicio = blocoDe(f, f.inicio)
  if (!inicio) return [{ gravidade: 'erro', tipo: 'sem_inicio', texto: 'O fluxo não tem começo: escolha o primeiro bloco.' }]
  const vivos = alcancados(f)
  for (const b of f.blocos) {
    if (!vivos.has(b.id)) continue
    if ('texto' in b && !b.texto.trim()) p.push({ gravidade: 'erro', tipo: 'sem_texto', bloco: b.id, texto: `${rotuloBloco[b.tipo]} sem texto: o cliente receberia uma mensagem vazia.` })
    if (b.tipo === 'menu') {
      if (!b.opcoes.length) p.push({ gravidade: 'erro', tipo: 'sem_opcao', bloco: b.id, texto: `${nomeDoBloco(b)} não tem opção.` })
      if (b.opcoes.length + 1 > MAX_OPCOES) p.push({ gravidade: 'erro', tipo: 'opcoes_demais', bloco: b.id, texto: `${nomeDoBloco(b)} tem ${plural(b.opcoes.length + 1, 'opção', 'opções')}; o limite é ${MAX_OPCOES}, contando “Falar com uma pessoa”.` })
      const donos = new Map<string, number>()
      b.opcoes.forEach((o, i) => {
        if (!o.rotulo.trim()) p.push({ gravidade: 'erro', tipo: 'sem_rotulo', bloco: b.id, opcao: o.id, texto: `A opção ${i + 1} de ${nomeDoBloco(b)} está sem nome.` })
        if (!o.destino || (o.destino !== DESTINO_PESSOA && !blocoDe(f, o.destino))) p.push({ gravidade: 'erro', tipo: 'sem_destino', bloco: b.id, opcao: o.id, texto: `A opção ${i + 1} (${curto(o.rotulo || 'sem nome')}) não leva a lugar nenhum: escolha o destino.` })
        for (const palavra of o.palavras.map(semAcento)) {
          if (PALAVRAS_PESSOA.includes(palavra) || PALAVRAS_VOLTAR.includes(palavra)) p.push({ gravidade: 'erro', tipo: 'palavra_reservada', bloco: b.id, opcao: o.id, texto: `“${palavra}” já tem uso fixo (falar com uma pessoa ou voltar): tire da opção ${i + 1}.` })
          else if (donos.has(palavra) && donos.get(palavra) !== i) p.push({ gravidade: 'erro', tipo: 'palavra_repetida', bloco: b.id, opcao: o.id, texto: `“${palavra}” está nas opções ${donos.get(palavra)! + 1} e ${i + 1}: o fluxo não saberia qual usar.` })
          else donos.set(palavra, i)
        }
      })
    }
    if ('seguinte' in b && (!b.seguinte || (b.seguinte !== DESTINO_PESSOA && !blocoDe(f, b.seguinte)))) p.push({ gravidade: 'erro', tipo: 'beco', bloco: b.id, texto: `Beco sem saída: depois de ${nomeDoBloco(b)}, o cliente fica sem resposta. Escolha o que vem depois.` })
    if ((b.tipo === 'rotear' || b.tipo === 'horario') && op.setores && !op.setores.includes(b.setor)) p.push({ gravidade: 'erro', tipo: 'setor_fora', bloco: b.id, texto: `${rotuloSetor[b.setor] ?? b.setor} não é atendido por este número: inclua o setor no número ou troque o destino.` })
    if (b.tipo === 'horario' && op.horarioLigado === false) p.push({ gravidade: 'aviso', tipo: 'horario_desligado', bloco: b.id, texto: 'O horário de atendimento está desligado: o bloco Horário só passa adiante.' })
  }
  // Laços, níveis de menu e mensagens seguidas: percorre os caminhos a partir do começo.
  const lacos = new Set<string>()
  const fundos = new Set<string>()
  const longas = new Set<string>()
  const visitar = (id: string | null, caminho: string[], menus: number, seguidas: number, passos: { n: number }) => {
    if (passos.n++ > 4000) return
    const b = blocoDe(f, id)
    if (!b) return
    if (caminho.includes(b.id)) {
      const k = `${caminho.at(-1)}>${b.id}`
      if (!lacos.has(k)) {
        lacos.add(k)
        const de = blocoDe(f, caminho.at(-1))!
        p.push({ gravidade: 'erro', tipo: 'laco', bloco: de.id, opcao: de.tipo === 'menu' ? de.opcoes.find((o) => o.destino === b.id)?.id : undefined, texto: `Laço: ${nomeDoBloco(de)} volta para ${nomeDoBloco(b)} e o cliente anda em círculos. Para voltar ao menu anterior, o cliente já pode responder 0.` })
      }
      return
    }
    const n = menus + (b.tipo === 'menu' ? 1 : 0)
    if (b.tipo === 'menu' && n > MAX_NIVEIS && !fundos.has(b.id)) {
      fundos.add(b.id)
      p.push({ gravidade: 'erro', tipo: 'niveis', bloco: b.id, texto: `${nomeDoBloco(b)} fica no nível ${n}: o limite é ${MAX_NIVEIS}, para o cliente não se perder.` })
    }
    const envia = b.tipo !== 'rotear' && b.tipo !== 'horario'
    const s = envia ? seguidas + 1 : seguidas
    if (envia && s > MAX_AUTOMATICAS && !longas.has(b.id)) {
      longas.add(b.id)
      p.push({ gravidade: 'erro', tipo: 'automaticas', bloco: b.id, texto: `Seriam ${plural(s, 'mensagem automática seguida', 'mensagens automáticas seguidas')} até ${nomeDoBloco(b)}; o limite é ${MAX_AUTOMATICAS}, para não parecer robô nem arriscar o número.` })
    }
    // Menu e pergunta esperam o cliente: a contagem recomeça.
    const proximas = b.tipo === 'menu' || b.tipo === 'coletar' ? 0 : s
    for (const d of saidasDe(b)) visitar(d, [...caminho, b.id], n, proximas, passos)
  }
  visitar(f.inicio, [], 0, 0, { n: 0 })
  return p.sort((a, b) => (a.gravidade === b.gravidade ? 0 : a.gravidade === 'erro' ? -1 : 1))
}

/* ---------- Motor: percorre o fluxo como o cliente ---------- */

export type ResultadoFluxo = 'roteado' | 'pediu_pessoa' | 'fora_do_menu' | 'expirou' | 'fim'

/** Execução de um cliente no fluxo (entidade `execucao_fluxo` do adendo, uma por conversa). */
export interface ExecucaoFluxo {
  versao: number
  bloco: string | null
  /** Menus por onde passou, para o "0" voltar. */
  pilha: string[]
  tentativas: number
  dados: Partial<Record<DadoColetado, string>>
  /** A última opção escolhida, como o cliente viu ("2. Funcionários, folha e férias"). */
  escolha?: string
  lembrete_enviado?: boolean
  resultado?: ResultadoFluxo
  setor?: SetorIntegrante
  etiqueta?: string
  responsavel?: 'carteira' | 'fila'
}

export interface CtxFluxo {
  nome?: string
  escritorio: string
  setor_entrada: SetorIntegrante
  versao?: number
  /** Resposta de fora do horário do setor; `null` quando está aberto. */
  foraDoHorario?: (setor: SetorIntegrante) => string | null
  /** O CNPJ já é de um cliente do escritório. */
  cnpjConhecido?: (cnpj: string) => boolean
}

export interface PassoFluxo {
  execucao: ExecucaoFluxo
  /** O que sai para o cliente, na ordem. */
  mensagens: string[]
}

/** O menu como texto numerado, com "Falar com uma pessoa" sempre no fim. */
export function textoDoMenu(b: Extract<BlocoFluxo, { tipo: 'menu' }>, ctx: Pick<CtxFluxo, 'nome' | 'escritorio'>, naRaiz = true): string {
  const linhas = [...b.opcoes.map((o) => o.rotulo), 'Falar com uma pessoa'].map((r, i) => `${i + 1}. ${r}`)
  return [preencher(b.texto, ctx), ...linhas, ...(naRaiz ? [] : ['0. Voltar'])].join('\n')
}

/**
 * O dado escrito pelo cliente, já no formato de guardar, ou `null` se não serve.
 * O CNPJ pode vir no meio da frase; vale com os dígitos certos ou quando já é de
 * um cliente do escritório.
 */
function lerDado(dado: DadoColetado, texto: string, ctx: Pick<CtxFluxo, 'cnpjConhecido'>): string | null {
  if (dado !== 'cnpj') return texto.trim().length >= 2 ? texto.trim() : null
  const achado = localizarCnpjs(texto).find((x) => x.valido || ctx.cnpjConhecido?.(x.cnpj))
  return achado ? formatarCnpj(achado.cnpj) : null
}

function entrar(f: FluxoAtendimento, e: ExecucaoFluxo, id: string | null, ctx: CtxFluxo, mensagens: string[] = []): PassoFluxo {
  let atual = id
  for (let i = 0; i < 20; i++) {
    if (atual === DESTINO_PESSOA) return pedirPessoa(f, e, ctx, mensagens)
    const b = blocoDe(f, atual)
    // Beco ou laço num fluxo que não passou pela conferência: ninguém fica sem atendimento.
    if (!b) return { execucao: { ...e, bloco: null, resultado: 'fora_do_menu', setor: ctx.setor_entrada, etiqueta: 'fora_do_menu' }, mensagens }
    switch (b.tipo) {
      case 'mensagem':
        mensagens.push(preencher(b.texto, ctx))
        atual = b.seguinte
        continue
      case 'horario': {
        const fora = ctx.foraDoHorario?.(b.setor)
        if (fora) mensagens.push(fora)
        atual = b.seguinte
        continue
      }
      case 'menu':
        mensagens.push(textoDoMenu(b, ctx, e.pilha.length === 0))
        return { execucao: { ...e, bloco: b.id, tentativas: 0, lembrete_enviado: false }, mensagens }
      case 'coletar':
        mensagens.push(preencher(b.texto, ctx))
        return { execucao: { ...e, bloco: b.id, tentativas: 0, lembrete_enviado: false }, mensagens }
      case 'rotear':
        return { execucao: { ...e, bloco: b.id, resultado: 'roteado', setor: b.setor, etiqueta: b.etiqueta, responsavel: b.responsavel }, mensagens }
      case 'fim':
        mensagens.push(preencher(b.texto, ctx))
        return { execucao: { ...e, bloco: b.id, resultado: 'fim' }, mensagens }
    }
  }
  return { execucao: { ...e, bloco: null, resultado: 'fora_do_menu', setor: ctx.setor_entrada, etiqueta: 'fora_do_menu' }, mensagens: mensagens.slice(0, MAX_AUTOMATICAS) }
}

const pedirPessoa = (f: FluxoAtendimento, e: ExecucaoFluxo, ctx: CtxFluxo, mensagens: string[] = []): PassoFluxo => ({
  execucao: { ...e, bloco: null, resultado: 'pediu_pessoa', setor: ctx.setor_entrada, etiqueta: 'pediu_pessoa', responsavel: 'fila' },
  mensagens: [...mensagens, preencher(f.texto_pessoa, ctx)],
})

export function iniciarFluxo(f: FluxoAtendimento, ctx: CtxFluxo): PassoFluxo {
  return entrar(f, { versao: ctx.versao ?? 0, bloco: null, pilha: [], tentativas: 0, dados: {} }, f.inicio, ctx)
}

/** Qual opção o texto do cliente escolhe: pelo número, pelo nome ou por uma das palavras. */
export function opcaoDoTexto(b: Extract<BlocoFluxo, { tipo: 'menu' }>, texto: string): number | null {
  const t = semAcento(texto).replace(/[.!)]+$/, '')
  if (/^\d{1,2}$/.test(t)) {
    // numero: só dígitos, conferido na linha de cima
    const n = Number(t)
    return n >= 1 && n <= b.opcoes.length + 1 ? n - 1 : null
  }
  const palavras = ` ${t.replace(/[^a-z0-9]+/g, ' ')} `
  const i = b.opcoes.findIndex((o) => [o.rotulo, ...o.palavras].some((p) => semAcento(p) && palavras.includes(` ${semAcento(p).replace(/[^a-z0-9]+/g, ' ')} `)))
  return i < 0 ? null : i
}

export function responderFluxo(f: FluxoAtendimento, e: ExecucaoFluxo, texto: string, ctx: CtxFluxo): PassoFluxo {
  if (e.resultado) return { execucao: e, mensagens: [] }
  const t = semAcento(texto)
  if (PALAVRAS_PESSOA.some((p) => new RegExp(`\\b${p}\\b`).test(t))) return pedirPessoa(f, { ...e, escolha: e.escolha ?? 'Falar com uma pessoa' }, ctx)
  if (PALAVRAS_VOLTAR.includes(t)) {
    const pilha = e.pilha.slice(0, -1)
    return entrar(f, { ...e, pilha }, e.pilha.at(-1) ?? e.bloco, ctx)
  }
  const b = blocoDe(f, e.bloco)
  if (b?.tipo === 'menu') {
    const i = opcaoDoTexto(b, texto)
    if (i === b.opcoes.length) return pedirPessoa(f, { ...e, escolha: `${i + 1}. Falar com uma pessoa` }, ctx)
    if (i !== null) return entrar(f, { ...e, escolha: `${i + 1}. ${b.opcoes[i].rotulo}`, pilha: [...e.pilha, b.id] }, b.opcoes[i].destino, ctx)
    if (e.tentativas === 0) return { execucao: { ...e, tentativas: 1, lembrete_enviado: false }, mensagens: [`${TEXTO_NAO_ENTENDI}\n\n${textoDoMenu(b, ctx, e.pilha.length === 0)}`] }
    return { execucao: { ...e, bloco: null, resultado: 'fora_do_menu', setor: ctx.setor_entrada, etiqueta: 'fora_do_menu', responsavel: 'fila' }, mensagens: [] }
  }
  if (b?.tipo === 'coletar') {
    const dado = lerDado(b.dado, texto, ctx)
    if (dado) return entrar(f, { ...e, dados: { ...e.dados, [b.dado]: dado } }, b.seguinte, ctx)
    if (e.tentativas === 0) return { execucao: { ...e, tentativas: 1, lembrete_enviado: false }, mensagens: [b.dado === 'cnpj' ? 'Esse CNPJ não confere. Pode mandar de novo, com as 14 letras e números?' : `Não entendi. Pode escrever o ${rotuloDado[b.dado]}?`] }
    // Duas tentativas: segue sem o dado, quem atende pergunta.
    return entrar(f, e, b.seguinte, ctx)
  }
  return { execucao: { ...e, resultado: 'fora_do_menu', setor: ctx.setor_entrada, etiqueta: 'fora_do_menu' }, mensagens: [] }
}

/** Passou o tempo sem resposta: um lembrete só; depois fecha, sem outra mensagem ao cliente. */
export function passarTempo(e: ExecucaoFluxo, minutos: number, f: FluxoAtendimento, ctx: CtxFluxo): PassoFluxo {
  if (e.resultado) return { execucao: e, mensagens: [] }
  if (minutos >= f.tempos.expiracao) return { execucao: { ...e, bloco: null, resultado: 'expirou', setor: ctx.setor_entrada, etiqueta: 'sem_escolha', responsavel: 'fila' }, mensagens: [] }
  if (minutos >= f.tempos.lembrete && !e.lembrete_enviado) return { execucao: { ...e, lembrete_enviado: true }, mensagens: [TEXTO_LEMBRETE] }
  return { execucao: e, mensagens: [] }
}

/** O desfecho em palavras, para o teste e para a conversa. */
export function desfechoEmPalavras(e: ExecucaoFluxo): string {
  const setor = e.setor ? (rotuloSetor[e.setor] ?? e.setor) : ''
  switch (e.resultado) {
    case 'roteado':
      return `A conversa abre no ${setor}${e.responsavel === 'fila' ? ', na fila do setor' : ', com quem cuida do cliente lá'}.`
    case 'pediu_pessoa':
      return `O cliente pediu uma pessoa: a conversa vai para ${setor}, com a etiqueta pediu_pessoa.`
    case 'fora_do_menu':
      return `Duas respostas fora do menu: a conversa vai para ${setor}, com a etiqueta fora_do_menu.`
    case 'expirou':
      return `Sem resposta: a conversa vai para ${setor}, com a etiqueta sem_escolha, sem outra mensagem ao cliente.`
    case 'fim':
      return 'O fluxo encerra aqui, sem abrir conversa num setor.'
    default:
      return ''
  }
}

/* ---------- Números do fluxo (A.2, "Métricas") ---------- */

export function numerosDoFluxo(execucoes: ExecucaoFluxo[]) {
  const escolhas = new Map<string, number>()
  for (const e of execucoes) if (e.escolha) escolhas.set(e.escolha.replace(/^\d+\.\s*/, ''), (escolhas.get(e.escolha.replace(/^\d+\.\s*/, '')) ?? 0) + 1)
  const mais = [...escolhas.entries()].sort((a, b) => b[1] - a[1])[0]
  const conta = (r: ResultadoFluxo) => execucoes.filter((e) => e.resultado === r).length
  return { entraram: execucoes.length, roteadas: conta('roteado'), pediramPessoa: conta('pediu_pessoa'), expiraram: conta('expirou'), foraDoMenu: conta('fora_do_menu'), maisEscolhida: mais?.[0] }
}

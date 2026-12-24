import { preencherTexto } from '@heild/integrantes'
import { cnpjCerto, normal, problemaDoTexto, textoOu } from '../texto.ts'
import { MAX_AUTOMATICAS, PALAVRAS_PESSOA, PALAVRAS_VOLTAR, type Bloco, type DefinicaoFluxo } from './definicao.ts'

/**
 * O motor do fluxo: função pura (estado + entrada → estado + saídas), sem modelo, sem banco e sem
 * relógio. O worker aplica as saídas; o simulador da tela roda a mesma função.
 */
export interface EstadoFluxo {
  bloco: string
  /** Menus por onde passou, para "0" e "menu" voltarem ao anterior. */
  pilha: string[]
  dados: Record<string, string | null>
  tentativas: number
  /** Mensagens automáticas seguidas desde a última resposta do cliente (no máximo três). */
  automaticas: number
  /** Rótulo da última opção escolhida (métrica e `escolha_cliente`). */
  escolha: string | null
  avisou_fora: boolean
}

export type EntradaFluxo = { tipo: 'iniciar' } | { tipo: 'mensagem'; texto: string } | { tipo: 'lembrar' } | { tipo: 'expirar' }

export type ResultadoFluxo = 'roteado' | 'pediu_pessoa' | 'expirou' | 'fim' | 'fora_do_menu'

export interface SaidaFluxo {
  estado: EstadoFluxo
  enviar: { texto: string; atraso_s: number }[]
  /** Opções escolhidas neste passo (evento `fluxo.opcao_escolher`). */
  escolhas: { bloco: string; numero: number; rotulo: string }[]
  fim: { resultado: ResultadoFluxo; bloco: string; setor: string | null; etiquetas: string[]; responsavel: 'carteira' | 'fila' } | null
}

export interface AmbienteFluxo {
  nome: string | null
  escritorio: string
  /** Texto do horário ("de segunda a sexta, das 8h às 18h") ou null com o horário desligado. */
  horario: string | null
  dentroDoHorario: (setor: string) => boolean
  /** O texto próprio do escritório para fora do horário; sem ele, vai o fixo. */
  mensagem_fora?: string | null
}

export const LEMBRETE = 'Ainda está aí? Responda com o número da opção.'
export const NAO_ENTENDI = 'Não entendi; responda com o número da opção.'
/** A mensagem de fora do horário (modelo `fora_de_horario`, 4.5), sem IA: o texto próprio do escritório ou o fixo. */
export const foraDoHorario = (a: AmbienteFluxo) => {
  const fixo = a.horario ? `Nosso horário de atendimento é ${a.horario}. Sua mensagem já está com a equipe e respondemos assim que abrirmos.` : 'Agora estamos fora do horário de atendimento. Sua mensagem já está com a equipe e respondemos assim que abrirmos.'
  return a.mensagem_fora ? textoOu(preencher(a.mensagem_fora, a), fixo) : fixo
}

const preencher = (texto: string, a: AmbienteFluxo) => preencherTexto(texto, a)
const CHAMAR = 'Certo! Vou chamar alguém da equipe para falar com você por aqui.'

const textoDoMenu = (b: Extract<Bloco, { tipo: 'menu' }>, a: AmbienteFluxo, raiz: boolean) => [preencher(b.texto, a), ...b.opcoes.map((o) => `${o.numero}. ${o.rotulo}`), ...(raiz ? [] : ['0. Voltar'])].join('\n')

/** A opção que o cliente quis: o número ou uma palavra-chave. Duas opções citadas: nenhuma (o menu repete). */
export function opcaoEscolhida(b: Extract<Bloco, { tipo: 'menu' }>, texto: string) {
  const t = normal(texto)
  const numero = /^(?:(?:a )?(?:opcao|numero) )?(\d{1,2})(?: .*)?$/.exec(t)
  if (numero) return b.opcoes.find((o) => o.numero === Number(numero[1])) ?? null
  const cercado = ` ${t} `
  const achadas = b.opcoes.filter((o) => normal(o.rotulo) === t || o.palavras.some((w) => cercado.includes(` ${normal(w)} `)))
  return achadas.length === 1 ? achadas[0]! : null
}

/** "atendente", "pessoa" ou "humano" num pedido curto: vai a uma pessoa de qualquer ponto do fluxo. */
export const pedePessoa = (texto: string) => {
  const palavras = normal(texto).split(' ')
  return palavras.length <= 8 && palavras.some((w) => PALAVRAS_PESSOA.includes(w))
}

export function passoDoFluxo(f: DefinicaoFluxo, anterior: EstadoFluxo | null, entrada: EntradaFluxo, a: AmbienteFluxo): SaidaFluxo {
  const s: SaidaFluxo = {
    estado: structuredClone(anterior ?? { bloco: f.inicio, pilha: [], dados: {}, tentativas: 0, automaticas: 0, escolha: null, avisou_fora: false }),
    enviar: [],
    escolhas: [],
    fim: null,
  }
  const e = s.estado
  const falar = (texto: string, atraso_s = 0) => {
    // O validador já garante o limite; aqui ele é a segunda barreira (versão antiga, lembrete).
    // Também não sai o que ficou sem texto depois de preenchido: `validarFluxo` já o recusa.
    if (e.automaticas >= MAX_AUTOMATICAS || problemaDoTexto(texto)) return
    e.automaticas++
    s.enviar.push({ texto, atraso_s })
  }
  const encerrar = (resultado: ResultadoFluxo, o: { setor?: string | null; etiquetas?: string[]; responsavel?: 'carteira' | 'fila' } = {}) => {
    s.fim = { resultado, bloco: e.bloco, setor: o.setor ?? null, etiquetas: o.etiquetas ?? [], responsavel: o.responsavel ?? 'fila' }
  }
  /** Segue pelos blocos até um que espere resposta ou encerre. O teto só existe contra definição corrompida. */
  const seguir = (id: string) => {
    for (let n = 0; n <= 60; n++) {
      const b = f.blocos[id]
      e.bloco = id
      if (!b) return encerrar('pediu_pessoa', { etiquetas: ['pediu_pessoa'] })
      switch (b.tipo) {
        case 'mensagem':
          falar(preencher(b.texto, a), b.atraso_s ?? 0)
          id = b.proximo
          continue
        case 'horario': {
          const dentro = a.dentroDoHorario(b.setor)
          if (!dentro && !e.avisou_fora) {
            falar(foraDoHorario(a))
            e.avisou_fora = true
          }
          id = dentro ? b.dentro : b.fora
          continue
        }
        case 'menu':
          if (e.pilha.at(-1) !== id) e.pilha.push(id)
          e.tentativas = 0
          return falar(textoDoMenu(b, a, e.pilha.length <= 1))
        case 'coletar':
          e.tentativas = 0
          return falar(preencher(b.texto, a))
        case 'rotear':
          if (b.texto) falar(preencher(b.texto, a))
          return encerrar('roteado', { setor: b.setor, etiquetas: b.etiqueta ? [b.etiqueta] : [], responsavel: b.responsavel })
        case 'pessoa':
          falar(textoOu(preencher(b.texto, a), CHAMAR))
          return encerrar('pediu_pessoa', { etiquetas: ['pediu_pessoa'] })
        case 'fim':
          falar(preencher(b.texto, a))
          return encerrar('fim')
      }
    }
    encerrar('pediu_pessoa', { etiquetas: ['pediu_pessoa'] })
  }

  if (entrada.tipo === 'iniciar') {
    seguir(f.inicio)
    return s
  }
  if (entrada.tipo === 'lembrar') {
    falar(LEMBRETE)
    return s
  }
  if (entrada.tipo === 'expirar') {
    encerrar('expirou', { etiquetas: ['sem_escolha'] })
    return s
  }

  e.automaticas = 0
  const atual = f.blocos[e.bloco]
  if (pedePessoa(entrada.texto)) {
    const pessoa = Object.values(f.blocos).find((b) => b.tipo === 'pessoa') as Extract<Bloco, { tipo: 'pessoa' }> | undefined
    falar(pessoa ? textoOu(preencher(pessoa.texto, a), CHAMAR) : CHAMAR)
    encerrar('pediu_pessoa', { etiquetas: ['pediu_pessoa'] })
    return s
  }
  if (PALAVRAS_VOLTAR.includes(normal(entrada.texto)) && e.pilha.length) {
    // No menu: volta ao anterior. Num dado a coletar: volta ao menu de onde veio.
    if (atual?.tipo === 'menu' && e.pilha.length > 1) e.pilha.pop()
    seguir(e.pilha.at(-1)!)
    return s
  }
  if (atual?.tipo === 'menu') {
    const o = opcaoEscolhida(atual, entrada.texto)
    if (o) {
      s.escolhas.push({ bloco: e.bloco, numero: o.numero, rotulo: o.rotulo })
      e.escolha = o.rotulo
      seguir(o.proximo)
    } else if (e.tentativas === 0) {
      e.tentativas = 1
      falar(`${NAO_ENTENDI}\n\n${textoDoMenu(atual, a, e.pilha.length <= 1)}`)
    } else encerrar('fora_do_menu', { etiquetas: ['fora_do_menu'] })
    return s
  }
  if (atual?.tipo === 'coletar') {
    const bruto = entrada.texto.trim()
    const valor = atual.dado === 'cnpj' ? cnpjCerto(bruto) : bruto.length >= 2 && bruto.length <= 300 ? bruto : null
    if (valor === null && e.tentativas === 0) {
      e.tentativas = 1
      falar(atual.dado === 'cnpj' ? 'Esse CNPJ não confere. Pode mandar de novo, só os 14 caracteres?' : 'Não entendi. Pode mandar de novo?')
      return s
    }
    // Na segunda tentativa sem acerto o fluxo segue sem o dado: quem atender pede.
    e.dados[atual.dado] = valor
    seguir(atual.proximo)
    return s
  }
  encerrar('fora_do_menu', { etiquetas: ['fora_do_menu'] })
  return s
}

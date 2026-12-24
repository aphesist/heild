import { banco } from '@/nucleo/banco'
import { escritorioDeExemplo } from '@/nucleo/semente'

/**
 * Base de perguntas frequentes (04, A.15): pergunta e resposta escritas e
 * aprovadas pelo escritório. O integrante responde com o texto daqui, palavra
 * por palavra, e só com as aprovadas. Mudar o texto devolve a rascunho. Data,
 * valor e situação de cliente não entram: saem das outras respostas. No servidor
 * é a memória do setor de Gestão e Atendimento (chave `faq`).
 */
export interface PerguntaFrequente {
  id: string
  pergunta: string
  resposta: string
  /** Quem aprovou, quando e que texto; sem isto, ou com outro texto, é rascunho e ninguém recebe. */
  aprovada?: { por: string; em: string; texto?: string }
}

/** O texto que uma aprovação cobre: a pergunta e a resposta. */
export const textoAprovado = (p: Pick<PerguntaFrequente, 'pergunta' | 'resposta'>) => `${p.pergunta}\n${p.resposta}`
/** A aprovação vale para o texto que alguém leu: mudou uma palavra (ou desfez só metade da mudança), volta a rascunho. */
export const comAprovacaoValida = (p: PerguntaFrequente): PerguntaFrequente =>
  p.aprovada?.texto !== undefined && p.aprovada.texto !== textoAprovado(p) ? { ...p, aprovada: undefined } : p

export const CHAVE_PERGUNTAS = 'crm.perguntas'

/** Os mesmos exemplos do servidor: ponto de partida, em rascunho, para o escritório revisar. */
export const exemplosDePerguntas: PerguntaFrequente[] = [
  { id: 'segunda_via_boleto', pergunta: 'Como pego a segunda via do boleto de honorários?', resposta: 'A segunda via do boleto de honorários fica no app, em Financeiro › Boletos. Se preferir, respondemos com o PDF por aqui.' },
  { id: 'enviar_documentos', pergunta: 'Como envio os documentos do mês?', resposta: 'Os documentos do mês podem ser enviados pelo app, em Arquivos › Enviar, ou respondendo esta conversa com os arquivos.' },
  { id: 'certidao_negativa', pergunta: 'Como consigo uma certidão negativa?', resposta: 'Pedimos a certidão negativa para você. Ela fica no app, em Arquivos › Certidões, assim que for emitida.' },
]

/** O escritório de exemplo já aprovou duas e tem uma em rascunho; escritório novo começa vazio. */
export const perguntasIniciais = (): PerguntaFrequente[] =>
  banco.escritorioId && escritorioDeExemplo(banco.escritorioId).completo ? exemplosDePerguntas.map((p, i) => (i < 2 ? { ...p, aprovada: { por: 'Fernanda Lima', em: '2026-11-03T13:10:00.000Z', texto: textoAprovado(p) } } : p)) : []

export const lerPerguntas = () => ((banco.obter('registro_tela', CHAVE_PERGUNTAS)?.valor as PerguntaFrequente[] | undefined) ?? perguntasIniciais()).map(comAprovacaoValida)
/** O texto que sai ao cliente: só o aprovado. */
export const perguntaAprovada = (id?: string) => lerPerguntas().find((p) => p.id === id && p.aprovada)

/* ---------- O que não é pergunta frequente ---------- */

const normalizar = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

/**
 * Pergunta por data, valor ou situação de um cliente. É a versão da demonstração: a do servidor
 * (`pedeDadoDoCliente`, BE-E6) pega mais casos e é a que vale quando as telas usarem a API.
 */
const DADO_DO_CLIENTE = [
  /\bvenc(e|em|eu|eram|er|ido|ida|idos|idas|imento|imentos)\b/,
  /\b(valor|valores)\b|\bquanto\b(?! tempo)|\bprazo (para|pra|de) pag|\b(tenho que|preciso|devo) pagar\b/,
  /\b(guias?|impostos?|tributos?|darfs?|gps|dae|gare|gnre|fgts|inss|icms|iss|ipi|irpj|irpf|csll|pis|cofins)\b/,
  /\b(o|do|no|meu|seu|nosso|um) das\b|\bdas\b(?=\W*$|\W+(do|deste|desse) mes\b)/,
  /\bparcel|\bpenden|\bdebitos?\b|\bdividas?\b|\bmultas?\b|\bdevendo\b|\batrasad|\bobrigac|\bdeclarac/,
  /\b(situacao|status|andamento)\b|\bem dia\b|\bja (saiu|sairam|foi|foram|chegou|chegaram|ficou|ficaram|esta|estao|enviaram|mandaram)\b/,
]
export function pedeDadoDoCliente(texto: string) {
  // "Certidão negativa de débitos" é o nome do documento, não uma dívida.
  const t = normalizar(texto).replace(/\bnegativas? de debitos?\b/g, 'negativa')
  return DADO_DO_CLIENTE.some((r) => r.test(t))
}

/** Data ou valor escritos na resposta: pode ser igual para todos, mas quem aprova precisa olhar. */
export const temDataOuValor = (resposta: string) => /R\$\s*\d|\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/.test(resposta)

/* ---------- Qual pergunta o cliente fez (demonstração: no servidor, quem escolhe é o integrante) ---------- */

const VAZIAS = new Set('como qual quais quando onde para por pra que quem uma umas uns com dos das nos nas voce voces posso podem preciso pego consigo faco fazer ter tem meu minha meus minhas vou nao sim aqui isso esse essa este esta bom boa dia tarde noite ola'.split(' '))
const raiz = (p: string) => (/^(mand|envi)/.test(p) ? 'envi' : p.slice(0, 5))
const raizes = (texto: string) => new Set(normalizar(texto).split(/[^a-z0-9]+/).filter((p) => p.length > 2 && !VAZIAS.has(p)).map(raiz))
const ehPergunta = (texto: string) => /\?|\b(como|qual|quais|onde|quando|quem|posso|podem|preciso|consigo)\b/.test(normalizar(texto))

/** A pergunta aprovada que a mensagem faz; nenhuma se ela pede dado do cliente ou se parece com pouco. */
export function acharPergunta(texto: string, base: PerguntaFrequente[]): PerguntaFrequente | undefined {
  if (!ehPergunta(texto) || pedeDadoDoCliente(texto)) return undefined
  const ditas = raizes(texto)
  return base
    .filter((p) => p.aprovada && !pedeDadoDoCliente(p.pergunta))
    .map((p) => {
      const suas = [...raizes(p.pergunta)]
      return { p, total: suas.length, pontos: suas.filter((x) => ditas.has(x)).length }
    })
    .filter((x) => x.pontos > 0 && (x.pontos > 1 || x.pontos === x.total))
    .sort((a, b) => b.pontos / b.total - a.pontos / a.total)[0]?.p
}

const soPalavras = (s: string) => normalizar(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** A mesma pergunta, sem contar acento, maiúscula nem pontuação. */
export const repetida = (base: PerguntaFrequente[], pergunta: string, id?: string) => !!soPalavras(pergunta) && base.some((p) => p.id !== id && soPalavras(p.pergunta) === soPalavras(pergunta))

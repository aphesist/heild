/**
 * O que, num texto pronto, é número, data ou dinheiro. Serve à trava da pergunta frequente
 * (`setores/atendimento.ts`) e ao texto fixo dos modelos de mensagem (`envio.ts`).
 */

/** `NFKC` antes: "５", "½" e "Ⅴ" são número como os outros. */
export const normalizar = (s: string) => s.normalize('NFKC').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

export const MESES = 'janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro'
const NUMERO_POR_EXTENSO = 'dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzent[oa]s|trezent[oa]s|quatrocent[oa]s|quinhent[oa]s|seiscent[oa]s|setecent[oa]s|oitocent[oa]s|novecent[oa]s|mil|milhao|milhoes|meia|metade|dobro|primeir[oa]|terceir[oa]|quint[oa]|sext[oa]|setim[oa]|oitav[oa]|non[oa]|decim[oa]|vigesim[oa]|ultim[oa]'
const MESES_CURTOS = 'jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez'
export const NUMERO_OU_DATA = [
  // Número por extenso (o algarismo é conferido à parte, em qualquer escrita; "um" só junto de dia ou de dinheiro: sozinho, é artigo), porcentagem e moeda.
  new RegExp(`\\b(${NUMERO_POR_EXTENSO})\\b|%|\\bpor cento\\b|\\bpercentual\\b`),
  /[$€£]|\b(reais|real|centavos?|dolar|dolares|euros?|pila|contos?)\b/,
  /\bdias?\b|\bsemanas?\b|\bquinzenas?\b|\bfim de semana\b|\b(hoje|ontem|amanha|mensalmente|semanalmente|anualmente)\b/,
  // "Segunda via" não é dia da semana.
  /\bsegunda\b(?!\s+via)|\b(terca|quarta|quinta|sexta|sabado|domingo|seg|ter|qua|qui|sex|sab|dom)\b/,
  new RegExp(`\\b(${MESES}|${MESES_CURTOS})\\b`),
  /\b(mes|ano) (que vem|passad[oa]|seguinte|atual|corrente)\b|\b(proxim|segui?nte)\w*\b|\b(fim|final|inicio|comeco|meio|meados|virada) d[oea]s? (mes|ano)\b|\b(todo|cada|este|esse|neste|nesse|deste|desse) (mes|ano)\b/,
]

/** Uma letra ou um número que se veja: espaço de largura zero, braile em branco e os "enchimentos" do hangul parecem vazios. */
export const temTexto = (texto: string) => /[\p{L}\p{N}]/u.test(texto.replace(/[\u115F\u1160\u3164\uFFA0]/g, ''))
/**
 * Algo que se veja no balão: letra, número, sinal ou emoji ("👍" de uma pessoa é resposta). Os caracteres sem
 * desenho (largura zero, hífen opcional, enchimento do hangul, braile e nota em branco) não contam.
 */
export const temAlgoVisivel = (texto: string) => texto.replace(/[\p{C}\p{Z}\p{M}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}]/gu, '') !== ''
// Pelo construtor: o alvo do TypeScript ainda não conhece a marca `v`, que o Node já tem.
const EMOJI = new RegExp('\\p{RGI_Emoji}', 'gv')
export const semEmoji = (texto: string) => texto.replace(EMOJI, '')
/** A largura zero sem função no texto e as marcas de direção. A junção (ZWJ) e a separação (ZWNJ) continuam: emojis e nomes as usam. */
const DIRECAO = /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g
/**
 * O que faz a pessoa ler uma coisa e o texto dizer outra: a troca da direção da leitura, o espaço de largura
 * zero e os caracteres "tag", que não se veem. As bandeiras feitas de "tag", a junção de emojis e os seletores de variação continuam.
 */
export const temDisfarce = (texto: string) => texto.search(DIRECAO) >= 0 || /[\u{E0000}-\u{E007F}]/u.test(semEmoji(texto))
/** O mesmo texto sem o disfarce, para mostrar o que veio de fora (o nome no aplicativo, a mensagem do cliente). */
export const semDisfarce = (texto: string) => (temDisfarce(texto) ? texto.replace(DIRECAO, '').replace(/[\u{E0000}-\u{E007F}]/gu, '') : texto)
/**
 * Chave que ninguém preencheu: "Olá, {cliente}". Vale qualquer chave, também sem fechar, de largura inteira ou
 * com quebra de linha dentro: num texto pronto para o cliente, ela só está ali porque sobrou.
 */
export const temChave = (texto: string) => /[{}\u2774\u2775\u2983\u2984]/.test(texto.normalize('NFKC'))

/** Data sem dia: festa, feriado e o tempo que falta. */
export const DATA_SEM_DIA = /\b(carnaval|pascoa|natal|reveillon|ano novo|feriad\w*|festas?|recesso|ferias|vesperas?)\b|\b(horas?|minutos?|instantes?|em breve)\b|\b(bi|tri|quadri|se)mestr\w*/
/** O que afirma dívida ou atraso. "Pendente" fica de fora: é como se pede o documento que falta. */
const COBRANCA = /\b(vencid[oa]s?|multas?|juros|atrasad[oa]s?|em atraso|dividas?|debitos?|devendo|inadimplen\w*)\b/

/**
 * O texto fixo de um modelo diz número, data, dinheiro ou atraso? "A sua guia vence dia 20" afirma o que nenhum
 * registro confere. As variáveis não contam (quem as preenche é o sistema), nem o "bom dia".
 */
export function textoTemNumeroOuData(texto: string): boolean {
  const t = texto.replace(/\{[^{}]*\}/g, ' ')
  const n = normalizar(t).replace(/\bbom dia\b/g, ' ')
  return /\p{N}/u.test(t) || [...NUMERO_OU_DATA, DATA_SEM_DIA, COBRANCA].some((r) => r.test(n))
}

/**
 * O maior texto que as travas leem. Elas olham pares de palavras, e o tempo cresce com o quadrado do
 * tamanho: maior que isto, o texto vai a uma pessoa sem ser lido.
 */
export const MAXIMO_DA_TRAVA = 4000

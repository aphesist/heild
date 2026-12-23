import { z } from 'zod'
import { definirContrato, type Tx } from '@heild/processos'
import { respostaAindaVale } from '../base-perguntas.ts'
import { procedimentoDeEscolha, type Escolha, type Lido, type OpcoesEscolha } from '../escolha.ts'
import { resolverCom } from '../metas.ts'
import { DATA_SEM_DIA, MAXIMO_DA_TRAVA, MESES, normalizar, NUMERO_OU_DATA } from '../texto-com-dado.ts'

/**
 * Gestão e Atendimento. GES-FAQ-RESPONDER: a mensagem do cliente é ligada a uma pergunta
 * frequente da base do setor; a resposta que sai é o TEXTO APROVADO da base, nunca um texto do
 * modelo. Enviar ao cliente é irreversível: cartão sempre. Sem resposta na base, uma pessoa responde.
 * Só responde o que é igual para todo cliente. O que tem data, valor ou situação de um cliente nunca
 * sai de texto pronto: vem do dado dele (outra categoria de envio) ou de uma pessoa (`pedeDadoDoCliente`).
 * A base é memória do setor, escrita e aprovada pelo escritório pergunta a pergunta (`base-perguntas.ts`).
 * Sem pergunta aprovada nada é proposto, nem no cartão: uma pessoa responde. `BASE_PADRAO` é só o ponto
 * de partida que o escritório adota em rascunho e revisa; nunca vai ao cliente como está.
 */

export interface PerguntaFrequente {
  id: string
  pergunta: string
  palavras: string[]
  resposta: string
}

export const BASE_PADRAO: PerguntaFrequente[] = [
  { id: 'segunda_via_boleto', pergunta: 'Como pego a segunda via do boleto de honorários?', palavras: ['boleto', 'segunda via', 'honorário', 'honorarios', 'mensalidade'], resposta: 'A segunda via do boleto de honorários fica no app, em Financeiro › Boletos. Se preferir, respondemos com o PDF por aqui.' },
  { id: 'enviar_documentos', pergunta: 'Como envio os documentos do mês?', palavras: ['enviar', 'mandar', 'documentos', 'notas', 'extrato'], resposta: 'Os documentos do mês podem ser enviados pelo app, em Arquivos › Enviar, ou respondendo esta conversa com os arquivos.' },
  { id: 'certidao_negativa', pergunta: 'Como consigo uma certidão negativa?', palavras: ['certidão', 'certidao', 'negativa', 'cnd'], resposta: 'Pedimos a certidão negativa para você. Ela fica no app, em Arquivos › Certidões, assim que for emitida.' },
]

const DADO_DO_CLIENTE = [
  /\bvenc(e|em|eu|eram|er|ido|ida|idos|idas|imento|imentos|to)?\b|\bvcto\b/,
  /\b(valor|valores|vlr)\b|\b(quanto|qto|qnto)\b(?! tempo)|\bprazos?\b|\bsaldos?\b|\bem aberto\b/,
  /\bpag(ar|o|a|am|amos|ou|uei|aram|ando|ue|uem|os|as|amentos?)\b|\b(pgto|pagto|pgmto)s?\b/,
  /\b(guias?|impostos?|tributos?|darfs?|gps|dae|gare|gnre|fgts|inss|icms|iss|ipi|irpj|irpf|csll|pis|cofins|simples)\b/,
  /\b(o|do|no|meu|seu|nosso|um) das\b|\bdas\b(?=\W*$)/,
  new RegExp(`\\bdas\\W+((do|deste|desse|de|referente a)\\W+)?(mes|${MESES}|\\d{1,2}[/-])\\b`),
  /\bparcel|\bpenden|\bdebitos?\b|\bdividas?\b|\bmultas?\b|\bdevendo\b|\batrasad|\bobrigac|\bdeclarac|\bfalt(a|am|ou|aram|ando|ava|avam)\b/,
  /\b(situacao|status|andamento)\b|\bem dia\b|\bpront[oa]s?\b|\bja (foi|foram|ficou|ficaram|esta|estao|enviaram|mandaram)\b/,
  /\b(sai|saem|saiu|sairam|chega|chegam|chegou|chegaram|recebeu|receberam)\b/,
  /\b(que|qual|qual e|qual o|qual e o) dia\b|\b(que|qual|qual a|qual e a) data\b|\bate quando\b/,
]
/** As palavras que mudam a resposta de quem escreve com pressa: "valro da giua" também pede dado do cliente. */
const COM_ERRO = ['valor', 'guia', 'imposto', 'vencimento', 'vence', 'prazo', 'saldo', 'parcela', 'multa', 'pagar', 'pagamento']
/** Uma letra a mais, a menos ou duas trocadas de lugar. Letra diferente não vale: "pegar" não é "pagar". */
function escritaErrada(palavra: string, certa: string) {
  if (palavra[0] !== certa[0] || Math.abs(palavra.length - certa.length) > 1) return false
  if (palavra.length === certa.length) {
    const i = [...certa].findIndex((c, n) => c !== palavra[n])
    return i >= 0 && palavra[i] === certa[i + 1] && palavra[i + 1] === certa[i] && palavra.slice(i + 2) === certa.slice(i + 2)
  }
  const [maior, menor] = palavra.length > certa.length ? [palavra, certa] : [certa, palavra]
  return [...maior].some((_, i) => maior.slice(0, i) + maior.slice(i + 1) === menor)
}
/** A mensagem pergunta data, valor ou situação de um cliente? Em código, para não depender da escolha do modelo. */
export function pedeDadoDoCliente(texto: string) {
  // As outras travas começam por esta: nenhuma lê texto maior que isto.
  if (texto.length > MAXIMO_DA_TRAVA) return true
  // "Certidão negativa de débitos" é o nome do documento, não uma dívida.
  const t = normalizar(texto).replace(/\bnegativas? de debitos?\b/g, 'negativa')
  return DADO_DO_CLIENTE.some((r) => r.test(t)) || (t.match(/[a-z]{3,}/g) ?? []).some((p) => COM_ERRO.some((c) => escritaErrada(p, c)))
}

const RESPOSTA_COM_DADO = [
  ...NUMERO_OU_DATA,
  // Afirma algo sobre quem perguntou.
  /\b(sua|seu|suas|seus|tua|teu)\b[^.!?]*\b(esta|estao|foi|foram|ficou|ficaram|consta|constam|continua|continuam|segue|seguem|encontra-se)\b|\b[ao]s? (?:[a-z-]+\s+){1,6}(esta|estao|foi|foram|ficou|ficaram|consta|constam)\b(?! n[ao]s?\b)|\b(voce|vc|voces|vcs|o senhor|a senhora) (ja |nao |ainda )*(esta|estao|tem|possui|deve|devem)\b/,
  /\b(ir)?regular(es|izad[oa]s?)?\b|(?<!\bfor(em)? )\b(quitad|liberad|aprovad|emitid|vencid|cancelad|suspens|baixad)[oa]s?\b/,
  /\be mei[oa]\b/,
  DATA_SEM_DIA,
  // A situação de alguém, dita sem "sua" nem "você".
  /\bconst(a|am|ando|ou|aram)\b|\batras|\btudo (certo|ok|em ordem|resolvido|regularizado|pronto)\b|\bdeu\b|\brestric|\bisen[tc]|\bimun(e|es|idade)\b|\boptante|\benquadrad|\brestitui[cd]|\breembols|\b(a|para) receber\b|\bbloquead/,
  /\b(voce|vc|voces|vcs|o senhor|a senhora) (ja |nao |ainda )*(e|eh|sao|era|eram|foi|foram|ficou|ficaram)\b/,
  /\bja [a-z]+[aei]mos\b/,
]
/**
 * O que já aconteceu ("a Receita negou", "aprovaram o pedido") é notícia do caso de alguém. "Se mudou de
 * celular", "quando chegou" é condição, vale para todos.
 */
const CONTA_O_QUE_HOUVE = /(?<!\b(?:se|caso|quando|quem|que)\b[^.!?,;]*)\b(?!(?:sou|vou|dou|estou|eu|meu|seu|teu|queiram)\b)[a-z]+(?:ou|aram|eram|iram|eu|iu)\b/
/**
 * A resposta traz número, data, dinheiro ou afirma a situação de alguém? Pode servir a uma pergunta e
 * errar em outra: só sai com uma pessoa lendo. Na dúvida, cartão.
 */
export const respostaPedePessoa = (resposta: string) => pedeDadoDoCliente(resposta) || /\p{N}/u.test(resposta) || [...RESPOSTA_COM_DADO, CONTA_O_QUE_HOUVE].some((r) => r.test(normalizar(resposta)))

/** O que, junto de um "como", mostra que a pessoa também quer saber do caso dela. */
const PEDE_MAIS = [
  /\p{N}/u,
  /\b(sei|saber|descubro|descobrir|vejo|ver|verifico|verificar|confiro|conferir|consulto|consultar) (se|quando|quanto|qual)\b|\bse (eu )?(sou|estou|tenho|devo|deu)\b/,
  /\bonde (que )?(esta|ta|anda|andam|foi|parou|ficou)\b/,
  // Outro assunto na mesma frase: "as notas e o alvará". Em "qual é o jeito", o "e" é o verbo.
  /(?<!\b(qual|quais|que|q|quem|como|onde) )\be (o|a|os|as|meu|minha|meus|minhas)\b/,
  // Também sem artigo ("notas e boleto"), com "mais" ou "também". "É" escrito sem acento segue sendo o verbo; dois verbos ("emitir e enviar") são uma coisa só.
  /\bmais (o|a|os|as)\b|\btambem\b|&|\b(bem|assim) como\b|\balem d[aeo]s?\b/,
  // Lista sem "e": "as notas, a certidão". O que vem com preposição ("as notas, pelo app") ainda é a mesma pergunta.
  /\b(como|onde|que|q|qual)\b[^.!?;\n]*,\s*(?!(por|pelo|pela|no|na|em|de|do|da|para|pra|pro|se|que|quando|via|com|sem)\b)[a-z]/,
  /(?<!\b(qual|quais|que|q|quem|como|onde) )\be (?!(o|a|os|as|necessari[oa]s?|precis[oa]|possivel|feit[oa]|que|quem|como|onde|depois)\b)(?![a-z]+[aei]r\b)[a-z]{3,}/,
  // O documento ou o pedido dela, não o assunto em geral.
  /\b(meu|minha|meus|minhas) ([a-z]+ ){0,2}(certid|cnd|alvara|processo|pedido|protocolo|contrato|licenc|inscric|cnpj|cadastro|restitu|declarac|balanc|abertura|alterac|caso|empresa|situac|solicitac|registro|requeriment)/,
  /\b(expir|venc|caduc|bloque|neg|indefer|recus|aprov)(ou|aram|eu|eram|iu|iram)\b/,
  /\b(ta|tao|esta|estao|ficou|ficaram|foi|foram|consta|constam|liberad[oa]s?|quando|qdo|porque|pq|por que|quem)\b/,
  /\bdevo\b(?!\s+[a-z]+[aei]r\b)|\b(regulariz|quit|acert|negoci|devolv|cancel)[a-z]*/,
]
const OUTRA_LINGUA = [/[¿¡ñ]|cómo|cuánd|cuánt|dónde/i, /\b(mi|mis|el|los|las|es|y|yo|cuando|cuanto|donde|hola|gracias|necesito|puedo|quiero|hacer|usted|factura|impuesto|how|what|where|when|the|my|is|are|can|you|your|please|invoice|tax|hello|thanks|bonjour|merci|comment)\b/]
const CORTESIA = /\b(muito |mto )?(obrigad[oa]|obg|brigad[oa]|valeu|vlw|grat[oa]|agradeco|desde ja|bom dia|boa tarde|boa noite|oi|ola|por favor|pfv|pf|abracos?|abs|att|tudo bem|td bem|tudo bom)\b/g
/* ---------- A frase inteira é a pergunta ---------- */

/** O que se faz com documento, em infinitivo. A pergunta da base acrescenta os dela. */
const FAZER = 'enviar|mandar|entregar|anexar|subir|pegar|obter|conseguir|tirar|emitir|gerar|baixar|acessar|abrir|achar|encontrar|solicitar|pedir|receber|ver'
/** O mesmo, dito por quem pergunta ("como envio", "como a gente envia"). Só vale logo depois do "como" ou do "onde". */
const FACO = 'envio|mando|entrego|anexo|subo|pego|obtenho|consigo|tiro|emito|gero|baixo|acesso|abro|acho|encontro|solicito|peco|recebo|vejo'
const FAZEMOS = 'envia|manda|entrega|anexa|sobe|pega|obtem|consegue|tira|emite|gera|baixa|acessa|abre|acha|encontra|solicita|pede|recebe|ve'
/** O que liga as palavras e o que é de todo escritório. Nenhum verbo, nenhum "me", nenhum "que". */
const LIGACAO = new Set('o a os as um uma de do da dos das no na nos nas em por pelo pela pelos pelas para pra pro ao aos com sem via meu minha meus minhas este esta esse essa deste desta desse dessa neste nesta nesse nessa aqui mes app aplicativo site portal sistema email whatsapp zap celular computador internet foto fotos pdf arquivo arquivos escritorio contador contadora'.split(' '))
/** Pedido a quem lê. Nem que a pergunta da base tenha a palavra: no meio da frase, é outra oração. */
const PEDIDO = /^(me|mim|lhe|nao|quero|queria|gostaria|preciso|precisa|precisamos|pode|podem|poderia|podia|liga|ligue|ligar|retorna|retorne|retornar|chama|chame|chamar|fala|fale|falar|passa|passe|manda|mande|mandem|envia|envie|enviem|responde|responda|avisa|avise|ajuda|ajude|resolve|resolva|verifica|verifique|ve|veja|faz|faca|encerra|encerrar|cancela|cancelar)$/
const palavrasDe = (s: string) => normalizar(s).replace(/\be-mail\b/g, 'email').match(/[a-z]+/g) ?? []
const singular = (p: string) => p.replace(/oes$/, 'ao').replace(/ais$/, 'al').replace(/s$/, '')

/**
 * Tirada a cortesia, a frase inteira é a pergunta da base? Começa por "como", "onde", "o que preciso" ou "qual
 * o jeito", diz o que se faz, e o resto só tem palavra da própria pergunta ou do escritório em geral. Palavra
 * que a trava não conhece, sinal, outro verbo ou outra frase, antes ou depois: vai a uma pessoa. Assim, o segundo
 * pedido não precisa ser reconhecido ("e me liga", "+ o contrato social"); basta não ser a pergunta.
 */
function fraseEhAPergunta(t: string, base: Pick<PerguntaFrequente, 'pergunta' | 'palavras'>) {
  const frases = t.replace(CORTESIA, ' ').replace(/\be-mail\b/g, 'email').replace(/\bnegativas? de debitos?\b/g, 'negativa').replace(/\b(notas?) fisca(l|is)\b/g, '$1').split(/[.!?;\n]+/).map((x) => x.replace(/^[\s,]+|[\s,]+$/g, '')).filter(Boolean)
  // Sinal ("+", "/", "(", emoji) também é o que a trava não conhece.
  if (frases.length !== 1 || /[^a-z\s,]/.test(frases[0]!)) return false
  const frase = frases[0]!.replace(/[\s,]+/g, ' ')
  const daPergunta = palavrasDe(`${base.pergunta} ${base.palavras.join(' ')}`)
  const [, verbo = 'faco'] = /^(?:como|onde) (?:eu )?([a-z]+)/.exec(palavrasDe(base.pergunta).join(' ')) ?? []
  const fazer = [FAZER, ...daPergunta.filter((p) => /^[a-z]{2,}[aei]r$/.test(p))].join('|')
  const quem = '(?:eu |a gente |se )?'
  const acao = `(?:${fazer})(?: e (?:${fazer}))?`
  const comeco = new RegExp([
    `^(?:como|onde)(?: (?:e )?(?:que|q))? (?:${quem}(?:(?:faco|faz|fazer|posso|pode|devo|deve|consigo|consegue|preciso|e possivel) (?:para |pra |pro )?${acao}|${FACO}|${verbo})|(?:a gente |se )(?:${FAZEMOS}))\\b`,
    `^o (?:que|q) ${quem}(?:preciso|precisa|precisamos|devo|tenho que|e preciso|e necessario)(?: (?:fazer |ter )?(?:para |pra |pro )?${acao})?\\b`,
    `^qual (?:e )?(?:o |a )?(?:jeito|forma|maneira|caminho|passo|procedimento) (?:de |para |pra )${acao}\\b`,
  ].join('|'))
  const inicio = comeco.exec(frase)
  if (!inicio) return false
  const conhecidas = new Set(daPergunta.filter((p) => !PEDIDO.test(p) && !new RegExp(`^(${FACO}|${FAZEMOS}|${verbo}|como|onde|que|qual)$`).test(p) && !/[aei]r$/.test(p)).map(singular))
  return palavrasDe(frase.slice(inicio[0].length)).every((p) => !PEDIDO.test(p) && (LIGACAO.has(p) || MES.test(p) || conhecidas.has(singular(p))))
}
const MES = new RegExp(`^(${MESES})$`)
/**
 * "Como", "onde", "o que preciso para": o que é igual para todo cliente. Só isto sai sozinho, e só se a
 * mensagem é a pergunta escolhida na base e mais nada, em português; na dúvida, o resto passa por uma pessoa.
 */
export const perguntaDeProcesso = (texto: string, base: Pick<PerguntaFrequente, 'pergunta' | 'palavras'>) => {
  const t = normalizar(texto)
  // Sem juntar os espaços, "e por favor o alvará" vira "e   o alvará", que as regras não reconhecem.
  const pergunta = t.replace(CORTESIA, ' ').replace(/\s+/g, ' ')
  return !pedeDadoDoCliente(texto) && fraseEhAPergunta(t, base) && !PEDE_MAIS.some((r) => r.test(pergunta)) && !OUTRA_LINGUA.some((r) => r.test(t)) && !OUTRA_LINGUA[0]!.test(texto)
}

/** As candidatas por sobreposição de palavras (código), as quatro melhores, mais "nenhuma". */
export function candidatasFaq(texto: string, base: PerguntaFrequente[]) {
  const t = normalizar(texto)
  return base
    .map((f) => ({ id: f.id, pontos: f.palavras.filter((p) => t.includes(normalizar(p))).length }))
    .filter((x) => x.pontos > 0)
    .sort((a, b) => b.pontos - a.pontos || a.id.localeCompare(b.id))
    .slice(0, 4)
    .map((x) => x.id)
}

export const contratoFaq = definirContrato({
  id: 'ges.faq.escolher',
  versao: 1,
  classe: 'operario',
  instrucao:
    'Você lê a mensagem de um cliente de escritório de contabilidade e escolhe qual pergunta frequente ela faz, entre as opções. ' +
    'Se nenhuma responde a mensagem por inteiro, escolha "nenhuma". Se houver dúvida, use confiança baixa.',
  recebe: z.object({ trecho: z.string().max(2000), opcoes: z.array(z.object({ id: z.string(), pergunta: z.string() }).strict()).max(5) }).strict(),
  devolve: z.object({ faq_id: z.string().max(60), confianca: z.number().min(0).max(1), motivo: z.string().min(3).max(140) }).strict(),
  max_tokens_saida: 100,
  campos_externos: ['trecho'],
})

const baseDe = (memoria: Readonly<Record<string, unknown>>) => {
  const m = z.array(z.object({ id: z.string(), pergunta: z.string(), palavras: z.array(z.string()), resposta: z.string().max(1500), aprovada: z.object({ em: z.string() }).loose().optional() }).loose()).safeParse(memoria.faq)
  // Rascunho não vale. Pergunta que pede dado do cliente também não, mesmo aprovada antes desta regra.
  return (m.success ? m.data : []).flatMap((f) => (f.aprovada && !pedeDadoDoCliente(f.pergunta) ? [{ id: f.id, pergunta: f.pergunta, palavras: f.palavras, resposta: f.resposta }] : []))
}

const daBase = (e: Escolha, l: Lido) => (l.contexto.base as PerguntaFrequente[]).find((f) => f.id === e.faq_id)
const respostaDe = (e: Escolha, l: Lido) => daBase(e, l)?.resposta ?? ''

const opcoesFaq = {
  id: 'GES-FAQ-RESPONDER',
  versao: 1,
  nome: 'Responder pergunta frequente do cliente',
  setor: 'gestao_atendimento',
  operacao: 'atendimento.faq.responder',
  descricao_modelo: 'Liga a mensagem do cliente a uma pergunta frequente e, com cartão aprovado, responde com o texto aprovado da base.',
  tipos_documento: ['mensagem'],
  contrato: contratoFaq,
  campos: ['faq_id'],
  chave_metadados: 'resposta_faq',
  memoria: ['faq'],
  ler: (d, memoria) => {
    const base = baseDe(memoria)
    if (pedeDadoDoCliente(d.texto))
      return { tipo: d.tipo, candidatas: { faq_id: ['nenhuma'] }, regra: { escolha: { faq_id: 'nenhuma' }, motivo: 'Pede data, valor ou situação do cliente.' }, trecho: d.texto, contexto: { base, pede_dado_do_cliente: true } }
    const ids = candidatasFaq(d.texto, base)
    if (!ids.length) return { tipo: d.tipo, candidatas: { faq_id: ['nenhuma'] }, regra: { escolha: { faq_id: 'nenhuma' }, motivo: 'Nenhuma pergunta aprovada trata disto.' }, trecho: d.texto, contexto: { base } }
    return { tipo: d.tipo, candidatas: { faq_id: [...ids, 'nenhuma'] }, regra: null, trecho: d.texto, contexto: { base } }
  },
  recebe: (l) => {
    const base = l.contexto.base as PerguntaFrequente[]
    const ids = (l.candidatas.faq_id as string[]).filter((x) => x !== 'nenhuma')
    return { trecho: l.trecho, opcoes: [...ids.map((id) => ({ id, pergunta: base.find((f) => f.id === id)!.pergunta })), { id: 'nenhuma', pergunta: 'Nenhuma destas' }] }
  },
  validadores: ['escolha_nas_candidatas', 'confianca_minima:0.9', 'faq_respondivel'],
  aprovacao: {
    ferramenta: 'conversa.responder',
    exigida: 'sempre',
    resumo: (e, l) => `Responder ao cliente com a resposta aprovada de "${daBase(e, l)?.pergunta ?? e.faq_id}".`,
    cartoes: (e, l) => [{ tipo: 'aviso', titulo: 'Resposta que vai ao cliente', texto: respostaDe(e, l) }],
    ainda_vale: (tx: Tx, e, l) => respostaAindaVale(tx, String(e.faq_id), respostaDe(e, l)),
    refazer: 'responda ao cliente você mesmo',
    extras: (e, l) => ({ resposta: respostaDe(e, l) }),
  },
  orcamento: { centavos: 8, tokens: 8_000 },
  resolver: resolverCom(),
} satisfies OpcoesEscolha

export const gesFaq = procedimentoDeEscolha(opcoesFaq)

/** v2 (B3b): revisor de risco (Opus) antes do cartão, porque o ato é irreversível. */
const opcoesFaqV2 = {
  ...opcoesFaq,
  versao: 2,
  orcamento: { centavos: 30, tokens: 12_000 },
  revisor: { evidencias: (e: Escolha, l: Lido) => {
      const f = daBase(e, l)
      return [
        { rotulo: 'Pergunta da base escolhida', valor: f?.pergunta ?? String(e.faq_id) },
        { rotulo: 'Resposta aprovada que vai ao cliente', valor: (f?.resposta ?? '').slice(0, 300) },
      ]
    } },
} satisfies OpcoesEscolha
export const gesFaqV2 = procedimentoDeEscolha(opcoesFaqV2)

/**
 * v3: a resposta ao cliente segue o modo da categoria `resposta_factual` escolhido pelo escritório
 * (cartão por padrão, envio automático ou desligado); o texto é o da base aprovada. Em automático, só
 * sai sozinha a resposta sem número, data, valor nem situação, e a uma pergunta só, de como se faz.
 */
const opcoesFaqV3 = {
  ...opcoesFaqV2,
  versao: 3,
  aprovacao: {
    ...opcoesFaq.aprovacao,
    exigida: 'por_categoria',
    categoria: 'resposta_factual',
    // O texto lido tem até 2.000 letras: numa mensagem maior, o resto não foi conferido.
    cartao_se: (e, l) => l.trecho.length >= 2000 || !perguntaDeProcesso(l.trecho, daBase(e, l) ?? { pergunta: '', palavras: [] }) || respostaPedePessoa(respostaDe(e, l)),
    mensagem_ao_cliente: respostaDe,
  },
} satisfies OpcoesEscolha
export const gesFaqV3 = procedimentoDeEscolha(opcoesFaqV3)

/**
 * v4: o texto da resposta vai no campo `texto` do cartão, que é o que a tela mostra e o único que quem
 * aprova corrige (a edição é fechada por padrão). Trocar a pergunta não: recuse e responda você mesmo.
 */
export const gesFaqV4 = procedimentoDeEscolha({
  ...opcoesFaqV3,
  versao: 4,
  aprovacao: { ...opcoesFaqV3.aprovacao, extras: undefined, texto: respostaDe, mensagem_ao_cliente: (_e, _l, texto) => texto },
})

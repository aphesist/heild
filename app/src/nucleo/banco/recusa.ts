/**
 * A recusa do servidor em palavras de quem usa a tela. A tela mostra o feito antes da resposta: quando o
 * servidor recusa, a mudança sai e a loja mostra esta frase. O texto técnico fica no console.
 */

/** Recusa que a pessoa não resolve: o texto do servidor fala de tabela, campo e ferramenta, e fica no console. */
const SO_NO_CONSOLE = new Set(['USE_FERRAMENTA_TIPADA', 'OPERACAO_DESCONHECIDA', 'FERRAMENTA_DESCONHECIDA', 'TABELA_SEM_REGRA', 'ENTRADA_INVALIDA', 'CAMPO_OBRIGATORIO', 'RESTRICAO_DO_BANCO', 'ID_EM_USO', 'CHAVE_REUSADA', 'FALTA_CHAVE_IDEMPOTENCIA', 'DEMONSTRACAO_DESLIGADA', 'ERRO_INTERNO', 'FORA_DO_ESCRITORIO'])
const DA_SESSAO = new Set(['SEM_SESSAO', 'SESSAO_INVALIDA', 'CONTA_SEM_VINCULO', 'EXIGE_MFA'])
/** O servidor não aceita a conta de quem está na tela: por que ela saiu, na tela de entrada. */
export const SEM_ACESSO: Partial<Record<string, string>> = {
  SESSAO_INVALIDA: 'O servidor não reconheceu a sua sessão. Entre de novo.',
  EXIGE_MFA: 'Sua conta precisa da verificação em duas etapas para entrar. Entre de novo com o código do aplicativo autenticador.',
  CONTA_SEM_VINCULO: 'Esta conta não está ligada a um escritório. Fale com o Administrador.',
}
/** Diz também o que se perdeu: quem lê isto vai entrar de novo e precisa saber o que refazer. */
export const sessaoCaiu = (oque?: string) => `o servidor não reconheceu a sua sessão ao gravar ${oque ?? 'a sua última mudança'}. Saia, entre de novo e refaça.`
export const SEM_RESPOSTA = 'O servidor não respondeu. O que você fez está guardado neste navegador e vai na próxima tentativa.'
/** A mesma escrita já foi mandada e o servidor ainda está nela: não é recusa, e pode ter dado certo. */
export const AINDA_GRAVANDO = 'O servidor ainda está terminando uma gravação anterior. O que você fez está guardado neste navegador e vai em seguida.'
/** Uma foi recusada e as de trás não saíram. */
export const O_RESTO_ESPERA = 'O resto está guardado neste navegador e vai na próxima tentativa.'
export const ARMAZENAMENTO_CHEIO = 'O armazenamento deste navegador está cheio. O que você fizer agora só fica guardado com esta aba aberta, até o servidor confirmar.'
/** O servidor respondeu várias vezes que não conseguiu, e a escrita saiu da fila. */
export const desistiu = (oque?: string) => `o servidor tentou várias vezes e não conseguiu gravar ${oque ?? 'a sua última mudança'}. Confira e faça de novo.`

/** A ação esperava a fila, e a sessão de quem pediu acabou antes de ela sair. */
export const SESSAO_ACABOU_ANTES = 'a sua sessão terminou neste navegador antes de isto ser enviado. Confira e faça de novo.'
/** A decisão de um cartão não espera a rede nem a pessoa voltar. */
export const decisaoParada = (oque = 'um cartão', talvez = false) =>
  talvez ? `a resposta sobre a sua decisão não chegou (${oque}). Não decida de novo: assim que o servidor responder, o cartão mostra o que valeu. O que a decisão faz espera junto, e só vai se ela tiver valido.` : `a sua decisão sobre ${oque} não foi enviada. Veja o cartão e decida de novo.`
/** A correção de um cartão vale para a decisão que vem depois dela: também não espera. */
export const correcaoParada = (oque = 'um cartão', talvez = false) =>
  talvez ? `a resposta sobre a sua correção não chegou (${oque}). Assim que o servidor responder, o cartão mostra o que valeu, e você decide.` : `a sua correção não foi enviada (${oque}). Veja o cartão, que voltou ao que era, e corrija de novo.`
/** A resposta tinha se perdido, e o servidor disse que a decisão está gravada. */
export const decisaoValeu = (oque = 'um cartão') => `a sua decisão sobre ${oque}. O que ela faz também vai.`
/** A resposta tinha se perdido, e o servidor disse que ela não gravou. `quem`: quem decidiu o cartão antes. */
export const decisaoNaoValeu = (oque = 'um cartão', quem?: { nome: string; recusou: boolean } | null) =>
  quem ? `${quem.nome} já tinha ${quem.recusou ? 'recusado' : 'aprovado'} ${oque}. A sua decisão não valeu, e nada do que ela faria foi feito.` : `a sua decisão sobre ${oque}, e nada do que ela faria foi feito. Veja o cartão e decida de novo.`
/** O mesmo, com a correção de um cartão: ele espera a resposta para poder ser decidido. */
export const correcaoValeu = (oque = 'um cartão') => `a sua correção (${oque}). O cartão já mostra o valor novo e espera a sua decisão.`
export const correcaoNaoValeu = (oque = 'um cartão') => `a sua correção (${oque}). O cartão mostra o que vale agora: corrija de novo, se ainda for o caso.`
export const CARTAO_CONFERINDO = 'O servidor ainda não respondeu sobre este cartão. Assim que ele responder, o cartão mostra o que valeu, e você decide.'
/** Não deu para saber, nem perguntando ao servidor. */
export const decisaoSemResposta = (oque = 'um cartão') => `não consegui confirmar a sua decisão sobre ${oque}, e o que ela faria não foi feito. Veja o cartão e confira.`
/** A decisão valeu, e algo que ela faria esperava um serviço quando a página fechou ou a pessoa saiu. */
export const faltouDaDecisao = ({ nome, semEle }: { nome: string; semEle: string }) => `${nome.charAt(0).toUpperCase()}${nome.slice(1)} ${semEle}. A sua decisão valeu, mas a página ou a sessão acabou antes desta parte. Toque para abrir e refazer.`
/** O trabalho de um integrante que a pessoa pôs para andar, e a sessão ou a página dela acabou antes do fim. */
export const trabalhoParou = (titulos: string[]) => `${titulos.length > 1 ? 'Pararam' : 'Parou'} no meio: ${algunsNomes(titulos)}. A página ou a sua sessão acabou antes do fim. Confira o que falta e peça de novo.`
/** Os três primeiros nomes e quantos são os outros. */
export const algunsNomes = (nomes: string[]) => {
  const citados = nomes.length > 4 ? [...nomes.slice(0, 3), `mais ${nomes.length - 3}`] : nomes
  return [citados.slice(0, -1).join(', '), citados.at(-1)].filter(Boolean).join(' e ')
}
/** O mesmo, quando são vários da mesma tela. */
export const faltaramDaDecisao = (nomes: string[]) => `Falta concluir ${algunsNomes(nomes)}. A sua decisão valeu, mas a página ou a sessão acabou antes desta parte. Toque para abrir e refazer.`
/** O efeito que esperava, e a linha que ele mudaria já é outra: outra pessoa mexeu nela antes. */
export const efeitoPorCima = (oque = 'um registro', d: { quem?: unknown; fez?: unknown; foi_voce?: unknown } | null | undefined, cartao = 'um cartão') =>
  `${d?.foi_voce ? 'Você' : typeof d?.quem === 'string' ? d.quem : 'Outra pessoa'} já tinha mudado ${oque}${typeof d?.fez === 'string' ? ` (“${d.fez}”)` : ''}, e o que a sua decisão sobre ${cartao} faria ali não foi feito. A decisão valeu: confira ${oque} e faça o que faltar.`
/** O efeito que esperou demais: um prazo, um mês ou uma mensagem já podem ser outros. */
export const efeitoVencido = (cartao = 'um cartão', dia: string, horas: number) => `era efeito da sua decisão de ${dia} sobre ${cartao}, passou de ${horas} horas sem ser enviado e não vai mais. A decisão valeu: confira e faça o que faltar.`
/** Alguém apagou, na tela de entrada, efeitos de decisões que valeram. */
export const efeitosApagados = (nomes: string[], quando: string) => `${algunsNomes(nomes)}: faltava enviar isto de decisões suas, e foi apagado nesta máquina em ${quando}. Confira e faça o que faltar.`
/** Ficou no navegador além do prazo: o conteúdo é apagado, e a pessoa só fica sabendo que havia algo. */
export const passouDoPrazo = (dia: string, dias: number) => `o que você fez em ${dia} ficou neste navegador por mais de ${dias} dias, foi apagado e não vai mais. Confira e refaça o que faltar.`
/** Alguém apagou, na tela de entrada, o que esperava por ela. */
export const apagadoNestaMaquina = (quando: string) => `o que estava por enviar foi apagado nesta máquina em ${quando}. Confira e refaça o que faltar.`
export const avisoApagado = (quando: string) => `um aviso que você ainda não tinha lido foi apagado nesta máquina em ${quando}. Confira o que fez por último.`

/** A sessão caiu com o pedido já mandado e sem resposta: dizer "não foi gravado" poderia ser falso, e refazer duplicaria. */
export const sessaoCaiuNoMeio = (oque?: string, eAgora = 'Saia, entre de novo e confira antes de refazer.') => `a sua sessão caiu antes da resposta sobre ${oque ?? 'a sua última mudança'}. ${eAgora}`

/** Uma recusa, do jeito que se diz à pessoa. `talvez`: o pedido já tinha sido mandado, e pode ter sido gravado. */
export interface RecusaDita {
  pessoa: string
  oque?: string
  talvez?: boolean
  /** Não é recusa: é a decisão em dúvida que o servidor confirmou. */
  valeu?: boolean
}
/** O servidor recusou a sessão antes de olhar o pedido. Se ele já tinha ido uma vez sem resposta, ninguém sabe se gravou. */
export function semSessao(oque: string | undefined, semResposta: boolean): RecusaDita {
  return semResposta ? { pessoa: sessaoCaiuNoMeio(oque), talvez: true } : { pessoa: sessaoCaiu(oque) }
}
export function recusaParaPessoa(json: Record<string, unknown> | undefined, oque?: string, semResposta = false): RecusaDita {
  const codigo = String(json?.codigo ?? '')
  // Sem código, o texto não é do servidor da Heild: seria a página de erro do caminho até ele.
  const mensagem = codigo && typeof json?.mensagem === 'string' ? json.mensagem.trim() : ''
  if (codigo === 'USE_FERRAMENTA_TIPADA') return { pessoa: 'Esta ação ainda não funciona por esta tela.' }
  if (DA_SESSAO.has(codigo) || (codigo === 'CONTA_INATIVA' && semResposta)) return semSessao(oque, semResposta)
  return { pessoa: !mensagem || SO_NO_CONSOLE.has(codigo) ? 'O servidor não aceitou esta ação.' : mensagem }
}

/** O que o lote pulou. O servidor manda o texto de cada motivo uma vez, e os que não couberam na lista vêm só contados. */
export function puladosDoLote(dados: unknown): { item_id?: string; motivo: string }[] {
  const d = (dados ?? {}) as { recusados?: { item_id?: string; codigo?: string; encerrado?: boolean }[]; motivos?: Record<string, string>; recusados_a_mais?: number }
  return [
    ...(d.recusados ?? []).filter((x) => !x.encerrado).map((x) => ({ item_id: x.item_id, motivo: d.motivos?.[x.codigo ?? ''] ?? 'O servidor não aceitou este item.' })),
    ...Array.from({ length: d.recusados_a_mais ?? 0 }, () => ({ motivo: 'Outros itens do lote não entraram: confira a lista.' })),
  ]
}

/**
 * Um motivo e, se ele não diz, quais eram as escritas: a pessoa pode já ter feito outra, que gravou. As de nome
 * igual são contadas, e as que não têm nome entram no total.
 */
const comOQue = (pessoa: string, oques: (string | undefined)[]) => {
  const frase = /[.!?]$/.test(pessoa) ? pessoa : `${pessoa}.`
  const nomes = new Map<string, number>()
  for (const o of oques) if (o && !pessoa.includes(o)) nomes.set(o, (nomes.get(o) ?? 0) + 1)
  if (!nomes.size) return oques.length > 1 ? `${frase} Foram ${oques.length}.` : pessoa
  const citadas = [...nomes].slice(0, 3)
  const resto = oques.length - citadas.reduce((n, [, vezes]) => n + vezes, 0)
  const lista = [...citadas.map(([o, vezes]) => (vezes > 1 ? `${o} (${vezes} vezes)` : o)), ...(resto ? [`mais ${resto}`] : [])]
  return `${frase} ${oques.length === 1 ? 'Era' : 'Eram'} ${[lista.slice(0, -1).join(', '), lista.at(-1)].filter(Boolean).join(' e ')}.`
}
const juntar = (recusas: RecusaDita[]) => {
  const motivos = new Map<string, (string | undefined)[]>()
  for (const { pessoa, oque } of recusas) motivos.set(pessoa, [...(motivos.get(pessoa) ?? []), oque])
  const frases = [...motivos].map(([pessoa, oques]) => comOQue(pessoa, oques))
  return frases.map((f, i) => (i < frases.length - 1 && !/[.!?]$/.test(f) ? `${f}.` : f)).join(' ')
}
export function avisoDeRecusa(recusas: RecusaDita[]): string {
  const [certas, incertas, valeram] = [recusas.filter((r) => !r.talvez && !r.valeu), recusas.filter((r) => r.talvez), recusas.filter((r) => r.valeu)]
  const partes = [valeram.length && `Foi gravado: ${juntar(valeram)}`, certas.length && `Não foi gravado: ${juntar(certas)}`, incertas.length && `Pode ter sido gravado ou não: ${juntar(incertas)}`].filter(Boolean) as string[]
  return partes.map((x, i) => (i < partes.length - 1 && !/[.!?]$/.test(x) ? `${x}.` : x)).join(' ')
}

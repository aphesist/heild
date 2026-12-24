/**
 * A recusa do servidor em palavras de quem usa a tela. A tela mostra o feito antes da resposta: quando o
 * servidor recusa, a mudança sai e a loja mostra esta frase. O texto técnico fica no console.
 */

/** Recusa que a pessoa não resolve: o texto do servidor fala de tabela, campo e ferramenta, e fica no console. */
const SO_NO_CONSOLE = new Set(['USE_FERRAMENTA_TIPADA', 'OPERACAO_DESCONHECIDA', 'FERRAMENTA_DESCONHECIDA', 'TABELA_SEM_REGRA', 'ENTRADA_INVALIDA', 'CAMPO_OBRIGATORIO', 'RESTRICAO_DO_BANCO', 'ID_EM_USO', 'CHAVE_REUSADA', 'FALTA_CHAVE_IDEMPOTENCIA', 'DEMONSTRACAO_DESLIGADA', 'ERRO_INTERNO', 'FORA_DO_ESCRITORIO'])
const DA_SESSAO = new Set(['SEM_SESSAO', 'SESSAO_INVALIDA', 'CONTA_SEM_VINCULO', 'EXIGE_MFA'])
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

export function recusaParaPessoa(json: Record<string, unknown> | undefined, oque?: string): string {
  // Sem código, o texto não é do servidor da Heild: seria a página de erro do caminho até ele.
  const mensagem = json?.codigo && typeof json.mensagem === 'string' ? json.mensagem.trim() : ''
  if (json?.codigo === 'USE_FERRAMENTA_TIPADA') return 'Esta ação ainda não funciona por esta tela.'
  if (DA_SESSAO.has(String(json?.codigo))) return sessaoCaiu(oque)
  return !mensagem || SO_NO_CONSOLE.has(String(json?.codigo)) ? 'O servidor não aceitou esta ação.' : mensagem
}
export function avisoDeRecusa(motivos: string[]): string {
  const [primeiro, ...outros] = [...new Set(motivos)]
  return `Não foi gravado: ${primeiro}${outros.length ? ` E mais ${outros.length === 1 ? 'um motivo' : `${outros.length} motivos`}.` : ''}`
}

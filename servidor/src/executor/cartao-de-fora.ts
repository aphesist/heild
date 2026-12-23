import { canonizar } from '@heild/dominio'
import { ErroApi } from './erro.ts'

/**
 * O cartão de uma proposta de fora só muda pela decisão: a marca, a prévia e o comando são do
 * servidor. Sem isto, qualquer conta da equipe trocaria o que a pessoa lê antes de aprovar, porque
 * `cartao.atualizar` aceita `extras` inteiro. E ninguém cria um cartão já marcado.
 */
const FIXOS = ['ferramenta', 'argumentos', 'argumentos_hash', 'resumo_humano', 'pedido_por_tipo', 'pedido_por_id', 'usuario_dono_id', 'pode_aprovar', 'expira_em']
const FIXOS_EXTRAS = ['mcp_aberto', 'argumentos_tela', 'argumentos_todos']
export function protegerCartaoDeFora(antes: Record<string, unknown> | undefined, linha: Record<string, unknown>): void {
  const [de, para] = [(antes?.extras ?? {}) as Record<string, unknown>, (linha.extras ?? {}) as Record<string, unknown>]
  if (!de.mcp_aberto && !para.mcp_aberto) return
  const mudou = (a: unknown, b: unknown) => canonizar(a ?? null) !== canonizar(b ?? null)
  const campo = !antes || !de.mcp_aberto ? 'extras.mcp_aberto' : (FIXOS_EXTRAS.filter((k) => mudou(de[k], para[k])).map((k) => `extras.${k}`)[0] ?? FIXOS.find((k) => mudou(antes[k], linha[k])) ?? (antes.status !== 'pendente' && linha.status === 'pendente' ? 'status' : undefined))
  if (campo) throw new ErroApi('IMUTAVEL', { campo: `cartao_aprovacao.${campo}`, mensagem: 'O cartão de uma proposta de assistente não se cria nem se edita à mão: só se decide.' })
}

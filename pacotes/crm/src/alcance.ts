import { autorizarFerramenta, carregarPerfil, ErroPermissao, ErroRegra, metadadosDoCatalogo, type Alvo, type ContextoExec, type Tx } from '@heild/processos'
import { contatoDaIdentidade, lerConversa, type Contato, type Conversa } from './conversa.ts'

/**
 * A ordem de toda ferramenta do CRM: quem pede vê a coisa; de quem ela é; em que estado está.
 * O que a pessoa não vê responde igual ao que não existe, e nada do que se confere depois (nome, texto, setor, estado)
 * chega a ela. Por isso toda leitura de `carregar` passa por aqui antes de qualquer outra conferência.
 * Quem guarda a regra é `testes/ordem.test.ts`, que percorre o catálogo.
 */
const caixa = metadadosDoCatalogo('conversa.listar')!

/** Na decisão e no pedido do sistema, quem lê a recusa já vê o cartão ou o registro: vale a frase de `autorizar`. */
export type CtxDaLeitura = ContextoExec & { pelo_cartao?: boolean; /** Pode fazer isto aqui, e não só ver: lança `ErroPermissao`. Quem o põe é a porta comum (`nucleo.ts`). */ autorizar?: (alvo: Alvo) => void }

/** Vê, pela regra da própria caixa: setor e carteira. Sem setor no alvo, só a carteira. */
export const ve = (ctx: Pick<ContextoExec, 'ator'>, alvo: Alvo) => autorizarFerramenta(ctx, caixa, alvo).permitido
export function exigirVer(ctx: CtxDaLeitura, alvo: Alvo, ausente: ErroRegra): void {
  if (!ctx.pelo_cartao && !ve(ctx, alvo)) throw ausente
}
/** Vê e pode: depois disto, a leitura já pode dizer o que achou. */
function exigir(ctx: CtxDaLeitura, alvo: Alvo, ausente: ErroRegra): void {
  exigirVer(ctx, alvo, ausente)
  ctx.autorizar?.(alvo)
}
/** O que impede a conta de usar o CRM, seja qual for o alvo (módulo, bloqueio): isso se diz. */
export function impedimentoDaConta(ctx: ContextoExec): string | null {
  const d = autorizarFerramenta(ctx, caixa, {})
  return d.permitido ? null : d.motivo
}

export const naoAchou = (o_que: string, campo: string) => new ErroRegra('NAO_ENCONTRADO', o_que, campo)
export const ehNaoAchou = (e: unknown): e is ErroRegra => e instanceof ErroRegra && e.codigo === 'NAO_ENCONTRADO'

/** A conversa que quem pede vê, travada. `ausente`: o que responder quando se pediu outra coisa (a mensagem dela). */
export async function conversaDe(tx: Tx, ctx: CtxDaLeitura, id: string, o: { travar?: boolean; ausente?: ErroRegra } = {}): Promise<Conversa> {
  const ausente = o.ausente ?? naoAchou('Conversa não encontrada.', 'conversa_id')
  const c = await lerConversa(tx, id, o.travar ?? true).catch((e) => { throw ehNaoAchou(e) ? ausente : e })
  exigir(ctx, { setor_id: c.setor_id, cliente_id: c.cliente_id }, ausente)
  return c
}
/** O contato, para falar por um setor: primeiro se quem pede é do setor, depois se o contato é de um cliente que ele vê. */
export async function contatoDe(tx: Tx, ctx: CtxDaLeitura, identidade_id: string, setor_id: string, ferramenta: string): Promise<Contato> {
  const d = ctx.pelo_cartao ? null : autorizarFerramenta(ctx, caixa, { setor_id })
  if (d && !d.permitido) throw new ErroPermissao(ferramenta, d.motivo)
  const k = await contatoDaIdentidade(tx, identidade_id)
  exigir(ctx, { setor_id, cliente_id: k.cliente_id }, naoAchou('Contato não encontrado.', 'identidade_id'))
  return k
}
/** Os anexos existem e quem pede os vê: o de um cliente fora da carteira, ou que chegou numa conversa que não se abre, não existe. */
export async function anexosDe(tx: Tx, ctx: CtxDaLeitura, ids: string[]): Promise<void> {
  if (ctx.pelo_cartao || !ids.length) return
  const l = await tx`
    select d.cliente_id, c.id as conversa_id, c.setor_id, c.cliente_id as cliente_da_conversa from documento d
    left join mensagem m on m.id = d.mensagem_id and d.cliente_id is null left join conversa c on c.id = m.conversa_id where d.id = any(${ids}) and d.arquivado_em is null`
  const visto = (d: (typeof l)[number]) => (d.conversa_id ? ve(ctx, { setor_id: d.setor_id, cliente_id: d.cliente_da_conversa }) : ve(ctx, { cliente_id: d.cliente_id }))
  if (l.length !== new Set(ids).size || !l.every(visto)) throw new ErroRegra('DOCUMENTO_INEXISTENTE', 'Um dos anexos não foi encontrado.', 'documento_ids')
}
/** Quem vai ler a resposta: aprovado um cartão, a pessoa que aprovou, e não o integrante que pediu. */
export async function quemLe(tx: Tx, ctx: ContextoExec, aprovada_por: { usuario_id: string } | null): Promise<Pick<ContextoExec, 'ator'>> {
  const perfil = aprovada_por && (await carregarPerfil(tx, aprovada_por.usuario_id))
  return perfil ? { ator: { tipo: 'pessoa', perfil } } : ctx
}

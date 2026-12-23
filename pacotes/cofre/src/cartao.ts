import { argumentosEfetivos, autorizarPerfil, carregarPerfil, colunasDaDecisao, decisaoAssinada, hashDe, metadadosDoCatalogo, type ChavesDoSelo, type DecisaoDoCartao, type Ferramenta, type Tx } from '@heild/processos'

/**
 * O cartão autoriza ESTE ato? Roda na transação do escritório, então cartão de outro não é achado. Os
 * conectores conferem antes de começar; o cofre confere de novo antes de usar o certificado. Vale só se:
 *  - é da ferramenta certa, e a entrada que vai sair é a que está nele (o cliente é o do pedido, nunca
 *    um que veio dentro da entrada). Num `editado_e_aprovado`, o que está nele é a edição;
 *  - o hash gravado é o do pedido gravado;
 *  - decidiu uma pessoa do escritório que estava entre as que podiam (`pode_aprovar` guarda as contas),
 *    antes de o cartão expirar, e que ainda pode: conta ativa, com o setor e o cliente de agora;
 *  - nasceu de uma execução do motor que não foi cancelada;
 *  - ainda não foi usado: depois que o órgão aceitou, o mesmo cartão não assina nem envia de novo;
 *  - a API assinou esta decisão. Sem chave para conferir, não autoriza: só `dispensado` dispensa.
 */
export async function cartaoAutoriza(tx: Tx, c: { cartao_id: string | null | undefined; ferramenta: string; cliente_id: string | null; entrada: Record<string, unknown> | null | undefined; chaves_do_selo: ChavesDoSelo | null | undefined }): Promise<boolean> {
  if (!c.cartao_id || !c.entrada || Object.hasOwn(c.entrada, 'cliente_id')) return false
  const [l] = await tx`
    select ${colunasDaDecisao(tx)},
      c.decidido_por = any(c.pode_aprovar) as decidiu_quem_podia,
      (select e.setor from execucao e where e.escritorio_id = c.escritorio_id and e.id = c.execucao_id and e.estado <> 'cancelada') as setor,
      exists (select 1 from credencial_uso s where s.escritorio_id = c.escritorio_id and s.cartao_id = c.id and s.aceito_em is not null) as usado
    from cartao_aprovacao c where c.id = ${c.cartao_id}`
  if (!l || (l.status !== 'aprovado' && l.status !== 'editado_e_aprovado') || l.tipo !== 'aprovacao' || l.ferramenta !== c.ferramenta) return false
  if (!l.decidiu_quem_podia || !l.setor || l.usado) return false
  if (l.expira_em && new Date(l.decidido_em).getTime() > new Date(l.expira_em).getTime()) return false
  const pessoa = await carregarPerfil(tx, l.decidido_por as string)
  // Ferramenta fora do catálogo: pelo menos o setor da execução.
  const f = metadadosDoCatalogo(c.ferramenta) ?? ({ nome: c.ferramenta, modulo: 'painel', nivel: 'executar', setor: 'alvo' } as Ferramenta)
  if (!pessoa || !autorizarPerfil(pessoa, f, { setor_id: l.setor as string, cliente_id: c.cliente_id }).permitido) return false
  const argumentos = { ...c.entrada, ...(c.cliente_id ? { cliente_id: c.cliente_id } : {}) }
  if (!l.argumentos_hash || l.argumentos_hash !== hashDe(l.argumentos) || hashDe(argumentosEfetivos(l as unknown as DecisaoDoCartao)) !== hashDe(argumentos)) return false
  return decisaoAssinada(l as unknown as DecisaoDoCartao, l.selo, c.chaves_do_selo)
}

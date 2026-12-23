import { z } from 'zod'
import { carteiraDe, OutroSistema, ServicoAutorizado, TipoCredencial } from '@heild/cofre'
import { definirFerramenta, ErroPermissao, ErroRegra, metadadosDoCatalogo, type ContextoExec, type DefinicaoFerramenta, type Envelope } from '@heild/processos'
import { comEscritorio, mesDe } from './base.ts'
import { ErroConector } from './contrato.ts'
import type { Conectores } from './estrutura.ts'
import { metasConectores } from './metas.ts'

const Id = z.string().min(1).max(80)
const NomeConector = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/)
const ok = (dados: unknown): Envelope => ({ resultado: 'ok', dados })

/** Erro de conector com o código fixo e, no limite do órgão, a hora em que dá para tentar de novo. */
export async function comErroDeConector(f: () => Promise<Envelope>): Promise<Envelope> {
  try {
    return await f()
  } catch (e) {
    if (!(e instanceof ErroConector)) throw e
    return { resultado: 'erro', codigo: e.codigo, campo: null, mensagem: e.message, acao_sugerida: e.tentar_de_novo_em ? { tentar_de_novo_em: e.tentar_de_novo_em.toISOString() } : null }
  }
}

/**
 * O aceite próprio da manifestação conclusiva, que o cliente dá no app. PROPOSTA: o texto espera a revisão
 * do dono da Heild (e do jurídico) antes do primeiro cliente. Mudou o texto, muda a versão.
 */
export const ACEITE_CONCLUSIVA = {
  versao: 'conclusiva-proposta-1',
  texto: 'Autorizo o escritório a registrar na SEFAZ, com o meu certificado, a manifestação das notas emitidas contra a minha empresa: confirmação da operação, desconhecimento ou operação não realizada. Cada registro é aprovado por uma pessoa do escritório, vale perante o fisco e o fornecedor, e não se desfaz.',
} as const

const doApp = (ctx: ContextoExec, nome: string) => {
  if (ctx.ator.tipo !== 'pessoa_cliente' || !ctx.ator.cliente_id) throw new ErroPermissao(nome, 'Isto é do app do cliente.')
}

/** As ferramentas de Configurações, Conectores, e as do certificado no app do cliente. `c` só existe na execução. */
export function ferramentasDosConectores(c: () => Conectores): DefinicaoFerramenta[] {
  const definir = <E extends z.ZodObject>(nome: string, descricao_modelo: string, entrada: E, executar: (e: z.infer<E>, ctx: ContextoExec) => Promise<Envelope>, o: { mcp?: boolean; alvo?: (e: z.infer<E>, ctx: ContextoExec) => Promise<{ cliente_id: string | null }> } = {}) =>
    definirFerramenta({ nome, versao: 1, descricao_modelo, entrada, meta: metasConectores.find((m) => m.nome === nome) ?? metadadosDoCatalogo(nome)!, exposta_mcp: o.mcp ?? false, recorte: 'geral', ...(o.alvo ? { alvo: (e: z.infer<E>, ctx: ContextoExec) => o.alvo!(e, ctx) } : {}), executar: (e, ctx) => comErroDeConector(() => executar(e as z.infer<E>, ctx)) }) as unknown as DefinicaoFerramenta

  /** O cliente da credencial é o alvo: quem trabalha por carteira só mexe nas dos clientes dele. */
  const daCredencial = async (e: { credencial_id: string }, ctx: ContextoExec) => ({ cliente_id: await comEscritorio(c().d.sql, ctx.escritorio_id, async (tx) => ((await tx`select cliente_id from credencial where id = ${e.credencial_id}`)[0]?.cliente_id as string | null | undefined) ?? null) })

  const Conexao = { conector: NomeConector, conexao_id: Id.optional() }
  const Configuracao = z.record(z.string().max(60), z.unknown())
  const Vincular = z.object({ credencial_id: Id, servicos_autorizados: z.array(ServicoAutorizado).min(1).max(10), termo_versao: z.string().min(1).max(40), compartilhada_com: z.array(z.string().max(80)).max(20).optional(), outro_sistema: OutroSistema.optional() }).strict()

  return [
    definir('conector.ver', 'Conectores do escritório: situação, saúde, custo do mês contra o teto e o que está parado esperando uma pessoa.', z.object({ conector: NomeConector.optional() }).strict(), async (e, ctx) => ok({ ...(await c().ver(ctx, e)), parados: await c().parados(ctx, e) }), { mcp: true }),
    definir('conector.habilitar', 'Habilita um fornecedor e registra o aceite do termo dele. Sem `ambiente`, liga no de teste; para valer, diga "producao". Governo gratuito não precisa: liga sozinho, em produção, com o certificado; nele, `ambiente` é obrigatório.', z.object({ conector: NomeConector, apelido: z.string().min(1).max(40).optional(), configuracao: Configuracao.optional(), ambiente: z.enum(['producao', 'teste']).optional(), aceita_termo: z.literal(true) }).strict(), async (e, ctx) => ok(await c().habilitar(ctx, e))),
    definir('conector.configurar', 'Muda a configuração de uma conexão (nunca segredo: esse vai pelo cofre).', z.object({ ...Conexao, configuracao: Configuracao }).strict(), async (e, ctx) => ok(await c().configurar(ctx, e))),
    definir('conector.testar', 'Faz uma chamada barata ao fornecedor para provar que a conexão funciona.', z.object(Conexao).strict(), async (e, ctx) => ok(await c().testar(ctx, e))),
    definir('conector.pausar', 'Pausa, retoma ou desliga uma conexão. Pausar guarda o ponto da captura; retomar continua dali.', z.object({ ...Conexao, acao: z.enum(['pausar', 'retomar', 'desligar']), motivo: z.string().min(3).max(300).optional() }).strict(), async (e, ctx) => ok(await c().mudarSituacao(ctx, e))),
    definir('conector.teto', 'Teto de gasto do mês, de um conector ou do escritório inteiro (sem `conector`). Em 80% avisa; em 100% as chamadas automáticas param.', z.object({ conector: NomeConector.optional(), conexao_id: Id.optional(), teto_centavos: z.number().int().min(0).max(100_000_000).nullable() }).strict(), async (e, ctx) => ok(await c().mudarTeto(ctx, e))),
    definir('rotina.reprocessar', 'Tenta de novo o que parou (captura, documento ou envio), pelo id que `conector.ver` lista em `parados`. Envio em dúvida que uma pessoa conferiu no portal: `saiu` com o protocolo registra que entrou, e ele conclui quando o órgão mostrar; `confirmo_que_nao_saiu` manda enviar. Se o órgão recusou, mande em `recusa_vista` o `codigo_externo` da lista.', z.object({ id: z.string().min(3).max(300), confirmo_que_nao_saiu: z.boolean().optional(), recusa_vista: z.string().max(80).optional(), saiu: z.object({ protocolo: z.string().regex(/^\d{15}$/, 'O protocolo tem 15 números.') }).strict().optional(), motivo: z.string().min(3).max(300).optional() }).strict(), async (e, ctx) => ok(await c().reprocessar(ctx, e))),

    definir('credencial.listar', 'Credenciais do escritório e dos clientes: titular, validade, situação e serviços autorizados. Nunca o segredo.', z.object({ cliente_id: Id.optional(), tipo: TipoCredencial.optional(), situacao: z.enum(['a_vincular', 'ativa', 'vencida', 'revogada', 'substituida']).optional(), limite: z.number().int().min(1).max(100).optional(), depois_de: Id.optional() }).strict(), async (e, ctx) => ok(await c().credenciais.listar(ctx, e)), { mcp: true, alvo: async (e) => ({ cliente_id: e.cliente_id ?? null }) }),
    definir('credencial.usar', 'A trilha de uso de uma credencial: quem usou, para quê, quando e com que resultado. Não usa nem mostra o segredo.', z.object({ credencial_id: Id, limite: z.number().int().min(1).max(100).optional(), antes_de: z.number().int().positive().optional() }).strict(), async (e, ctx) => ok(await c().credenciais.usos(ctx, e.credencial_id, e)), { mcp: true, alvo: daCredencial }),
    definir('credencial.vincular', 'Aceita o termo de uma credencial que já está no cofre e liga o que ela permite. `outro_sistema` diz se outro programa já busca as notas deste CNPJ: só com "nao" a captura de NF-e e CT-e liga sozinha.', Vincular, async (e, ctx) => ok(await c().credenciais.vincular(ctx, e)), { alvo: daCredencial }),
    definir('credencial.rotacionar', 'Troca a credencial ativa pela nova que já está no cofre. A antiga deixa de valer na hora e fica guardada até a nova funcionar uma vez.', Vincular, async (e, ctx) => ok(await c().credenciais.vincular(ctx, { ...e, ferramenta: 'credencial.rotacionar' })), { alvo: daCredencial }),
    definir('credencial.revogar', 'Revoga: o que dependia dela para na hora, e o arquivo é apagado em 7 dias. Até lá, `credencial.desfazer_revogacao` traz de volta. O histórico de uso fica.', z.object({ credencial_id: Id, motivo: z.string().min(3).max(300) }).strict(), async (e, ctx) => ok(await c().credenciais.revogar(ctx, e)), { alvo: daCredencial }),
    definir('credencial.desfazer_revogacao', 'Traz de volta uma credencial revogada há menos de 7 dias, com o mesmo termo. Só um Administrador, e nunca a que o próprio cliente revogou nem a que passa do último aceite dele.', z.object({ credencial_id: Id }).strict(), async (e, ctx) => ok(await c().credenciais.desfazerRevogacao(ctx, e)), { alvo: daCredencial }),

    definir('credencial.listar_minhas', 'O certificado da empresa do cliente: validade, serviços autorizados e situação.', z.object({}).strict(), async (_e, ctx) => {
      doApp(ctx, 'credencial.listar_minhas')
      return ok({ ...(await c().credenciais.listar(ctx, {})), aceites: { manifestacao_conclusiva: ACEITE_CONCLUSIVA } })
    }),
    definir('credencial.vincular_minha', 'O cliente aceita o termo do certificado que enviou e escolhe os serviços. A manifestação conclusiva não tem volta e pede um aceite à parte: `aceite_conclusiva` com a versão do texto que `credencial.listar_minhas` devolve.', z.object({ credencial_id: Id, servicos_autorizados: z.array(z.enum(['captura', 'manifestacao_ciencia', 'manifestacao_conclusiva', 'emissao', 'consultas'])).min(1).max(5), termo_versao: z.string().min(1).max(40), aceite_conclusiva: z.string().max(40).optional(), outro_sistema: OutroSistema.optional() }).strict(), async ({ aceite_conclusiva, ...e }, ctx) => {
      doApp(ctx, 'credencial.vincular_minha')
      const conclusiva = e.servicos_autorizados.includes('manifestacao_conclusiva')
      if (conclusiva && aceite_conclusiva !== ACEITE_CONCLUSIVA.versao) throw new ErroRegra('ACEITE_CONCLUSIVA', `Para autorizar a manifestação conclusiva, leia e aceite: ${ACEITE_CONCLUSIVA.texto}`, 'aceite_conclusiva')
      return ok(await c().credenciais.vincular(ctx, { ...e, ...(conclusiva ? { aceites: [ACEITE_CONCLUSIVA.versao] } : {}), ferramenta: 'credencial.vincular_minha' }))
    }),
    definir('credencial.revogar_minha', 'O cliente revoga o próprio certificado: sai o que está em uso e tudo o que o escritório ainda guarda dele, mesmo que o id seja o de um antigo. `tambem_revogadas` diz o que saiu junto. Para na hora; o arquivo é apagado em 7 dias, e até lá ele pode desfazer.', z.object({ credencial_id: Id, motivo: z.string().min(3).max(300).optional() }).strict(), async (e, ctx) => {
      doApp(ctx, 'credencial.revogar_minha')
      return ok(await c().credenciais.revogar(ctx, { credencial_id: e.credencial_id, motivo: e.motivo ?? 'Revogado pelo cliente no app.', ferramenta: 'credencial.revogar_minha' }))
    }),
    definir('credencial.desfazer_revogacao_minha', 'O cliente traz de volta o certificado dele revogado há menos de 7 dias, com o mesmo termo.', z.object({ credencial_id: Id }).strict(), async (e, ctx) => {
      doApp(ctx, 'credencial.desfazer_revogacao_minha')
      return ok(await c().credenciais.desfazerRevogacao(ctx, { ...e, ferramenta: 'credencial.desfazer_revogacao_minha' }))
    }),

    definir('consumo.por_cliente', 'Quanto os conectores pagos custaram no mês, por cliente e por conector.', z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(), conector: NomeConector.optional() }).strict(), async (e, ctx) => {
      const mes = e.mes ?? mesDe(c().d.agora())
      const carteira = carteiraDe(ctx)
      const linhas = await comEscritorio(c().d.sql, ctx.escritorio_id, (tx) => tx`
        select nullif(k.cliente_id, '') as cliente_id, c.nome as cliente, k.conector_id as conector, sum(k.chamadas)::int as chamadas, sum(k.centavos)::float8 as centavos
        from conexao_consumo k left join cliente c on c.escritorio_id = k.escritorio_id and c.id = k.cliente_id
        where k.mes = ${mes} and (${e.conector ?? null}::text is null or k.conector_id = ${e.conector ?? null}) and (${carteira}::text[] is null or k.cliente_id = any(${carteira}))
        group by 1, 2, 3 having sum(k.chamadas) > 0 order by 5 desc, 1 limit 500`)
      return ok({ mes, linhas: linhas.map((l) => ({ ...l })) })
    }, { mcp: true }),
  ]
}

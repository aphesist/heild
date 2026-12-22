import { z } from 'zod'
import { soDocumento } from '@heild/cofre'
import { comErroDeConector, ErroConector, FILAS_CONECTORES, type AlvoCaptura, type Conectores } from '@heild/conectores'
import { comEscritorio, definirFerramenta, ErroHeild, metadadosDoCatalogo, type ContextoExec, type DefinicaoFerramenta, type Envelope, type PortaEventos, type Sql, type Tx } from '@heild/processos'
import type { CadastroCnpj } from './conectores/serpro.ts'
import { DOCUMENTOS, listarNotas, obterNota, perfilDeCaptura, saudeDaCaptura, verificarCompletude } from './consultas.ts'
import { metasNotas } from './metas.ts'

const Id = z.string().min(1).max(80)
const Competencia = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)
const Doc = z.enum(['nfe', 'cte', 'nfse'])
const ok = (dados: unknown): Envelope => ({ resultado: 'ok', dados })

export interface DependenciasNotas {
  sql: Sql
  eventos: PortaEventos
  conectores: () => Conectores
  /** Fonte gratuita do cadastro (Dados Abertos). Quando responde, a consulta paga não acontece. */
  fonte_aberta?: (p: { escritorio_id: string; cnpj: string }) => Promise<CadastroCnpj | null>
}

/** Os cálculos do dígito do CNPJ, com letra valendo o código dela menos 48 (IN RFB 2.229/2024). */
export function cnpjValido(c: string): boolean {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false
  const digito = (t: string) => {
    let soma = 0
    for (let i = t.length - 1, peso = 2; i >= 0; i--, peso = peso === 9 ? 2 : peso + 1) soma += (t.charCodeAt(i) - 48) * peso
    return soma % 11 < 2 ? 0 : 11 - (soma % 11)
  }
  return digito(c.slice(0, 12)) === Number(c[12]) && digito(c.slice(0, 13)) === Number(c[13])
}

/** As ferramentas de Notas, pelo mesmo registro da tela, do integrante e do MCP. */
export function ferramentasDeNotas(d: () => DependenciasNotas): DefinicaoFerramenta[] {
  const noBanco = <T>(ctx: ContextoExec, f: (tx: Tx) => Promise<T>) => comEscritorio(d().sql, ctx.escritorio_id, f)
  const definir = <E extends z.ZodObject>(nome: string, descricao_modelo: string, entrada: E, executar: (e: z.infer<E>, ctx: ContextoExec) => Promise<Envelope>, o: { mcp?: boolean; alvo?: (e: z.infer<E>, ctx: ContextoExec) => Promise<{ cliente_id: string | null }> } = {}) =>
    definirFerramenta({
      nome, versao: 1, descricao_modelo, entrada, meta: metasNotas.find((m) => m.nome === nome) ?? metadadosDoCatalogo(nome)!, exposta_mcp: o.mcp ?? true, recorte: nome.startsWith('cadastro.') ? 'geral' : 'notas',
      alvo: async (e: z.infer<E>, ctx: ContextoExec) => ({ setor_id: 'notas', ...(o.alvo ? await o.alvo(e, ctx) : { cliente_id: ((e as { cliente_id?: string }).cliente_id ?? null) as string | null }) }),
      executar: (e: z.infer<E>, ctx: ContextoExec) => comErroDeConector(() => executar(e, ctx)),
    }) as unknown as DefinicaoFerramenta

  const Filtro = z.object({ cliente_id: Id, competencia: Competencia.optional(), modelo: Doc.optional(), situacao: z.enum(['autorizada', 'cancelada', 'denegada', 'substituida']).optional(), busca: z.string().trim().min(1).max(60).optional(), depois_de: z.string().max(300).optional() }).strict()
  const Capturar = z.object({ cliente_id: Id, documento: Doc.optional() }).strict()
  const capturarAgora = (nome: string) => async (e: z.infer<typeof Capturar>, ctx: ContextoExec): Promise<Envelope> => {
    const c = d().conectores()
    const agora = c.d.agora()
    return noBanco(ctx, async (tx) => {
      const [cliente] = await tx`select nome from cliente where id = ${e.cliente_id}`
      if (!cliente) throw new ErroHeild('NAO_ENCONTRADO', 'Cliente não encontrado.', 'cliente_id')
      const caps = (e.documento ? [DOCUMENTOS[e.documento]] : Object.values(DOCUMENTOS)).map((x) => x.capacidade as string)
      const cursores = await tx`select escritorio_id, conexao_id, capacidade, alvo, situacao, motivo, nao_antes_de from conexao_cursor where cliente_id = ${e.cliente_id} and capacidade = any(${caps}) order by capacidade for update`
      if (!cursores.length) throw new ErroConector('CREDENCIAL', 'Falta o certificado A1 do cliente para capturar.')
      const capturas = []
      for (const k of cursores) {
        const espera = k.nao_antes_de && (k.nao_antes_de as Date) > agora ? (k.nao_antes_de as Date) : null
        const situacao = k.situacao === 'pausado' ? (k.motivo === 'escritorio' ? 'desligada' : 'sem_certificado') : espera ? 'esperando_o_orgao' : 'na_fila'
        capturas.push({ capacidade: k.capacidade as string, situacao, tentar_de_novo_em: situacao === 'esperando_o_orgao' ? espera!.toISOString() : null })
        if (situacao !== 'na_fila') continue
        const alvo: AlvoCaptura = { escritorio_id: ctx.escritorio_id, conexao_id: k.conexao_id, capacidade: k.capacidade, alvo: k.alvo }
        await tx`update conexao_cursor set proxima_em = ${agora} where conexao_id = ${alvo.conexao_id} and capacidade = ${alvo.capacidade} and alvo = ${alvo.alvo}`
        await c.d.enfileirar(tx, FILAS_CONECTORES.capturar, { ...alvo }, { singleton: `${alvo.conexao_id}:${alvo.capacidade}:${alvo.alvo}` })
      }
      if (!capturas.some((x) => x.situacao === 'na_fila')) {
        const quando = capturas.flatMap((x) => (x.tentar_de_novo_em ? [x.tentar_de_novo_em] : [])).sort()[0]
        if (quando) throw new ErroConector('LIMITE_EXTERNO', 'O órgão pede uma hora entre as consultas. A captura volta sozinha.', { tentar_de_novo_em: new Date(quando) })
        if (capturas.some((x) => x.situacao === 'desligada')) throw new ErroConector('CONEXAO_INATIVA', 'A captura deste cliente está desligada.')
        throw new ErroConector('CREDENCIAL', 'O certificado do cliente não está ativo.')
      }
      await d().eventos.gravar(tx, ctx, { nome, ferramenta: nome, nivel: 'executar', resultado: 'ok', texto: `Pediu a captura de notas de ${cliente.nome as string}`, cliente_id: e.cliente_id, setor: 'notas', argumentos_resumo: { capturas } })
      return ok({ capturas })
    })
  }

  return [
    definir('nota.listar_entradas', 'Notas recebidas pelo cliente (NF-e, CT-e, NFS-e): totais do filtro e 20 linhas por vez. Não traz o XML.', Filtro, async (e, ctx) => ok(await noBanco(ctx, (tx) => listarNotas(tx, 'entrada', e)))),
    definir('nota.listar_saidas', 'Notas emitidas pelo cliente: totais do filtro e 20 linhas por vez. Não traz o XML.', Filtro, async (e, ctx) => ok(await noBanco(ctx, (tx) => listarNotas(tx, 'saida', e)))),
    definir('nota.obter', 'Uma nota com partes, valores, tributos e os eventos dela (cancelamento, manifestação, carta de correção).', z.object({ nota_id: Id }).strict(), async (e, ctx) => ok(await noBanco(ctx, (tx) => obterNota(tx, e.nota_id))), {
      alvo: async (e, ctx) => ({ cliente_id: await noBanco(ctx, async (tx) => ((await tx`select cliente_id from nota where id = ${e.nota_id}`)[0]?.cliente_id as string | undefined) ?? null) }),
    }),
    definir('notas.verificar_completude', 'Confere se as notas do mês estão completas: buraco na numeração das saídas, nota só com resumo, captura parada e, se informada, a receita declarada contra as notas.', z.object({ cliente_id: Id, competencia: Competencia, receita_declarada_centavos: z.number().int().min(0).optional() }).strict(), async (e, ctx) => ok(await noBanco(ctx, (tx) => verificarCompletude(tx, e)))),
    definir('perfil_captura.obter', 'Por documento (NF-e de entrada e de saída, CT-e, NFS-e): o caminho da captura, a credencial e a cobertura; diz se falta o certificado A1.', z.object({ cliente_id: Id }).strict(), async (e, ctx) => ok(await noBanco(ctx, (tx) => perfilDeCaptura(tx, d().conectores().d.agora(), e.cliente_id)))),
    definir('captura.saude', 'Situação da captura por cliente e documento: última consulta, NSU, falha e quando volta.', z.object({ cliente_id: Id.optional(), so_com_problema: z.boolean().optional(), depois_de: z.string().max(200).optional() }).strict(), async (e, ctx) => ok(await noBanco(ctx, (tx) => saudeDaCaptura(tx, d().conectores().d.agora(), e)))),
    definir('notas.capturar_agora', 'Procura notas novas do cliente agora. Se o órgão pediu para esperar, devolve LIMITE_EXTERNO com a hora em que dá para tentar.', Capturar, capturarAgora('notas.capturar_agora')),
    definir('notas.forcar_captura', 'O botão "Capturar agora" da tela de Notas: o mesmo que `notas.capturar_agora`.', Capturar, capturarAgora('notas.forcar_captura'), { mcp: false }),
    definir('notas.configurar_captura', 'Liga ou desliga a captura de um documento de um cliente. Desligar guarda o ponto; ligar continua dali.', z.object({ cliente_id: Id, documento: Doc, ativa: z.boolean() }).strict(), async (e, ctx) => {
      const doc = DOCUMENTOS[e.documento]
      return noBanco(ctx, async (tx) => {
        const [cliente] = await tx`select nome from cliente where id = ${e.cliente_id}`
        if (!cliente) throw new ErroHeild('NAO_ENCONTRADO', 'Cliente não encontrado.', 'cliente_id')
        const mudou = await d().conectores().definirCapturaDoCliente(tx, { escritorio_id: ctx.escritorio_id, cliente_id: e.cliente_id, conector: doc.conector, capacidade: doc.capacidade, ativa: e.ativa })
        if (mudou) await d().eventos.gravar(tx, ctx, { nome: 'notas.configurar_captura', ferramenta: 'notas.configurar_captura', nivel: 'executar', resultado: 'ok', texto: `${e.ativa ? 'Ligou' : 'Desligou'} a captura de ${doc.nome} de ${cliente.nome as string}`, cliente_id: e.cliente_id, setor: 'notas', argumentos_resumo: { documento: e.documento, ativa: e.ativa } })
        return ok({ documento: e.documento, ativa: e.ativa, mudou })
      })
    }, { mcp: false }),
    definir('cadastro.consultar_cnpj', 'Cadastro de um CNPJ na Receita: razão social, situação, CNAE, endereço e, em `qsa` ou `empresa`, os sócios. Usa a fonte gratuita quando ela tem; a paga entra no custo do mês e fica guardada 30 dias.', z.object({ cnpj: z.string().min(14).max(20), nivel: z.enum(['basica', 'qsa', 'empresa']).default('basica'), cliente_id: Id.optional(), atualizar: z.object({ motivo: z.string().trim().min(3).max(200) }).strict().optional() }).strict(), async (e, ctx) => {
      const cnpj = soDocumento(e.cnpj)
      if (!cnpjValido(cnpj)) return { resultado: 'erro', codigo: 'ENTRADA_INVALIDA', campo: 'cnpj', mensagem: 'CNPJ inválido: confira os números.', acao_sugerida: null }
      if (e.nivel === 'basica' && !e.atualizar) {
        // Fonte gratuita fora do ar não impede a consulta: segue para a paga.
        const aberto = await d().fonte_aberta?.({ escritorio_id: ctx.escritorio_id, cnpj }).catch(() => null)
        if (aberto?.encontrado) return ok({ ...aberto, custo_centavos: 0, cache: false })
      }
      const r = await d().conectores().chamar<CadastroCnpj>({ escritorio_id: ctx.escritorio_id, conector: 'serpro_cnpj', capacidade: `cnpj.${e.nivel}`, entrada: { cnpj }, cliente_id: e.cliente_id ?? null, ...(e.atualizar ? { forcar: e.atualizar } : {}) }, ctx)
      return ok({ ...r.dados, custo_centavos: r.custo_centavos, cache: r.cache })
    }),
  ]
}

import { comEscritorio, comEscritorioNoPrazo, ErroHeild, ErroPermissao, ErroRegra, nomeDoAtor, type ContextoExec, type PortaEventos, type Sql, type Tx } from '@heild/processos'
import type { CredencialPublica, OutroSistema, ServicoAutorizado, TipoCredencial } from './contrato.ts'
import { eCertificado } from './politica.ts'

type Linha = Record<string, any>

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null)

/**
 * A data ainda não chegou? Aceita `Date` ou o texto que algumas conexões devolvem, e falha fechada:
 * o que não é data não está em dia. Comparar direto (`texto <= Date`) dá sempre falso e deixaria passar.
 */
export const emDia = (ate: unknown, agora: Date) => ate !== null && ate !== undefined && new Date(ate as string).getTime() > agora.getTime()

/** Os clientes que o ator alcança: `null` é todos. O integrante alcança o que o dono dele alcança. */
export function carteiraDe(ctx: ContextoExec): string[] | null {
  const a = ctx.ator
  if (a.tipo === 'pessoa_cliente') return a.cliente_id ? [a.cliente_id] : []
  const perfil = a.tipo === 'integrante' ? a.dono : a.tipo === 'sistema' ? null : a.perfil
  return perfil && perfil.papel !== 'administrador' && perfil.carteira_ligada ? perfil.carteira : null
}

/** O que sai de uma linha. A referência do cofre fica de fora de toda leitura (08, 3.2, regra 8). */
export const publica = (l: Linha): CredencialPublica => ({
  id: l.id,
  tipo: l.tipo,
  titular_tipo: l.titular_tipo,
  cliente_id: l.cliente_id,
  destino: l.destino,
  titular_nome: l.titular_nome,
  titular_documento: l.titular_documento,
  emissor: l.emissor,
  valido_de: iso(l.valido_de),
  valido_ate: iso(l.valido_ate),
  situacao: l.situacao,
  servicos_autorizados: l.servicos_autorizados,
  termo_versao: l.termo_versao,
  compartilhada_com: l.compartilhada_com,
  versao: l.versao,
  outro_sistema: l.outro_sistema,
  confirmada_em: iso(l.confirmada_em),
  ultimo_uso_em: iso(l.ultimo_uso_em),
  usos: Number(l.usos),
  apagar_em: iso(l.apagar_em ?? null),
})

/** Escritório ou cliente: quem é o titular de cada tipo que passa por arquivo ou token. */
export const NOME_DO_TIPO: Record<TipoCredencial, string> = {
  ecnpj_escritorio: 'e-CNPJ do escritório',
  a1_cliente: 'certificado A1',
  procuracao_rfb: 'procuração da Receita Federal',
  procuracao_estadual: 'procuração estadual',
  token_api: 'chave de API',
  oauth: 'conta conectada',
  chave_nuvem: 'chave de armazenamento',
}

/** Tantas revogações em um dia não são rotina: é engano em série, ou alguém com a conta de outro. */
export const REVOGACOES_EM_SERIE = 3
/** Régua do vencimento (08, 3.1): dias antes em que se avisa, uma vez cada. */
export const REGUA_VENCIMENTO = [30, 15, 5] as const

/**
 * Quem mexe em credencial é sempre gente: o integrante lê, e pede. O cliente só alcança o próprio A1.
 * A autorização da ferramenta já passou; esta é a regra que ela não tem como saber.
 */
export function exigirPessoa(ctx: ContextoExec, ferramenta: string) {
  if (ctx.ator.tipo === 'integrante') throw new ErroPermissao(ferramenta, 'Isto só uma pessoa faz. Peça a quem administra o escritório.')
}

const alcanca = (ctx: ContextoExec, l: Linha) => {
  if (ctx.ator.tipo === 'pessoa_cliente') return l.tipo === 'a1_cliente' && l.cliente_id === ctx.ator.cliente_id
  const carteira = carteiraDe(ctx)
  return !carteira || !l.cliente_id || carteira.includes(l.cliente_id)
}

/** A parte da credencial que mora no banco: metadados, termo, ciclo de vida e avisos. Nunca o segredo. */
export class Credenciais {
  private readonly sql: Sql
  private readonly eventos: PortaEventos
  private readonly agora: () => Date
  constructor(o: { sql: Sql; eventos: PortaEventos; agora?: () => Date }) {
    this.sql = o.sql
    this.eventos = o.eventos
    this.agora = o.agora ?? (() => new Date())
  }

  async listar(ctx: ContextoExec, f: { cliente_id?: string; tipo?: TipoCredencial; situacao?: string; limite?: number; depois_de?: string }) {
    const limite = Math.min(f.limite ?? 50, 100)
    const cliente = ctx.ator.tipo === 'pessoa_cliente' ? (ctx.ator.cliente_id ?? '') : (f.cliente_id ?? null)
    const carteira = carteiraDe(ctx)
    const linhas = await comEscritorio(this.sql, ctx.escritorio_id, (tx) => tx`
      select * from credencial
      where (${carteira}::text[] is null or cliente_id is null or cliente_id = any(${carteira})) and (${cliente}::text is null or cliente_id = ${cliente}) and (${f.tipo ?? null}::text is null or tipo = ${f.tipo ?? null})
        and (${f.situacao ?? null}::text is null or situacao = ${f.situacao ?? null})
        and (${f.depois_de ?? null}::text is null or (criado_em, id) < (select criado_em, id from credencial where id = ${f.depois_de ?? null}))
      order by criado_em desc, id desc limit ${limite + 1}`)
    const pagina = linhas.slice(0, limite)
    return { itens: pagina.map(publica), proximo: linhas.length > limite ? (pagina.at(-1)!.id as string) : null }
  }

  /** A trilha de uso de uma credencial: quem, para quê, quando e com que resultado. */
  async usos(ctx: ContextoExec, credencial_id: string, f: { limite?: number; antes_de?: number } = {}) {
    const limite = Math.min(f.limite ?? 50, 100)
    return comEscritorio(this.sql, ctx.escritorio_id, async (tx) => {
      const l = await this.obter(tx, ctx, credencial_id)
      const usos = await tx`
        select ordem, criado_em, conector_id, capacidade, servico, cliente_id, uso, chamador, host, metodo, status_http, situacao, codigo, cartao_id from credencial_uso
        where credencial_id = ${l.id} and (${f.antes_de ?? null}::bigint is null or ordem < ${f.antes_de ?? null})
        order by ordem desc limit ${limite + 1}`
      const pagina = usos.slice(0, limite)
      return {
        credencial: publica(l),
        usos: pagina.map((u) => ({ em: iso(u.criado_em), por: `Conector ${u.conector_id}`, resultado: u.situacao, conector: u.conector_id, capacidade: u.capacidade, servico: u.servico, cliente_id: u.cliente_id, uso: u.uso, processo: u.chamador, host: u.host, metodo: u.metodo, status: u.status_http, codigo: u.codigo, cartao_id: u.cartao_id })),
        proximo: usos.length > limite ? Number(pagina.at(-1)!.ordem) : null,
      }
    })
  }

  private async obter(tx: Tx, ctx: ContextoExec, id: string, travar = false): Promise<Linha> {
    const [l] = travar ? await tx`select * from credencial where id = ${id} for update` : await tx`select * from credencial where id = ${id}`
    // Para quem não pode ver, a credencial não existe: nada confirma que o id é de outro cliente.
    if (!l || !alcanca(ctx, l)) throw new ErroHeild('NAO_ENCONTRADO', 'Credencial não encontrada.', 'credencial_id')
    return l
  }

  /**
   * Aceite do termo: a credencial que chegou ao cofre passa a valer, com os serviços autorizados.
   * Se o titular já tinha uma ativa do mesmo tipo, ela vira `substituida` (rotação) e o arquivo dela
   * fica guardado até a nova funcionar uma vez: até lá, vincular a antiga de novo desfaz a troca.
   * O último aceite do cliente é o teto, mesmo que aquela credencial tenha vencido ou sido trocada: a
   * equipe pode restringir, nunca ampliar nem mudar o termo. Se o cliente revogou, só ele aceita de novo.
   * Repetir não muda nada.
   */
  async vincular(ctx: ContextoExec, e: { credencial_id: string; servicos_autorizados: ServicoAutorizado[]; termo_versao: string; compartilhada_com?: string[]; outro_sistema?: OutroSistema; aceites?: string[]; ferramenta?: string }): Promise<CredencialPublica> {
    const ferramenta = e.ferramenta ?? 'credencial.vincular'
    exigirPessoa(ctx, ferramenta)
    return comEscritorioNoPrazo(this.sql, ctx.escritorio_id, async (tx) => {
      const l = await this.obter(tx, ctx, e.credencial_id, true)
      const outro_sistema = e.outro_sistema ?? l.outro_sistema ?? null
      const daEquipe = ctx.ator.tipo !== 'pessoa_cliente'
      // O cliente que aceita o que a equipe já tinha vinculado não repete: o aceite passa a ser dele.
      if (l.situacao === 'ativa' && (daEquipe || l.termo_aceito_por === 'pessoa_cliente') && l.termo_versao === e.termo_versao && l.outro_sistema === outro_sistema && [...l.servicos_autorizados].sort().join() === [...e.servicos_autorizados].sort().join()) return publica(l)
      const volta = l.situacao === 'substituida' && Boolean(l.cofre_ref)
      if (l.situacao !== 'a_vincular' && l.situacao !== 'ativa' && !volta) throw new ErroRegra('CREDENCIAL_INATIVA', `Esta credencial está ${l.situacao}. Envie o arquivo de novo.`, 'credencial_id')
      const agora = this.agora()
      if (l.valido_ate !== null && !emDia(l.valido_ate, agora)) throw new ErroRegra('CREDENCIAL_VENCIDA', 'O certificado já venceu. Envie o novo.', 'credencial_id')
      const [anterior] = l.situacao === 'ativa' ? [] : await tx`
        select * from credencial
        where situacao = 'ativa' and tipo = ${l.tipo} and coalesce(cliente_id, '') = ${l.cliente_id ?? ''} and coalesce(usuario_id, '') = ${l.usuario_id ?? ''} and coalesce(destino, '') = ${l.destino ?? ''} for update`
      // O aceite do cliente continua valendo na troca, na restrição e no reenvio feitos pela equipe.
      const doCliente = daEquipe ? await ultimoAceiteDoCliente(tx, l) : null
      if (daEquipe) {
        if (await clienteTirou(tx, l)) throw new ErroRegra('TERMO_DO_CLIENTE', 'O cliente revogou o certificado pelo app. Para voltar a usar, o próprio cliente aceita o termo no app dele.', 'credencial_id')
        const fora = foraDoAceite(doCliente, { servicos: e.servicos_autorizados, termo_versao: e.termo_versao })
        if (fora) throw new ErroRegra('TERMO_DO_CLIENTE', 'O cliente aceitou este termo e estes serviços pelo app. A equipe pode restringir; para ampliar ou mudar o termo, o próprio cliente aceita no app dele.', fora)
      }
      const aceite = doCliente ? { por: 'pessoa_cliente', em: doCliente.termo_aceito_em } : { por: ctx.ator.tipo, em: agora }
      const jaValia = l.situacao === 'ativa'
      if (anterior) await tx`update credencial set situacao = 'substituida', substituida_por = ${l.id} where id = ${anterior.id}`
      const [n] = await tx`
        update credencial set situacao = 'ativa', servicos_autorizados = ${e.servicos_autorizados}, termo_versao = ${e.termo_versao}, termo_aceito_em = ${aceite.em}, termo_aceito_por = ${aceite.por}, outro_sistema = ${outro_sistema ?? anterior?.outro_sistema ?? null},
          compartilhada_com = ${e.compartilhada_com ?? []}, substituida_por = null, versao = ${anterior ? Number(anterior.versao) + 1 : l.versao}
        where id = ${l.id} returning *`
      const nome = NOME_DO_TIPO[l.tipo as TipoCredencial]
      await this.eventos.gravar(tx, ctx, {
        nome: anterior ? 'credencial.rotacionar' : 'credencial.vincular',
        ferramenta,
        nivel: 'executar',
        resultado: 'ok',
        texto: `${nomeDoAtor(ctx.ator)} ${anterior ? 'trocou' : jaValia && !daEquipe ? 'aceitou o termo para' : 'vinculou'} ${nome === 'certificado A1' ? 'o certificado A1' : `a credencial (${nome})`}${l.titular_nome ? ` de ${l.titular_nome}` : ''}`,
        cliente_id: l.cliente_id,
        resultado_ref: l.id,
        argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, destino: l.destino, cliente_id: l.cliente_id, valido_ate: iso(l.valido_ate), servicos: e.servicos_autorizados, outro_sistema, termo: e.termo_versao, substitui: anterior?.id ?? null, ...(e.aceites?.length ? { aceites: e.aceites } : {}) },
      })
      // Guardar sem o certificado é permitido (na Efí, o boleto não precisa dele). Trocar uma que tinha por uma que não tem costuma ser esquecimento.
      if (anterior?.impressao && !l.impressao) {
        const [k] = await tx`select nome from conector where id = ${l.destino}`
        await avisar(tx, {
          chave: `credencial-sem-certificado:${l.id}`, prioridade: 'alta', categoria: 'conectores', cliente_id: l.cliente_id, setor_id: null,
          titulo: `Credencial trocada por uma sem certificado: ${k?.nome ?? l.destino}`, corpo: 'A anterior tinha o certificado que o fornecedor emite, e a nova não tem: o que precisa dele parou (no banco, o Pix). Envie a credencial de novo, com o certificado, ou volte para a anterior em até sete dias.',
        })
      }
      return publica(n!)
    })
  }

  /**
   * Revoga: para de valer na hora, e o arquivo é apagado sete dias depois (o banco marca a data, e nem a
   * API nem o worker a mudam). Até lá dá para desfazer. O histórico de uso fica. O cliente que revoga
   * tira tudo o que é dele daquele tipo, aponte ele a credencial que apontar: a que está em uso, a anterior
   * ainda guardada para desfazer a troca, a que espera o termo, e também o que a equipe já tinha revogado,
   * que deixa de poder voltar pela mão dela. `tambem_revogadas` diz o que saiu além da pedida. Revogar vale
   * sempre daqui para a frente: se ele aceitou outra depois, e ela já venceu ou perdeu o arquivo, não sobra
   * credencial a tirar, mas o aceite dela deixa de autorizar a próxima. A equipe
   * revoga um por vez: revogar o novo que nunca funcionou não apaga o antigo.
   */
  async revogar(ctx: ContextoExec, e: { credencial_id: string; motivo: string; ferramenta?: string }): Promise<CredencialPublica & { tambem_revogadas: { credencial_id: string; situacao_anterior: string }[] }> {
    const ferramenta = e.ferramenta ?? 'credencial.revogar'
    exigirPessoa(ctx, ferramenta)
    return comEscritorioNoPrazo(this.sql, ctx.escritorio_id, async (tx) => {
      const l = await this.obter(tx, ctx, e.credencial_id, true)
      const doCliente = ctx.ator.tipo === 'pessoa_cliente'
      const jaRevogada = l.situacao === 'revogada'
      const jaPorEle = jaRevogada && l.revogada_por === 'pessoa_cliente'
      const outras = doCliente
        ? await tx`select id, situacao from credencial where tipo = ${l.tipo} and cliente_id = ${l.cliente_id} and id <> ${l.id} and cofre_ref is not null
            and (situacao in ('ativa', 'substituida', 'a_vincular') or (situacao = 'revogada' and revogada_por is distinct from 'pessoa_cliente')) order by criado_em for update`
        : []
      // Repetir não muda nada, desde que o aceite mais novo do cliente não seja posterior: se for, é ele que cai.
      const valeDeNovo = jaPorEle && !outras.length && !(await clienteTirou(tx, l))
      if (jaRevogada && !outras.length && !valeDeNovo && (!doCliente || jaPorEle)) return { ...publica(l), tambem_revogadas: [] }
      if (l.situacao === 'substituida' && !l.cofre_ref && !doCliente) throw new ErroRegra('CREDENCIAL_INATIVA', 'Esta credencial já foi trocada por outra.', 'credencial_id')
      const alvos = [...(jaPorEle && !valeDeNovo ? [] : [l.id as string]), ...outras.map((x) => x.id as string)]
      const mudadas = await tx`update credencial set situacao = 'revogada', revogada_em = ${this.agora()}, revogada_motivo = ${e.motivo}, revogada_por = ${ctx.ator.tipo} where id = any(${alvos}) returning *`
      const n = mudadas.find((x) => x.id === l.id) ?? l
      const tambem_revogadas = outras.map((x) => ({ credencial_id: x.id as string, situacao_anterior: x.situacao as string }))
      const apagar_em = mudadas.filter((x) => x.cofre_ref && x.apagar_em).map((x) => new Date(x.apagar_em as string)).sort((a, b) => a.getTime() - b.getTime())[0]
      await this.eventos.gravar(tx, ctx, {
        nome: 'credencial.revogar', ferramenta, nivel: 'executar', resultado: 'ok', cliente_id: l.cliente_id, resultado_ref: l.id,
        texto: `${nomeDoAtor(ctx.ator)} revogou ${NOME_DO_TIPO[l.tipo as TipoCredencial]}${l.titular_nome ? ` de ${l.titular_nome}` : ''}`,
        argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, destino: l.destino, cliente_id: l.cliente_id, motivo: e.motivo, ...(jaRevogada ? { ja_revogada_por: l.revogada_por } : {}), ...(outras.length ? { tambem: outras.map((x) => x.id as string) } : {}) },
      })
      await avisar(tx, {
        chave: `credencial-revogada:${l.id}:${this.agora().toISOString().slice(0, 16)}`, prioridade: 'alta', categoria: 'sistema', cliente_id: l.cliente_id, setor_id: null,
        titulo: `Credencial revogada: ${l.titular_nome ?? NOME_DO_TIPO[l.tipo as TipoCredencial]}`, corpo: `As capturas que usavam esta credencial pararam. O histórico de uso foi mantido. ${await comoVolta(tx, n, apagar_em ?? null)}`,
      })
      await avisarRevogacoesEmSerie(tx, this.agora())
      return { ...publica(n), tambem_revogadas }
    })
  }

  /**
   * Desfaz a revogação dentro da carência, com o termo que valia. O que o cliente revogou só ele traz de
   * volta; o que a equipe revogou, o cliente ou um Administrador. O último aceite do cliente é o teto aqui
   * também: uma credencial com mais serviços do que ele aceitou por último, ou com outro termo, não volta.
   * Desfazer renova o aceite que o cliente já deu, e nunca vale como o primeiro: a credencial que só a
   * equipe aceitou volta como era, e a manifestação conclusiva continua pedindo o aceite à parte dele.
   */
  async desfazerRevogacao(ctx: ContextoExec, e: { credencial_id: string; ferramenta?: string }): Promise<CredencialPublica> {
    const ferramenta = e.ferramenta ?? 'credencial.desfazer_revogacao'
    exigirPessoa(ctx, ferramenta)
    const doCliente = ctx.ator.tipo === 'pessoa_cliente'
    if (ctx.ator.tipo === 'pessoa' && ctx.ator.perfil.papel !== 'administrador') throw new ErroPermissao(ferramenta, 'Só um Administrador desfaz a revogação de uma credencial.')
    const r = await comEscritorioNoPrazo(this.sql, ctx.escritorio_id, async (tx) => {
      const l = await this.obter(tx, ctx, e.credencial_id, true)
      if (l.situacao === 'ativa') return publica(l)
      const agora = this.agora()
      if (l.situacao !== 'revogada') throw new ErroRegra('CREDENCIAL_INATIVA', `Esta credencial está ${l.situacao}, e não revogada.`, 'credencial_id')
      if (!l.cofre_ref || !emDia(l.apagar_em, agora)) throw new ErroRegra('CREDENCIAL_INATIVA', 'O prazo para desfazer acabou e o arquivo foi apagado. Envie o certificado de novo.', 'credencial_id')
      if (!l.termo_aceito_em) throw new ErroRegra('CREDENCIAL_INATIVA', 'Esta credencial foi revogada antes do aceite do termo. Envie o arquivo de novo.', 'credencial_id')
      const tirou = l.revogada_por === 'pessoa_cliente' || (await clienteTirou(tx, l))
      const doApp = await ultimoAceiteDoCliente(tx, l)
      const fora = foraDoAceite(doApp, { servicos: l.servicos_autorizados, termo_versao: l.termo_versao })
      if (doCliente && fora) throw new ErroRegra('TERMO_DO_CLIENTE', `Este certificado voltaria com ${FORA[fora]} do que vale hoje pelo seu aceite. Envie o arquivo de novo e aceite o termo.`, 'credencial_id')
      if (!doCliente && (tirou || fora)) {
        // A tentativa fica gravada, e o cliente sabe dela: a recusa sai depois que a transação fecha.
        await this.eventos.gravar(tx, ctx, {
          nome: 'credencial.desfazer_revogacao', ferramenta, nivel: 'executar', resultado: 'negado', cliente_id: l.cliente_id, resultado_ref: l.id,
          texto: `${nomeDoAtor(ctx.ator)} tentou ${tirou ? 'desfazer a revogação feita pelo cliente' : 'trazer de volta uma credencial fora do que o cliente aceitou'}: ${NOME_DO_TIPO[l.tipo as TipoCredencial]}${l.titular_nome ? ` de ${l.titular_nome}` : ''}`,
          argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, cliente_id: l.cliente_id, codigo: 'TERMO_DO_CLIENTE', ...(tirou ? {} : { fora_do_aceite: fora }) },
        })
        await avisarCliente(tx, l, `credencial-tentativa:${l.id}:${agora.toISOString().slice(0, 10)}`, 'O escritório tentou voltar a usar o seu certificado', tirou ? 'Você revogou este certificado, e ele continua fora de uso. Só você pode trazê-lo de volta, aqui no app.' : `Ele voltaria com ${FORA[fora!]} do que vale hoje pelo seu aceite. Continua fora de uso.`)
        return { recusa: tirou ? 'Foi o cliente que revogou. Só ele desfaz, no app dele.' : 'O último aceite do cliente, no app dele, é outro: esta credencial voltaria com um serviço ou um termo que ele não aceitou. Para usar mais, o próprio cliente aceita no app.' }
      }
      if (l.valido_ate !== null && !emDia(l.valido_ate, agora)) throw new ErroRegra('CREDENCIAL_VENCIDA', 'O certificado já venceu. Envie o novo.', 'credencial_id')
      const [outra] = await tx`select 1 from credencial where situacao = 'ativa' and tipo = ${l.tipo} and coalesce(cliente_id, '') = ${l.cliente_id ?? ''} and coalesce(usuario_id, '') = ${l.usuario_id ?? ''} and coalesce(destino, '') = ${l.destino ?? ''}`
      if (outra) throw new ErroRegra('CREDENCIAL_INATIVA', 'Já há outra credencial ativa no lugar desta.', 'credencial_id')
      const aceite = l.revogada_por === 'pessoa_cliente' && doApp ? { por: 'pessoa_cliente', em: agora } : { por: l.termo_aceito_por, em: l.termo_aceito_em }
      const [n] = await tx`update credencial set situacao = 'ativa', revogada_em = null, revogada_motivo = null, revogada_por = null, versao = versao + 1, termo_aceito_por = ${aceite.por}, termo_aceito_em = ${aceite.em} where id = ${l.id} returning *`
      await this.eventos.gravar(tx, ctx, {
        nome: 'credencial.desfazer_revogacao', ferramenta, nivel: 'executar', resultado: 'ok', cliente_id: l.cliente_id, resultado_ref: l.id,
        texto: `${nomeDoAtor(ctx.ator)} desfez a revogação de ${NOME_DO_TIPO[l.tipo as TipoCredencial]}${l.titular_nome ? ` de ${l.titular_nome}` : ''}`,
        argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, destino: l.destino, cliente_id: l.cliente_id, revogada_em: iso(l.revogada_em), revogada_por: l.revogada_por, motivo: l.revogada_motivo },
      })
      if (!doCliente) await avisarCliente(tx, l, `credencial-voltou:${l.id}:${agora.toISOString().slice(0, 16)}`, 'O seu certificado voltou a ser usado', 'O escritório desfez a revogação que tinha feito, com o mesmo termo de antes. Se você não concorda, revogue aqui no app.')
      return publica(n!)
    })
    if ('recusa' in r) throw new ErroRegra('TERMO_DO_CLIENTE', r.recusa, 'credencial_id')
    return r
  }

  /**
   * Ronda diária de validade: marca as vencidas (o que pausa só aquele cliente) e avisa em 30, 15 e
   * 5 dias, uma vez cada. Roda por escritório; quem chama sabe quais têm algo vencendo.
   */
  async rondaDeValidade(escritorio_id: string): Promise<{ vencidas: number; avisos: number }> {
    const agora = this.agora()
    const ctx: ContextoExec = { escritorio_id, origem: 'job', ator: { tipo: 'sistema', nome: 'Cofre' } }
    return comEscritorio(this.sql, escritorio_id, async (tx) => {
      const limite = new Date(agora.getTime() + REGUA_VENCIMENTO[0] * 86_400_000)
      const linhas = await tx`select c.*, (select nome from conector where id = c.destino) as conector_nome from credencial c where situacao = 'ativa' and valido_ate <= ${limite} order by valido_ate limit 500 for update of c`
      let vencidas = 0
      let avisos = 0
      for (const l of linhas) {
        const v = textosDoVencimento(l)
        const { nome } = v
        if (!emDia(l.valido_ate, agora)) {
          vencidas++
          await tx`update credencial set situacao = 'vencida' where id = ${l.id}`
          await this.eventos.gravar(tx, ctx, { nome: 'credencial.vencer', ferramenta: 'credencial.vencer', nivel: 'executar', resultado: 'ok', texto: v.venceu, cliente_id: l.cliente_id, resultado_ref: l.id, argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, cliente_id: l.cliente_id } })
          await avisar(tx, { chave: `credencial-vencida:${l.id}`, prioridade: 'urgente', categoria: 'conectores', cliente_id: l.cliente_id, setor_id: null, titulo: v.vencida, corpo: v.parou })
          continue
        }
        const dias = Math.ceil((new Date(l.valido_ate).getTime() - agora.getTime()) / 86_400_000)
        // O degrau mais apertado que já passou: quem ficou offline recebe um aviso, não três.
        const degrau = [...REGUA_VENCIMENTO].reverse().find((d) => dias <= d)
        if (!degrau || (l.avisos_enviados as string[]).some((a) => Number(a) <= degrau)) continue
        avisos++
        await tx`update credencial set avisos_enviados = array_append(avisos_enviados, ${String(degrau)}) where id = ${l.id}`
        await avisar(tx, { chave: `credencial-vence:${l.id}:${degrau}`, prioridade: degrau <= 5 ? 'alta' : 'normal', categoria: 'conectores', cliente_id: l.cliente_id, setor_id: null, titulo: `${v.oque} vence em ${dias} dia${dias === 1 ? '' : 's'}: ${nome}`, corpo: v.antes })
        await this.eventos.gravar(tx, ctx, { nome: 'credencial.avisar_vencimento', ferramenta: 'credencial.avisar_vencimento', nivel: 'executar', resultado: 'ok', texto: `Aviso de vencimento em ${dias} dias: ${nome}`, cliente_id: l.cliente_id, resultado_ref: l.id, argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, cliente_id: l.cliente_id, dias, degrau } })
      }
      return { vencidas, avisos }
    })
  }

  /** A credencial que um uso escolhe: a do cliente quando o tipo é do cliente, senão a do escritório. */
  async escolher(tx: Tx, e: { tipos: TipoCredencial[]; cliente_id: string | null; credencial_id?: string | null; destino?: string | null }): Promise<Linha | null> {
    const linhas = await tx`
      select * from credencial
      where tipo = any(${e.tipos}) and situacao = 'ativa' and (valido_ate is null or valido_ate > ${this.agora()})
        and case when titular_tipo = 'cliente' then cliente_id = ${e.cliente_id ?? ''}
                 when ${e.credencial_id ?? null}::text is not null then id = ${e.credencial_id ?? null} and (destino is null or destino = ${e.destino ?? ''})
                 else destino is null or destino = ${e.destino ?? ''} end
      order by array_position(${e.tipos}::text[], tipo), criado_em desc limit 1`
    return linhas[0] ?? null
  }
}

const dataBr = (d: unknown) => new Date(d as string).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })

/** O que se diz do vencimento. O certificado que o fornecedor emite para a conta não é de um cliente nem para a captura. */
function textosDoVencimento(l: Linha) {
  if (eCertificado(l.tipo as string)) {
    const nome = (l.titular_nome as string | null) ?? NOME_DO_TIPO[l.tipo as TipoCredencial]
    return { nome, oque: 'Certificado', venceu: `Venceu o certificado de ${nome}`, vencida: `Certificado vencido: ${nome}`, parou: 'A captura deste cliente parou até chegar o certificado novo.', antes: 'Peça o certificado novo antes da data para a captura não parar.' }
  }
  const nome = (l.conector_nome ?? l.destino) as string
  const comCertificado = Boolean(l.impressao)
  const renovar = comCertificado ? 'Gere outro certificado no painel do fornecedor e envie a credencial de novo, com ele' : 'Gere outra credencial no painel do fornecedor e envie'
  return { nome, oque: comCertificado ? 'Certificado do fornecedor' : 'Credencial', venceu: `Venceu ${comCertificado ? 'o certificado do fornecedor' : 'a credencial'} (${nome})`, vencida: `${comCertificado ? 'Certificado do fornecedor vencido' : 'Credencial vencida'}: ${nome}`, parou: `Tudo o que usa esta conexão parou. ${renovar}.`, antes: `${renovar}, antes da data, para esta conexão não parar.` }
}

/** O cliente revogou, pelo app, depois do último aceite dele? Então só um aceite novo dele traz o certificado de volta. */
async function clienteTirou(tx: Tx, l: Linha): Promise<boolean> {
  if (!l.cliente_id) return false
  const [r] = await tx`
    select 1 from credencial where tipo = ${l.tipo} and cliente_id = ${l.cliente_id} and revogada_por = 'pessoa_cliente'
      and revogada_em >= coalesce((select max(termo_aceito_em) from credencial where tipo = ${l.tipo} and cliente_id = ${l.cliente_id} and termo_aceito_por = 'pessoa_cliente'), '-infinity') limit 1`
  return Boolean(r)
}

/** O último aceite do cliente, no app, para este tipo de credencial. A restrição que a equipe fez depois conta. */
async function ultimoAceiteDoCliente(tx: Tx, l: Linha): Promise<Linha | null> {
  if (!l.cliente_id) return null
  const [r] = await tx`select servicos_autorizados, termo_versao, termo_aceito_em from credencial where tipo = ${l.tipo} and cliente_id = ${l.cliente_id} and termo_aceito_por = 'pessoa_cliente' order by termo_aceito_em desc, atualizado_em desc limit 1`
  return r ?? null
}

/** O campo que passa do último aceite do cliente, se algum passa. É a mesma conta para vincular e para desfazer. */
function foraDoAceite(aceite: Linha | null, e: { servicos: string[]; termo_versao: string }): 'servicos_autorizados' | 'termo_versao' | null {
  if (!aceite) return null
  if (e.servicos.some((x) => !(aceite.servicos_autorizados as string[]).includes(x))) return 'servicos_autorizados'
  return e.termo_versao === aceite.termo_versao ? null : 'termo_versao'
}

const FORA = { servicos_autorizados: 'mais serviços', termo_versao: 'um termo diferente' } as const

/** Quem ainda pode trazer de volta uma credencial revogada, dito ao escritório: o texto não manda fazer o que será recusado. */
async function comoVolta(tx: Tx, l: Linha, apagar_em: Date | null): Promise<string> {
  const quando = apagar_em ? dataBr(apagar_em) : null
  if (l.revogada_por === 'pessoa_cliente' || (await clienteTirou(tx, l))) return quando && l.termo_aceito_em ? `Foi o cliente que revogou, no app dele, e só ele traz de volta, até ${quando}, quando o arquivo é apagado. Se você ainda precisa do certificado, fale com ele.` : 'Foi o cliente que revogou, no app dele: um certificado novo só vale com o aceite dele.'
  if (!quando) return ''
  if (!l.termo_aceito_em) return `O arquivo é apagado em ${quando}.`
  const fora = foraDoAceite(await ultimoAceiteDoCliente(tx, l), { servicos: l.servicos_autorizados, termo_versao: l.termo_versao })
  if (fora) return `O arquivo é apagado em ${quando}, e esta não volta: tem ${FORA[fora]} do que vale hoje pelo aceite do cliente, no app. Se você ainda precisa dela, o cliente envia o certificado de novo e aceita o termo.`
  return `O arquivo é apagado em ${quando}. Se a revogação não foi de propósito, desfaça em Configurações, Conectores antes dessa data.`
}

/** Aviso ao próprio cliente, no app dele. Quem trabalha com ele no escritório também vê. */
async function avisarCliente(tx: Tx, l: Linha, chave: string, titulo: string, corpo: string) {
  if (!l.cliente_id) return
  await tx`
    insert into notificacao (escritorio_id, id, destinatario_tipo, destinatario_ids, cliente_id, setor_id, categoria, prioridade, titulo, corpo, publicada_por_tipo, quando)
    values (escritorio_atual(), ${chave}, 'pessoa', '{}', ${l.cliente_id}, null, 'sistema', 'alta', ${titulo}, ${corpo}, 'sistema', ${new Date().toISOString()})
    on conflict (escritorio_id, id) do nothing`
}

/**
 * A ronda do worker avisa cada credencial que está na carência, pelo que o banco diz: uma ou duas por dia
 * ficam abaixo do alarme da série, e quem revoga pela API tomada não manda aviso nenhum.
 */
export async function avisarNaCarencia(tx: Tx, agora: Date) {
  const linhas = await tx`select * from credencial where situacao = 'revogada' and cofre_ref is not null and termo_aceito_em is not null and apagar_em > ${agora} order by apagar_em limit 200`
  for (const l of linhas)
    await avisar(tx, {
      chave: `credencial-na-carencia:${l.id as string}:${new Date(l.apagar_em as string).toISOString().slice(0, 10)}`, prioridade: 'alta', categoria: 'sistema', cliente_id: l.cliente_id as string | null, setor_id: null,
      titulo: `Certificado fora de uso, a apagar em ${dataBr(l.apagar_em)}: ${(l.titular_nome as string | null) ?? NOME_DO_TIPO[l.tipo as TipoCredencial]}`, corpo: await comoVolta(tx, l, new Date(l.apagar_em as string)),
    })
}

/**
 * Várias credenciais revogadas em um dia chamam os Administradores enquanto ainda dá para desfazer. Quem
 * revoga avisa; a ronda do worker confere de novo pelas datas do banco, para o aviso não depender da API.
 */
export async function avisarRevogacoesEmSerie(tx: Tx, agora: Date) {
  const [r] = await tx`select count(distinct (tipo, coalesce(cliente_id, ''), coalesce(destino, '')))::int as n, min(apagar_em) as primeira, bool_or(revogada_por = 'pessoa_cliente') as por_cliente from credencial where situacao = 'revogada' and cofre_ref is not null and apagar_em > ${new Date(agora.getTime() + 6 * 86_400_000)}`
  if (r!.n < REVOGACOES_EM_SERIE) return
  await avisar(tx, {
    chave: `credenciais-revogadas-em-serie:${agora.toISOString().slice(0, 10)}`, prioridade: 'urgente', categoria: 'sistema', cliente_id: null, setor_id: null,
    titulo: `${r!.n} credenciais revogadas em um dia`, corpo: `Se não foi de propósito, desfaça em Configurações, Conectores até ${dataBr(r!.primeira)}, quando os arquivos começam a ser apagados, e troque as senhas de quem administra o escritório.${r!.por_cliente ? ' As que o próprio cliente revogou, só ele traz de volta.' : ''}`,
  })
}

/** Notificação ao Administrador, e a quem mais for do assunto (`para`), uma vez por chave. */
export async function avisar(tx: Tx, n: { chave: string; prioridade: 'urgente' | 'alta' | 'normal'; categoria: string; titulo: string; corpo: string; cliente_id: string | null; setor_id: string | null; para?: string[] }) {
  const admins = await tx`select id from usuario where papel = 'administrador' and situacao = 'ativo' and arquivado_em is null`
  await tx`
    insert into notificacao (escritorio_id, id, destinatario_tipo, destinatario_ids, cliente_id, setor_id, categoria, prioridade, titulo, corpo, publicada_por_tipo, quando)
    values (escritorio_atual(), ${n.chave}, 'usuario', ${[...new Set([...admins.map((a) => a.id as string), ...(n.para ?? [])])]}, ${n.cliente_id}, ${n.setor_id}, ${n.categoria}, ${n.prioridade}, ${n.titulo}, ${n.corpo}, 'sistema', ${new Date().toISOString()})
    on conflict (escritorio_id, id) do nothing`
}


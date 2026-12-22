import { comEscritorio, ErroHeild, ErroPermissao, ErroRegra, nomeDoAtor, type ContextoExec, type PortaEventos, type Sql, type Tx } from '@heild/processos'
import type { CredencialPublica, ServicoAutorizado, TipoCredencial } from './contrato.ts'

type Linha = Record<string, any>

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null)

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
  ultimo_uso_em: iso(l.ultimo_uso_em),
  usos: Number(l.usos),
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

/** Régua do vencimento (08, 3.1): dias antes em que se avisa, uma vez cada. */
export const REGUA_VENCIMENTO = [30, 15, 5] as const

/**
 * Quem mexe em credencial é sempre gente: o integrante lê, e pede. O cliente só alcança o próprio A1.
 * A autorização da ferramenta já passou; esta é a regra que ela não tem como saber.
 */
export function exigirPessoa(ctx: ContextoExec, ferramenta: string) {
  if (ctx.ator.tipo === 'integrante') throw new ErroPermissao(ferramenta, 'Só uma pessoa pode mudar credencial. Peça a um Administrador.')
}

const doCliente = (ctx: ContextoExec, l: Linha) => ctx.ator.tipo !== 'pessoa_cliente' || (l.tipo === 'a1_cliente' && l.cliente_id === ctx.ator.cliente_id)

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
    const linhas = await comEscritorio(this.sql, ctx.escritorio_id, (tx) => tx`
      select * from credencial
      where (${cliente}::text is null or cliente_id = ${cliente}) and (${f.tipo ?? null}::text is null or tipo = ${f.tipo ?? null})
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
        select seq, criado_em, ator_nome, resultado, argumentos_resumo, texto from evento
        where resultado_ref = ${l.id} and nome = 'credencial.usar' and (${f.antes_de ?? null}::bigint is null or seq < ${f.antes_de ?? null})
        order by seq desc limit ${limite + 1}`
      const pagina = usos.slice(0, limite)
      return {
        credencial: publica(l),
        usos: pagina.map((u) => ({ em: iso(u.criado_em), por: u.ator_nome, resultado: u.resultado, texto: u.texto, ...(u.argumentos_resumo as object) })),
        proximo: usos.length > limite ? Number(pagina.at(-1)!.seq) : null,
      }
    })
  }

  private async obter(tx: Tx, ctx: ContextoExec, id: string, travar = false): Promise<Linha> {
    const [l] = travar ? await tx`select * from credencial where id = ${id} for update` : await tx`select * from credencial where id = ${id}`
    // Para quem não pode ver, a credencial não existe: nada confirma que o id é de outro cliente.
    if (!l || !doCliente(ctx, l)) throw new ErroHeild('NAO_ENCONTRADO', 'Credencial não encontrada.', 'credencial_id')
    return l
  }

  /**
   * Aceite do termo: a credencial que chegou ao cofre passa a valer, com os serviços autorizados.
   * Se o titular já tinha uma ativa do mesmo tipo, ela vira `substituida` (rotação). Repetir não muda nada.
   */
  async vincular(ctx: ContextoExec, e: { credencial_id: string; servicos_autorizados: ServicoAutorizado[]; termo_versao: string; compartilhada_com?: string[]; ferramenta?: string }): Promise<CredencialPublica> {
    const ferramenta = e.ferramenta ?? 'credencial.vincular'
    exigirPessoa(ctx, ferramenta)
    return comEscritorio(this.sql, ctx.escritorio_id, async (tx) => {
      const l = await this.obter(tx, ctx, e.credencial_id, true)
      if (l.situacao === 'ativa' && l.termo_versao === e.termo_versao && [...l.servicos_autorizados].sort().join() === [...e.servicos_autorizados].sort().join()) return publica(l)
      if (l.situacao !== 'a_vincular' && l.situacao !== 'ativa') throw new ErroRegra('CREDENCIAL_INATIVA', `Esta credencial está ${l.situacao}. Envie o arquivo de novo.`, 'credencial_id')
      const agora = this.agora()
      if (l.valido_ate && l.valido_ate <= agora) throw new ErroRegra('CREDENCIAL_VENCIDA', 'O certificado já venceu. Envie o novo.', 'credencial_id')
      const [anterior] = l.situacao === 'ativa' ? [] : await tx`
        update credencial set situacao = 'substituida', substituida_por = ${l.id}
        where situacao = 'ativa' and tipo = ${l.tipo} and coalesce(cliente_id, '') = ${l.cliente_id ?? ''} and coalesce(usuario_id, '') = ${l.usuario_id ?? ''} and coalesce(destino, '') = ${l.destino ?? ''}
        returning id, versao`
      const [n] = await tx`
        update credencial set situacao = 'ativa', servicos_autorizados = ${e.servicos_autorizados}, termo_versao = ${e.termo_versao}, termo_aceito_em = ${agora},
          compartilhada_com = ${e.compartilhada_com ?? []}, versao = ${anterior ? Number(anterior.versao) + 1 : l.versao}
        where id = ${l.id} returning *`
      const nome = NOME_DO_TIPO[l.tipo as TipoCredencial]
      await this.eventos.gravar(tx, ctx, {
        nome: anterior ? 'credencial.rotacionar' : 'credencial.vincular',
        ferramenta,
        nivel: 'executar',
        resultado: 'ok',
        texto: `${nomeDoAtor(ctx.ator)} ${anterior ? 'trocou' : 'vinculou'} ${nome === 'certificado A1' ? 'o certificado A1' : `a credencial (${nome})`}${l.titular_nome ? ` de ${l.titular_nome}` : ''}`,
        cliente_id: l.cliente_id,
        resultado_ref: l.id,
        argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, destino: l.destino, cliente_id: l.cliente_id, valido_ate: iso(l.valido_ate), servicos: e.servicos_autorizados, termo: e.termo_versao, substitui: anterior?.id ?? null },
      })
      return publica(n!)
    })
  }

  /** Revoga de vez. O histórico de uso fica; o cifrado é apagado pela faxina do cofre. */
  async revogar(ctx: ContextoExec, e: { credencial_id: string; motivo: string; ferramenta?: string }): Promise<CredencialPublica> {
    const ferramenta = e.ferramenta ?? 'credencial.revogar'
    exigirPessoa(ctx, ferramenta)
    return comEscritorio(this.sql, ctx.escritorio_id, async (tx) => {
      const l = await this.obter(tx, ctx, e.credencial_id, true)
      if (l.situacao === 'revogada') return publica(l)
      if (l.situacao === 'substituida') throw new ErroRegra('CREDENCIAL_INATIVA', 'Esta credencial já foi trocada por outra.', 'credencial_id')
      const [n] = await tx`update credencial set situacao = 'revogada', revogada_em = ${this.agora()}, revogada_motivo = ${e.motivo} where id = ${l.id} returning *`
      await this.eventos.gravar(tx, ctx, {
        nome: 'credencial.revogar', ferramenta, nivel: 'executar', resultado: 'ok', cliente_id: l.cliente_id, resultado_ref: l.id,
        texto: `${nomeDoAtor(ctx.ator)} revogou ${NOME_DO_TIPO[l.tipo as TipoCredencial]}${l.titular_nome ? ` de ${l.titular_nome}` : ''}`,
        argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, destino: l.destino, cliente_id: l.cliente_id, motivo: e.motivo },
      })
      await avisar(tx, {
        chave: `credencial-revogada:${l.id}`, prioridade: 'alta', categoria: 'conectores', cliente_id: l.cliente_id, setor_id: null,
        titulo: `Credencial revogada: ${l.titular_nome ?? NOME_DO_TIPO[l.tipo as TipoCredencial]}`, corpo: 'As capturas que usavam esta credencial pararam. O histórico de uso foi mantido.',
      })
      return publica(n!)
    })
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
      const linhas = await tx`select * from credencial where situacao = 'ativa' and valido_ate <= ${limite} order by valido_ate limit 500 for update`
      let vencidas = 0
      let avisos = 0
      for (const l of linhas) {
        const nome = l.titular_nome ?? NOME_DO_TIPO[l.tipo as TipoCredencial]
        if (l.valido_ate <= agora) {
          vencidas++
          await tx`update credencial set situacao = 'vencida' where id = ${l.id}`
          await this.eventos.gravar(tx, ctx, { nome: 'credencial.vencer', ferramenta: 'credencial.vencer', nivel: 'executar', resultado: 'ok', texto: `Venceu o certificado de ${nome}`, cliente_id: l.cliente_id, resultado_ref: l.id, argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, cliente_id: l.cliente_id } })
          await avisar(tx, { chave: `credencial-vencida:${l.id}`, prioridade: 'urgente', categoria: 'conectores', cliente_id: l.cliente_id, setor_id: null, titulo: `Certificado vencido: ${nome}`, corpo: 'A captura deste cliente parou até chegar o certificado novo.' })
          continue
        }
        const dias = Math.ceil((l.valido_ate.getTime() - agora.getTime()) / 86_400_000)
        // O degrau mais apertado que já passou: quem ficou offline recebe um aviso, não três.
        const degrau = [...REGUA_VENCIMENTO].reverse().find((d) => dias <= d)
        if (!degrau || (l.avisos_enviados as string[]).some((a) => Number(a) <= degrau)) continue
        avisos++
        await tx`update credencial set avisos_enviados = array_append(avisos_enviados, ${String(degrau)}) where id = ${l.id}`
        await avisar(tx, { chave: `credencial-vence:${l.id}:${degrau}`, prioridade: degrau <= 5 ? 'alta' : 'normal', categoria: 'conectores', cliente_id: l.cliente_id, setor_id: null, titulo: `Certificado vence em ${dias} dia${dias === 1 ? '' : 's'}: ${nome}`, corpo: 'Peça o certificado novo antes da data para a captura não parar.' })
        await this.eventos.gravar(tx, ctx, { nome: 'credencial.avisar_vencimento', ferramenta: 'credencial.avisar_vencimento', nivel: 'executar', resultado: 'ok', texto: `Aviso de vencimento em ${dias} dias: ${nome}`, cliente_id: l.cliente_id, resultado_ref: l.id, argumentos_resumo: { credencial_id: l.id, tipo: l.tipo, cliente_id: l.cliente_id, dias, degrau } })
      }
      return { vencidas, avisos }
    })
  }

  /** A credencial que um uso escolhe: a do cliente quando o tipo é do cliente, senão a do escritório. */
  async escolher(tx: Tx, e: { tipos: TipoCredencial[]; cliente_id: string | null; credencial_id?: string | null; destino?: string | null }): Promise<Linha | null> {
    const linhas = await tx`
      select * from credencial
      where tipo = any(${e.tipos}) and situacao = 'ativa'
        and case when titular_tipo = 'cliente' then cliente_id = ${e.cliente_id ?? ''}
                 when ${e.credencial_id ?? null}::text is not null then id = ${e.credencial_id ?? null}
                 else destino is null or destino = ${e.destino ?? ''} end
      order by array_position(${e.tipos}::text[], tipo), criado_em desc limit 1`
    return linhas[0] ?? null
  }
}

/** Notificação ao Administrador, uma vez por chave. */
export async function avisar(tx: Tx, n: { chave: string; prioridade: 'urgente' | 'alta' | 'normal'; categoria: string; titulo: string; corpo: string; cliente_id: string | null; setor_id: string | null }) {
  const admins = await tx`select id from usuario where papel = 'administrador' and situacao = 'ativo' and arquivado_em is null`
  await tx`
    insert into notificacao (escritorio_id, id, destinatario_tipo, destinatario_ids, cliente_id, setor_id, categoria, prioridade, titulo, corpo, publicada_por_tipo, quando)
    values (escritorio_atual(), ${n.chave}, 'usuario', ${admins.map((a) => a.id as string)}, ${n.cliente_id}, ${n.setor_id}, ${n.categoria}, ${n.prioridade}, ${n.titulo}, ${n.corpo}, 'sistema', ${new Date().toISOString()})
    on conflict (escritorio_id, id) do nothing`
}


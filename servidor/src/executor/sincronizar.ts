import { classeDaTabela, JANELA_DIAS, JANELA_FORA_DA_DEMO, nomesTabelas, podeLerDocumento, podeLerLinha, projetarLinha, QUEM_LE_AREA, QUEM_LE_DOCUMENTO, REGRAS_DE_LEITURA, type Classe, type EscopoLeitura, type NomeTabela, type Registro } from '@heild/dominio'
import type { Sessao } from '../auth/sessao.ts'
import { paraJson, type Tx } from '../banco/pg.ts'
import { config } from '../config.ts'
import { colunasDe } from './colunas.ts'
import { podeLer } from './recorte.ts'

/**
 * `GET /v1/sincronizar?desde=&classes=` (ARQUITETURA 6.3): as linhas das classes pedidas
 * (padrão 1 e 2; a classe 3 nunca vem, é por consulta), filtradas linha a linha pela regra
 * de leitura do domínio (`podeLerLinha`, mais o recorte do app do cliente em `podeLer`: setor, carteira, exceção por tela, o que é da
 * pessoa e o que é do cliente). A classe 2 vem na janela do trabalho aberto.
 *
 * Com `desde`, só o que mudou depois da versão; a linha que mudou e saiu do escopo da
 * pessoa vem em `removidas`, para o navegador tirar do cache.
 */

export interface Fotografia {
  tabelas: Partial<Record<NomeTabela, Record<string, unknown>[]>>
  removidas: { tabela: string; id: string }[]
  versao: number
  classes: Classe[]
}

/**
 * O Colaborador (e o integrante dele) só lê o próprio tempo: o dos outros nem se busca (a regra continua
 * em `podeLerLinha`). A ausência vem de todos, porque do colega se vê só "ausente".
 */
function soDoProprio(tx: Tx, t: NomeTabela, ctx: Sessao['ctx']) {
  const perfil = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil : ctx.ator.tipo === 'integrante' ? ctx.ator.dono : null
  if (!perfil || perfil.papel === 'administrador' || perfil.papel === 'gestor') return tx``
  if (t === 'sessao_trabalho') return tx`and usuario_dono_id = ${perfil.usuario_id}`
  if (t === 'item_confirmacao' || t === 'pulso_portal') return tx`and usuario_id = ${perfil.usuario_id}`
  return tx``
}

/** A ausência de um colega: quem e quando, sem o motivo (05, 8.2). */
const soAusente = (l: Record<string, unknown>) => ({ id: l.id, escritorio_id: l.escritorio_id, criado_em: l.criado_em, atualizado_em: l.atualizado_em, versao_linha: l.versao_linha, usuario_id: l.usuario_id, inicio: l.inicio, fim: l.fim, tipo: 'ausente' })

/** O escopo de leitura da sessão: o contexto, as conversas internas de que a pessoa participa e as de cliente que ela lê. */
export async function escopoDaSessao(tx: Tx, sessao: Pick<Sessao, 'ctx'>): Promise<EscopoLeitura> {
  const a = sessao.ctx.ator
  const perfil = a.tipo === 'pessoa' ? a.perfil : a.tipo === 'integrante' ? a.dono : null
  if (!perfil) return { ctx: sessao.ctx }
  const geridos = perfil.papel === 'gestor' ? perfil.vinculos.filter((v) => v.modo === 'gestao').map((v) => String(v.setor)) : []
  const [part, canais, conversas, integrantes, escritorio, equipe] = await Promise.all([
    tx`select conversa_interna_id from participacao where usuario_id = ${perfil.usuario_id} and saiu_em is null`,
    tx`select id from conversa_interna where tipo in ('canal_geral', 'canal_setor')`,
    tx`select id, setor_id, cliente_id, conversa_anterior_id, to_jsonb(conversa) ->> 'motivo_resolucao' as motivo from conversa`,
    tx`select id, setor from integrante`,
    tx`select configuracao -> 'timesheet' ->> 'custo_hora_so_administrador' as custo_so_admin from escritorio`,
    geridos.length ? tx`select distinct usuario_id from vinculo_setor where vigente_ate is null and setor_id in ${tx(geridos)}` : [],
  ])
  return {
    ctx: sessao.ctx,
    participacoes: new Set(part.map((p) => String(p.conversa_interna_id))),
    canais: new Set(canais.map((c) => String(c.id))),
    custoSoAdmin: escritorio[0]?.custo_so_admin === 'true' && perfil.papel !== 'administrador',
    equipeGerida: new Set(equipe.map((v) => String(v.usuario_id))),
    integrantes: new Map(integrantes.map((i) => [String(i.id), String(i.setor)])),
    conversas: comHistorico(conversas as unknown as LinhaConversa[], (c) => podeLerLinha({ ctx: sessao.ctx }, 'conversa', c as unknown as Registro & Record<string, unknown>)),
  }
}

/** Fora da demonstração, as tabelas grandes da classe 2 também vão só com o que está aberto ou é recente. */
function janelaForaDaDemo(tx: Tx, t: NomeTabela) {
  const j = JANELA_FORA_DA_DEMO[t]
  if (!j) return tx``
  const limite = new Date(Date.now() - j.dias * 86_400_000).toISOString()
  return j.aberta ? tx`and (${tx(j.aberta.campo)} = any(${j.aberta.valores}) or ${tx(j.campo)} >= ${limite})` : tx`and ${tx(j.campo)} >= ${limite}`
}

interface LinhaConversa {
  id: string
  conversa_anterior_id: string | null
  /** Coluna da BE-E6: só o histórico da transferência segue, não o de uma conversa resolvida antes. */
  motivo: string | null
}

/** As conversas que a pessoa lê e, atrás de cada uma, as que foram transferidas até ela (04, 10.1). */
function comHistorico(todas: LinhaConversa[], pode: (c: LinhaConversa) => boolean): Set<string> {
  const por = new Map(todas.map((c) => [c.id, c]))
  const anterior = (c: LinhaConversa) => {
    const a = c.conversa_anterior_id ? por.get(c.conversa_anterior_id) : undefined
    return a && (!a.motivo || a.motivo === 'transferida') ? a : undefined
  }
  const r = new Set<string>()
  for (const c of todas) {
    if (r.has(c.id) || !pode(c)) continue
    for (let x: LinhaConversa | undefined = c; x && !r.has(x.id); x = anterior(x)) r.add(x.id)
  }
  return r
}

export async function sincronizar(tx: Tx, sessao: Pick<Sessao, 'ctx'>, o: { desde?: number; classes?: Classe[] } = {}): Promise<Fotografia> {
  const classes = o.classes?.length ? o.classes : ([1, 2] as Classe[])
  const escopo = await escopoDaSessao(tx, sessao)
  const colunas = await colunasDe(tx)
  const demonstracao = config.demonstracao
  const cliente = sessao.ctx.ator.tipo === 'pessoa_cliente'
  const tabelas: Fotografia['tabelas'] = {}
  const removidas: Fotografia['removidas'] = []
  const lePessoal = podeLerDocumento(sessao.ctx, { tipo: 'holerite' }) && podeLerDocumento(sessao.ctx, { tipo: 'folha' })
  let versao = o.desde ?? 0
  // As conversas que mudaram e as que foram transferidas até elas: o que se lê delas pode ter mudado junto.
  const mexidas =
    o.desde != null
      ? (await tx`with recursive h as (select id, conversa_anterior_id from conversa where versao_linha > ${o.desde} union select a.id, a.conversa_anterior_id from h join conversa a on a.id = h.conversa_anterior_id) select id from h`).map((c) => String(c.id))
      : []
  for (const t of nomesTabelas as NomeTabela[]) {
    if (!colunas.has(t) || !classes.includes(classeDaTabela(t, demonstracao))) continue
    // O que a pessoa do cliente nunca lê nem se busca: assim o delta não cita os ids.
    if (cliente && REGRAS_DE_LEITURA[t].cliente === 'nunca') {
      tabelas[t] = []
      continue
    }
    const proprio = soDoProprio(tx, t, sessao.ctx)
    const dias = classeDaTabela(t, demonstracao) === 2 ? JANELA_DIAS[t] : undefined
    const limite = dias ? new Date(Date.now() - dias * 86_400_000).toISOString() : null
    // A janela vai no SQL (índice por escritório e versão; a tabela inteira nunca sobe).
    const janela =
      limite && t === 'tarefa'
        ? tx`and (status not in ('concluida', 'cancelada') or atualizado_em >= ${limite})`
        : limite && t === 'cartao_aprovacao'
          ? tx`and (status = 'pendente' or coalesce(decidido_em, atualizado_em) >= ${limite})`
          : demonstracao
            ? tx``
            : janelaForaDaDemo(tx, t)
    // Quem abriu o holerite, quando e com qual hash é de quem lê holerite.
    const semPessoal =
      t === 'registro_entrega' && !lePessoal
        ? tx`and not exists (select 1 from documento d where d.escritorio_id = registro_entrega.escritorio_id and d.id = registro_entrega.documento_id
            and (d.tipo = any(${Object.keys(QUEM_LE_DOCUMENTO)}) or d.extras->>'tipo_sugerido' = any(${Object.keys(QUEM_LE_DOCUMENTO)}) or d.extras->>'area' = any(${Object.keys(QUEM_LE_AREA)})))`
        : tx``
    // A conversa transferida leva o histórico ao setor novo, e a que trocou de setor sai de quem não a lê mais.
    const daConversa = !mexidas.length ? tx`` : t === 'conversa' ? tx`or id = any(${mexidas})` : REGRAS_DE_LEITURA[t].equipe === 'conversa' ? tx`or conversa_id = any(${mexidas})` : tx``
    const linhas =
      o.desde != null
        ? await tx`select * from ${tx(t)} where (versao_linha > ${o.desde} ${daConversa}) ${janela} ${semPessoal} ${proprio} order by ordem nulls last, criado_em, id`
        : await tx`select * from ${tx(t)} where true ${janela} ${semPessoal} ${proprio} order by ordem nulls last, criado_em, id`
    const visiveis: Record<string, unknown>[] = []
    for (const bruta of linhas) {
      const l = paraJson(bruta) as Registro & Record<string, unknown>
      versao = Math.max(versao, Number(l.versao_linha ?? 0))
      if (podeLer(escopo, t, l)) visiveis.push(projetarLinha(escopo, t, l))
      else if (t === 'ausencia' && sessao.ctx.ator.tipo === 'pessoa' && !l.arquivado_em) visiveis.push(soAusente(l))
      else if (o.desde != null) removidas.push({ tabela: t, id: l.id })
    }
    tabelas[t] = visiveis
  }
  if (o.desde != null) {
    const apagadas = (await tx`select tabela, id, versao_linha from remocao where versao_linha > ${o.desde}`) as unknown as { tabela: string; id: string; versao_linha: number }[]
    for (const r of apagadas) {
      versao = Math.max(versao, Number(r.versao_linha))
      if (cliente && REGRAS_DE_LEITURA[r.tabela as NomeTabela]?.cliente === 'nunca') continue
      removidas.push({ tabela: r.tabela, id: r.id })
    }
  }
  return { tabelas, removidas, versao, classes }
}

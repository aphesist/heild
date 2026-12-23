import { classeDaTabela, JANELA_DIAS, nomesTabelas, podeLerLinha, projetarParaCliente, SO_EQUIPE, type Classe, type EscopoLeitura, type NomeTabela, type Registro } from '@heild/dominio'
import type { Sessao } from '../auth/sessao.ts'
import { paraJson, type Tx } from '../banco/pg.ts'
import { colunasDe } from './colunas.ts'

/**
 * `GET /v1/sincronizar?desde=&classes=` (ARQUITETURA 6.3): as linhas das classes pedidas
 * (padrão 1 e 2; a classe 3 nunca vem, é por consulta), filtradas linha a linha pela regra
 * de leitura do domínio (`podeLerLinha`: setor, carteira, exceção por tela, o que é da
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
 * As tabelas do Timesheet crescem sem parar: só a janela recente sobe (o histórico sai pelos
 * relatórios e pela leitura paginada). A janela conta do registro mais novo, nunca além de hoje:
 * assim a demonstração, com datas fixas, não esvazia com o passar do tempo.
 */
function janelaDoTimesheet(tx: Tx, t: NomeTabela, ctx: Sessao['ctx']) {
  // O Colaborador (e o integrante dele) só lê o próprio: nem se busca o dos outros (a regra continua
  // em `podeLerLinha`). A ausência vem de todos, porque do colega se vê só "ausente".
  const perfil = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil : ctx.ator.tipo === 'integrante' ? ctx.ator.dono : null
  const eu = perfil && perfil.papel !== 'administrador' && perfil.papel !== 'gestor' ? perfil.usuario_id : null
  if (eu && t === 'sessao_trabalho') return tx`and usuario_dono_id = ${eu} and inicio >= (select least(now(), coalesce(max(inicio), now())) from sessao_trabalho) - interval '62 days'`
  if (eu && t === 'item_confirmacao') return tx`and usuario_id = ${eu} and (situacao in ('pendente', 'marcado') or dia >= (select least(current_date, coalesce(max(dia), current_date)) from item_confirmacao) - 30)`
  if (eu && t === 'pulso_portal') return tx`and usuario_id = ${eu} and dia >= (select least(current_date, coalesce(max(dia), current_date)) from pulso_portal) - 7`
  if (t === 'sessao_trabalho') return tx`and inicio >= (select least(now(), coalesce(max(inicio), now())) from sessao_trabalho) - interval '62 days'`
  if (t === 'item_confirmacao') return tx`and (situacao in ('pendente', 'marcado') or dia >= (select least(current_date, coalesce(max(dia), current_date)) from item_confirmacao) - 30)`
  if (t === 'pulso_portal') return tx`and dia >= (select least(current_date, coalesce(max(dia), current_date)) from pulso_portal) - 7`
  if (t === 'ausencia') return tx`and fim >= (select least(current_date, coalesce(max(inicio), current_date)) from ausencia) - 90`
  return tx``
}

/** Com o custo restrito ao Administrador, o custo da máquina (sessão de integrante e evento) também não sai. */
export function semCustoDaMaquina(l: Record<string, unknown>) {
  if (l.custo) l.custo = { ...(l.custo as Record<string, unknown>), centavos: undefined }
  return l
}

/** A ausência de um colega: quem e quando, sem o motivo (05, 8.2). */
const soAusente = (l: Record<string, unknown>) => ({ id: l.id, escritorio_id: l.escritorio_id, criado_em: l.criado_em, atualizado_em: l.atualizado_em, versao_linha: l.versao_linha, usuario_id: l.usuario_id, inicio: l.inicio, fim: l.fim, tipo: 'ausente' })

/** O escopo de leitura da sessão: o contexto e as conversas internas de que a pessoa participa. */
export async function escopoDaSessao(tx: Tx, sessao: Pick<Sessao, 'ctx'>): Promise<EscopoLeitura> {
  const a = sessao.ctx.ator
  const perfil = a.tipo === 'pessoa' ? a.perfil : a.tipo === 'integrante' ? a.dono : null
  if (!perfil) return { ctx: sessao.ctx }
  const geridos = perfil.papel === 'gestor' ? perfil.vinculos.filter((v) => v.modo === 'gestao').map((v) => String(v.setor)) : []
  const [part, canais, escritorio, equipe] = await Promise.all([
    tx`select conversa_interna_id from participacao where usuario_id = ${perfil.usuario_id} and saiu_em is null`,
    tx`select id from conversa_interna where tipo in ('canal_geral', 'canal_setor')`,
    tx`select configuracao -> 'timesheet' ->> 'custo_hora_so_administrador' as custo_so_admin from escritorio`,
    geridos.length ? tx`select distinct usuario_id from vinculo_setor where vigente_ate is null and setor_id in ${tx(geridos)}` : [],
  ])
  return {
    ctx: sessao.ctx,
    participacoes: new Set(part.map((p) => String(p.conversa_interna_id))),
    canais: new Set(canais.map((c) => String(c.id))),
    custoSoAdmin: escritorio[0]?.custo_so_admin === 'true' && perfil.papel !== 'administrador',
    equipeGerida: new Set(equipe.map((v) => String(v.usuario_id))),
  }
}

export async function sincronizar(tx: Tx, sessao: Pick<Sessao, 'ctx'>, o: { desde?: number; classes?: Classe[] } = {}): Promise<Fotografia> {
  const classes = o.classes?.length ? o.classes : ([1, 2] as Classe[])
  const escopo = await escopoDaSessao(tx, sessao)
  const cliente = sessao.ctx.ator.tipo === 'pessoa_cliente'
  const colunas = await colunasDe(tx)
  const tabelas: Fotografia['tabelas'] = {}
  const removidas: Fotografia['removidas'] = []
  let versao = o.desde ?? 0
  for (const t of nomesTabelas as NomeTabela[]) {
    if (!colunas.has(t) || !classes.includes(classeDaTabela(t))) continue
    const dias = classeDaTabela(t) === 2 ? JANELA_DIAS[t] : undefined
    const limite = dias ? new Date(Date.now() - dias * 86_400_000).toISOString() : null
    // A janela vai no SQL (índice por escritório e versão; a tabela inteira nunca sobe).
    const janela =
      limite && t === 'tarefa'
        ? tx`and (status not in ('concluida', 'cancelada') or atualizado_em >= ${limite})`
        : limite && t === 'cartao_aprovacao'
          ? tx`and (status = 'pendente' or coalesce(decidido_em, atualizado_em) >= ${limite})`
          : tx``
    // A pessoa do cliente nunca recebe tabela da equipe: nem se busca, nem se citam os ids dela.
    if (cliente && SO_EQUIPE.has(t)) {
      tabelas[t] = []
      continue
    }
    const recente = janelaDoTimesheet(tx, t, sessao.ctx)
    const linhas =
      o.desde != null
        ? await tx`select * from ${tx(t)} where versao_linha > ${o.desde} ${janela} ${recente} order by ordem nulls last, criado_em, id`
        : await tx`select * from ${tx(t)} where true ${janela} ${recente} order by ordem nulls last, criado_em, id`
    const visiveis: Record<string, unknown>[] = []
    for (const bruta of linhas) {
      const l = paraJson(bruta) as Registro & Record<string, unknown>
      versao = Math.max(versao, Number(l.versao_linha ?? 0))
      if (escopo.custoSoAdmin && (t === 'sessao_trabalho' || t === 'evento')) semCustoDaMaquina(l)
      // O fechamento leva o custo-hora, o honorário e o variável por cliente, de onde o custo se
      // calcula: com a restrição ligada, quem não vê custo recebe só as horas.
      if (escopo.custoSoAdmin && t === 'fechamento_timesheet') {
        delete l.custo_hora
        delete l.honorario
        delete l.variaveis
      }
      if (podeLerLinha(escopo, t, l)) visiveis.push(cliente ? projetarParaCliente(t, l) : l)
      else if (t === 'ausencia' && !cliente && sessao.ctx.ator.tipo === 'pessoa' && !l.arquivado_em) visiveis.push(soAusente(l))
      else if (o.desde != null) removidas.push({ tabela: t, id: l.id })
    }
    tabelas[t] = visiveis
  }
  if (o.desde != null) {
    const apagadas = (await tx`select tabela, id, versao_linha from remocao where versao_linha > ${o.desde}`) as unknown as { tabela: string; id: string; versao_linha: number }[]
    for (const r of apagadas) {
      versao = Math.max(versao, Number(r.versao_linha))
      if (cliente && SO_EQUIPE.has(r.tabela as NomeTabela)) continue
      removidas.push({ tabela: r.tabela, id: r.id })
    }
  }
  return { tabelas, removidas, versao, classes }
}

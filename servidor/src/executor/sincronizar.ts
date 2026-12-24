import { classeDaTabela, JANELA_DIAS, JANELA_FORA_DA_DEMO, nomesTabelas, podeLerDocumento, podeLerLinha, QUEM_LE_AREA, QUEM_LE_DOCUMENTO, REGRAS_DE_LEITURA, type Classe, type EscopoLeitura, type NomeTabela, type Registro } from '@heild/dominio'
import { createHash } from 'node:crypto'
import { atorCliente } from '@heild/arquivos'
import type { Sessao } from '../auth/sessao.ts'
import { paraJson, type Tx } from '../banco/pg.ts'
import { config } from '../config.ts'
import { colunasDe } from './colunas.ts'
import { portaFechada } from './porta-generica.ts'
import { podeLer, projetar, tarefasDoCliente, type Escopo } from './recorte.ts'

/**
 * `GET /v1/sincronizar?desde=&classes=` (ARQUITETURA 6.3): as linhas das classes pedidas
 * (padrão 1 e 2; a classe 3 nunca vem, é por consulta), filtradas linha a linha pela regra
 * de leitura do domínio (`podeLerLinha`, mais o recorte do app do cliente em `podeLer`: setor, carteira, exceção por tela, o que é da
 * pessoa e o que é do cliente). A classe 2 vem na janela do trabalho aberto.
 *
 * Com `desde`, só o que mudou depois da versão; a linha que mudou e saiu do escopo da
 * pessoa vem em `removidas`, para o navegador tirar do cache. O id do que ela não lê não sai:
 * vai a marca dele, que o navegador compara com a das linhas que já tem. Se o acesso da pessoa
 * mudou depois da versão (setor, carteira, exceção, papel, conversa de que saiu), nenhuma linha
 * precisa ter mudado para ela perder o que tinha: vem tudo de novo, com `completa`.
 */

/** O resumo de (tabela, id): só reconhece a linha quem já a tem. O navegador faz a mesma conta (`api.ts`). */
export const marcaDaLinha = (tabela: string, id: string) => createHash('sha256').update(`${tabela}\n${id}`).digest('hex')

/**
 * A saída de uma linha pode ser avisada a quem pergunta? À equipe, sim. À pessoa do cliente, só a da linha que
 * foi dela: a marca e a contagem das outras diriam quem mais o escritório atende e quando mexeu no que é deles.
 */
export function podeSaberDaSaida(ctx: Sessao['ctx'], t: string, l: { id: string; cliente_id?: unknown }): boolean {
  const a = ctx.ator
  if (a.tipo !== 'pessoa_cliente') return true
  return !!a.cliente_id && REGRAS_DE_LEITURA[t as NomeTabela]?.cliente === 'dele' && (t === 'cliente' ? l.id : l.cliente_id) === a.cliente_id
}

export interface Fotografia {
  tabelas: Partial<Record<NomeTabela, Record<string, unknown>[]>>
  /** Com a versão da saída: não vence a linha que voltou depois. */
  removidas: { tabela: string; marca: string; versao: number }[]
  /** As tabelas vieram inteiras: o que o navegador tinha não vale mais. */
  completa: boolean
  versao: number
  /** O que esta leitura enxergava, para a próxima pedir o que faltou (`foto`). */
  foto: string
  classes: Classe[]
  /** Resumo do acesso com que isto foi lido: o navegador devolve no pedido seguinte. */
  acesso: string
  /** O trabalho simulado dos integrantes (tela) pode gravar aqui: só na demonstração com a porta genérica aberta. */
  simulacao: boolean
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
export async function escopoDaSessao(tx: Tx, sessao: Pick<Sessao, 'ctx'>): Promise<Escopo> {
  const a = sessao.ctx.ator
  const perfil = a.tipo === 'pessoa' ? a.perfil : a.tipo === 'integrante' ? a.dono : null
  if (!perfil) return { ctx: sessao.ctx, ...(await tarefasDoCliente(tx, sessao.ctx)) }
  const geridos = perfil.papel === 'gestor' ? perfil.vinculos.filter((v) => v.modo === 'gestao').map((v) => String(v.setor)) : []
  const [part, canais, conversas, integrantes, escritorio, equipe] = await Promise.all([
    tx`select conversa_interna_id from participacao where usuario_id = ${perfil.usuario_id} and saiu_em is null`,
    tx`select id from conversa_interna where tipo in ('canal_geral', 'canal_setor')`,
    tx`select id, setor_id, cliente_id, conversa_anterior_id, to_jsonb(conversa) ->> 'motivo_resolucao' as motivo, to_jsonb(conversa) ->> 'transferida_de' as transferida_de from conversa`,
    tx`select id, setor from integrante`,
    tx`select configuracao -> 'timesheet' ->> 'custo_hora_so_administrador' as custo_so_admin from escritorio`,
    geridos.length ? tx`select distinct usuario_id from vinculo_setor where current_date <= coalesce(vigente_ate, 'infinity') and (${config.demonstracao} or vigente_de <= current_date) and arquivado_em is null and setor_id in ${tx(geridos)}` : [],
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
  /** Idem: de onde esta veio por transferência. Vale ainda que a antiga tenha reaberto e perdido o motivo. */
  transferida_de: string | null
}

/** As conversas que a pessoa lê e, atrás de cada uma, as que foram transferidas até ela (04, 10.1). */
function comHistorico(todas: LinhaConversa[], pode: (c: LinhaConversa) => boolean): Set<string> {
  const por = new Map(todas.map((c) => [c.id, c]))
  const anterior = (c: LinhaConversa) => {
    const a = c.conversa_anterior_id ? por.get(c.conversa_anterior_id) : undefined
    return a && (c.transferida_de === a.id || !a.motivo || a.motivo === 'transferida') ? a : undefined
  }
  const r = new Set<string>()
  for (const c of todas) {
    if (r.has(c.id) || !pode(c)) continue
    for (let x: LinhaConversa | undefined = c; x && !r.has(x.id); x = anterior(x)) r.add(x.id)
  }
  return r
}

/** O documento `d` é de folha ou holerite, ou alguém suspeita que seja. */
const dePessoal = (tx: Tx) => tx`(d.tipo = any(${Object.keys(QUEM_LE_DOCUMENTO)}) or d.extras->>'tipo_sugerido' = any(${Object.keys(QUEM_LE_DOCUMENTO)}) or d.extras->>'area' = any(${Object.keys(QUEM_LE_AREA)}))`

/** A versão da última mudança no acesso da pessoa. Exclusão não diz de quem era: na dúvida, conta. */
async function versaoDoAcesso(tx: Tx, sessao: Pick<Sessao, 'ctx'>): Promise<number> {
  const a = sessao.ctx.ator
  // Na pessoa do cliente, quem diz o que ela alcança é a conta do login: tirar uma área não mexe em documento nenhum.
  const login = atorCliente(sessao.ctx)?.login_id
  if (login) return Number((await tx`select coalesce(max(versao_linha), 0) as versao from conta_cliente where login_id = ${login}`)[0].versao)
  const eu = a.tipo === 'pessoa' ? a.perfil.usuario_id : a.tipo === 'integrante' ? a.dono?.usuario_id : undefined
  if (!eu) return 0
  const [r] = await tx`select greatest(
    (select max(versao_linha) from usuario where id = ${eu}),
    (select max(versao_linha) from vinculo_setor where usuario_id = ${eu}),
    (select max(versao_linha) from excecao_tela where usuario_id = ${eu}),
    (select max(versao_linha) from carteira_cliente where usuario_id = ${eu}),
    (select max(versao_linha) from participacao where usuario_id = ${eu} and saiu_em is not null),
    (select max(versao_linha) from escritorio),
    (select max(versao_linha) from assinatura),
    (select max(versao_linha) from remocao where tabela in ('vinculo_setor', 'excecao_tela', 'carteira_cliente')), 0) as versao`
  return Number(r.versao)
}

/**
 * Tudo de que o acesso da pessoa depende, num resumo. A versão das linhas não basta para saber que ele
 * mudou: a exceção que só venceu não muda linha nenhuma, a equipe gerida e o setor do integrante são
 * linhas de outros, e uma mudança pode confirmar depois de o navegador já ter passado da versão dela.
 */
function resumoDoAcesso(ctx: Sessao['ctx'], e: EscopoLeitura): string {
  const a = ctx.ator
  const p = a.tipo === 'pessoa' ? a.perfil : a.tipo === 'integrante' ? a.dono : null
  const ordem = (l: Iterable<unknown>) => [...l].map((x) => JSON.stringify(x)).sort()
  const partes = p
    ? [
        [a.tipo === 'integrante' ? a.id : null, p.usuario_id, p.papel, p.carteira_ligada, e.custoSoAdmin ?? false],
        ordem(p.vinculos.map((v) => [v.setor, v.modo])),
        ordem(p.excecoes.map((x) => [x.tela, x.efeito, x.nivel_max ?? null])),
        ordem(p.carteira),
        ordem(p.modulos),
        ordem(e.equipeGerida ?? []),
        ordem(e.integrantes ?? []),
        ordem(e.participacoes ?? []),
      ]
    : a.tipo === 'pessoa_cliente'
      ? [a.cliente_id ?? null, a.pessoa_id ?? null, ...(a.papeis ? [[...a.papeis].sort()] : [])]
      : [a.tipo]
  return createHash('sha256').update(JSON.stringify(partes)).digest('hex').slice(0, 32)
}

/** `acesso`: o resumo que o navegador recebeu da última vez. Se já não é o de agora, vai tudo de novo. */
export async function sincronizar(tx: Tx, sessao: Pick<Sessao, 'ctx'>, o: { desde?: number; classes?: Classe[]; acesso?: string; foto?: string } = {}): Promise<Fotografia> {
  const classes = o.classes?.length ? o.classes : ([1, 2] as Classe[])
  // Antes de qualquer leitura: o que confirmar daqui em diante, a próxima vez traz de novo.
  const [{ foto }] = (await tx`select pg_current_snapshot()::text as foto`) as unknown as [{ foto: string }]
  const acesso = await versaoDoAcesso(tx, sessao)
  const escopo = await escopoDaSessao(tx, sessao)
  const resumo = resumoDoAcesso(sessao.ctx, escopo)
  const completa = o.desde == null || acesso > o.desde || (o.acesso !== undefined && o.acesso !== resumo)
  if (completa) o = { ...o, desde: undefined }
  const colunas = await colunasDe(tx)
  const demonstracao = config.demonstracao
  const cliente = sessao.ctx.ator.tipo === 'pessoa_cliente'
  const tabelas: Fotografia['tabelas'] = {}
  const removidas: Fotografia['removidas'] = []
  const lePessoal = podeLerDocumento(sessao.ctx, { tipo: 'holerite' }) && podeLerDocumento(sessao.ctx, { tipo: 'folha' })
  // Sem o acesso na conta, a volta seguinte acharia a mesma mudança e leria tudo de novo, sem fim.
  let versao = Math.max(o.desde ?? 0, completa ? acesso : 0)
  // A versão que confirmou fora de ordem: menor que a última lida, e a leitura anterior ainda não a via.
  const tardias = new Map<string, string[]>()
  if (o.desde != null && o.foto)
    for (const m of await tx`select tabela, id from mudanca where versao <= ${o.desde} and transacao >= pg_snapshot_xmin(${o.foto}::pg_snapshot) and not pg_visible_in_snapshot(transacao, ${o.foto}::pg_snapshot)`)
      tardias.set(String(m.tabela), [...(tardias.get(String(m.tabela)) ?? []), String(m.id)])
  // As conversas que mudaram e as que foram transferidas até elas: o que se lê delas pode ter mudado junto.
  const mexidas =
    o.desde != null
      ? (await tx`with recursive h as (select id, conversa_anterior_id from conversa where versao_linha > ${o.desde} or id = any(${tardias.get('conversa') ?? []}) union select a.id, a.conversa_anterior_id from h join conversa a on a.id = h.conversa_anterior_id) select id from h`).map((c) => String(c.id))
      : []
  /** O que se busca de uma tabela. */
  const buscar = (t: NomeTabela) => {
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
            and ${dePessoal(tx)})`
        : tx``
    // A conversa transferida leva o histórico ao setor novo, e a que trocou de setor sai de quem não a lê mais.
    const daConversa = !mexidas.length ? tx`` : t === 'conversa' ? tx`or id = any(${mexidas})` : REGRAS_DE_LEITURA[t].equipe === 'conversa' ? tx`or conversa_id = any(${mexidas})` : tx``
    // O documento segue a tarefa: se ela mudou de setor, ele entra ou sai da vista do login sem ter mudado.
    const daTarefa = cliente && t === 'documento' && o.desde != null ? tx`or tarefa_id in (select id from tarefa where versao_linha > ${o.desde} or id = any(${tardias.get('tarefa') ?? []}))` : tx``
    const atrasadas = tardias.has(t) ? tx`or id = any(${tardias.get(t)!})` : tx``
    return o.desde != null
      ? tx`select * from ${tx(t)} where (versao_linha > ${o.desde} ${atrasadas} ${daConversa} ${daTarefa}) ${janela} ${semPessoal} ${proprio} order by ordem nulls last, criado_em, id`
      : tx`select * from ${tx(t)} where true ${janela} ${semPessoal} ${proprio} order by ordem nulls last, criado_em, id`
  }
  // Todas de uma vez: a conexão manda as consultas em fila, sem esperar uma ida e volta por tabela. A que leva a
  // data da janela vai por último: na primeira vez de cada conexão, um parâmetro novo faz a fila atrás dele esperar.
  const daVez = (nomesTabelas as NomeTabela[]).filter((t) => colunas.has(t) && classes.includes(classeDaTabela(t, demonstracao)))
  const lidas = new Map(
    await Promise.all(
      [...daVez]
        .sort((a, b) => Number(a in JANELA_DIAS) - Number(b in JANELA_DIAS))
        // O que a pessoa do cliente nunca lê nem se busca: assim o delta não cita os ids.
        .map(async (t) => [t, cliente && REGRAS_DE_LEITURA[t].cliente === 'nunca' ? [] : await buscar(t)] as const),
    ),
  )
  for (const t of daVez) {
    const linhas = lidas.get(t)!
    const visiveis: Record<string, unknown>[] = []
    for (const bruta of linhas) {
      const l = paraJson(bruta) as Registro & Record<string, unknown>
      versao = Math.max(versao, Number(l.versao_linha ?? 0))
      if (podeLer(escopo, t, l)) visiveis.push(projetar(escopo, t, l))
      else if (t === 'ausencia' && sessao.ctx.ator.tipo === 'pessoa' && !l.arquivado_em) visiveis.push(soAusente(l))
      else if (o.desde != null && podeSaberDaSaida(sessao.ctx, t, l)) removidas.push({ tabela: t, marca: marcaDaLinha(t, l.id), versao: Number(l.versao_linha ?? 0) })
    }
    // O documento virou de pessoal: quem não o lê também deixa de ver quem o abriu, e essa linha não mudou.
    if (t === 'registro_entrega' && o.desde != null && !lePessoal && !cliente) {
      const saem = await tx`select r.id, d.versao_linha from documento d join registro_entrega r on r.escritorio_id = d.escritorio_id and r.documento_id = d.id where d.versao_linha > ${o.desde} and ${dePessoal(tx)}`
      for (const r of saem) removidas.push({ tabela: t, marca: marcaDaLinha(t, String(r.id)), versao: Number(r.versao_linha) })
    }
    tabelas[t] = visiveis
  }
  if (o.desde != null) {
    const apagadas = (await tx`select tabela, id, cliente_id, versao_linha from remocao where versao_linha > ${o.desde} ${o.foto ? tx`or (transacao >= pg_snapshot_xmin(${o.foto}::pg_snapshot) and not pg_visible_in_snapshot(transacao, ${o.foto}::pg_snapshot))` : tx``}`) as unknown as { tabela: string; id: string; cliente_id: string | null; versao_linha: number }[]
    for (const r of apagadas) {
      versao = Math.max(versao, Number(r.versao_linha))
      if (!podeSaberDaSaida(sessao.ctx, r.tabela, r)) continue
      removidas.push({ tabela: r.tabela, marca: marcaDaLinha(r.tabela, r.id), versao: Number(r.versao_linha) })
    }
  }
  return { tabelas, removidas, completa, versao, foto, classes, acesso: resumo, simulacao: !portaFechada() }
}

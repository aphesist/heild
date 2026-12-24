import { randomBytes } from 'node:crypto'
import { emDia, exigirPessoa, type PoliticaConector } from '@heild/cofre'
import { ErroHeild, ErroRegra, nomeDoAtor, type ContextoExec, type Tx } from '@heild/processos'
import { comEscritorio, comEscritorioNoPrazo, confirmarCredencial, contexto, ensaiado, exigirEnsaiado, mesDe, traduzirErro, type Dependencias, type Linha } from './base.ts'
import { ErroConector, type Captura, type DefinicaoConector, type FilaAndou } from './contrato.ts'
import { politicaDe, TESTAR } from './definir.ts'
import { FRASE_IMPEDIMENTO, impedimentoDe, pedirResposta, type Impedimento } from './inicio.ts'
import { abrirLacuna } from './lacuna.ts'
import { anotarFalha, anotarSucesso } from './saude.ts'

const pago = (def: DefinicaoConector) => Object.values(def.capacidades).some((c) => c.custo)
/**
 * Conexão que nasce sozinha: governo sem custo e fonte pública não têm fornecedor nem termo a
 * aceitar, então ninguém precisa configurar nada (13.4). O resto passa por `conector.habilitar`.
 */
export const nasceSozinha = (def: DefinicaoConector) => def.escopo === 'global' || (!pago(def) && (def.credenciais_aceitas.length === 0 || ['governo_federal', 'estadual', 'municipal'].includes(def.familia)))

/** A política que o processo do cofre carrega: as mesmas definições, lidas do lado dele. */
export const politicasDoCofre = (conectores: Iterable<DefinicaoConector>): Map<string, PoliticaConector> => new Map([...conectores].map((d) => [d.id, politicaDe(d)]))

const FRASE: Record<string, string> = {
  nao_habilitada: 'ainda não foi habilitado',
  aguardando_credencial: 'está esperando a credencial',
  teste_pendente: 'ainda não passou no teste',
  pausada: 'está pausado',
  desligada: 'está desligado',
}

/** O conector global não tem linha em `conexao`: esta faz as vezes dela numa chamada. */
const conexaoGlobal = (def: DefinicaoConector, escritorio_id: string): Linha => ({ id: null, escritorio_id, conector_id: def.id, situacao: 'ativa', ambiente: 'producao', configuracao: {}, credencial_id: null, teto_centavos: def.teto_padrao_centavos ?? null })

/** Habilitar, testar, configurar e pausar não existem para fonte pública. */
const recusarGlobal = (def: DefinicaoConector) => {
  if (def.escopo === 'global') throw new ErroRegra('FONTE_PUBLICA', `${def.nome} é uma fonte pública: já funciona e não tem o que configurar.`, 'conector')
}

export async function garantirConexao(tx: Tx, def: DefinicaoConector, escritorio_id: string): Promise<Linha> {
  await tx`insert into conexao (escritorio_id, conector_id, situacao, teto_centavos) values (${escritorio_id}, ${def.id}, 'ativa', ${def.teto_padrao_centavos ?? null}) on conflict (escritorio_id, conector_id, apelido) do nothing`
  const [l] = await tx`select * from conexao where conector_id = ${def.id} and apelido = 'principal'`
  return l!
}

export async function acharConexao(_d: Dependencias, tx: Tx, def: DefinicaoConector, escritorio_id: string, conexao_id?: string, paraTeste = false): Promise<Linha> {
  if (def.escopo === 'global') return conexaoGlobal(def, escritorio_id)
  let [l] = conexao_id ? await tx`select * from conexao where id = ${conexao_id} and conector_id = ${def.id}` : await tx`select * from conexao where conector_id = ${def.id} and apelido = 'principal'`
  if (!l && !conexao_id && nasceSozinha(def)) l = (await garantirConexao(tx, def, escritorio_id)) as typeof l
  const situacao = (l?.situacao as string | undefined) ?? 'nao_habilitada'
  if (!l || (FRASE[situacao] && !(paraTeste && situacao === 'teste_pendente'))) throw new ErroConector('CONEXAO_INATIVA', `${def.nome} ${FRASE[situacao]}.`)
  return l
}

/* ---------- Administração (sempre uma pessoa) ---------- */

async function conexaoParaMudar(d: Dependencias, tx: Tx, e: { conector: string; conexao_id?: string }) {
  const def = d.conectores.get(e.conector)
  if (!def) throw new ErroHeild('NAO_ENCONTRADO', 'Este conector não existe.', 'conector')
  recusarGlobal(def)
  const [l] = e.conexao_id ? await tx`select * from conexao where id = ${e.conexao_id} and conector_id = ${def.id} for update` : await tx`select * from conexao where conector_id = ${def.id} and apelido = 'principal' for update`
  if (!l) throw new ErroHeild('NAO_ENCONTRADO', `${def.nome} ainda não foi habilitado.`, 'conector', { ferramenta: 'conector.habilitar', argumentos: { conector: def.id } })
  return { def, l: l as Linha }
}

const configuracao = (def: DefinicaoConector, bruta: Record<string, unknown>) => {
  if (!def.configuracao) {
    if (Object.keys(bruta).length) throw new ErroHeild('ENTRADA_INVALIDA', `${def.nome} não tem o que configurar.`, 'configuracao')
    return {}
  }
  const v = def.configuracao.safeParse(bruta)
  if (!v.success) throw new ErroHeild('ENTRADA_INVALIDA', v.error.issues.map((i) => `${i.path.join('.') || 'configuracao'}: ${i.message}`).join('; '), 'configuracao')
  return v.data as Record<string, unknown>
}

const gravar = (d: Dependencias, tx: Tx, ctx: ContextoExec, nome: string, texto: string, l: Linha, resumo: Record<string, unknown>) =>
  d.eventos.gravar(tx, ctx, { nome, ferramenta: nome, nivel: 'executar', resultado: 'ok', texto: `${nomeDoAtor(ctx.ator)} ${texto}`, resultado_ref: l.id, argumentos_resumo: { conexao_id: l.id, conector: l.conector_id, ...resumo } })

/** O que a tela e o agente veem de uma conexão. */
export const conexaoPublica = (l: Linha) => ({
  id: l.id as string,
  conector: l.conector_id as string,
  apelido: l.apelido as string,
  situacao: l.situacao as string,
  ambiente: l.ambiente as string,
  configuracao: l.configuracao as Record<string, unknown>,
  credencial_id: l.credencial_id as string | null,
  teto_centavos: l.teto_centavos as number | null,
  saude: { ultimo_sucesso_em: l.ultimo_sucesso_em, ultima_falha_em: l.ultima_falha_em, codigo: l.ultima_falha_codigo, texto: l.ultima_falha_texto, falhas_seguidas: l.falhas_seguidas },
})

/** Habilita um fornecedor: registra o aceite do termo dele e, se a credencial já está no cofre, liga. */
export async function habilitar(d: Dependencias, ctx: ContextoExec, e: { conector: string; apelido?: string; configuracao?: Record<string, unknown>; ambiente?: 'producao' | 'teste'; aceita_termo: true }) {
  exigirPessoa(ctx, 'conector.habilitar')
  const def = d.conectores.get(e.conector)
  if (!def) throw new ErroHeild('NAO_ENCONTRADO', 'Este conector não existe.', 'conector')
  recusarGlobal(def)
  const conf = configuracao(def, e.configuracao ?? {})
  // O que nasce ligado (governo gratuito) já está em produção: ligar sem dizer onde poria tudo no de teste.
  if (nasceSozinha(def) && !e.ambiente) throw new ErroHeild('ENTRADA_INVALIDA', `${def.nome} já funciona sem habilitar, em produção. Para mudar, diga em qual ambiente: "producao" ou "teste".`, 'ambiente')
  if (nasceSozinha(def) && (e.apelido ?? 'principal') !== 'principal') throw new ErroHeild('ENTRADA_INVALIDA', `${def.nome} tem uma conexão só por escritório.`, 'apelido')
  // Quem não disse, ensaia: produção é sempre uma escolha escrita.
  if (e.ambiente !== 'producao' && !def.hosts_teste?.length) throw new ErroHeild('ENTRADA_INVALIDA', `${def.nome} não tem ambiente de teste. Para ligar valendo, diga ambiente "producao".`, 'ambiente')
  const ambiente = e.ambiente ?? 'teste'
  return comEscritorioNoPrazo(d.sql, ctx.escritorio_id, async (tx) => {
    const apelido = e.apelido ?? 'principal'
    const [novo] = await tx`
      insert into conexao (escritorio_id, conector_id, apelido, situacao, ambiente, configuracao, teto_centavos, termo_aceito_em, termo_aceito_por, webhook_chave)
      values (${ctx.escritorio_id}, ${def.id}, ${apelido}, 'nao_habilitada', ${ambiente}, ${tx.json(conf as never)}, ${def.teto_padrao_centavos ?? null}, ${d.agora()}, ${nomeDoAtor(ctx.ator)}, ${def.webhook ? randomBytes(24).toString('base64url') : null})
      on conflict (escritorio_id, conector_id, apelido) do nothing returning *`
    const [l] = await tx`select * from conexao where conector_id = ${def.id} and apelido = ${apelido} for update`
    // Repetir com a conexão já de pé não muda nada; desligada ou nunca ligada, liga de novo.
    const troca = !novo && Boolean(e.ambiente) && l!.ambiente !== e.ambiente
    if (!novo && !troca && l!.situacao !== 'desligada' && l!.situacao !== 'nao_habilitada') return conexaoPublica(l!)
    if (troca) {
      // A numeração do órgão recomeça no outro ambiente: o documento 1 de lá seria tomado como repetido do 1 daqui.
      const [usada] = await tx`select 1 from conexao_item where conexao_id = ${l!.id} union all select 1 from conexao_execucao where conexao_id = ${l!.id} and tipo = 'envio' limit 1`
      if (usada) throw new ErroRegra('AMBIENTE_EM_USO', `Esta conexão já trouxe documentos ou fez envios no ambiente de ${l!.ambiente === 'teste' ? 'teste' : 'produção'}, e os dois não se misturam. O ensaio se faz no banco de homologação; aqui, a conexão fica no ambiente em que começou.`, 'ambiente')
      // A captura em andamento foi pedida ao outro ambiente, e gravaria aqui o que ele responder.
      const cursores = await tx`select em_execucao_ate from conexao_cursor where conexao_id = ${l!.id} for update`
      const lacunas = await tx`select em_execucao_ate from conexao_lacuna where conexao_id = ${l!.id} and situacao = 'aberta' for update`
      if ([...cursores, ...lacunas].some((k) => emDia(k.em_execucao_ate, d.agora()))) throw new ErroRegra('CAPTURA_EM_ANDAMENTO', 'Há uma captura em andamento neste momento. Espere ela terminar e tente de novo.', 'ambiente')
      await tx`update conexao set ambiente = ${ambiente} where id = ${l!.id}`
      // O ponto da captura, as datas e os trechos que faltam são de um ambiente só: no outro, começa do
      // zero. Só a espera que o órgão pediu continua, para a troca não servir de atalho por cima dela.
      for (const c of capturas(def))
        await tx`
          update conexao_cursor set cursor = ${tx.json(c.cursor_inicial as never)}, execucao_id = null, em_execucao_ate = null, pagina_em_voo = false, cursor_do_orgao = null, primeira_consulta_em = null, ultima_consulta_em = null, buracos = '[]',
            ultimo_sucesso_em = null, ultima_falha_codigo = null, ultima_falha_texto = null, tentativas = 0, itens_total = 0, situacao = case when situacao = 'morta' then 'ativo' else situacao end, proxima_em = greatest(${d.agora()}, nao_antes_de)
          where conexao_id = ${l!.id} and capacidade = ${c.nome}`
      await tx`update conexao_lacuna set situacao = 'fechada', execucao_id = null, em_execucao_ate = null, terminada_em = ${d.agora()}, ultima_falha_texto = 'Era do outro ambiente.' where conexao_id = ${l!.id} and situacao <> 'fechada'`
    }
    const atual = await ligar(d, tx, def, l!)
    await gravar(d, tx, ctx, 'conector.habilitar', `habilitou ${def.nome}${atual.ambiente === 'teste' ? ' no ambiente de teste' : ''}`, atual, { apelido, ambiente: atual.ambiente, situacao: atual.situacao })
    return { ...conexaoPublica(atual), ...(def.webhook ? { webhook: `/v1/webhooks/${def.id}/${atual.webhook_chave}` } : {}) }
  })
}

/** Decide em que pé a conexão fica, pelo que ela precisa e pelo que o cofre já tem. */
async function ligar(d: Dependencias, tx: Tx, def: DefinicaoConector, l: Linha): Promise<Linha> {
  let credencial_id = l.credencial_id as string | null
  const doEscritorio = def.credenciais_aceitas.filter((t) => t !== 'a1_cliente')
  if (def.credenciais_aceitas.length && !nasceSozinha(def)) {
    const [c] = await tx`select id from credencial where situacao = 'ativa' and titular_tipo <> 'cliente' and tipo = any(${doEscritorio}) and (destino = ${def.id} or destino is null) order by criado_em desc limit 1`
    credencial_id = c?.id ?? null
    if (!c && doEscritorio.length) {
      const [n] = await tx`update conexao set situacao = 'aguardando_credencial', credencial_id = null where id = ${l.id} returning *`
      return n!
    }
  }
  const [n] = await tx`update conexao set situacao = ${def.testar ? 'teste_pendente' : 'ativa'}, credencial_id = ${credencial_id}, falhas_seguidas = 0 where id = ${l.id} returning *`
  if (n!.situacao === 'ativa') await ligarCursoresDaConexao(d, tx, def, n!)
  return n!
}

export async function configurar(d: Dependencias, ctx: ContextoExec, e: { conector: string; conexao_id?: string; configuracao: Record<string, unknown> }) {
  exigirPessoa(ctx, 'conector.configurar')
  return comEscritorioNoPrazo(d.sql, ctx.escritorio_id, async (tx) => {
    const { def, l } = await conexaoParaMudar(d, tx, e)
    const [n] = await tx`update conexao set configuracao = ${tx.json(configuracao(def, e.configuracao) as never)} where id = ${l.id} returning *`
    await gravar(d, tx, ctx, 'conector.configurar', `mudou a configuração de ${def.nome}`, l, { campos: Object.keys(e.configuracao) })
    return conexaoPublica(n!)
  })
}

export async function mudarTeto(d: Dependencias, ctx: ContextoExec, e: { conector?: string; conexao_id?: string; teto_centavos: number | null }) {
  exigirPessoa(ctx, 'conector.teto')
  return comEscritorioNoPrazo(d.sql, ctx.escritorio_id, async (tx) => {
    const valor = e.teto_centavos === null ? 'sem teto' : `${(e.teto_centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} por mês`
    if (!e.conector) {
      await tx`insert into conector_teto (escritorio_id, teto_centavos) values (${ctx.escritorio_id}, ${e.teto_centavos}) on conflict (escritorio_id) do update set teto_centavos = excluded.teto_centavos, avisos = '{}'`
      await gravar(d, tx, ctx, 'conector.teto', `mudou o teto de gasto do escritório: ${valor}`, { id: ctx.escritorio_id, conector_id: null }, { teto_centavos: e.teto_centavos })
      return { escopo: 'escritorio' as const, teto_centavos: e.teto_centavos }
    }
    const { def, l } = await conexaoParaMudar(d, tx, { conector: e.conector, conexao_id: e.conexao_id })
    if (!pago(def)) throw new ErroRegra('SEM_CUSTO', `${def.nome} não tem custo por chamada.`, 'conector')
    await tx`update conexao set teto_centavos = ${e.teto_centavos} where id = ${l.id}`
    // Teto novo, avisos novos.
    await tx`update conector_teto set avisos = (select coalesce(array_agg(a), '{}') from unnest(avisos) a where a not like ${`%:${l.id}:%`})`
    await gravar(d, tx, ctx, 'conector.teto', `mudou o teto de ${def.nome}: ${valor}`, l, { teto_centavos: e.teto_centavos })
    return { escopo: 'conexao' as const, conexao_id: l.id as string, teto_centavos: e.teto_centavos }
  })
}

export async function mudarSituacao(d: Dependencias, ctx: ContextoExec, e: { conector: string; conexao_id?: string; acao: 'pausar' | 'retomar' | 'desligar'; motivo?: string }) {
  exigirPessoa(ctx, 'conector.pausar')
  return comEscritorioNoPrazo(d.sql, ctx.escritorio_id, async (tx) => {
    const { def, l } = await conexaoParaMudar(d, tx, e)
    const alvo = e.acao === 'pausar' ? 'pausada' : e.acao === 'desligar' ? 'desligada' : null
    if (alvo && l.situacao === alvo) return conexaoPublica(l)
    if (e.acao === 'retomar' && l.situacao !== 'pausada') {
      if (l.situacao === 'desligada') throw new ErroRegra('CONEXAO_DESLIGADA', `${def.nome} está desligado. Habilite de novo.`, 'conector')
      return conexaoPublica(l)
    }
    // Pausar guarda o cursor; retomar continua de onde parou.
    const n = alvo ? (await tx`update conexao set situacao = ${alvo}, motivo = ${e.motivo ?? null} where id = ${l.id} returning *`)[0]! : await ligar(d, tx, def, l)
    if (e.acao === 'retomar') await tx`update conexao_cursor set proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de) where conexao_id = ${l.id} and situacao <> 'pausado'`
    await gravar(d, tx, ctx, `conector.${e.acao}`, `${e.acao === 'pausar' ? 'pausou' : e.acao === 'desligar' ? 'desligou' : 'retomou'} ${def.nome}`, l, { motivo: e.motivo ?? null })
    return conexaoPublica(n)
  })
}

/** Prova barata de que a conexão funciona. Passou: ativa e começa a capturar. */
export async function testar(d: Dependencias, ctx: ContextoExec, e: { conector: string; conexao_id?: string }) {
  exigirPessoa(ctx, 'conector.testar')
  const def = d.conectores.get(e.conector)
  if (!def) throw new ErroHeild('NAO_ENCONTRADO', 'Este conector não existe.', 'conector')
  recusarGlobal(def)
  const { conexao, credencial } = await comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const l = await acharConexao(d, tx, def, ctx.escritorio_id, e.conexao_id, true)
    const [c] = l.credencial_id ? await tx`select id, titular_nome, titular_documento, confirmada_em from credencial where id = ${l.credencial_id}` : []
    return { conexao: l, credencial: c ? { id: c.id as string, nome: c.titular_nome as string | null, documento: c.titular_documento as string | null, confirmada: Boolean(c.confirmada_em) } : null }
  })
  if (!def.testar) return { ok: true, detalhe: 'Este conector não tem teste próprio: a primeira execução confirma.', situacao: conexao.situacao as string }
  const cap = { ...Object.values(def.capacidades)[0]!, nome: TESTAR, servico: def.testar.servico, custo: undefined }
  let falha: ErroConector | null = null
  let detalhe = ''
  try {
    exigirEnsaiado(d, def)
    detalhe = (await def.testar.executar(contexto(d, { def, cap, conexao, execucao_id: 'teste', cliente: null, credencial, tempo_ms: 30_000 }))).detalhe
    await confirmarCredencial(d, { escritorio_id: ctx.escritorio_id, conector: def.id, capacidade: TESTAR, credencial })
  } catch (x) {
    falha = traduzirErro(x)
    detalhe = falha.message
  }
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    if (falha) {
      if (falha.codigo === 'CREDENCIAL') await tx`update conexao set situacao = 'erro_credencial' where id = ${conexao.id} and situacao in ('ativa', 'teste_pendente', 'erro_fornecedor')`
      await anotarFalha(d, tx, def, conexao, falha)
    } else {
      await tx`update conexao set situacao = 'ativa' where id = ${conexao.id} and situacao = 'teste_pendente'`
      await anotarSucesso(d, tx, def, conexao)
      await ligarCursoresDaConexao(d, tx, def, conexao)
    }
    const [l] = await tx`select * from conexao where id = ${conexao.id}`
    await gravar(d, tx, ctx, 'conector.testar', `testou ${def.nome}: ${falha ? 'não passou' : 'passou'}`, l!, { ok: !falha, codigo: falha?.codigo ?? null })
    return { ok: !falha, detalhe, codigo: falha?.codigo ?? null, situacao: l!.situacao as string }
  })
}

/* ---------- Cursores ---------- */

const capturas = (def: DefinicaoConector) => Object.values(def.capacidades).filter((c): c is Captura => c.tipo === 'captura')

/** Cursor único da conexão (as capturas `por: 'conexao'`). */
async function ligarCursoresDaConexao(d: Dependencias, tx: Tx, def: DefinicaoConector, conexao: Linha) {
  for (const c of capturas(def).filter((c) => c.por === 'conexao')) {
    const impedimento = await impedimentoDe(d, tx, def, c, { cliente_id: null, convivencia: null })
    await criarCursor(d, tx, conexao, c, null, impedimento)
    if (impedimento === 'outro_sistema') await pedirResposta(tx, def, conexao, c, null)
  }
}

async function criarCursor(d: Dependencias, tx: Tx, conexao: Linha, cap: Captura, cliente_id: string | null, motivo: 'escritorio' | Impedimento | null = null) {
  await tx`
    insert into conexao_cursor (escritorio_id, conexao_id, capacidade, alvo, cliente_id, cursor, proxima_em, situacao, motivo)
    values (${conexao.escritorio_id}, ${conexao.id}, ${cap.nome}, ${cliente_id ?? ''}, ${cliente_id}, ${tx.json(cap.cursor_inicial as never)}, ${d.agora()}, ${motivo ? 'pausado' : 'ativo'}, ${motivo})
    on conflict (escritorio_id, conexao_id, capacidade, alvo) do nothing`
}

/** Qual resposta do termo já foi levada em conta: de que credencial e qual era. */
const refDaResposta = (c: { id: string; outro_sistema: string | null }) => `${c.id}:${c.outro_sistema ?? ''}`

/** Cria o cursor ou solta o que esperava credencial ou resposta, se nada mais impede. Devolve 1 se ficou ligado. */
async function ligarCursor(d: Dependencias, tx: Tx, def: DefinicaoConector, conexao: Linha, cap: Captura, c: { id: string; outro_sistema: string | null }, cliente_id: string | null): Promise<number> {
  const { outro_sistema } = c
  const resposta_ref = refDaResposta(c)
  const alvo = cliente_id ?? ''
  let [antes] = await tx`select convivencia, resposta_ref from conexao_cursor where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${alvo} for update`
  // Certificado novo com "sim, há outro sistema": a exclusividade de antes não vale mais, e a pergunta volta.
  // A mesma resposta de antes (evento repetido, termo restringido) não desfaz o que a pessoa já decidiu aqui.
  if (cap.fila_unica && outro_sistema === 'sim' && antes?.convivencia === 'exclusiva' && antes.resposta_ref !== resposta_ref) {
    await tx`update conexao_cursor set convivencia = null, situacao = 'pausado', motivo = case when motivo = 'escritorio' then motivo else 'outro_sistema' end where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${alvo}`
    antes = { ...antes, convivencia: null }
  }
  const impedimento = await impedimentoDe(d, tx, def, cap, { cliente_id, convivencia: (antes?.convivencia as string | null | undefined) ?? null, outro_sistema })
  await criarCursor(d, tx, conexao, cap, cliente_id, impedimento)
  // `outro_sistema` com convivência já respondida é a captura que parou no 656: só a pessoa solta.
  await tx`
    update conexao_cursor set situacao = ${impedimento ? 'pausado' : 'ativo'}, motivo = ${impedimento}, tentativas = 0, proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de)
    where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${alvo} and motivo is distinct from 'escritorio'
      and (motivo = 'credencial' or (motivo = 'outro_sistema' and convivencia is null) or (situacao = 'morta' and ultima_falha_codigo = 'CREDENCIAL'))`
  await tx`update conexao_cursor set resposta_ref = ${resposta_ref} where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${alvo}`
  if (impedimento === 'outro_sistema') await pedirResposta(tx, def, conexao, cap, cliente_id)
  else if (!impedimento && cap.fila_unica) await tx`update conexao_cursor set convivencia = 'exclusiva' where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${alvo} and convivencia is null`
  return impedimento ? 0 : 1
}

/**
 * Chegou credencial: liga sozinho tudo o que ela permite. Para o A1 de um cliente, um cursor por
 * captura autorizada no termo, no mesmo dia (a SEFAZ só guarda documentos a partir do primeiro
 * acesso). O que a pessoa pausou continua pausado. A captura de fila única espera a resposta sobre
 * outro sistema, e a de formato não ensaiado espera a confirmação. Idempotente: o evento pode chegar
 * duas vezes.
 */
export async function ligarPelaCredencial(d: Dependencias, escritorio_id: string, credencial_id: string): Promise<number> {
  return comEscritorio(d.sql, escritorio_id, async (tx) => {
    const [c] = await tx`select id, tipo, titular_tipo, cliente_id, destino, servicos_autorizados, outro_sistema from credencial where id = ${credencial_id} and situacao = 'ativa'`
    if (!c) return 0
    let n = 0
    for (const def of d.conectores.values()) {
      if (!def.credenciais_aceitas.includes(c.tipo) || (c.destino && c.destino !== def.id)) continue
      if (c.titular_tipo === 'cliente') {
        const caps = capturas(def).filter((k) => k.por === 'cliente' && k.credencial?.includes(c.tipo) && (c.servicos_autorizados as string[]).includes(k.servico))
        if (!caps.length || !nasceSozinha(def)) continue
        const conexao = await garantirConexao(tx, def, escritorio_id)
        for (const k of caps) {
          n += await ligarCursor(d, tx, def, conexao, k, c as never, c.cliente_id)
        }
        continue
      }
      if (nasceSozinha(def)) {
        const caps = capturas(def).filter((k) => k.por === 'conexao' && k.credencial?.includes(c.tipo) && (c.servicos_autorizados as string[]).includes(k.servico))
        if (!caps.length) continue
        const conexao = await garantirConexao(tx, def, escritorio_id)
        for (const k of caps) {
          n += await ligarCursor(d, tx, def, conexao, k, c as never, null)
        }
        continue
      }
      // Fornecedor já habilitado e esperando (ou em erro de) credencial.
      for (const l of await tx`select * from conexao where conector_id = ${def.id} and situacao in ('aguardando_credencial', 'erro_credencial', 'ativa', 'erro_fornecedor', 'teste_pendente') for update`) {
        await tx`update conexao set credencial_id = ${c.id} where id = ${l.id}`
        if (l.situacao === 'aguardando_credencial' || l.situacao === 'erro_credencial') await ligar(d, tx, def, l)
        await tx`update conexao_cursor set situacao = 'ativo', motivo = null, tentativas = 0, proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de) where conexao_id = ${l.id} and motivo = 'credencial'`
        n++
      }
    }
    return n
  })
}

/** Credencial revogada ou vencida: para só o que dependia dela (08, 2.2 e 3.2, regra 7). */
export async function pausarPelaCredencial(d: Dependencias, escritorio_id: string, credencial_id: string): Promise<number> {
  return comEscritorio(d.sql, escritorio_id, async (tx) => {
    const [c] = await tx`select id, tipo, titular_tipo, cliente_id, destino from credencial where id = ${credencial_id}`
    if (!c) return 0
    // Se outra já ocupou o lugar, não há o que parar.
    const [outra] = await tx`select 1 from credencial where situacao = 'ativa' and tipo = ${c.tipo} and coalesce(cliente_id, '') = ${c.cliente_id ?? ''} and coalesce(destino, '') = ${c.destino ?? ''}`
    if (outra) return 0
    const caps = [...d.conectores.values()].flatMap((def) => capturas(def).filter((k) => k.credencial?.includes(c.tipo)).map((k) => `${def.id}|${k.nome}`))
    const parados = await tx`
      update conexao_cursor k set situacao = 'pausado', motivo = 'credencial', ultima_falha_codigo = 'CREDENCIAL', ultima_falha_texto = 'A credencial foi revogada ou venceu.'
      from conexao x where x.id = k.conexao_id and x.escritorio_id = k.escritorio_id and k.situacao <> 'pausado' and (x.conector_id || '|' || k.capacidade) = any(${caps})
        and ${c.titular_tipo === 'cliente' ? tx`k.cliente_id = ${c.cliente_id}` : tx`(k.alvo = '' or x.credencial_id = ${c.id})`} returning 1`
    if (c.titular_tipo !== 'cliente') await tx`update conexao set situacao = 'aguardando_credencial', credencial_id = null where credencial_id = ${c.id} and situacao not in ('desligada', 'pausada')`
    return parados.length
  })
}

/**
 * Liga ou desliga uma captura, por decisão do escritório. Se ela espera a resposta sobre outro
 * sistema, ligar exige dizer: `nao` (só a Heild busca) ou `convive` (há outro, e o que ele levar é
 * buscado um a um). O trecho que passou enquanto estava parada vira lacuna, nunca é pulado.
 */
export async function definirCaptura(d: Dependencias, tx: Tx, e: { escritorio_id: string; cliente_id: string | null; conector: string; capacidade: string; ativa: boolean; outro_sistema?: 'nao' | 'convive' }): Promise<boolean> {
  const def = d.conectores.get(e.conector)
  const cap = def?.capacidades[e.capacidade]
  if (!def || cap?.tipo !== 'captura' || (cap.por === 'cliente') !== (e.cliente_id !== null)) throw new ErroHeild('NAO_ENCONTRADO', 'Esta captura não existe.')
  const conexao = await garantirConexao(tx, def, e.escritorio_id)
  const alvo = e.cliente_id ?? ''
  if (!e.ativa) {
    await criarCursor(d, tx, conexao, cap, e.cliente_id, 'escritorio')
    return (await tx`update conexao_cursor set situacao = 'pausado', motivo = 'escritorio' where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${alvo} and motivo is distinct from 'escritorio' returning 1`).length > 0
  }
  exigirEnsaiado(d, def)
  const [k] = await tx`select * from conexao_cursor where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${alvo} for update`
  const resposta = e.outro_sistema === 'nao' ? 'exclusiva' : e.outro_sistema === 'convive' ? 'compartilhada' : null
  const parou = (k?.cursor_do_orgao as FilaAndou | null | undefined) ?? null
  // Parada por bloqueio ou por fila que andou: a resposta antiga não serve, a pessoa responde de novo.
  const esperaResposta = k?.situacao === 'pausado' && k.motivo === 'outro_sistema'
  const impedimento = parou || esperaResposta ? 'outro_sistema' : await impedimentoDe(d, tx, def, cap, { cliente_id: e.cliente_id, convivencia: (k?.convivencia as string | null | undefined) ?? null })
  if (cap.fila_unica && !resposta && impedimento)
    throw new ErroRegra('OUTRO_SISTEMA', `${parou ? FRASE_IMPEDIMENTO.divide : k?.bloqueios_seguidos ? FRASE_IMPEDIMENTO.bloqueio : FRASE_IMPEDIMENTO.outro_sistema} Para ligar, informe outro_sistema: "nao" se só a Heild vai buscar (desligue o outro antes), ou "convive" para seguir com os dois; o que o outro levar é buscado um a um, até 18 por hora.`, 'outro_sistema')
  await criarCursor(d, tx, conexao, cap, e.cliente_id)
  const convivencia = cap.fila_unica ? (resposta ?? (k?.convivencia as string | null | undefined) ?? 'exclusiva') : null
  if (parou) await abrirLacuna(d, tx, { escritorio_id: e.escritorio_id, conexao_id: conexao.id, capacidade: cap.nome, alvo, cliente_id: e.cliente_id, def, de: parou.de, ate: parou.ate, motivo: 'outro_sistema' })
  const [n] = await tx`
    update conexao_cursor set situacao = case when situacao = 'pausado' then 'ativo' else situacao end, motivo = null, tentativas = 0, convivencia = ${convivencia}, bloqueios_seguidos = 0, proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de),
      cursor = coalesce(${parou ? tx.json(parou.cursor as never) : null}::jsonb, cursor), cursor_do_orgao = null, ultima_falha_codigo = case when ${Boolean(parou)} then null else ultima_falha_codigo end, ultima_falha_texto = case when ${Boolean(parou)} then null else ultima_falha_texto end
    where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${alvo} returning convivencia`
  return !k || k.situacao === 'pausado' || k.convivencia !== n!.convivencia
}

/* ---------- Leitura ---------- */

/** O retrato de Configurações, Conectores: situação, saúde, custo do mês e o que está parado. */
export async function verConexoes(d: Dependencias, ctx: ContextoExec, f: { conector?: string } = {}) {
  const mes = mesDe(d.agora())
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const linhas = await tx`
      select x.*, coalesce(g.centavos, 0) as gasto, coalesce(g.chamadas, 0)::int as chamadas,
        (select count(*)::int from conexao_cursor k where k.escritorio_id = x.escritorio_id and k.conexao_id = x.id) as cursores,
        (select count(*)::int from conexao_cursor k where k.escritorio_id = x.escritorio_id and k.conexao_id = x.id and k.situacao = 'pausado') as pausados,
        (select count(*)::int from conexao_cursor k where k.escritorio_id = x.escritorio_id and k.conexao_id = x.id and k.situacao = 'morta') as parados
      from conexao x
      left join lateral (select sum(centavos) as centavos, sum(chamadas) as chamadas from conexao_consumo c where c.escritorio_id = x.escritorio_id and c.conector_id = x.conector_id and c.conexao_id = x.id and c.mes = ${mes}) g on true
      where (${f.conector ?? null}::text is null or x.conector_id = ${f.conector ?? null}) order by x.conector_id, x.apelido limit 200`
    const [t] = await tx`select teto_centavos from conector_teto`
    const globais = new Map((await tx`select conector_id, sum(centavos) as centavos from conexao_consumo where mes = ${mes} and conexao_id is null group by 1`).map((l) => [l.conector_id as string, Number(l.centavos)]))
    const porConector = new Map<string, Linha[]>()
    for (const l of linhas) porConector.set(l.conector_id, [...(porConector.get(l.conector_id) ?? []), l])
    return {
      mes,
      teto_do_escritorio_centavos: (t?.teto_centavos as number | null | undefined) ?? null,
      gasto_do_escritorio_centavos: linhas.reduce((n, l) => n + Number(l.gasto), 0) + [...globais.values()].reduce((n, c) => n + c, 0),
      conectores: [...d.conectores.values()]
        .filter((def) => !f.conector || def.id === f.conector)
        .map((def) => ({
          id: def.id, nome: def.nome, familia: def.familia, setor: def.setor, versao_api_externa: def.versao_api_externa, risco_mudanca: def.risco_mudanca, credenciais_aceitas: def.credenciais_aceitas, automatico: nasceSozinha(def), escopo: def.escopo ?? ('escritorio' as const), aguardando_ensaio: ensaiado(d, def) ? null : def.a_confirmar!, ...(def.escopo === 'global' ? { custo_no_mes_centavos: globais.get(def.id) ?? 0 } : {}),
          capacidades: Object.values(def.capacidades).map((c) => ({ nome: c.nome, tipo: c.tipo, nivel: c.nivel, descricao: c.descricao, irreversivel: Boolean(c.irreversivel), da_ciencia: Boolean(c.da_ciencia), custo_centavos: c.custo?.centavos ?? 0, ...(c.custo ? { tabela: c.custo.tabela_ref } : {}) })),
          conexoes: (porConector.get(def.id) ?? []).map((l) => ({ ...conexaoPublica(l), custo_no_mes_centavos: Number(l.gasto), chamadas_pagas_no_mes: l.chamadas, clientes: l.cursores, clientes_pausados: l.pausados, clientes_parados: l.parados })),
        })),
    }
  })
}
